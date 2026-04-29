// ============================================================
// PhotoSync - IPC Bridge (Main <-> Renderer communication)
// ============================================================

import { ipcMain, dialog, BrowserWindow, app, screen } from 'electron';
import fs from 'fs/promises';
import path from 'path';
import { SettingsStore } from './store/SettingsStore';
import { IPC } from '../shared/constants';
import { AuthService } from './auth/AuthService';
import { SyncEngine } from './sync/SyncEngine';
import { Database } from './db/Database';
import type { AppSettings, LoginCredentials } from '../shared/types';

/**
 * IpcBridge registers all IPC handlers that the renderer process
 * can invoke via the preload-exposed API.
 */
export class IpcBridge {
  private mainWindow: BrowserWindow;
  private auth: AuthService;
  private sync: SyncEngine;
  private database: Database;
  private store: SettingsStore<{ settings: AppSettings }>;

  constructor(
    mainWindow: BrowserWindow,
    auth: AuthService,
    sync: SyncEngine,
    database: Database,
    store: SettingsStore<{ settings: AppSettings }>
  ) {
    this.mainWindow = mainWindow;
    this.auth = auth;
    this.sync = sync;
    this.database = database;
    this.store = store;
  }

  /**
   * Get the current authenticated user's email.
   * Throws if not authenticated.
   */
  private getCurrentUserEmail(): string {
    const state = this.auth.getState();
    if (!state.user?.email) {
      throw new Error('Not authenticated');
    }
    return state.user.email;
  }

  /**
   * Register all IPC handlers.
   */
  registerHandlers(): void {
    this.registerAuthHandlers();
    this.registerSyncHandlers();
    this.registerSearchHandlers();
    this.registerBrowseHandlers();
    this.registerSettingsHandlers();
    this.registerAppHandlers();
    this.registerImageDetailHandler();
    this.registerStateForwarding();
    this.registerApiHandlers();
  }

  // --- Auth Handlers ---

