// ============================================================
// PhotoSync - Sync Store (Zustand)
// ============================================================

import { create } from 'zustand';
import type { SyncState, UploadLogEntry } from '../../shared/types';

interface SyncStore extends SyncState {
  initialize: () => Promise<void>;
  selectFolder: () => Promise<string | null>;
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  files: any[];
  loadFiles: (page?: number) => Promise<void>;
  error: string | null;
  uploadLog: UploadLogEntry[];
  clearUploadLog: () => void;
}

export const useSyncStore = create<SyncStore>((set, get) => ({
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
  files: [],
  error: null,
  uploadLog: [],

  initialize: async () => {
    // Get initial state
    const state = await window.photosync.sync.getState();
    set(state);

    // Listen for state changes
    window.photosync.sync.onStateChanged((newState) => {
      set(newState);
    });

    window.photosync.sync.onError((error) => {
      set({ error });
    });

    // Listen for upload log entries
    window.photosync.sync.onUploadLog((entry) => {
      set((state) => ({
        uploadLog: [...state.uploadLog.slice(-99), entry as UploadLogEntry],
      }));
    });

    // Load existing files
    get().loadFiles();
  },

  selectFolder: async () => {
    const result = await window.photosync.sync.selectFolder();
    if (result.success && result.folder) {
      set({ watchFolder: result.folder });
      return result.folder;
    }
    return null;
  },

  start: async () => {
    const result = await window.photosync.sync.start();
    if (!result.success) {
      set({ error: result.error || 'Failed to start sync' });
    }
  },

  pause: () => {
    window.photosync.sync.pause();
    set({ status: 'paused' });
  },

  resume: () => {
    window.photosync.sync.resume();
    set({ status: 'watching' });
  },

  loadFiles: async (page = 1) => {
    const files = await window.photosync.sync.getFiles(page, 50);
    set({ files });
  },

  clearUploadLog: () => set({ uploadLog: [] }),
}));
