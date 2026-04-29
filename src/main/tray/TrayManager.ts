// ============================================================
// PhotoSync - System Tray Manager
// ============================================================

import { Tray, Menu, nativeImage } from 'electron';
import type { SyncState } from '../../shared/types';

/**
 * Creates a 16x16 tray icon programmatically (PNG buffer).
 * Draws a simple camera/cloud sync icon so no external file is needed.
 */
function createTrayIcon(): Electron.NativeImage {
  // 16x16 PNG with a simple sync-cloud icon
  // Generated as a raw RGBA buffer and converted to NativeImage
  const size = 16;
  const buffer = Buffer.alloc(size * size * 4, 0); // RGBA

  // Helper to set a pixel
  const setPixel = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const offset = (y * size + x) * 4;
    buffer[offset] = r;
    buffer[offset + 1] = g;
    buffer[offset + 2] = b;
    buffer[offset + 3] = a;
  };

  // Draw a filled circle (camera lens shape)
  const cx = 8, cy = 7, radius = 5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Outer circle (indigo ring)
      if (dist <= radius && dist >= radius - 1.5) {
        setPixel(x, y, 79, 70, 229, 255); // #4F46E5
      }
      // Inner dot
      if (dist <= 1.8) {
        setPixel(x, y, 79, 70, 229, 255);
      }
    }
  }

  // Small sync arrow hint at bottom
  const arrowY = 13;
  for (let x = 4; x <= 11; x++) {
    setPixel(x, arrowY, 79, 70, 229, 200);
  }
  setPixel(9, arrowY - 1, 79, 70, 229, 200);
  setPixel(10, arrowY - 1, 79, 70, 229, 200);
  setPixel(9, arrowY + 1, 79, 70, 229, 200);
  setPixel(10, arrowY + 1, 79, 70, 229, 200);

  return nativeImage.createFromBuffer(buffer, {
    width: size,
    height: size,
    scaleFactor: 1.0,
  });
}

/**
 * TrayManager creates and manages the system tray icon and menu.
 * Shows sync status and provides quick actions.
 */
export class TrayManager {
  private tray: Tray | null = null;
  private showWindow: () => void;
  private getState: () => SyncState;
  private quit: () => void;

  constructor(
    showWindow: () => void,
    getState: () => SyncState,
    quit: () => void
  ) {
    this.showWindow = showWindow;
    this.getState = getState;
    this.quit = quit;
    this.createTray();
  }

  private createTray(): void {
    const icon = createTrayIcon();

    this.tray = new Tray(icon);
    this.tray.setToolTip('PhotoSync');

    // Double-click opens the window (Windows behavior)
    this.tray.on('double-click', () => {
      this.showWindow();
    });

    this.updateMenu();
  }

  /**
   * Update the tray context menu with current sync state.
   */
  updateMenu(): void {
    if (!this.tray) return;

    const state = this.getState();

    const statusLabel: string = ({
      idle: 'Idle',
      cataloging: `Cataloging: ${state.currentFile || '...'}`,
      watching: 'Watching for changes...',
      syncing: `Syncing: ${state.currentFile || '...'}`,
      paused: 'Paused',
      error: 'Error',
    } as Record<string, string>)[state.status] || 'Unknown';

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'PhotoSync',
        enabled: false,
      },
      { type: 'separator' },
      {
        label: statusLabel,
        enabled: false,
      },
      {
        label: `${state.syncedFiles} synced / ${state.pendingFiles} pending`,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Open PhotoSync',
        click: () => this.showWindow(),
      },
      {
        label: state.status === 'paused' ? 'Resume Sync' : 'Pause Sync',
        enabled: state.status !== 'idle',
        click: () => {
          // Handled via IPC in the actual implementation
        },
      },
      { type: 'separator' },
      {
        label: 'Quit PhotoSync',
        click: async () => {
          await this.quit();
        },
      },
    ]);

    this.tray.setContextMenu(contextMenu);
  }

  /**
   * Update the tray tooltip text.
   */
  updateTooltip(text: string): void {
    this.tray?.setToolTip(text);
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
