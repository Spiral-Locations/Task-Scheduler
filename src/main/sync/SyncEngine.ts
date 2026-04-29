// ============================================================
// PhotoSync - Sync Engine (orchestrator)
// ============================================================

import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';
import sharp from 'sharp';
import { v4 as uuid } from 'uuid';
import { SettingsStore } from '../store/SettingsStore';
import { FileWatcher } from '../watcher/FileWatcher';
import { SyncQueue } from './SyncQueue';
import { BunnyClient } from './BunnyClient';
import { ImageOptimizer } from '../images/ImageOptimizer';
import { AITagger } from '../images/AITagger';
import { Database } from '../db/Database';
import { MIME_TYPES, SUPPORTED_IMAGE_EXTENSIONS, MAX_RETRY_ATTEMPTS, RETRY_DELAY_BASE_MS } from '../../shared/constants';
import type {
  SyncState,
  SyncQueueItem,
  SyncedFile,
  AppSettings,
  BunnyConfig,
  UploadLogEntry,
} from '../../shared/types';

/**
 * SyncEngine orchestrates the full sync pipeline in two phases:
 *
 *   Phase 1 — CATALOG: Scan folder, register all files in DB (fast, no upload)
 *   Phase 2 — SYNC: Upload only non-uploaded files, then AI tag + translate
 *
 * Everything starts when the user clicks "Sync".
 */
export class SyncEngine {
  private watcher: FileWatcher;
  private queue: SyncQueue;
  private bunny: BunnyClient | null = null;
  private optimizer: ImageOptimizer;
  private tagger: AITagger;
  private database: Database;
  private store: SettingsStore<{ settings: AppSettings }>;

  private state: SyncState = {
    status: 'idle',
    phase: 'idle',
    phaseMessage: null,
    watchFolder: null,
    totalFiles: 0,
    catalogedFiles: 0,
    syncedFiles: 0,
    pendingFiles: 0,
    errorFiles: 0,
    currentFile: null,
    lastSyncAt: null,
  };

  private userEmail: string | null = null;
  private stateChangeCallbacks: Array<(state: SyncState) => void> = [];
  private uploadLogCallbacks: Array<(entry: UploadLogEntry) => void> = [];
  private isStopping = false;
  private isAIStopping = false;

  constructor(database: Database, store: SettingsStore<{ settings: AppSettings }>) {
    this.database = database;
    this.store = store;
    this.watcher = new FileWatcher();
    this.optimizer = new ImageOptimizer();
    this.tagger = new AITagger();

    const settings = store.get('settings');
    this.queue = new SyncQueue(settings.maxConcurrentUploads);
    this.queue.onProcess((item) => this.processFile(item));
  }

  /**
   * Initialize Bunny.net client with credentials.
   */
  configureBunny(config: BunnyConfig): void {
    this.bunny = new BunnyClient(config);
  }

  /**
   * Set the current user email (used as root directory in Bunny).
   */
  setUserEmail(email: string): void {
    this.userEmail = email;
  }

  /**
   * Get the current user email.
   * Throws if not set.
   */
  getUserEmail(): string {
    if (!this.userEmail) {
      throw new Error('User email not set. Call setUserEmail() first.');
    }
    return this.userEmail;
  }

  /**
   * Get the AITagger instance (for search-by-text embedding).
   */
  getTagger(): AITagger {
    return this.tagger;
  }

  /**
   * Get the BunnyClient instance (for browsing storage).
   */
  getBunny(): BunnyClient | null {
    return this.bunny;
  }

  /**
   * Start the sync pipeline:
   *   1. Check DB for non-uploaded files
   *   2. If none pending → catalog local folder, then upload
   *   3. If pending exist → skip catalog, go straight to upload+tag+translate
   *   4. After finishing → watch for new files
   */
  async start(folderPath: string): Promise<void> {
    if (!this.bunny) {
      throw new Error('Bunny.net client not configured. Call configureBunny() first.');
    }
    if (!this.userEmail) {
      throw new Error('User email not set. Call setUserEmail() first.');
    }

    this.isStopping = false;

    // Stop previous watcher if running
    if (this.watcher.isWatching) {
      console.log('[SyncEngine] Stopping previous watcher before restarting...');
      await this.watcher.stop();
    }

    // Get initial DB counts to preserve synced counter
    const initialCounts = await this.database.getCatalogCounts(this.userEmail);
    const alreadySynced = initialCounts.total - initialCounts.nonUploaded;

    this.updateState({
      status: 'syncing',
      phase: 'idle',
      phaseMessage: 'Checking database for pending files...',
      watchFolder: folderPath,
      totalFiles: initialCounts.total,
      catalogedFiles: 0,
      syncedFiles: alreadySynced,
      pendingFiles: initialCounts.nonUploaded,
      errorFiles: 0,
      currentFile: null,
    });

    // Initialize AI tagger (must complete before upload phase)
    const settings = this.store.get('settings');
    if (settings.enableAITagging) {
      try {
        // Apply selected AI model from settings
        if (settings.aiModel) {
          this.tagger.setModel(settings.aiModel);
        }
        await this.tagger.initialize();
      } catch (err) {
        console.error('[SyncEngine] AI Tagger init failed:', err);
      }
    }

    if (settings.enableEmbeddings) {
      try {
        await this.tagger.initializeEmbeddings();
      } catch (err) {
        console.error('[SyncEngine] Embedding model init failed:', err);
      }
    }

    // Cleanup: remove DB entries for files that no longer exist on disk
    await this.cleanupMissingFiles();

    // Check if there are already non-uploaded files in DB
    const counts = await this.database.getCatalogCounts(this.userEmail);
    const hasPending = counts.nonUploaded > 0;

    if (hasPending) {
      // Skip catalog — go straight to upload pending files
      console.log(`[SyncEngine] Found ${counts.nonUploaded} non-uploaded files in DB. Skipping catalog.`);
      this.updateState({
        totalFiles: counts.total,
        pendingFiles: counts.nonUploaded,
        syncedFiles: counts.total - counts.nonUploaded,
        phaseMessage: `Found ${counts.nonUploaded} pending files in DB. Starting upload...`,
      });
    } else {
      // No pending files — catalog first
      this.updateState({
        status: 'cataloging',
        phase: 'cataloging',
        phaseMessage: 'No pending files. Scanning local folder...',
      });

      try {
        await this.catalogPhase(folderPath);
      } catch (err: any) {
        console.error('[SyncEngine] Catalog phase failed:', err);
        this.updateState({
          status: 'error',
          phase: 'idle',
          phaseMessage: `Catalog error: ${err.message}`,
        });
        return;
      }

      if (this.isStopping) return;
    }

    // ---- UPLOAD + TAG + TRANSLATE ----
    try {
      await this.uploadPhase(folderPath);
    } catch (err: any) {
      console.error('[SyncEngine] Upload phase failed:', err);
      this.updateState({
        status: 'error',
        phase: 'idle',
        phaseMessage: `Upload error: ${err.message}`,
      });
      return;
    }

    if (this.isStopping) return;

    // ---- WATCH for new files ----
    this.updateState({
      status: 'watching',
      phase: 'done',
      phaseMessage: 'Sync complete. Watching for new files...',
      currentFile: null,
    });

    this.watcher.onChange((event, filePath) => {
      if (event === 'add' || event === 'change') {
        this.queue.enqueue(filePath, event);
        this.updateState({
          pendingFiles: this.queue.pendingCount,
          totalFiles: this.state.totalFiles + (event === 'add' ? 1 : 0),
        });
      }
    });

    await this.watcher.start(folderPath);
    this.queue.resume();
  }

