// ============================================================
// PhotoSync - File System Watcher (chokidar)
// ============================================================

import chokidar, { type FSWatcher } from 'chokidar';
import path from 'path';
import { SUPPORTED_IMAGE_EXTENSIONS } from '../../shared/constants';

export type WatcherEvent = 'add' | 'change' | 'unlink';

export interface WatcherCallback {
  (event: WatcherEvent, filePath: string): void;
}

/**
 * FileWatcher monitors a directory for image file changes using chokidar.
 * Only triggers events for supported image formats.
 */
export class FileWatcher {
  private watcher: FSWatcher | null = null;
  private watchPath: string | null = null;
  private callbacks: WatcherCallback[] = [];

  get isWatching(): boolean {
    return this.watcher !== null;
  }

  get folder(): string | null {
    return this.watchPath;
  }

  /**
   * Start watching a directory recursively for image file changes.
   */
  async start(folderPath: string): Promise<void> {
    if (this.watcher) {
      await this.stop();
    }

    this.watchPath = folderPath;

    // Build glob pattern for supported extensions
    const extensions = Array.from(SUPPORTED_IMAGE_EXTENSIONS)
      .map((ext) => ext.slice(1)) // remove leading dot
      .join(',');

    this.watcher = chokidar.watch(folderPath, {
      ignored: [
        /(^|[\/\\])\../, // ignore dotfiles
        /node_modules/,
        /\.photosync\.db/,
      ],
      persistent: true,
      ignoreInitial: false, // emit 'add' for existing files on startup
      depth: undefined, // no depth limit — full recursion
      awaitWriteFinish: {
        stabilityThreshold: 500,
        pollInterval: 100,
      },
    });

    this.watcher.on('add', (filePath) => {
      if (this.isImageFile(filePath)) {
        this.emit('add', filePath);
      }
    });

    this.watcher.on('change', (filePath) => {
      if (this.isImageFile(filePath)) {
        this.emit('change', filePath);
      }
    });

    this.watcher.on('unlink', (filePath) => {
      if (this.isImageFile(filePath)) {
        this.emit('unlink', filePath);
      }
    });

    this.watcher.on('error', (error) => {
      console.error('[FileWatcher] Error:', error);
    });

    // Wait for initial scan to complete (with timeout and error handling)
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        console.warn('[FileWatcher] Ready timeout after 30s, continuing anyway.');
        resolve();
      }, 30000);

      this.watcher!.on('ready', () => {
        clearTimeout(timeout);
        console.log(`[FileWatcher] Ready. Watching: ${folderPath}`);
        resolve();
      });

      this.watcher!.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  }

  /**
   * Stop watching and clean up resources.
   */
  async stop(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
      this.watchPath = null;
      console.log('[FileWatcher] Stopped.');
    }
  }

  /**
   * Register a callback for file events.
   */
  onChange(callback: WatcherCallback): () => void {
    this.callbacks.push(callback);
    return () => {
      this.callbacks = this.callbacks.filter((cb) => cb !== callback);
    };
  }

  private emit(event: WatcherEvent, filePath: string): void {
    for (const callback of this.callbacks) {
      try {
        callback(event, filePath);
      } catch (err) {
        console.error('[FileWatcher] Callback error:', err);
      }
    }
  }

  private isImageFile(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return SUPPORTED_IMAGE_EXTENSIONS.has(ext);
  }
}
