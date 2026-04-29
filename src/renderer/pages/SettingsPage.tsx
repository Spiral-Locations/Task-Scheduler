import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AppSettings } from '../../shared/types';
import { AI_MODEL_OPTIONS } from '../../shared/constants';

export const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    window.photosync.settings.get().then(setSettings);
  }, []);

  const handleSave = async () => {
    if (!settings) return;
    await window.photosync.settings.save(settings);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const update = (partial: Partial<AppSettings>) => {
    if (settings) {
      setSettings({ ...settings, ...partial });
    }
  };

  if (!settings) {
    return <div className="page">Loading settings...</div>;
  }

  return (
    <div className="page settings-page">
      <header className="settings-header">
        <button className="btn btn-icon" onClick={() => navigate(-1)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </button>
        <h2>Settings</h2>
      </header>

      <div className="settings-content">
        {/* General */}
        <section className="settings-section">
          <h3>General</h3>

          <label className="setting-toggle">
            <span>Start on system boot</span>
            <input
              type="checkbox"
              checked={settings.autoStart}
              onChange={(e) => update({ autoStart: e.target.checked })}
            />
          </label>

          <label className="setting-toggle">
            <span>Start minimized to tray</span>
            <input
              type="checkbox"
              checked={settings.startMinimized}
              onChange={(e) => update({ startMinimized: e.target.checked })}
            />
          </label>

          <label className="setting-toggle">
            <span>Sync on startup</span>
            <input
              type="checkbox"
              checked={settings.syncOnStartup}
              onChange={(e) => update({ syncOnStartup: e.target.checked })}
            />
          </label>

          <label className="setting-toggle">
            <span>Auto-watch folder</span>
            <input
              type="checkbox"
              checked={settings.autoWatch}
              onChange={(e) => update({ autoWatch: e.target.checked })}
            />
          </label>
          <p className="setting-hint">
            Automatically monitor folder for changes and sync new files (catalog + upload + AI)
          </p>
        </section>

        {/* Image Optimization */}
        <section className="settings-section">
          <h3>Image Optimization</h3>

          <div className="setting-row">
            <label>Max width (px)</label>
            <input
              type="number"
              value={settings.imageOptimization.maxWidth}
              onChange={(e) =>
                update({
                  imageOptimization: {
                    ...settings.imageOptimization,
                    maxWidth: parseInt(e.target.value) || 1920,
                  },
                })
              }
            />
          </div>

          <div className="setting-row">
            <label>Max height (px)</label>
            <input
              type="number"
              value={settings.imageOptimization.maxHeight}
              onChange={(e) =>
                update({
                  imageOptimization: {
                    ...settings.imageOptimization,
                    maxHeight: parseInt(e.target.value) || 1080,
                  },
                })
              }
            />
          </div>

          <div className="setting-row">
            <label>JPEG quality ({settings.imageOptimization.quality}%)</label>
            <input
              type="range"
              min="50"
              max="100"
              value={settings.imageOptimization.quality}
              onChange={(e) =>
                update({
                  imageOptimization: {
                    ...settings.imageOptimization,
                    quality: parseInt(e.target.value),
                  },
                })
              }
            />
          </div>
        </section>

        {/* Sync */}
        <section className="settings-section">
          <h3>Sync</h3>

          <div className="setting-row">
            <label>Concurrent uploads</label>
            <select
              value={settings.maxConcurrentUploads}
              onChange={(e) =>
                update({ maxConcurrentUploads: parseInt(e.target.value) })
              }
            >
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="5">5</option>
            </select>
          </div>

          <label className="setting-toggle">
            <span>Enable AI photo tagging</span>
            <input
              type="checkbox"
              checked={settings.enableAITagging}
              onChange={(e) => update({ enableAITagging: e.target.checked })}
            />
          </label>
        </section>

        {/* AI Configuration */}
        <section className="settings-section">
          <h3>Inteligencia Artificial</h3>

          <div className="setting-row">
            <label>Motor IA</label>
            <select
              value={settings.aiModel}
              onChange={(e) =>
                update({ aiModel: e.target.value as AppSettings['aiModel'] })
              }
            >
              {AI_MODEL_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label} ({option.costPerPhoto})
                </option>
              ))}
            </select>
          </div>

          <div className="setting-row">
            <label>Hilos paralelos IA</label>
            <select
              value={settings.aiConcurrency}
              onChange={(e) =>
                update({ aiConcurrency: parseInt(e.target.value) })
              }
            >
              <option value="1">1 (lento, menos recursos)</option>
              <option value="2">2</option>
              <option value="3">3 (recomendado)</option>
              <option value="4">4</option>
              <option value="5">5</option>
              <option value="10">10 (rápido, más recursos)</option>
            </select>
          </div>
          <p className="setting-hint">
            Más hilos = más rápido, pero consume más API y recursos del sistema
          </p>
        </section>
      </div>

      <div className="settings-footer">
        <button className="btn btn-primary btn-full" onClick={handleSave}>
          {saved ? 'Saved!' : 'Save Settings'}
        </button>
      </div>
    </div>
  );
};