  /**
   * Phase 1: Scan all files in the folder and register them in the database.
   * No uploading happens here — just fast cataloging.
   */
  private async catalogPhase(folderPath: string): Promise<void> {
    console.log('[SyncEngine] Phase 1: Cataloging files in', folderPath);

    const allFiles = await this.scanDirectory(folderPath);
    const totalFiles = allFiles.length;

    this.updateState({
      totalFiles,
      phaseMessage: `Found ${totalFiles} files. Cataloging...`,
    });

    let cataloged = 0;

    for (const filePath of allFiles) {
      if (this.isStopping) return;

      const fileName = path.basename(filePath);

      try {
        // Check if file already exists in DB
        const existing = await this.database.getFileByPath(filePath);
        if (existing) {
          cataloged++;
          if (cataloged % 100 === 0 || cataloged === totalFiles) {
            this.updateState({
              catalogedFiles: cataloged,
              phaseMessage: `Cataloging: ${cataloged} / ${totalFiles} (${fileName})`,
              currentFile: fileName,
            });
          }
          continue;
        }

        // Get file stats + image dimensions (header-only read via sharp)
        const stat = await fs.stat(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
        let relativePath = path.relative(folderPath, filePath).replace(/\\/g, '/');
        if (relativePath.startsWith('..')) {
          relativePath = fileName;
        }
        const localDirectory = path.dirname(relativePath);

        let imgWidth: number | null = null;
        let imgHeight: number | null = null;
        try {
          const meta = await sharp(filePath).metadata();
          imgWidth = meta.width || null;
          imgHeight = meta.height || null;
        } catch { /* non-image or unreadable */ }

        // Register in DB without uploading
        const fileRecord: SyncedFile = {
          id: uuid(),
          localPath: filePath,
          remotePath: '',  // Not uploaded yet
          fileName,
          fileSize: stat.size,
          fileHash: '',     // Will be computed during upload
          status: 'pending',
          mimeType,
          width: imgWidth,
          height: imgHeight,
          createdAt: new Date().toISOString(),
          syncedAt: null,
          errorMessage: null,
          userEmail: this.userEmail!,
          localDirectory,
          bunnyViewUrl: null,
          aiCategories: null,
          aiCategoriesEs: null,
          caption: null,
          captionEs: null,
          dateTaken: null,
          cameraMake: null,
          cameraModel: null,
          gpsLatitude: null,
          gpsLongitude: null,
          focalLength: null,
          exposureTime: null,
          fNumber: null,
          iso: null,
          isUploaded: false,
          fileModifiedAt: stat.mtime.toISOString(),
        };

        await this.database.catalogFile(fileRecord);
        cataloged++;

        if (cataloged % 100 === 0 || cataloged === totalFiles) {
          this.updateState({
            catalogedFiles: cataloged,
            phaseMessage: `Cataloging: ${cataloged} / ${totalFiles} (${fileName})`,
            currentFile: fileName,
          });
        }
      } catch (err: any) {
        console.error(`[SyncEngine] Catalog error for ${filePath}:`, err.message);
        cataloged++;
      }
    }

    this.updateState({
      catalogedFiles: cataloged,
      phaseMessage: `Catalog complete: ${cataloged} files registered.`,
      currentFile: null,
    });

    console.log(`[SyncEngine] Phase 1 complete: ${cataloged} files cataloged.`);
  }

  /**
   * Cleanup: Check all files in DB.
   * - Remove entries whose local_path no longer exists on disk.
   * - Detect overwritten files (size or mtime changed): delete from Bunny and reset for re-processing.
   */
  private async cleanupMissingFiles(): Promise<void> {
    this.updateState({
      phaseMessage: 'Verificando archivos existentes...',
    });

    const allFiles = await this.database.getAllFiles();
    let removed = 0;
    let reset = 0;

    for (const file of allFiles) {
      if (this.isStopping) return;

      try {
        const stat = await fs.stat(file.local_path);
        const diskSize = stat.size;
        const diskMtime = stat.mtime.toISOString();

        // Check if file has been overwritten (size or modification date changed)
        const dbSize = file.file_size;
        const dbMtime = file.file_modified_at;

        if (dbMtime && file.is_uploaded) {
          const sizeChanged = diskSize !== dbSize;
          const mtimeChanged = new Date(diskMtime).getTime() !== new Date(dbMtime).getTime();

          if (sizeChanged || mtimeChanged) {
            console.log(`[SyncEngine] File changed on disk: ${file.file_name} (size: ${dbSize}->${diskSize}, mtime changed: ${mtimeChanged})`);
            // Delete old version from Bunny before resetting
            if (file.remote_path && this.bunny) {
              try {
                await this.bunny.deleteFile(file.remote_path);
                console.log(`[SyncEngine] Deleted from Bunny: ${file.remote_path}`);
              } catch (err: any) {
                console.warn(`[SyncEngine] Failed to delete from Bunny: ${file.remote_path}`, err.message);
              }
            }
            await this.database.resetFileForRescan(file.id, diskSize, diskMtime);
            reset++;
          }
        }
      } catch {
        // File no longer exists on disk — remove from DB
        console.log(`[SyncEngine] Cleanup: removing missing file from DB: ${file.file_name} (${file.local_path})`);
        await this.database.deleteFile(file.id);
        removed++;
      }
    }

    if (removed > 0 || reset > 0) {
      const parts: string[] = [];
      if (removed > 0) parts.push(`${removed} eliminados (no existen en disco)`);
      if (reset > 0) parts.push(`${reset} marcados para reescaneo (archivo modificado, borrado de Bunny)`);
      console.log(`[SyncEngine] Cleanup complete: ${parts.join(', ')}`);
      this.updateState({
        phaseMessage: `Verificación: ${parts.join(', ')}.`,
      });
    }
  }

  /**
   * Rescan: Check all files in DB for changes (size/mtime), detect new files in watch folder.
   * - Changed files: delete from Bunny + reset to unprocessed.
   * - Missing files: remove from DB.
   * - New files on disk: catalog them into DB.
   */
  async rescan(): Promise<{ removed: number; reset: number; newFiles: number }> {
    const settings = this.store.get('settings');
    const folderPath = settings.watchFolder;

    this.isStopping = false;

    this.updateState({
      status: 'cataloging',
      phase: 'cataloging',
      phaseMessage: 'Reescaneando archivos en base de datos...',
    });

    const allFiles = await this.database.getAllFiles();
    let removed = 0;
    let reset = 0;

    for (const file of allFiles) {
      if (this.isStopping) break;

      try {
        const stat = await fs.stat(file.local_path);
        const diskSize = stat.size;
        const diskMtime = stat.mtime.toISOString();

        const dbSize = file.file_size;
        const dbMtime = file.file_modified_at;

        // If the file is already uploaded, check for changes
        if (file.is_uploaded) {
          const sizeChanged = diskSize !== dbSize;
          const mtimeChanged = dbMtime ? new Date(diskMtime).getTime() !== new Date(dbMtime).getTime() : false;

          if (sizeChanged || mtimeChanged) {
            console.log(`[SyncEngine] Rescan: file changed: ${file.file_name}`);
            // Delete old version from Bunny
            if (file.remote_path && this.bunny) {
              try {
                await this.bunny.deleteFile(file.remote_path);
                console.log(`[SyncEngine] Deleted from Bunny: ${file.remote_path}`);
              } catch (err: any) {
                console.warn(`[SyncEngine] Failed to delete from Bunny: ${file.remote_path}`, err.message);
              }
            }
            await this.database.resetFileForRescan(file.id, diskSize, diskMtime);
            reset++;
          }
        }
      } catch {
        console.log(`[SyncEngine] Rescan: file missing: ${file.file_name}`);
        await this.database.deleteFile(file.id);
        removed++;
      }

      this.updateState({
        phaseMessage: `Reescaneando DB: ${file.file_name}`,
        currentFile: file.file_name,
      });
    }

    // --- Phase 2: Discover new files on disk not yet in DB ---
    let newFiles = 0;
    if (folderPath && !this.isStopping) {
      this.updateState({
        phaseMessage: 'Buscando archivos nuevos en carpeta...',
      });

      try {
        const diskFiles = await this.scanDirectory(folderPath);

        for (const filePath of diskFiles) {
          if (this.isStopping) break;

          const existing = await this.database.getFileByPath(filePath);
          if (existing) continue;

          // New file — catalog it
          const fileName = path.basename(filePath);
          try {
            const stat = await fs.stat(filePath);
            const ext = path.extname(filePath).toLowerCase();
            const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
            let relativePath = path.relative(folderPath, filePath).replace(/\\/g, '/');
            if (relativePath.startsWith('..')) {
              relativePath = fileName;
            }
            const localDirectory = path.dirname(relativePath);

            let imgWidth: number | null = null;
            let imgHeight: number | null = null;
            try {
              const meta = await sharp(filePath).metadata();
              imgWidth = meta.width || null;
              imgHeight = meta.height || null;
            } catch { /* non-image or unreadable */ }

            const fileRecord: SyncedFile = {
              id: uuid(),
              localPath: filePath,
              remotePath: '',
              fileName,
              fileSize: stat.size,
              fileHash: '',
              status: 'pending',
              mimeType,
              width: imgWidth,
              height: imgHeight,
              createdAt: new Date().toISOString(),
              syncedAt: null,
              errorMessage: null,
              userEmail: this.userEmail || '',
              localDirectory,
              bunnyViewUrl: null,
              aiCategories: null,
              aiCategoriesEs: null,
              caption: null,
              captionEs: null,
              dateTaken: null,
              cameraMake: null,
              cameraModel: null,
              gpsLatitude: null,
              gpsLongitude: null,
              focalLength: null,
              exposureTime: null,
              fNumber: null,
              iso: null,
              isUploaded: false,
              fileModifiedAt: stat.mtime.toISOString(),
            };

            await this.database.catalogFile(fileRecord);
            newFiles++;

            if (newFiles % 50 === 0) {
              this.updateState({
                phaseMessage: `Nuevos archivos encontrados: ${newFiles} — ${fileName}`,
                currentFile: fileName,
              });
            }
          } catch (err: any) {
            console.error(`[SyncEngine] Rescan catalog error for ${filePath}:`, err.message);
          }
        }
      } catch (err: any) {
        console.error('[SyncEngine] Rescan disk scan failed:', err.message);
      }
    }

    const counts = await this.database.getCatalogCounts(this.userEmail!);
    const parts: string[] = [];
    if (reset > 0) parts.push(`${reset} modificados`);
    if (removed > 0) parts.push(`${removed} eliminados`);
    if (newFiles > 0) parts.push(`${newFiles} nuevos`);
    if (counts.aiPending > 0) parts.push(`${counts.aiPending} pendientes de IA`);

    this.updateState({
      status: 'idle',
      phase: 'idle',
      totalFiles: counts.total,
      syncedFiles: counts.total - counts.nonUploaded,
      pendingFiles: counts.nonUploaded,
      phaseMessage: parts.length > 0
        ? `Reescaneo completo: ${parts.join(', ')}.`
        : 'Reescaneo completo: no se detectaron cambios.',
      currentFile: null,
    });

    return { removed, reset, newFiles };
  }

  /**
   * Catalog: Scan the watch folder for new files and register them in the DB.
   * Does NOT upload anything — just discovers and catalogs.
   */
  async catalog(): Promise<{ cataloged: number }> {
    const settings = this.store.get('settings');
    const folderPath = settings.watchFolder;
    if (!folderPath) {
      throw new Error('No folder configured');
    }

    this.isStopping = false;

    this.updateState({
      status: 'cataloging',
      phase: 'cataloging',
      phaseMessage: 'Limpiando archivos no existentes...',
      watchFolder: folderPath,
    });

    // Cleanup missing/changed files first
    await this.cleanupMissingFiles();

    if (this.isStopping) return { cataloged: 0 };

    this.updateState({
      phaseMessage: 'Escaneando carpeta local...',
    });

    await this.catalogPhase(folderPath);

    const counts = await this.database.getCatalogCounts(this.userEmail!);

    this.updateState({
      status: 'idle',
      phase: 'idle',
      totalFiles: counts.total,
      syncedFiles: counts.total - counts.nonUploaded,
      pendingFiles: counts.nonUploaded,
      phaseMessage: `Catalogo completo: ${counts.total} archivos (${counts.nonUploaded} pendientes de subir).`,
      currentFile: null,
    });

    return { cataloged: counts.total };
  }

  /**
   * Upload only: Upload all non-uploaded files in DB to Bunny.net.
   * Does NOT run AI tagging or embeddings — only upload + metadata.
   */
  async uploadOnly(): Promise<{ uploaded: number; errors: number }> {
    const settings = this.store.get('settings');
    const folderPath = settings.watchFolder;
    if (!folderPath) {
      throw new Error('No folder configured');
    }

    this.isStopping = false;

    // Initialize Bunny client
    if (!this.bunny) {
      throw new Error('Bunny.net not configured');
    }

    const counts = await this.database.getCatalogCounts(this.userEmail!);
    const alreadySynced = counts.total - counts.nonUploaded;

    this.updateState({
      status: 'syncing',
      phase: 'uploading',
      phaseMessage: 'Preparando subida...',
      watchFolder: folderPath,
      totalFiles: counts.total,
      syncedFiles: alreadySynced,
      pendingFiles: counts.nonUploaded,
      errorFiles: 0,
      currentFile: null,
    });

    const nonUploaded = await this.database.getNonUploadedFiles(this.userEmail!);
    const totalToUpload = nonUploaded.length;

    if (totalToUpload === 0) {
      this.updateState({
        status: 'idle',
        phase: 'idle',
        phaseMessage: 'No hay archivos pendientes de subir.',
        pendingFiles: 0,
      });
      return { uploaded: 0, errors: 0 };
    }

    // Reset error files for retry
    const errorFiles = await this.database.getErrorFiles(this.userEmail!);
    for (const ef of errorFiles) {
      await this.database.resetFileForRetry(ef.id);
    }

    this.updateState({
      phaseMessage: `Subiendo: 0 / ${totalToUpload}`,
      pendingFiles: totalToUpload,
    });

    let uploaded = 0;
    let errors = 0;
    const baseSynced = this.state.syncedFiles;
    const filesToProcess = await this.database.getNonUploadedFiles(this.userEmail!);

    for (const fileRecord of filesToProcess) {
      if (this.isStopping) break;

      const fileName = fileRecord.file_name;
      const filePath = fileRecord.local_path;

      try {
        // Check file still exists
        try {
          await fs.access(filePath);
        } catch {
          uploaded++;
          this.updateState({
            syncedFiles: baseSynced + uploaded,
            pendingFiles: totalToUpload - uploaded - errors,
            phaseMessage: `Saltando archivo no encontrado: ${fileName}`,
          });
          continue;
        }

        this.updateState({
          currentFile: fileName,
          phaseMessage: `Subiendo ${uploaded + 1} / ${totalToUpload}: ${fileName}`,
        });

        const fileBuffer = await fs.readFile(filePath);
        const fileHash = this.computeHash(fileBuffer);
        const metadata = await this.optimizer.extractMetadata(fileBuffer);

        let relativePath = path.relative(folderPath, filePath).replace(/\\/g, '/');
        if (relativePath.startsWith('..')) {
          relativePath = fileName;
        }
        const localDirectory = path.dirname(relativePath);
        const remotePath = `${this.userEmail}/${relativePath}`;

        const ext = path.extname(filePath).toLowerCase();
        const mimeType = MIME_TYPES[ext] || 'application/octet-stream';

        const uploadResult = await this.bunny!.upload(fileBuffer, remotePath, mimeType);

        this.emitLog({
          timestamp: new Date().toISOString(),
          fileName,
          remotePath,
          status: uploadResult.success ? 'success' : 'error',
          httpStatus: uploadResult.statusCode,
          message: uploadResult.success
            ? `Subido: ${fileName}`
            : `HTTP ${uploadResult.statusCode} — ${uploadResult.message || 'Upload failed'}`,
        });

        if (!uploadResult.success) {
          throw new Error(uploadResult.message || `Upload failed: ${uploadResult.statusCode}`);
        }

        const bunnyViewUrl = uploadResult.viewUrl || this.bunny!.getViewUrl(remotePath);
        const now = new Date().toISOString();

        const updatedFile: SyncedFile = {
          id: fileRecord.id,
          localPath: filePath,
          remotePath,
          fileName,
          fileSize: fileBuffer.length,
          fileHash,
          status: 'uploaded',
          mimeType,
          width: metadata.width,
          height: metadata.height,
          createdAt: fileRecord.created_at,
          syncedAt: now,
          errorMessage: null,
          userEmail: this.userEmail!,
          localDirectory,
          bunnyViewUrl: bunnyViewUrl || null,
          aiCategories: fileRecord.ai_categories,
          aiCategoriesEs: fileRecord.ai_categories_es,
          caption: fileRecord.caption,
          captionEs: fileRecord.caption_es,
          dateTaken: metadata.dateTaken,
          cameraMake: metadata.cameraMake,
          cameraModel: metadata.cameraModel,
          gpsLatitude: metadata.gpsLatitude,
          gpsLongitude: metadata.gpsLongitude,
          focalLength: metadata.focalLength,
          exposureTime: metadata.exposureTime,
          fNumber: metadata.fNumber,
          iso: metadata.iso,
          isUploaded: true,
          fileModifiedAt: fileRecord.file_modified_at || now,
        };

        await this.database.upsertFile(updatedFile);
        await this.database.markAsUploaded(fileRecord.id);

        uploaded++;
        this.updateState({
          syncedFiles: baseSynced + uploaded,
          pendingFiles: totalToUpload - uploaded - errors,
          phaseMessage: `Subido ${uploaded} / ${totalToUpload}: ${fileName}`,
          lastSyncAt: now,
        });
      } catch (err: any) {
        errors++;
        console.error(`[SyncEngine] Upload failed: ${fileName}`, err.message);
        this.emitLog({
          timestamp: new Date().toISOString(),
          fileName,
          remotePath: '',
          status: 'error',
          message: `Error: ${err.message}`,
        });
        this.updateState({
          errorFiles: errors,
          pendingFiles: totalToUpload - uploaded - errors,
          phaseMessage: `Error ${uploaded + errors} / ${totalToUpload}: ${fileName} — ${err.message}`,
        });
      }
    }

    this.updateState({
      status: 'idle',
      phase: 'idle',
      phaseMessage: `Subida completada: ${uploaded} subidos, ${errors} errores.`,
      currentFile: null,
    });

    return { uploaded, errors };
  }

  /**
   * Process AI tasks (tagging + embeddings) independently from upload.
   * Runs multiple requests concurrently for speed.
   * Uses its own stopping flag so it can run in parallel with upload.
   */
  async processAI(concurrency: number = 3): Promise<{ tagged: number; embedded: number; errors: number }> {
    const settings = this.store.get('settings');
    const model = settings.aiModel || 'gpt-4.1-mini';
    this.tagger.setModel(model);
    this.isAIStopping = false;

    // Broadcast phase so UI knows we're processing AI
    this.updateState({ phase: 'tagging', status: 'syncing' });

    if (!this.tagger.isReady) {
      await this.tagger.initialize();
    }

    this.emitLog({
      timestamp: new Date().toISOString(),
      fileName: '',
      remotePath: '',
      status: 'info',
      message: 'IA: Buscando archivos sin procesar...',
    });

    // Get files needing AI processing
    const filesWithoutTags = await this.database.getFilesWithoutAI(this.userEmail!);
    const filesWithoutEmbeddings = await this.database.getFilesWithoutEmbedding(this.userEmail!);

    const totalTags = filesWithoutTags.length;
    const totalEmbed = filesWithoutEmbeddings.length;

    if (totalTags === 0 && totalEmbed === 0) {
      this.emitLog({
        timestamp: new Date().toISOString(),
        fileName: '',
        remotePath: '',
        status: 'info',
        message: 'IA: Todos los archivos ya estan procesados.',
      });
      this.updateState({ phase: 'idle', status: 'idle' });
      return { tagged: 0, embedded: 0, errors: 0 };
    }

    this.emitLog({
      timestamp: new Date().toISOString(),
      fileName: '',
      remotePath: '',
      status: 'info',
      message: `IA: ${totalTags} sin etiquetar, ${totalEmbed} sin embedding. Concurrencia: ${concurrency}`,
    });

    let tagged = 0;
    let embedded = 0;
    let errors = 0;

    // --- Phase A: Tagging (concurrent) ---
    if (totalTags > 0) {
      const tagQueue = [...filesWithoutTags];
      const runTagWorker = async () => {
        while (tagQueue.length > 0) {
          if (this.isAIStopping) return;
          const file = tagQueue.shift()!;
          try {
            const fileBuffer = await fs.readFile(file.local_path);

            const result = await this.tagger.tag(fileBuffer);
            await this.database.saveTags(file.id, result.tags);

            const cats = result.tags.map((t) => t.label);
            const catsEs = result.tags.map((t) => t.labelEs);
            await this.database.updateAIData(file.id, cats, catsEs, result.description, result.descriptionEs);

            if (result.description) {
              await this.database.saveCaption(file.id, result.description, result.descriptionEs || '');
            }

            tagged++;

            // Generate embedding immediately from the caption
            if (result.description) {
              try {
                const textForEmbed = result.description + (result.descriptionEs ? ' ' + result.descriptionEs : '');
                const embedding = await this.tagger.extractTextEmbedding(textForEmbed);
                if (embedding) {
                  await this.database.saveEmbedding(file.id, embedding);
                  embedded++;
                }
              } catch (embedErr: any) {
                console.error(`[SyncEngine] Embedding failed: ${file.file_name}`, embedErr.message);
              }
            }

            console.log(`[SyncEngine] AI Tagged: ${file.file_name} (${tagged}/${totalTags}) - ${result.tokensUsed} tokens`);

            this.emitLog({
              timestamp: new Date().toISOString(),
              fileName: file.file_name,
              remotePath: file.remote_path,
              status: 'success',
              message: `IA ${tagged}/${totalTags}: ${result.tags.length} tags, ${result.tokensUsed} tokens — ${file.file_name}`,
            });
          } catch (err: any) {
            errors++;
            console.error(`[SyncEngine] AI Tag failed: ${file.file_name}`, err.message);
            this.emitLog({
              timestamp: new Date().toISOString(),
              fileName: file.file_name,
              remotePath: file.remote_path,
              status: 'error',
              message: `IA Error: ${err.message} — ${file.file_name}`,
            });
          }
        }
      };

      const workers = Array.from({ length: Math.min(concurrency, totalTags) }, () => runTagWorker());
      await Promise.all(workers);
    }

    this.emitLog({
      timestamp: new Date().toISOString(),
      fileName: '',
      remotePath: '',
      status: 'info',
      message: `IA completado: ${tagged} etiquetados, ${embedded} embeddings, ${errors} errores.`,
    });

    // Reset phase when done
    this.updateState({ phase: 'idle', status: 'idle' });

    return { tagged, embedded, errors };
  }

  /**
   * Stop AI processing.
   */
  stopAI(): void {
    this.isAIStopping = true;
  }

  /**
   * Process only embeddings for uploaded files that don't have one yet.
   */
  async processEmbeddings(concurrency: number = 2): Promise<{ embedded: number; errors: number }> {
    const settings = this.store.get('settings');
    const model = settings.aiModel || 'gpt-4.1-mini';
    this.tagger.setModel(model);
    this.isAIStopping = false;

    // Broadcast phase so UI knows we're processing embeddings
    this.updateState({ phase: 'embeddings', status: 'syncing' });

    if (!this.tagger.isReady) {
      await this.tagger.initialize();
    }

    await this.tagger.initializeEmbeddings();

    const filesWithoutEmbeddings = await this.database.getFilesWithoutEmbedding(this.userEmail!);
    const total = filesWithoutEmbeddings.length;

    if (total === 0) {
      this.emitLog({
        timestamp: new Date().toISOString(),
        fileName: '',
        remotePath: '',
        status: 'info',
        message: 'Embeddings: todos los archivos ya tienen embedding.',
      });
      this.updateState({ phase: 'idle', status: 'idle' });
      return { embedded: 0, errors: 0 };
    }

    this.emitLog({
      timestamp: new Date().toISOString(),
      fileName: '',
      remotePath: '',
      status: 'info',
      message: `Embeddings: ${total} archivos sin embedding. Concurrencia: ${concurrency}`,
    });

    let embedded = 0;
    let errors = 0;
    const queue = [...filesWithoutEmbeddings];

    const runWorker = async () => {
      while (queue.length > 0) {
        if (this.isAIStopping) return;
        const file = queue.shift()!;
        try {
          // Only generate embedding from existing caption (no vision fallback)
          if (!file.caption) {
            console.log(`[SyncEngine] Skipping ${file.file_name}: no caption available`);
            continue;
          }

          const textForEmbed = file.caption + (file.caption_es ? ' ' + file.caption_es : '');
          const embedding = await this.tagger.extractTextEmbedding(textForEmbed);

          if (embedding) {
            await this.database.saveEmbedding(file.id, embedding);
            embedded++;
            console.log(`[SyncEngine] Embedding: ${file.file_name} (${embedded}/${total})`);
            this.emitLog({
              timestamp: new Date().toISOString(),
              fileName: file.file_name,
              remotePath: file.remote_path,
              status: 'success',
              message: `Embedding ${embedded}/${total}: ${file.file_name}`,
            });
          }
        } catch (err: any) {
          errors++;
          console.error(`[SyncEngine] Embedding failed: ${file.file_name}`, err.message);
          this.emitLog({
            timestamp: new Date().toISOString(),
            fileName: file.file_name,
            remotePath: file.remote_path,
            status: 'error',
            message: `Embedding Error: ${err.message} — ${file.file_name}`,
          });
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, total) }, () => runWorker());
    await Promise.all(workers);

    this.emitLog({
      timestamp: new Date().toISOString(),
      fileName: '',
      remotePath: '',
      status: 'info',
      message: `Embeddings completado: ${embedded} generados, ${errors} errores.`,
    });

    // Reset phase when done
    this.updateState({ phase: 'idle', status: 'idle' });

    return { embedded, errors };
  }

  /**
   * Phase 2: For each non-uploaded file:
   *   1. Upload to Bunny.net (show "Uploading X / N (filename)")
   *   2. AI tag via Google Vision (show "Tagging X / N (filename)")
   *   3. Translate tags (show "Translating X / N (filename)")
   *   4. Mark as uploaded
   *
   * All steps are sequential so the UI always reflects what's happening.
   */
  private async uploadPhase(folderPath: string): Promise<void> {
    console.log('[SyncEngine] Upload phase: processing non-uploaded files...');

    // Get error files first for retry, then pending files
    const errorFiles = await this.database.getErrorFiles(this.userEmail!);
    const nonUploaded = await this.database.getNonUploadedFiles(this.userEmail!);
    const retryCount = errorFiles.length;
    const totalToUpload = nonUploaded.length;

    if (totalToUpload === 0) {
      this.updateState({
        phase: 'done',
        phaseMessage: 'All files already uploaded and processed.',
        pendingFiles: 0,
      });
      console.log('[SyncEngine] Upload phase: nothing to do.');
      return;
    }

    // Reset error files for retry
    if (retryCount > 0) {
      console.log(`[SyncEngine] Retrying ${retryCount} previously failed files first...`);
      for (const ef of errorFiles) {
        await this.database.resetFileForRetry(ef.id);
      }
    }

    this.updateState({
      status: 'syncing',
      phase: 'uploading',
      phaseMessage: retryCount > 0
        ? `Retrying ${retryCount} failed files first, then ${totalToUpload - retryCount} pending...`
        : `Starting: 0 / ${totalToUpload} pending files...`,
      pendingFiles: totalToUpload,
    });

    let processed = 0;
    let errors = 0;
    const settings = this.store.get('settings');
    const baseSynced = this.state.syncedFiles; // preserve already-synced count

    // Re-fetch to get the correct order (error→pending)
    const filesToProcess = await this.database.getNonUploadedFiles(this.userEmail!);

    for (const fileRecord of filesToProcess) {
      if (this.isStopping) return;

      const fileName = fileRecord.file_name;
      const filePath = fileRecord.local_path;
      const isRetry = fileRecord.error_message !== null || errorFiles.some(e => e.id === fileRecord.id);

      try {
        // Check file still exists on disk
        try {
          await fs.access(filePath);
        } catch {
          const errMsg = `File no longer exists on disk: ${filePath}`;
          console.warn(`[SyncEngine] ${errMsg}, skipping.`);

          this.emitLog({
            timestamp: new Date().toISOString(),
            fileName,
            remotePath: '',
            status: 'error',
            message: errMsg,
          });

          processed++;
          this.updateState({
            syncedFiles: baseSynced + processed,
            pendingFiles: totalToUpload - processed - errors,
            phaseMessage: `Skipped missing file: ${fileName} (${processed}/${totalToUpload})`,
          });
          continue;
        }

        // ---- STEP 1: UPLOAD ----
        const retryLabel = isRetry ? ' (reintento)' : '';
        this.updateState({
          phase: 'uploading',
          currentFile: fileName,
          phaseMessage: `Uploading ${processed + 1} / ${totalToUpload}: ${fileName}${retryLabel}`,
        });

        const fileBuffer = await fs.readFile(filePath);
        const fileHash = this.computeHash(fileBuffer);

        const ext = path.extname(filePath).toLowerCase();
        const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
        const metadata = await this.optimizer.extractMetadata(fileBuffer);

        let relativePath = path.relative(folderPath, filePath);
        // Normalize Windows backslashes to forward slashes for URL-safe remote paths
        relativePath = relativePath.replace(/\\/g, '/');
        // If relative path goes outside watchFolder (../), use just the filename
        if (relativePath.startsWith('..')) {
          relativePath = fileName;
        }
        const localDirectory = path.dirname(relativePath);
        const remotePath = `${this.userEmail}/${relativePath}`;

        const uploadUrl = `${this.bunny!.getEndpoint()}/${this.bunny!.getStorageZone()}/${remotePath}`;
        this.emitLog({
          timestamp: new Date().toISOString(),
          fileName,
          remotePath,
          status: 'info',
          message: `${isRetry ? '[RETRY] ' : ''}PUT ${uploadUrl} (${fileBuffer.length} bytes, original, ${mimeType})`,
          endpoint: uploadUrl,
        });

        const uploadResult = await this.bunny!.upload(fileBuffer, remotePath, mimeType);

        this.emitLog({
          timestamp: new Date().toISOString(),
          fileName,
          remotePath,
          status: uploadResult.success ? 'success' : 'error',
          httpStatus: uploadResult.statusCode,
          message: uploadResult.success
            ? `Subido: ${fileName}`
            : `HTTP ${uploadResult.statusCode} — ${uploadResult.message || 'Upload failed'}`,
          endpoint: uploadUrl,
        });

        if (!uploadResult.success) {
          throw new Error(uploadResult.message || `Upload failed: ${uploadResult.statusCode}`);
        }

        const bunnyViewUrl = uploadResult.viewUrl || this.bunny!.getViewUrl(remotePath);

        // ---- STEP 2: AI TAGGING (blocking, so the UI shows it) ----
        let aiCategories: string | null = null;
        let aiCategoriesEs: string | null = null;
        let caption: string | null = null;
        let captionEs: string | null = null;

        if (settings.enableAITagging) {
          this.updateState({
            phase: 'tagging',
            phaseMessage: `Tagging ${processed + 1} / ${totalToUpload}: ${fileName}`,
          });

          try {
            const result = await this.tagger.tag(fileBuffer);
            await this.database.saveTags(fileRecord.id, result.tags);

            const cats = result.tags.map((t) => t.label);
            const catsEs = result.tags.map((t) => t.labelEs);
            aiCategories = JSON.stringify(cats);
            aiCategoriesEs = JSON.stringify(catsEs);
            caption = result.description || null;
            captionEs = result.descriptionEs || null;

            await this.database.updateAIData(fileRecord.id, cats, catsEs, result.description, result.descriptionEs);

            if (result.description) {
              await this.database.saveCaption(fileRecord.id, result.description, result.descriptionEs || '');
            }

            console.log(`[SyncEngine] Tagged: ${fileName} -> ${result.tags.length} tags (EN+ES)`);
          } catch (err) {
            console.error(`[SyncEngine] Tagging failed for ${fileName}:`, err);
          }
        }

        // ---- STEP 3: SAVE & MARK AS UPLOADED ----
        const now = new Date().toISOString();
        const updatedFile: SyncedFile = {
          id: fileRecord.id,
          localPath: filePath,
          remotePath,
          fileName,
          fileSize: fileBuffer.length,
          fileHash,
          status: 'uploaded',
          mimeType,
          width: metadata.width,
          height: metadata.height,
          createdAt: fileRecord.created_at,
          syncedAt: now,
          errorMessage: null,
          userEmail: this.userEmail!,
          localDirectory,
          bunnyViewUrl: bunnyViewUrl || null,
          aiCategories,
          aiCategoriesEs,
          caption,
          captionEs,
          dateTaken: metadata.dateTaken,
          cameraMake: metadata.cameraMake,
          cameraModel: metadata.cameraModel,
          gpsLatitude: metadata.gpsLatitude,
          gpsLongitude: metadata.gpsLongitude,
          focalLength: metadata.focalLength,
          exposureTime: metadata.exposureTime,
          fNumber: metadata.fNumber,
          iso: metadata.iso,
          isUploaded: true,
          fileModifiedAt: fileRecord.file_modified_at || new Date().toISOString(),
        };

        await this.database.upsertFile(updatedFile);
        await this.database.markAsUploaded(fileRecord.id);

        processed++;
        this.updateState({
          syncedFiles: baseSynced + processed,
          pendingFiles: totalToUpload - processed - errors,
          phaseMessage: `Done ${processed} / ${totalToUpload}: ${fileName}`,
          lastSyncAt: now,
        });

        console.log(`[SyncEngine] Complete: ${fileName} -> ${remotePath}`);
      } catch (err: any) {
        console.error(`[SyncEngine] Failed: ${fileName}`, err);
        errors++;

        // Save error status and message to DB
        await this.database.upsertFile({
          id: fileRecord.id,
          localPath: filePath,
          remotePath: fileRecord.remote_path || '',
          fileName,
          fileSize: fileRecord.file_size,
          fileHash: fileRecord.file_hash || '',
          status: 'error',
          mimeType: fileRecord.mime_type || '',
          width: fileRecord.width,
          height: fileRecord.height,
          createdAt: fileRecord.created_at,
          syncedAt: null,
          errorMessage: err.message,
          userEmail: this.userEmail || fileRecord.user_email || '',
          localDirectory: fileRecord.local_directory || '',
          bunnyViewUrl: null,
          aiCategories: fileRecord.ai_categories,
          aiCategoriesEs: fileRecord.ai_categories_es,
          caption: fileRecord.caption,
          captionEs: fileRecord.caption_es,
          dateTaken: fileRecord.date_taken,
          cameraMake: fileRecord.camera_make,
          cameraModel: fileRecord.camera_model,
          gpsLatitude: fileRecord.gps_latitude,
          gpsLongitude: fileRecord.gps_longitude,
          focalLength: fileRecord.focal_length,
          exposureTime: fileRecord.exposure_time,
          fNumber: fileRecord.f_number,
          iso: fileRecord.iso,
          isUploaded: false,
          fileModifiedAt: fileRecord.file_modified_at,
        });

        this.emitLog({
          timestamp: new Date().toISOString(),
          fileName,
          remotePath: '',
          status: 'error',
          message: `Error: ${err.message}`,
        });

        this.updateState({
          errorFiles: errors,
          pendingFiles: totalToUpload - processed - errors,
          phaseMessage: `Error ${processed + errors} / ${totalToUpload}: ${fileName} — ${err.message}`,
        });
      }
    }

    this.updateState({
      phase: 'done',
      phaseMessage: errors > 0
        ? `Sync complete: ${processed} procesados, ${errors} errores. Los errores se reintentarán en la próxima sincronización.`
        : `Sync complete: ${processed} processed.`,
      currentFile: null,
      pendingFiles: 0,
    });

    console.log(`[SyncEngine] Upload phase complete: ${processed} processed, ${errors} errors.`);
  }

  /**
   * Recursively scan a directory for supported image files.
   */
  private async scanDirectory(dirPath: string): Promise<string[]> {
    const results: string[] = [];

    const scanDir = async (dir: string) => {
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            await scanDir(fullPath);
          } else if (entry.isFile()) {
            // Skip macOS resource fork files (._filename)
            if (entry.name.startsWith('._')) continue;
            const ext = path.extname(entry.name).toLowerCase();
            if (SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
              results.push(fullPath);
            }
          }
        }
      } catch (err: any) {
        console.warn(`[SyncEngine] Cannot read directory ${dir}: ${err.message}`);
      }
    };

    await scanDir(dirPath);
    return results;
  }

  /**
   * Reassign local paths from a new folder.
   * Scans the folder, matches files by filename with database records,
   * and updates local_path to point to the new location.
   * Returns stats about the operation.
   */
  async reassignFromFolder(folderPath: string): Promise<{
    scanned: number;
    matched: number;
    notFound: number;
    notFoundFiles: string[];
  }> {
    const userEmail = this.getUserEmail();
    console.log(`[SyncEngine] Reassign: Scanning folder ${folderPath} for user ${userEmail}`);

    // Get all files from the folder
    const localFiles = await this.scanDirectory(folderPath);
    console.log(`[SyncEngine] Reassign: Found ${localFiles.length} files in folder`);

    // Get all filenames from database for this user
    const dbFilenames = await this.database.getAllFilenames(userEmail);
    console.log(`[SyncEngine] Reassign: Found ${dbFilenames.size} files in database`);

    const updates: Array<{ fileId: string; newLocalPath: string; newLocalDirectory: string }> = [];
    const notFoundFiles: string[] = [];

    for (const localPath of localFiles) {
      const fileName = path.basename(localPath).toLowerCase();
      const fileId = dbFilenames.get(fileName);

      if (fileId) {
        const relativePath = path.relative(folderPath, localPath);
        const localDirectory = path.dirname(relativePath);
        updates.push({
          fileId,
          newLocalPath: localPath,
          newLocalDirectory: localDirectory === '.' ? '' : localDirectory,
        });
      } else {
        notFoundFiles.push(path.basename(localPath));
      }
    }

    // Bulk update
    const matched = await this.database.bulkReassignLocalPaths(updates);
    console.log(`[SyncEngine] Reassign: Updated ${matched} records`);

    return {
      scanned: localFiles.length,
      matched,
      notFound: notFoundFiles.length,
      notFoundFiles: notFoundFiles.slice(0, 100), // Limit to first 100
    };
  }

  /**
   * Start watching a folder for changes (without full sync).
   * Auto-processes new/changed files through the full pipeline.
   */
  async startWatching(folderPath: string): Promise<void> {
    if (!this.bunny) {
      throw new Error('Bunny.net client not configured. Call configureBunny() first.');
    }
    if (!this.userEmail) {
      throw new Error('User email not set. Call setUserEmail() first.');
    }

    this.isStopping = false;

    // Stop previous watcher if running
    if (this.watcher.isWatching) {
      await this.watcher.stop();
    }

    // Initialize AI tagger
    await this.tagger.initialize();
    const settings = this.store.get('settings');
    if (settings.aiModel) {
      this.tagger.setModel(settings.aiModel);
    }
    if (settings.enableEmbeddings) {
      await this.tagger.initializeEmbeddings();
    }

    this.updateState({
      status: 'watching',
      phase: 'done',
      phaseMessage: 'Auto-watch active. Monitoring for new files...',
      watchFolder: folderPath,
      currentFile: null,
    });

    // Setup watcher callback
    this.watcher.onChange((event, filePath) => {
      if (event === 'add' || event === 'change') {
        console.log(`[SyncEngine] Auto-watch detected: ${event} -> ${filePath}`);
        this.queue.enqueue(filePath, event);
        this.updateState({
          pendingFiles: this.queue.pendingCount,
          totalFiles: this.state.totalFiles + (event === 'add' ? 1 : 0),
        });
      }
    });

    await this.watcher.start(folderPath);
    this.queue.resume();
    console.log(`[SyncEngine] Auto-watch started for: ${folderPath}`);
  }

  /**
   * Stop watching and syncing.
   */
  async stop(): Promise<void> {
    this.isStopping = true;
    await this.watcher.stop();
    this.queue.pause();
    this.queue.clear();
    this.updateState({
      status: 'idle',
      phase: 'idle',
      phaseMessage: null,
      currentFile: null,
    });
  }

  /**
   * Pause sync (stops processing queue, keeps watching).
   */
  pause(): void {
    this.queue.pause();
    this.isStopping = true;
    this.updateState({ status: 'paused', phaseMessage: 'Paused by user.' });
  }

  /**
   * Resume sync processing.
   */
  resume(): void {
    this.isStopping = false;
    this.queue.resume();
    this.updateState({ status: 'watching', phaseMessage: 'Resumed.' });
  }

  getState(): SyncState {
    return { ...this.state };
  }

  getPendingPaths(): string[] {
    return this.queue.getPendingPaths();
  }

  onStateChange(callback: (state: SyncState) => void): () => void {
    this.stateChangeCallbacks.push(callback);
    return () => {
      this.stateChangeCallbacks = this.stateChangeCallbacks.filter(
        (cb) => cb !== callback
      );
    };
  }

  onUploadLog(callback: (entry: UploadLogEntry) => void): () => void {
    this.uploadLogCallbacks.push(callback);
    return () => {
      this.uploadLogCallbacks = this.uploadLogCallbacks.filter(
        (cb) => cb !== callback
      );
    };
  }

  private emitLog(entry: UploadLogEntry): void {
    console.log(`[UploadLog] ${entry.status} ${entry.fileName}: ${entry.message}`);
    for (const cb of this.uploadLogCallbacks) {
      try { cb(entry); } catch { /* ignore */ }
    }
  }

  // ---- Queue-based file processing (for new files detected by watcher) ----

  /**
   * Process a single new file through the full pipeline:
   *   Upload -> Tag -> Translate -> Save
   */
  private async processFile(item: SyncQueueItem): Promise<void> {
    const { filePath } = item;
    const fileName = path.basename(filePath);
    const settings = this.store.get('settings');

    this.updateState({
      status: 'syncing',
      phase: 'uploading',
      phaseMessage: `Uploading new file: ${fileName}`,
      currentFile: fileName,
    });

    try {
      const fileBuffer = await fs.readFile(filePath);
      const fileHash = this.computeHash(fileBuffer);

      // Check if already uploaded with same hash
      const existing = await this.database.getFileByPath(filePath);
      if (existing && existing.file_hash === fileHash && existing.is_uploaded) {
        this.emitLog({
          timestamp: new Date().toISOString(),
          fileName,
          remotePath: existing.remote_path || '',
          status: 'skip',
          message: `Skipped (unchanged, hash: ${fileHash.substring(0, 8)}...)`,
        });
        this.advanceState();
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
      const metadata = await this.optimizer.extractMetadata(fileBuffer);
      const relativePath = path.relative(this.state.watchFolder!, filePath);
      const localDirectory = path.dirname(relativePath);
      const remotePath = `${this.userEmail}/${relativePath}`;

      const uploadResult = await this.bunny!.upload(fileBuffer, remotePath, mimeType);

      this.emitLog({
        timestamp: new Date().toISOString(),
        fileName,
        remotePath,
        status: uploadResult.success ? 'success' : 'error',
        httpStatus: uploadResult.statusCode,
        message: uploadResult.success
          ? `HTTP ${uploadResult.statusCode} OK — ${remotePath}`
          : `HTTP ${uploadResult.statusCode} — ${uploadResult.message || 'Upload failed'}`,
      });

      if (!uploadResult.success) {
        throw new Error(uploadResult.message || `Upload failed: ${uploadResult.statusCode}`);
      }

      const bunnyViewUrl = uploadResult.viewUrl || this.bunny!.getViewUrl(remotePath);
      const fileId = existing?.id || uuid();

      // AI Tagging (blocking so UI shows it)
      let aiCategories: string | null = null;
      let aiCategoriesEs: string | null = null;
      let caption: string | null = null;
      let captionEs: string | null = null;

      if (settings.enableAITagging) {
        this.updateState({
          phase: 'tagging',
          phaseMessage: `Tagging new file: ${fileName}`,
        });

        try {
          const result = await this.tagger.tag(fileBuffer);
          await this.database.saveTags(fileId, result.tags);

          const cats = result.tags.map((t) => t.label);
          const catsEs = result.tags.map((t) => t.labelEs);
          aiCategories = JSON.stringify(cats);
          aiCategoriesEs = JSON.stringify(catsEs);
          caption = result.description || null;
          captionEs = result.descriptionEs || null;

          await this.database.updateAIData(fileId, cats, catsEs, result.description, result.descriptionEs);

          if (result.description) {
            await this.database.saveCaption(fileId, result.description, result.descriptionEs || '');
          }

          console.log(`[SyncEngine] Tagged: ${fileName} -> ${result.tags.length} tags (EN+ES)`);
        } catch (err) {
          console.error(`[SyncEngine] Tagging failed for ${fileName}:`, err);
        }
      }

      const now = new Date().toISOString();
      const fileRecord: SyncedFile = {
        id: fileId,
        localPath: filePath,
        remotePath,
        fileName,
        fileSize: fileBuffer.length,
        fileHash,
        status: 'uploaded',
        mimeType,
        width: metadata.width,
        height: metadata.height,
        createdAt: existing?.created_at || now,
        syncedAt: now,
        errorMessage: null,
        userEmail: this.userEmail!,
        localDirectory,
        bunnyViewUrl: bunnyViewUrl || null,
        aiCategories,
        aiCategoriesEs,
        caption,
        captionEs,
        dateTaken: metadata.dateTaken,
        cameraMake: metadata.cameraMake,
        cameraModel: metadata.cameraModel,
        gpsLatitude: metadata.gpsLatitude,
        gpsLongitude: metadata.gpsLongitude,
        focalLength: metadata.focalLength,
        exposureTime: metadata.exposureTime,
        fNumber: metadata.fNumber,
        iso: metadata.iso,
        isUploaded: true,
        fileModifiedAt: new Date((await fs.stat(filePath)).mtime).toISOString(),
      };

      await this.database.upsertFile(fileRecord);
      await this.database.markAsUploaded(fileId);
      console.log(`[SyncEngine] Complete: ${fileName} -> ${remotePath}`);
      this.advanceState();
    } catch (err: any) {
      console.error(`[SyncEngine] Failed: ${fileName}`, err);

      this.emitLog({
        timestamp: new Date().toISOString(),
        fileName,
        remotePath: '',
        status: 'error',
        message: `Error: ${err.message}`,
      });

      if (item.retries < MAX_RETRY_ATTEMPTS) {
        const delay = RETRY_DELAY_BASE_MS * Math.pow(2, item.retries);
        item.retries++;
        setTimeout(() => {
          this.queue.enqueue(item.filePath, item.eventType);
        }, delay);
      } else {
        await this.database.upsertFile({
          id: uuid(),
          localPath: filePath,
          remotePath: '',
          fileName,
          fileSize: 0,
          fileHash: '',
          status: 'error',
          mimeType: '',
          width: null,
          height: null,
          createdAt: new Date().toISOString(),
          syncedAt: null,
          errorMessage: err.message,
          userEmail: this.userEmail || '',
          localDirectory: '',
          bunnyViewUrl: null,
          aiCategories: null,
          aiCategoriesEs: null,
          caption: null,
          captionEs: null,
          dateTaken: null,
          cameraMake: null,
          cameraModel: null,
          gpsLatitude: null,
          gpsLongitude: null,
          focalLength: null,
          exposureTime: null,
          fNumber: null,
          iso: null,
          isUploaded: false,
          fileModifiedAt: null,
        });
        this.updateState({ errorFiles: this.state.errorFiles + 1 });
      }

      this.advanceState();
    }
  }

  private computeHash(buffer: Buffer): string {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  private advanceState(): void {
    const syncedFiles = this.state.syncedFiles + 1;
    const pendingFiles = this.queue.pendingCount;
    const status = pendingFiles === 0 && !this.queue.isProcessing ? 'watching' : 'syncing';

    this.updateState({
      syncedFiles,
      pendingFiles,
      status,
      phase: status === 'watching' ? 'done' : 'uploading',
      phaseMessage: status === 'watching' ? 'Watching for new files...' : this.state.phaseMessage,
      currentFile: status === 'watching' ? null : this.state.currentFile,
      lastSyncAt: new Date().toISOString(),
    });
  }

  private updateState(partial: Partial<SyncState>): void {
    this.state = { ...this.state, ...partial };
    for (const cb of this.stateChangeCallbacks) {
      try {
        cb(this.state);
      } catch (err) {
        console.error('[SyncEngine] State callback error:', err);
      }
    }
  }
}
