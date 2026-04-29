// ============================================================
// PhotoSync - Main Process Entry Point
// ============================================================

import { app, BrowserWindow, Menu, dialog, protocol, net } from 'electron';
import path from 'path';
import fs from 'fs';

// Load .env from project root (dev) or alongside the app (prod)
try {
  const dotenvPath = app.isPackaged
    ? path.join(process.resourcesPath, '.env')
    : path.join(__dirname, '../../../.env');
  if (fs.existsSync(dotenvPath)) {
    require('dotenv').config({ path: dotenvPath });
    console.log('[PhotoSync] Loaded .env from:', dotenvPath);
  } else {
    console.warn('[PhotoSync] No .env file found at:', dotenvPath);
  }
} catch (err) {
  console.error('[PhotoSync] Failed to load .env:', err);
}

import { AuthService } from './auth/AuthService';
import { TrayManager } from './tray/TrayManager';
import { SyncEngine } from './sync/SyncEngine';
import { Database } from './db/Database';
import { IpcBridge } from './IpcBridge';
import { SettingsStore } from './store/SettingsStore';
import { DEFAULT_SETTINGS } from '../shared/constants';
import type { AppSettings } from '../shared/types';

// --- Global error handlers to prevent silent crashes ---
process.on('uncaughtException', (err) => {
  console.error('[PhotoSync] Uncaught exception:', err);
  dialog.showErrorBox('PhotoSync Error', `Unexpected error:\n${err.message}\n\n${err.stack}`);
});

process.on('unhandledRejection', (reason) => {
  console.error('[PhotoSync] Unhandled rejection:', reason);
});

// Register custom protocol scheme before app is ready
protocol.registerSchemesAsPrivileged([
  { scheme: 'local-photo', privileges: { bypassCSP: true, stream: true, supportFetchAPI: true } },
]);

class PhotoSyncApp {
  private mainWindow: BrowserWindow | null = null;
  private trayManager: TrayManager | null = null;
  private authService: AuthService;
  private syncEngine: SyncEngine;
  private database: Database;
  private store: SettingsStore<{ settings: AppSettings }>;
  private ipcBridge: IpcBridge | null = null;

  constructor() {
    this.store = new SettingsStore({
      defaults: { settings: DEFAULT_SETTINGS },
      name: 'photosync-settings',
    });
    this.database = new Database();
    this.authService = new AuthService();
    this.syncEngine = new SyncEngine(this.database, this.store);
  }

  async initialize(): Promise<void> {
    await app.whenReady();

    // Handle local-photo:// URLs → serve local files directly
    // URL format: local-photo://file/<encodeURIComponent(absolutePath)>
    protocol.handle('local-photo', async (request) => {
      try {
        const url = new URL(request.url);
        // pathname is "/<encoded-path>", strip the leading "/"
        const filePath = decodeURIComponent(url.pathname.slice(1));
        console.log('[local-photo] Serving:', filePath);
        const data = require('fs').readFileSync(filePath);
        const ext = require('path').extname(filePath).toLowerCase();
        const mimeMap: Record<string, string> = {
          '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
          '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
          '.tiff': 'image/tiff', '.tif': 'image/tiff', '.heic': 'image/heic',
          '.avif': 'image/avif', '.svg': 'image/svg+xml',
        };
        return new Response(data, {
          status: 200,
          headers: { 'Content-Type': mimeMap[ext] || 'application/octet-stream' },
        });
      } catch (err: any) {
        console.error('[local-photo] Failed to serve:', request.url, err.message);
        return new Response('Not found', { status: 404 });
      }
    });

    console.log('[PhotoSync] App ready. Initializing...');
    console.log('[PhotoSync] User data path:', app.getPath('userData'));

    // Initialize Firebase Auth
    try {
      this.authService.initialize({
        apiKey: process.env.FIREBASE_API_KEY || '',
        authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
        projectId: process.env.FIREBASE_PROJECT_ID || '',
      });
      console.log('[PhotoSync] Firebase Auth initialized.');
    } catch (err) {
      console.error('[PhotoSync] Firebase Auth init failed:', err);
    }

    // Initialize PostgreSQL database
    try {
      await this.database.initialize();
      console.log('[PhotoSync] PostgreSQL database initialized.');
    } catch (err) {
      console.error('[PhotoSync] Database init failed:', err);
    }

    // Try to restore previous session
    try {
      const restoredUser = await this.authService.restoreSession();
      if (restoredUser) {
        console.log('[PhotoSync] Session restored for:', restoredUser.email);
        this.syncEngine.setUserEmail(restoredUser.email);
      }
    } catch (err) {
      console.warn('[PhotoSync] Session restore failed:', err);
    }

    // Configure Bunny.net
    if (process.env.BUNNY_API_KEY && process.env.BUNNY_STORAGE_ZONE) {
      this.syncEngine.configureBunny({
        apiKey: process.env.BUNNY_API_KEY,
        storageZone: process.env.BUNNY_STORAGE_ZONE,
        endpoint: process.env.BUNNY_STORAGE_ENDPOINT || 'https://storage.bunnycdn.com',
        cdnHostname: process.env.BUNNY_CDN_HOSTNAME || undefined,
      });
      console.log('[PhotoSync] Bunny.net configured (CDN:', process.env.BUNNY_CDN_HOSTNAME || 'not set', ')');
    } else {
      console.warn('[PhotoSync] Bunny.net credentials not found in .env');
    }

    // Remove the application menu bar
    Menu.setApplicationMenu(null);

    this.createMainWindow();
    this.setupTray();
    this.setupIpc();

    // Apply startup settings
    try {
      const restoredUser = this.authService.getCurrentUser();
      const settings = this.store.get('settings');

      console.log('[PhotoSync] Startup settings:', {
        syncOnStartup: settings.syncOnStartup,
        autoWatch: settings.autoWatch,
        watchFolder: settings.watchFolder ? '(set)' : '(not set)',
      });

      if (restoredUser && settings.watchFolder) {
        this.syncEngine.setUserEmail(restoredUser.email || '');

        // syncOnStartup: Run full sync (catalog + upload + AI) on startup
        if (settings.syncOnStartup) {
          console.log('[PhotoSync] syncOnStartup enabled, starting full sync...');
          this.syncEngine.start(settings.watchFolder).catch((err) => {
            console.error('[PhotoSync] Sync on startup failed:', err);
          });
        }
        // autoWatch: Only watch for new files (no automatic sync of existing files)
        else if (settings.autoWatch) {
          console.log('[PhotoSync] autoWatch enabled, starting watcher for:', settings.watchFolder);
          await this.syncEngine.startWatching(settings.watchFolder);
        }
      }
    } catch (err) {
      console.warn('[PhotoSync] Startup settings failed:', err);
    }

    console.log('[PhotoSync] Initialization complete.');
  }