  private registerAuthHandlers(): void {
    ipcMain.handle(IPC.AUTH_LOGIN, async (_event, credentials: LoginCredentials) => {
      try {
        const user = await this.auth.login(credentials.email, credentials.password);
        this.sync.setUserEmail(user.email);
        return { success: true, user };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.AUTH_REGISTER, async (_event, credentials: LoginCredentials) => {
      try {
        const user = await this.auth.register(credentials.email, credentials.password);
        this.sync.setUserEmail(user.email);
        return { success: true, user };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.AUTH_LOGIN_GOOGLE, async () => {
      try {
        const user = await this.openGoogleOAuthPopup();
        this.sync.setUserEmail(user.email);
        return { success: true, user };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.AUTH_LOGOUT, async () => {
      try {
        this.sync.stop();
        await this.auth.logout();
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.AUTH_GET_STATE, () => {
      try {
        return this.auth.getState();
      } catch {
        return { user: null, isAuthenticated: false, isLoading: false, error: null };
      }
    });
  }

  // --- Sync Handlers ---

  private registerSyncHandlers(): void {
    ipcMain.handle(IPC.SYNC_SELECT_FOLDER, async () => {
      const result = await dialog.showOpenDialog(this.mainWindow, {
        properties: ['openDirectory'],
        title: 'Select folder to sync',
        buttonLabel: 'Select Folder',
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, folder: null };
      }

      const newFolder = result.filePaths[0];
      const settings = this.store.get('settings');
      const oldFolder = settings.watchFolder;

      // If folder changed and there was a previous folder, migrate all local_path entries in DB
      let migrated = 0;
      if (oldFolder && oldFolder !== newFolder) {
        try {
          migrated = await this.database.migrateBasePath(oldFolder, newFolder);
          console.log(`[IpcBridge] Migrated ${migrated} file paths from "${oldFolder}" to "${newFolder}"`);
        } catch (err: any) {
          console.error('[IpcBridge] Path migration failed:', err.message);
        }
      }

      this.store.set('settings', { ...settings, watchFolder: newFolder });

      return { success: true, folder: newFolder, migrated };
    });

    ipcMain.handle(IPC.SYNC_START, async () => {
      try {
        const settings = this.store.get('settings');
        if (!settings.watchFolder) {
          return { success: false, error: 'No folder selected' };
        }
        // Fire and forget — don't await! State updates flow via SYNC_STATE_CHANGED events.
        // Awaiting here would block the IPC response until the entire sync finishes,
        // preventing the renderer from navigating to the sync status page.
        this.sync.start(settings.watchFolder).catch((err) => {
          console.error('[IpcBridge] Sync failed:', err);
          this.sendToRenderer(IPC.SYNC_ERROR, err.message);
        });
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.SYNC_PAUSE, () => {
      this.sync.pause();
      return { success: true };
    });

    ipcMain.handle(IPC.SYNC_RESUME, () => {
      this.sync.resume();
      return { success: true };
    });

    ipcMain.handle(IPC.SYNC_GET_STATE, () => {
      return this.sync.getState();
    });

    ipcMain.handle(IPC.SYNC_GET_FILES, async (_event, { page, limit }) => {
      const userEmail = this.getCurrentUserEmail();
      return this.database.getFiles(userEmail, page, limit);
    });

    ipcMain.handle(IPC.SYNC_GET_CATALOG_COUNTS, async () => {
      try {
        const userEmail = this.getCurrentUserEmail();
        const counts = await this.database.getCatalogCounts(userEmail);
        return { success: true, ...counts };
      } catch (err: any) {
        return { success: false, total: 0, nonUploaded: 0, error: err.message };
      }
    });

    ipcMain.handle(IPC.SYNC_RESCAN, async () => {
      try {
        const result = await this.sync.rescan();
        return { success: true, ...result };
      } catch (err: any) {
        return { success: false, error: err.message, removed: 0, reset: 0 };
      }
    });

    ipcMain.handle(IPC.SYNC_PROCESS_AI, async (_event, concurrency: number = 2) => {
      try {
        const result = await this.sync.processAI(concurrency);
        return { success: true, ...result };
      } catch (err: any) {
        console.error('[IpcBridge] AI processing failed:', err);
        return { success: false, error: err.message, tagged: 0, embedded: 0, errors: 0 };
      }
    });

    ipcMain.handle(IPC.SYNC_PROCESS_EMBEDDINGS, async (_event, concurrency: number = 2) => {
      try {
        const result = await this.sync.processEmbeddings(concurrency);
        return { success: true, ...result };
      } catch (err: any) {
        console.error('[IpcBridge] Embeddings processing failed:', err);
        return { success: false, error: err.message, embedded: 0, errors: 0 };
      }
    });

    ipcMain.handle(IPC.SYNC_CATALOG, async () => {
      try {
        this.sync.catalog().catch((err) => {
          console.error('[IpcBridge] Catalog failed:', err);
          this.sendToRenderer(IPC.SYNC_ERROR, err.message);
        });
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.SYNC_UPLOAD_ONLY, async () => {
      try {
        this.sync.uploadOnly().catch((err) => {
          console.error('[IpcBridge] Upload failed:', err);
          this.sendToRenderer(IPC.SYNC_ERROR, err.message);
        });
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    // Select folder for reassign operation
    ipcMain.handle(IPC.SYNC_SELECT_REASSIGN_FOLDER, async () => {
      const result = await dialog.showOpenDialog(this.mainWindow, {
        properties: ['openDirectory'],
        title: 'Select folder to reassign local paths',
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, folderPath: null };
      }
      return { success: true, folderPath: result.filePaths[0] };
    });

    // Reassign local paths from a new folder
    ipcMain.handle(IPC.SYNC_REASSIGN, async (_event, folderPath: string) => {
      try {
        const result = await this.sync.reassignFromFolder(folderPath);
        return { success: true, ...result };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle(IPC.SYNC_GET_PENDING, () => {
      return this.sync.getPendingPaths().map((p) => {
        const path = require('path');
        return {
          filePath: p,
          fileName: path.basename(p),
        };
      });
    });
  }

  // --- Search Handlers ---

  private registerSearchHandlers(): void {
    // Search by tag/category label
    ipcMain.handle(IPC.SYNC_SEARCH_BY_TAG, async (_event, query: string) => {
      try {
        const userEmail = this.getCurrentUserEmail();
        const results = await this.database.searchByText(userEmail, query);
        return { success: true, results };
      } catch (err: any) {
        return { success: false, error: err.message, results: [] };
      }
    });

    // Search by text (across categories, captions, filenames, tags — EN & ES)
    ipcMain.handle(IPC.SYNC_SEARCH_BY_TEXT, async (_event, text: string, offset: number = 0) => {
      try {
        const userEmail = this.getCurrentUserEmail();
        const results = await this.database.searchByTextWithContext(userEmail, text, 50, offset);
        return { success: true, results };
      } catch (err: any) {
        return { success: false, error: err.message, results: [] };
      }
    });

    // Find similar images — use category-based similarity (no image embeddings)
    ipcMain.handle(IPC.SYNC_FIND_SIMILAR, async (_event, fileId: string) => {
      try {
        const userEmail = this.getCurrentUserEmail();

        // Use category-based similarity only
        const results = await this.database.findSimilarByCategories(userEmail, fileId);
        return {
          success: true,
          results: results.map((r) => ({
            ...r.file,
            shared: r.shared,
            total: r.total,
          })),
        };
      } catch (err: any) {
        return { success: false, error: err.message, results: [] };
      }
    });

    // Get all uploaded files (for browsing / picking source image)
    ipcMain.handle(IPC.SYNC_GET_UPLOADED, async () => {
      try {
        const userEmail = this.getCurrentUserEmail();
        const results = await this.database.getUploadedFiles(userEmail, 500);
        return { success: true, results };
      } catch (err: any) {
        return { success: false, error: err.message, results: [] };
      }
    });

    // Get files with errors
    ipcMain.handle(IPC.SYNC_GET_ERRORS, async () => {
      try {
        const userEmail = this.getCurrentUserEmail();
        const results = await this.database.getErrorFiles(userEmail);
        return { success: true, results };
      } catch (err: any) {
        return { success: false, error: err.message, results: [] };
      }
    });

    // Open file dialog to select a local image
    ipcMain.handle(IPC.SYNC_SELECT_IMAGE, async () => {
      const result = await dialog.showOpenDialog(this.mainWindow, {
        properties: ['openFile'],
        title: 'Seleccionar imagen',
        buttonLabel: 'Seleccionar',
        filters: [
          { name: 'Imágenes', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'heic', 'heif', 'avif'] },
        ],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, path: null };
      }
      return { success: true, path: result.filePaths[0] };
    });

    // Search by image path — use category-based similarity (no image embeddings)
    ipcMain.handle(IPC.SYNC_SEARCH_BY_IMAGE, async (_event, imagePath: string) => {
      try {
        const userEmail = this.getCurrentUserEmail();

        // Check if this image exists in DB
        const existingFile = await this.database.getFileByPath(imagePath);

        if (!existingFile) {
          return { success: false, error: 'Imagen no encontrada en la base de datos', results: [] };
        }

        // Use category-based similarity
        const results = await this.database.findSimilarByCategories(userEmail, existingFile.id);
        return {
          success: true,
          results: results.map((r) => ({
            ...r.file,
            shared: r.shared,
            total: r.total,
          })),
        };
      } catch (err: any) {
        return { success: false, error: err.message, results: [] };
      }
    });
  }

  // --- Browse Handlers (Bunny CDN direct, no DB) ---

  private registerBrowseHandlers(): void {
    ipcMain.handle(IPC.BROWSE_LIST, async (_event, remotePath: string) => {
      try {
        const bunny = this.sync.getBunny();
        if (!bunny) {
          return { success: false, error: 'Bunny client not configured', entries: [] };
        }
        const entries = await bunny.listFiles(remotePath || '');
        return { success: true, entries };
      } catch (err: any) {
        return { success: false, error: err.message, entries: [] };
      }
    });

    ipcMain.handle(IPC.BROWSE_GET_CDN_BASE, () => {
      const bunny = this.sync.getBunny();
      if (!bunny) return { success: false, cdnBase: '' };
      const viewUrl = bunny.getViewUrl('');
      // viewUrl is "https://host/" — return as base
      return { success: true, cdnBase: viewUrl?.replace(/\/$/, '') || '' };
    });

    ipcMain.handle(IPC.BROWSE_GET_FILE_META, async (_event, remotePaths: string[]) => {
      try {
        const meta = await this.database.getFileMetaByRemotePaths(remotePaths);
        // Convert Map to plain object for IPC serialization
        const result: Record<string, { width: number | null; height: number | null; file_size: number; caption_es: string | null; ai_categories_es: string | null }> = {};
        meta.forEach((v, k) => { result[k] = v; });
        return { success: true, meta: result };
      } catch (err: any) {
        return { success: false, meta: {}, error: err.message };
      }
    });
  }

  // --- Settings Handlers ---

  private registerSettingsHandlers(): void {
    ipcMain.handle(IPC.SETTINGS_GET, () => {
      return this.store.get('settings');
    });

    ipcMain.handle(IPC.SETTINGS_SAVE, (_event, settings: Partial<AppSettings>) => {
      const current = this.store.get('settings');
      this.store.set('settings', { ...current, ...settings });
      return { success: true };
    });
  }

  // --- App Handlers ---

  private registerAppHandlers(): void {
    ipcMain.handle(IPC.APP_GET_VERSION, () => {
      return app.getVersion();
    });
  }

  // --- Image Detail Popup ---

  private registerImageDetailHandler(): void {
    ipcMain.handle(IPC.IMAGE_DETAIL_POPUP, async (_event, data: {
      imageUrl: string;
      fileName: string;
      meta?: string;
      caption?: string;
      categories?: string[];
    }) => {
      try {
        // Read watermark as base64 — try multiple paths
        let watermarkBase64 = '';
        const appRoot = app.getAppPath();
        const cwd = process.cwd();
        const watermarkPaths = [
          path.join(appRoot, 'src/renderer/assets/watermark.png'),
          path.join(cwd, 'src/renderer/assets/watermark.png'),
          path.join(appRoot, 'dist/renderer/assets/watermark.png'),
          path.join(appRoot, 'renderer/assets/watermark.png'),
          path.join(__dirname, '../renderer/assets/watermark.png'),
          path.join(__dirname, '../../src/renderer/assets/watermark.png'),
          path.join(__dirname, '../../../src/renderer/assets/watermark.png'),
        ];
        for (const wp of watermarkPaths) {
          try {
            const buf = await fs.readFile(wp);
            watermarkBase64 = `data:image/png;base64,${buf.toString('base64')}`;
            console.log('[IpcBridge] Watermark loaded from:', wp);
            break;
          } catch { /* try next */ }
        }
        if (!watermarkBase64) {
          console.warn('[IpcBridge] Watermark not found. Tried:', watermarkPaths);
        }

        const escapedCaption = (data.caption || '').replace(/'/g, '&#39;').replace(/</g, '&lt;');
        const categoriesHtml = (data.categories || [])
          .map(c => `<span class="tag">${c.replace(/</g, '&lt;')}</span>`)
          .join('');

        const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>${data.fileName.replace(/</g, '&lt;')}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      background: #111;
      color: #eee;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }
    .image-container {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      overflow: hidden;
      min-height: 0;
    }
    .image-wrap {
      position: relative;
      display: inline-block;
      max-width: 100%;
      max-height: 100%;
    }
    .image-wrap img.main {
      display: block;
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
    }
    .watermark {
      position: absolute;
      bottom: 12px;
      left: 12px;
      width: 19%;
      opacity: 0.5;
      pointer-events: none;
    }
    .info-panel {
      background: #1a1a1a;
      border-top: 1px solid #333;
      padding: 14px 20px;
      overflow-y: auto;
      max-height: 35vh;
      flex-shrink: 0;
    }
    .filename {
      font-size: 14px;
      font-weight: 600;
      color: #fff;
      margin-bottom: 2px;
    }
    .meta {
      font-size: 12px;
      color: #888;
      font-family: monospace;
      margin-bottom: 8px;
    }
    .caption {
      font-size: 13px;
      color: #ccc;
      line-height: 1.5;
      margin-bottom: 10px;
    }
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .tag {
      background: #2a2a3a;
      color: #a5b4fc;
      font-size: 11px;
      padding: 3px 10px;
      border-radius: 12px;
      white-space: nowrap;
    }
  </style>
</head>
<body>
  <div class="image-container">
    <div class="image-wrap">
      <img class="main" src="${data.imageUrl}" alt="${data.fileName.replace(/"/g, '&quot;')}" />
      ${watermarkBase64 ? `<img class="watermark" src="${watermarkBase64}" alt="" />` : ''}
    </div>
  </div>
  <div class="info-panel">
    <div class="filename">${data.fileName.replace(/</g, '&lt;')}</div>
    ${data.meta ? `<div class="meta">${data.meta.replace(/</g, '&lt;')}</div>` : ''}
    ${escapedCaption ? `<div class="caption">${escapedCaption}</div>` : ''}
    ${categoriesHtml ? `<div class="tags">${categoriesHtml}</div>` : ''}
  </div>
</body>
</html>`;

        const { width: screenW, height: screenH } = screen.getPrimaryDisplay().workAreaSize;
        const popupW = Math.min(1200, Math.round(screenW * 0.75));
        const popupH = Math.min(900, Math.round(screenH * 0.85));

        const popup = new BrowserWindow({
          width: popupW,
          height: popupH,
          minWidth: 600,
          minHeight: 400,
          resizable: true,
          parent: this.mainWindow,
          title: data.fileName,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        });

        popup.setMenuBarVisibility(false);
        popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });
  }

  // --- State Forwarding (main -> renderer) ---

  private registerStateForwarding(): void {
    // Forward auth state changes to renderer (only if Firebase is initialized)
    try {
      this.auth.onAuthChanged((user) => {
        this.sendToRenderer(IPC.AUTH_STATE_CHANGED, {
          user,
          isAuthenticated: !!user,
          isLoading: false,
          error: null,
        });
      });
    } catch (err) {
      console.warn('[IpcBridge] Auth state forwarding not available:', (err as Error).message);
    }

    // Forward sync state changes to renderer
    this.sync.onStateChange((state) => {
      this.sendToRenderer(IPC.SYNC_STATE_CHANGED, state);
    });

    // Forward upload log entries to renderer
    this.sync.onUploadLog((entry) => {
      this.sendToRenderer(IPC.SYNC_UPLOAD_LOG, entry);
    });
  }

  private sendToRenderer(channel: string, data: unknown): void {
    if (!this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, data);
    }
  }

  // --- Google OAuth Popup Flow ---

  private openGoogleOAuthPopup(): Promise<any> {
    return new Promise((resolve, reject) => {
      let resolved = false;

      const authWindow = new BrowserWindow({
        width: 500,
        height: 700,
        show: true,
        parent: this.mainWindow,
        modal: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
        },
      });

      const clientId = process.env.GOOGLE_CLIENT_ID || '';
      const projectId = process.env.FIREBASE_PROJECT_ID || '';
      const authDomain = process.env.FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`;

      const redirectUri = `https://${authDomain}/__/auth/handler`;
      const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` +
        `client_id=${clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&response_type=id_token` +
        `&scope=${encodeURIComponent('openid email profile')}` +
        `&nonce=${Date.now()}` +
        `&prompt=select_account`;

      console.log('[GoogleAuth] Opening OAuth URL...');
      authWindow.loadURL(authUrl);

      const checkForToken = async (url: string) => {
        if (resolved) return;
        try {
          const parsed = new URL(url);
          const hash = parsed.hash?.substring(1) || '';
          const params = new URLSearchParams(hash);
          let idToken = params.get('id_token');

          if (!idToken) {
            idToken = parsed.searchParams.get('id_token');
          }

          if (idToken) {
            resolved = true;
            console.log('[GoogleAuth] Got id_token, completing login...');
            try {
              const user = await this.auth.completeGoogleLogin(idToken);
              if (!authWindow.isDestroyed()) authWindow.close();
              resolve(user);
            } catch (err) {
              if (!authWindow.isDestroyed()) authWindow.close();
              reject(err);
            }
          }
        } catch { /* not a valid URL, ignore */ }
      };

      authWindow.webContents.on('will-navigate', (_event, url) => {
        checkForToken(url);
      });

      authWindow.webContents.on('will-redirect', (_event, url) => {
        checkForToken(url);
      });

      authWindow.webContents.on('did-navigate', (_event, url) => {
        checkForToken(url);
      });

      authWindow.webContents.on('did-finish-load', () => {
        const url = authWindow.webContents.getURL();
        checkForToken(url);

        if (url.includes('/__/auth/handler')) {
          authWindow.webContents.executeJavaScript(`
            (function() {
              try {
                var hash = window.location.hash.substring(1);
                var params = new URLSearchParams(hash);
                return params.get('id_token') || '';
              } catch(e) { return ''; }
            })()
          `).then(async (token: string) => {
            if (token && !resolved) {
              resolved = true;
              try {
                const user = await this.auth.completeGoogleLogin(token);
                if (!authWindow.isDestroyed()) authWindow.close();
                resolve(user);
              } catch (err) {
                if (!authWindow.isDestroyed()) authWindow.close();
                reject(err);
              }
            }
          }).catch(() => {});
        }
      });

      authWindow.on('closed', () => {
        if (!resolved) {
          reject(new Error('Authentication window was closed'));
        }
      });
    });
  }

  // --- API Handlers (calls to external APIs from main process to avoid CORS) ---

  private registerApiHandlers(): void {
    ipcMain.handle(IPC.API_SYNC_TAG_EMBEDDINGS, async () => {
      try {
        const { API_BASE_URL } = await import('../shared/constants');
        const response = await fetch(`${API_BASE_URL}/api/v1/search/tags/sync-embeddings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
        });

        if (!response.ok) {
          return { success: false, error: `HTTP ${response.status}: ${response.statusText}` };
        }

        const result = await response.json();
        return { success: true, data: result };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });
  }
}
