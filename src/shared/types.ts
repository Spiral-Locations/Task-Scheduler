// ============================================================
// PhotoSync - Shared Type Definitions
// ============================================================

// --- Auth Types ---

export interface User {
  uid: string;
  email: string;
  displayName: string | null;
  photoURL: string | null;
  provider: AuthProvider;
}

export type AuthProvider = 'email' | 'google';

export interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

// --- Sync Types ---

export type SyncStatus = 'idle' | 'cataloging' | 'watching' | 'syncing' | 'paused' | 'error';

export type SyncPhase = 'idle' | 'cataloging' | 'uploading' | 'tagging' | 'embeddings' | 'done';

export type FileStatus = 'pending' | 'uploading' | 'uploaded' | 'error';

export interface SyncedFile {
  id: string;
  localPath: string;
  remotePath: string;
  fileName: string;
  fileSize: number;
  fileHash: string;
  status: FileStatus;
  mimeType: string;
  width: number | null;
  height: number | null;
  createdAt: string;
  syncedAt: string | null;
  errorMessage: string | null;
  // New fields
  userEmail: string;
  localDirectory: string;
  bunnyViewUrl: string | null;
  aiCategories: string | null;       // JSON array of category labels (English)
  aiCategoriesEs: string | null;     // JSON array of category labels (Spanish)
  caption: string | null;            // Description (English)
  captionEs: string | null;          // Description (Spanish)
  // EXIF metadata
  dateTaken: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  focalLength: string | null;
  exposureTime: string | null;
  fNumber: string | null;
  iso: number | null;
  isUploaded: boolean;
  fileModifiedAt: string | null;  // Filesystem mtime — used to detect overwritten files
}

export interface SyncState {
  status: SyncStatus;
  phase: SyncPhase;
  phaseMessage: string | null;
  watchFolder: string | null;
  totalFiles: number;
  catalogedFiles: number;
  syncedFiles: number;
  pendingFiles: number;
  errorFiles: number;
  currentFile: string | null;
  lastSyncAt: string | null;
}

export interface SyncQueueItem {
  id: string;
  filePath: string;
  eventType: 'add' | 'change';
  addedAt: number;
  retries: number;
}

// --- Image Types ---

export interface ImageOptimizeOptions {
  maxWidth: number;
  maxHeight: number;
  quality: number;
  format: 'jpeg' | 'png' | 'webp' | 'original';
}

export interface ImageMetadataResult {
  width: number;
  height: number;
  format: string;
  // EXIF data
  dateTaken: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  focalLength: string | null;
  exposureTime: string | null;
  fNumber: string | null;
  iso: number | null;
}

// --- AI Tagging Types ---

export interface ImageTag {
  label: string;
  labelEs: string;
  confidence: number;
}

export interface ImageTagResult {
  fileId: string;
  filePath: string;
  tags: ImageTag[];
  description: string | null;
  descriptionEs: string | null;
  taggedAt: string;
}

export interface ImageEmbedding {
  fileId: string;
  embedding: Float32Array;
  model: string;
  createdAt: string;
}

// --- Bunny.net Types ---

export interface BunnyConfig {
  storageZone: string;
  apiKey: string;
  endpoint: string;
  cdnHostname?: string;  // e.g. "myzone.b-cdn.net" for view URLs
}

export interface BunnyStorageEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  lastModified: string;
  guid: string;
}

export interface BunnyUploadResult {
  success: boolean;
  statusCode: number;
  remotePath: string;
  message?: string;
  viewUrl?: string;
}

export interface UploadLogEntry {
  timestamp: string;
  fileName: string;
  remotePath: string;
  status: 'success' | 'error' | 'skip' | 'info';
  httpStatus?: number;
  message: string;
  endpoint?: string;
}

// --- App Settings ---

export type AIModelId =
  | 'gpt-4o-mini'
  | 'gpt-4.1-mini'
  | 'gpt-4.1'
  | 'gpt-4o';

export interface AIModelOption {
  id: AIModelId;
  label: string;
  costPerPhoto: string;
}

export interface AppSettings {
  watchFolder: string | null;
  autoStart: boolean;
  autoWatch: boolean;
  startMinimized: boolean;
  imageOptimization: ImageOptimizeOptions;
  syncOnStartup: boolean;
  maxConcurrentUploads: number;
  enableAITagging: boolean;
  enableEmbeddings: boolean;
  uploadOriginalQuality: boolean;
  aiModel: AIModelId;
  aiConcurrency: number;  // Number of parallel AI processing threads
}

// --- IPC Channel Types ---

export type IpcMainChannels =
  | 'auth:login'
  | 'auth:login-google'
  | 'auth:logout'
  | 'auth:get-state'
  | 'sync:select-folder'
  | 'sync:start'
  | 'sync:pause'
  | 'sync:resume'
  | 'sync:get-state'
  | 'sync:get-files'
  | 'sync:search-by-tag'
  | 'sync:search-by-image'
  | 'sync:search-by-text'
  | 'settings:get'
  | 'settings:save'
  | 'app:get-version';

export type IpcRendererChannels =
  | 'auth:state-changed'
  | 'sync:state-changed'
  | 'sync:file-updated'
  | 'sync:error'
  | 'app:notification';

// --- Database Types ---

export interface FileRecord {
  id: string;
  local_path: string;
  remote_path: string;
  file_name: string;
  file_size: number;
  file_hash: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  status: FileStatus;
  error_message: string | null;
  created_at: string;
  synced_at: string | null;
  // New fields
  user_email: string;
  local_directory: string;
  bunny_view_url: string | null;
  ai_categories: string | null;
  ai_categories_es: string | null;
  caption: string | null;
  caption_es: string | null;
  // EXIF metadata
  date_taken: string | null;
  camera_make: string | null;
  camera_model: string | null;
  gps_latitude: number | null;
  gps_longitude: number | null;
  focal_length: string | null;
  exposure_time: string | null;
  f_number: string | null;
  iso: number | null;
  is_uploaded: boolean;
  file_modified_at: string | null;
}

export interface TagRecord {
  id: string;
  file_id: string;
  label: string;
  label_es: string;
  confidence: number;
  tagged_at: string;
}

export interface EmbeddingRecord {
  id: number;
  file_id: string;
  embedding: Buffer;   // stored as binary blob
  model: string;
  created_at: string;
}

export interface SimilarityResult {
  file: FileRecord;
  similarity: number;
}
