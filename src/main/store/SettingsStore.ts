// ============================================================
// PhotoSync - Settings Store (JSON file, CommonJS compatible)
// ============================================================
//
// Replaces electron-store (which is ESM-only since v8).
// Simple JSON persistence in the Electron userData directory.
// ============================================================

import fs from 'fs';
import path from 'path';
import { app } from 'electron';

export class SettingsStore<T extends Record<string, any>> {
  private data: T;
  private filePath: string;

  constructor(options: { defaults: T; name?: string }) {
    const fileName = (options.name || 'settings') + '.json';
    this.filePath = path.join(app.getPath('userData'), fileName);
    this.data = { ...options.defaults };
    this.load();
  }

  get<K extends keyof T>(key: K): T[K] {
    return this.data[key];
  }

  set<K extends keyof T>(key: K, value: T[K]): void {
    this.data[key] = value;
    this.save();
  }

  getAll(): T {
    return { ...this.data };
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        this.data = { ...this.data, ...parsed };
      }
    } catch (err) {
      console.error('[SettingsStore] Failed to load settings:', err);
    }
  }

  private save(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.error('[SettingsStore] Failed to save settings:', err);
    }
  }
}
