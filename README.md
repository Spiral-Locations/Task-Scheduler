# PhotoSync

Desktop application for automatic photo synchronization with cloud storage (Bunny.net), including AI-powered image tagging.

## Architecture

```
Electron (Main Process)
├── AuthService          Firebase Auth (abstracted interface)
├── FileWatcher          chokidar — recursive directory monitoring
├── SyncEngine           Orchestrator: queue → optimize → tag → upload → record
│   ├── SyncQueue        Debounced concurrent queue (configurable parallelism)
│   ├── ImageOptimizer   Sharp (libvips) — resize to 1920×1080, compress
│   ├── AITagger         @xenova/transformers — local CLIP + ViT-GPT2
│   ├── BunnyClient      Bunny.net Storage REST API (PUT)
│   └── Database         SQLite (better-sqlite3) — file records + tags
├── TrayManager          System tray icon + context menu
├── IpcBridge            IPC handlers (main ↔ renderer)
└── ElectronStore        Persistent app settings (JSON)

Electron (Renderer Process)
├── React + TypeScript
├── Zustand              State management (auth + sync stores)
├── React Router         Hash-based routing (Login → Folder → Sync → Settings)
└── Vite                 Dev server + production bundler
```

## Tech Stack

| Layer | Technology | Rationale |
|---|---|---|
| Desktop framework | Electron | Single codebase for Windows + macOS |
| UI | React + TypeScript | Component-based, type-safe |
| Build tool | Vite | Fast HMR, native ESM |
| State | Zustand | Minimal boilerplate, lightweight |
| Auth | Firebase Auth | Google OAuth + email/password, swappable |
| File watching | chokidar | Cross-platform, recursive, stable |
| Cloud storage | Bunny.net REST API | Cost-effective CDN storage |
| Image optimization | Sharp (libvips) | Local, fast, zero API cost |
| AI tagging | @xenova/transformers | Local inference, zero API cost, offline-capable |
| Local database | SQLite (better-sqlite3) | Embedded, zero config, WAL mode |
| Settings | electron-store | JSON persistence in userData dir |
| Packaging | electron-builder | NSIS (Win) + DMG (Mac) installers |

## Sync Pipeline

```
File detected (chokidar)
  → Debounce (1s)
  → Read file + compute SHA-256 hash
  → Skip if hash unchanged
  → Sharp: resize ≤1920×1080, compress (quality 85)
  → AI: CLIP classification + ViT-GPT2 captioning (background, non-blocking)
  → Upload to Bunny.net: /{storageZone}/{email}/{relative/path}
  → Record in SQLite (file metadata + tags)
```

## Remote Path Structure (Bunny.net)

```
/{storage-zone}/
  └── user@email.com/
      └── Vacations/
          ├── IMG_001.jpg
          └── Day 2/
              └── IMG_002.jpg
```

## Project Structure

```
src/
├── shared/
│   ├── types.ts         Type definitions
│   └── constants.ts     App constants, IPC channels
├── main/
│   ├── index.ts         Electron main entry
│   ├── preload.ts       Context bridge (secure IPC)
│   ├── IpcBridge.ts     IPC handler registration
│   ├── auth/
│   │   └── AuthService.ts
│   ├── watcher/
│   │   └── FileWatcher.ts
│   ├── sync/
│   │   ├── SyncEngine.ts
│   │   ├── SyncQueue.ts
│   │   └── BunnyClient.ts
│   ├── images/
│   │   ├── ImageOptimizer.ts
│   │   └── AITagger.ts
│   ├── db/
│   │   └── Database.ts
│   └── tray/
│       └── TrayManager.ts
└── renderer/
    ├── index.html
    ├── main.tsx
    ├── App.tsx
    ├── pages/
    │   ├── LoginPage.tsx
    │   ├── FolderSelectPage.tsx
    │   ├── SyncStatusPage.tsx
    │   └── SettingsPage.tsx
    ├── store/
    │   ├── authStore.ts
    │   └── syncStore.ts
    └── styles/
        └── global.css
```

## Setup

```bash
# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env with your Firebase + Bunny.net credentials

# Development
npm run dev

# Build
npm run build

# Package for distribution
npm run dist:win   # Windows (NSIS installer)
npm run dist:mac   # macOS (DMG)
```

## AI Tagging (Local)

PhotoSync uses `@xenova/transformers` to run ML models locally:

- **CLIP ViT-B/32**: Zero-shot image classification with 50+ predefined labels (landscape, portrait, food, animal, etc.)
- **ViT-GPT2**: Image captioning — generates natural language descriptions

Models are downloaded on first use (~150MB) and cached in the `models/` directory. No API costs, works offline.

## Database Schema (SQLite)

### files
| Column | Type | Description |
|---|---|---|
| id | TEXT PK | UUID |
| local_path | TEXT UNIQUE | Absolute local file path |
| remote_path | TEXT | Bunny.net remote path |
| file_hash | TEXT | SHA-256 hash (skip unchanged) |
| status | TEXT | pending / optimizing / uploading / uploaded / error |
| width, height | INTEGER | Image dimensions after optimization |
| file_size | INTEGER | Original size (bytes) |
| optimized_size | INTEGER | Optimized size (bytes) |

### tags
| Column | Type | Description |
|---|---|---|
| file_id | TEXT FK | Reference to files.id |
| label | TEXT | Tag label (e.g., "landscape") |
| confidence | REAL | Confidence score (0-1) |

### captions
| Column | Type | Description |
|---|---|---|
| file_id | TEXT FK | Reference to files.id |
| description | TEXT | AI-generated caption |
