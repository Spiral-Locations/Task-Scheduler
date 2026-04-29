// ============================================================
// PhotoSync - Auth Store (Zustand)
// ============================================================

import { create } from 'zustand';
import type { User, AuthState } from '../../shared/types';

// Type declaration for the preload API
declare global {
  interface Window {
    photosync: {
      auth: {
        login: (email: string, password: string) => Promise<{ success: boolean; user?: User; error?: string }>;
        register: (email: string, password: string) => Promise<{ success: boolean; user?: User; error?: string }>;
        loginWithGoogle: () => Promise<{ success: boolean; user?: User; error?: string }>;
        logout: () => Promise<{ success: boolean; error?: string }>;
        getState: () => Promise<AuthState>;
        onStateChanged: (callback: (state: AuthState) => void) => () => void;
      };
      sync: {
        selectFolder: () => Promise<{ success: boolean; folder: string | null }>;
        start: () => Promise<{ success: boolean; error?: string }>;
        pause: () => Promise<{ success: boolean }>;
        resume: () => Promise<{ success: boolean }>;
        getState: () => Promise<any>;
        getFiles: (page: number, limit: number) => Promise<any[]>;
        getPending: () => Promise<any[]>;
        onStateChanged: (callback: (state: any) => void) => () => void;
        onFileUpdated: (callback: (file: any) => void) => () => void;
        onError: (callback: (error: string) => void) => () => void;
        onUploadLog: (callback: (entry: any) => void) => () => void;
      };
      settings: {
        get: () => Promise<any>;
        save: (settings: any) => Promise<{ success: boolean }>;
      };
      app: {
        getVersion: () => Promise<string>;
        onNotification: (callback: (message: string) => void) => () => void;
      };
    };
  }
}

interface AuthStore extends AuthState {
  initialize: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  clearError: () => void;
}

export const useAuthStore = create<AuthStore>((set) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,
  error: null,

  initialize: async () => {
    try {
      const state = await window.photosync.auth.getState();
      set({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
        isLoading: false,
      });

      // Listen for auth state changes from main process
      window.photosync.auth.onStateChanged((newState: AuthState) => {
        set({
          user: newState.user,
          isAuthenticated: newState.isAuthenticated,
          isLoading: false,
          error: newState.error,
        });
      });
    } catch {
      set({ isLoading: false });
    }
  },

  login: async (email: string, password: string) => {
    set({ isLoading: true, error: null });
    const result = await window.photosync.auth.login(email, password);
    if (result.success) {
      set({ user: result.user!, isAuthenticated: true, isLoading: false });
    } else {
      set({ isLoading: false, error: result.error || 'Login failed' });
    }
  },

  register: async (email: string, password: string) => {
    set({ isLoading: true, error: null });
    const result = await window.photosync.auth.register(email, password);
    if (result.success) {
      set({ user: result.user!, isAuthenticated: true, isLoading: false });
    } else {
      set({ isLoading: false, error: result.error || 'Registration failed' });
    }
  },

  loginWithGoogle: async () => {
    set({ isLoading: true, error: null });
    const result = await window.photosync.auth.loginWithGoogle();
    if (result.success) {
      set({ user: result.user!, isAuthenticated: true, isLoading: false });
    } else {
      set({ isLoading: false, error: result.error || 'Google login failed' });
    }
  },

  logout: async () => {
    await window.photosync.auth.logout();
    set({ user: null, isAuthenticated: false, error: null });
  },

  clearError: () => set({ error: null }),
}));