  private createMainWindow(): void {
    this.mainWindow = new BrowserWindow({
      width: 640,
      height: 800,
      minWidth: 500,
      minHeight: 700,
      resizable: true,
      frame: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    });

    // Load the renderer
    if (process.env.NODE_ENV === 'development') {
      this.mainWindow.loadURL('http://localhost:5173');
      this.mainWindow.webContents.openDevTools({ mode: 'detach' });
    } else {
      const htmlPath = path.join(__dirname, '../../renderer/index.html');
      console.log('[PhotoSync] Loading renderer from:', htmlPath);

      if (fs.existsSync(htmlPath)) {
        this.mainWindow.loadFile(htmlPath);
      } else {
        console.error('[PhotoSync] Renderer HTML not found at:', htmlPath);
        this.mainWindow.loadURL(`data:text/html,
          <html><body style="font-family:sans-serif;padding:40px;">
            <h2>PhotoSync</h2>
            <p>Renderer not found. Run <code>npm run build</code> first.</p>
            <p>Expected at: ${htmlPath}</p>
          </body></html>
        `);
      }
    }

    // Log renderer errors
    this.mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error('[PhotoSync] Renderer failed to load:', errorCode, errorDescription);
    });

    // Minimize to tray instead of closing
    this.mainWindow.on('close', (event) => {
      if (!(app as any).isQuitting) {
        event.preventDefault();
        this.mainWindow?.hide();
      }
    });

    // macOS: show window when dock icon clicked
    app.on('activate', () => {
      this.mainWindow?.show();
    });

    // Keep running in background
    app.on('window-all-closed', () => {
      // Don't quit — stay in tray
    });
  }

  private setupTray(): void {
    try {
      this.trayManager = new TrayManager(
        () => {
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.show();
          }
        },
        () => this.syncEngine.getState(),
        () => {
          (app as any).isQuitting = true;
          this.syncEngine.stop();
          if (this.trayManager) {
            this.trayManager.destroy();
            this.trayManager = null;
          }
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.destroy();
          }
          app.exit(0);
        }
      );
    } catch (err) {
      console.error('[PhotoSync] Tray setup failed:', err);
    }
  }

  private setupIpc(): void {
    if (!this.mainWindow) return;

    this.ipcBridge = new IpcBridge(
      this.mainWindow,
      this.authService,
      this.syncEngine,
      this.database,
      this.store
    );
    this.ipcBridge.registerHandlers();
  }
}

// --- Application Start ---
const photoSync = new PhotoSyncApp();
photoSync.initialize().catch((err) => {
  console.error('[PhotoSync] Fatal initialization error:', err);
  dialog.showErrorBox('PhotoSync', `Failed to start: ${err.message}`);
});
