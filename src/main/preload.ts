// ============================================================
// PhotoSync - Preload Script (Context Bridge)
// ============================================================

import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/constants';

/**
 * Exposes a type-safe API to the renderer process via contextBridge.
 * The renderer accesses these methods through `window.photosync`.
 */
contextBridge.exposeInMainWorld('photosync', {
  // --- Auth ---
  auth: {
    login: (email: string, password: string) =>
      ipcRenderer.invoke(IPC.AUTH_LOGIN, { email, password }),
    register: (email: string, password: string) =>
      ipcRenderer.invoke(IPC.AUTH_REGISTER, { email, password }),
    loginWithGoogle: () =>
      ipcRenderer.invoke(IPC.AUTH_LOGIN_GOOGLE),
    logout: () =>
      ipcRenderer.invoke(IPC.AUTH_LOGOUT),
    getState: () =>
      ipcRenderer.invoke(IPC.AUTH_GET_STATE),
    onStateChanged: (callback: (state: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
      ipcRenderer.on(IPC.AUTH_STATE_CHANGED, handler);
      return () => ipcRenderer.removeListener(IPC.AUTH_STATE_CHANGED, handler);
    },
  },

  // --- Sync ---
  sync: {
    selectFolder: () =>
      ipcRenderer.invoke(IPC.SYNC_SELECT_FOLDER),
    start: () =>
      ipcRenderer.invoke(IPC.SYNC_START),
    pause: () =>
      ipcRenderer.invoke(IPC.SYNC_PAUSE),
    resume: () =>
      ipcRenderer.invoke(IPC.SYNC_RESUME),
    getState: () =>
      ipcRenderer.invoke(IPC.SYNC_GET_STATE),
    getFiles: (page: number, limit: number) =>
      ipcRenderer.invoke(IPC.SYNC_GET_FILES, { page, limit }),
    getPending: () =>
      ipcRenderer.invoke(IPC.SYNC_GET_PENDING),
    getCatalogCounts: () =>
      ipcRenderer.invoke(IPC.SYNC_GET_CATALOG_COUNTS),
    rescan: () =>
      ipcRenderer.invoke(IPC.SYNC_RESCAN),
    processAI: (concurrency: number = 2) =>
      ipcRenderer.invoke(IPC.SYNC_PROCESS_AI, concurrency),
    processEmbeddings: (concurrency: number = 2) =>
      ipcRenderer.invoke(IPC.SYNC_PROCESS_EMBEDDINGS, concurrency),
    catalog: () =>
      ipcRenderer.invoke(IPC.SYNC_CATALOG),
    uploadOnly: () =>
      ipcRenderer.invoke(IPC.SYNC_UPLOAD_ONLY),
    selectReassignFolder: () =>
      ipcRenderer.invoke(IPC.SYNC_SELECT_REASSIGN_FOLDER),
    reassign: (folderPath: string) =>
      ipcRenderer.invoke(IPC.SYNC_REASSIGN, folderPath),
    onStateChanged: (callback: (state: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
      ipcRenderer.on(IPC.SYNC_STATE_CHANGED, handler);
      return () => ipcRenderer.removeListener(IPC.SYNC_STATE_CHANGED, handler);
    },
    onFileUpdated: (callback: (file: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, file: unknown) => callback(file);
      ipcRenderer.on(IPC.SYNC_FILE_UPDATED, handler);
      return () => ipcRenderer.removeListener(IPC.SYNC_FILE_UPDATED, handler);
    },
    onError: (callback: (error: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, error: string) => callback(error);
      ipcRenderer.on(IPC.SYNC_ERROR, handler);
      return () => ipcRenderer.removeListener(IPC.SYNC_ERROR, handler);
    },
    onUploadLog: (callback: (entry: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, entry: unknown) => callback(entry);
      ipcRenderer.on(IPC.SYNC_UPLOAD_LOG, handler);
      return () => ipcRenderer.removeListener(IPC.SYNC_UPLOAD_LOG, handler);
    },
    // Search
    searchByTag: (query: string) =>
      ipcRenderer.invoke(IPC.SYNC_SEARCH_BY_TAG, query),
    searchByImage: (imagePath: string) =>
      ipcRenderer.invoke(IPC.SYNC_SEARCH_BY_IMAGE, imagePath),
    selectImage: () =>
      ipcRenderer.invoke(IPC.SYNC_SELECT_IMAGE),
    searchByText: (text: string, offset: number = 0) =>
      ipcRenderer.invoke(IPC.SYNC_SEARCH_BY_TEXT, text, offset),
    findSimilar: (fileId: string) =>
      ipcRenderer.invoke(IPC.SYNC_FIND_SIMILAR, fileId),
    getUploaded: () =>
      ipcRenderer.invoke(IPC.SYNC_GET_UPLOADED),
    getErrors: () =>
      ipcRenderer.invoke(IPC.SYNC_GET_ERRORS),
  },

  // --- Browse (Bunny CDN direct) ---
  browse: {
    list: (remotePath: string) =>
      ipcRenderer.invoke(IPC.BROWSE_LIST, remotePath),
    getCdnBase: () =>
      ipcRenderer.invoke(IPC.BROWSE_GET_CDN_BASE),
    getFileMeta: (remotePaths: string[]) =>
      ipcRenderer.invoke(IPC.BROWSE_GET_FILE_META, remotePaths),
  },

  // --- Settings ---
  settings: {
    get: () =>
      ipcRenderer.invoke(IPC.SETTINGS_GET),
    save: (settings: unknown) =>
      ipcRenderer.invoke(IPC.SETTINGS_SAVE, settings),
  },

  // --- Image Detail ---
  imageDetail: {
    open: (data: { imageUrl: string; fileName: string; meta?: string; caption?: string; categories?: string[] }) =>
      ipcRenderer.invoke(IPC.IMAGE_DETAIL_POPUP, data),
  },

  // --- App ---
  app: {
    getVersion: () =>
      ipcRenderer.invoke(IPC.APP_GET_VERSION),
    onNotification: (callback: (message: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, msg: string) => callback(msg);
      ipcRenderer.on(IPC.APP_NOTIFICATION, handler);
      return () => ipcRenderer.removeListener(IPC.APP_NOTIFICATION, handler);
    },
  },

  // --- API (calls through main process to avoid CORS) ---
  api: {
    syncTagEmbeddings: () =>
      ipcRenderer.invoke(IPC.API_SYNC_TAG_EMBEDDINGS),
  },
});
