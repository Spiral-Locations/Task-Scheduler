// ============================================================
// PhotoSync - Application Constants
// ============================================================

import type { ImageOptimizeOptions, AppSettings, AIModelOption } from './types';

// Supported image extensions
export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp',
  '.tiff', '.tif', '.heic', '.heif', '.avif', '.svg',
  '.raw', '.cr2', '.nef', '.arw', '.dng', '.orf', '.rw2',
]);

// MIME types mapping
export const MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.raw': 'image/x-raw',
  '.cr2': 'image/x-canon-cr2',
  '.nef': 'image/x-nikon-nef',
  '.arw': 'image/x-sony-arw',
  '.dng': 'image/x-adobe-dng',
  '.orf': 'image/x-olympus-orf',
  '.rw2': 'image/x-panasonic-rw2',
};

// Default image optimization settings (kept for fallback)
export const DEFAULT_IMAGE_OPTIONS: ImageOptimizeOptions = {
  maxWidth: 1920,
  maxHeight: 1080,
  quality: 85,
  format: 'original',
};

// Default app settings
export const DEFAULT_SETTINGS: AppSettings = {
  watchFolder: null,
  autoStart: false,
  autoWatch: false,              // Auto-start watcher on app launch
  startMinimized: false,
  imageOptimization: DEFAULT_IMAGE_OPTIONS,
  syncOnStartup: false,           // Auto-sync on app launch (catalog + upload + AI)
  maxConcurrentUploads: 3,
  enableAITagging: true,
  enableEmbeddings: true,
  uploadOriginalQuality: true,   // Upload at original quality by default
  aiModel: 'gpt-4.1-mini',       // Default AI vision model
  aiConcurrency: 3,              // Default parallel AI threads
};

// Sync engine constants
export const SYNC_DEBOUNCE_MS = 1000;
export const MAX_RETRY_ATTEMPTS = 3;
export const RETRY_DELAY_BASE_MS = 2000;

// Bunny.net API base
export const BUNNY_STORAGE_BASE_URL = 'https://storage.bunnycdn.com';

// Backend API base URL
export const API_BASE_URL = 'https://photoapi-production-79d7.up.railway.app';

// Database (PostgreSQL)
export const PG_DATABASE_NAME = 'Photosync';

// AI Model (OpenAI GPT-4o-mini + Embeddings)
export const AI_PROVIDER = 'openai';
export const MIN_TAG_CONFIDENCE = 0.3;

// Available AI vision models
export const AI_MODEL_OPTIONS: AIModelOption[] = [
  { id: 'gpt-4o-mini', label: 'GPT-4o Mini (barato)', costPerPhoto: '~$0.0002' },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (recomendado)', costPerPhoto: '~$0.0005' },
  { id: 'gpt-4o', label: 'GPT-4o (alta calidad)', costPerPhoto: '~$0.003' },
  { id: 'gpt-4.1', label: 'GPT-4.1 (mejor calidad)', costPerPhoto: '~$0.002' },
];

// IPC Channels
export const IPC = {
  // Auth
  AUTH_LOGIN: 'auth:login',
  AUTH_REGISTER: 'auth:register',
  AUTH_LOGIN_GOOGLE: 'auth:login-google',
  AUTH_LOGOUT: 'auth:logout',
  AUTH_GET_STATE: 'auth:get-state',
  AUTH_STATE_CHANGED: 'auth:state-changed',
  // Sync
  SYNC_SELECT_FOLDER: 'sync:select-folder',
  SYNC_START: 'sync:start',
  SYNC_PAUSE: 'sync:pause',
  SYNC_RESUME: 'sync:resume',
  SYNC_GET_STATE: 'sync:get-state',
  SYNC_GET_FILES: 'sync:get-files',
  SYNC_STATE_CHANGED: 'sync:state-changed',
  SYNC_FILE_UPDATED: 'sync:file-updated',
  SYNC_ERROR: 'sync:error',
  SYNC_GET_PENDING: 'sync:get-pending',
  SYNC_GET_CATALOG_COUNTS: 'sync:get-catalog-counts',
  SYNC_RESCAN: 'sync:rescan',
  SYNC_PROCESS_AI: 'sync:process-ai',
  SYNC_PROCESS_EMBEDDINGS: 'sync:process-embeddings',
  SYNC_CATALOG: 'sync:catalog',
  SYNC_UPLOAD_ONLY: 'sync:upload-only',
  SYNC_REASSIGN: 'sync:reassign',
  SYNC_SELECT_REASSIGN_FOLDER: 'sync:select-reassign-folder',
  // Search
  SYNC_SEARCH_BY_TAG: 'sync:search-by-tag',
  SYNC_SEARCH_BY_IMAGE: 'sync:search-by-image',
  SYNC_SELECT_IMAGE: 'sync:select-image',
  SYNC_SEARCH_BY_TEXT: 'sync:search-by-text',
  SYNC_FIND_SIMILAR: 'sync:find-similar',
  SYNC_GET_UPLOADED: 'sync:get-uploaded',
  SYNC_GET_ERRORS: 'sync:get-errors',
  // Browse (Bunny CDN direct)
  BROWSE_LIST: 'browse:list',
  BROWSE_GET_CDN_BASE: 'browse:get-cdn-base',
  BROWSE_GET_FILE_META: 'browse:get-file-meta',
  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',
  // Image detail popup
  IMAGE_DETAIL_POPUP: 'image:detail-popup',
  // App
  APP_GET_VERSION: 'app:get-version',
  APP_NOTIFICATION: 'app:notification',
  // Upload log
  SYNC_UPLOAD_LOG: 'sync:upload-log',
  // API calls (from main process to avoid CORS)
  API_SYNC_TAG_EMBEDDINGS: 'api:sync-tag-embeddings',
} as const;
