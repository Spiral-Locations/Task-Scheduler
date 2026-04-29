import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSyncStore } from '../store/syncStore';
import { useAuthStore } from '../store/authStore';
import type { AppSettings } from '../../shared/types';

interface LogEntry {
  id: string;
  timestamp: string;
  type: 'info' | 'success' | 'error' | 'warning';
  message: string;
}

interface Stats {
  total: number;
  synced: number;
  pending: number;
  aiTagged: number;
  aiPending: number;
  errors: number;
}

export const SyncStatusPage: React.FC = () => {
  const navigate = useNavigate();
  const { logout } = useAuthStore();
  const sync = useSyncStore();

  const [hasFolder, setHasFolder] = useState(false);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [currentPhase, setCurrentPhase] = useState<string>('idle');
  const [currentFile, setCurrentFile] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stats, setStats] = useState<Stats>({
    total: 0,
    synced: 0,
    pending: 0,
    aiTagged: 0,
    aiPending: 0,
    errors: 0,
  });
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);

  const logsEndRef = useRef<HTMLDivElement>(null);
  const errorCount = useRef(0);

  // Add log entry
  const addLog = (type: LogEntry['type'], message: string) => {
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random()}`,
      timestamp: new Date().toLocaleTimeString(),
      type,
      message,
    };
    setLogs(prev => [...prev.slice(-100), entry]); // Keep last 100 logs
  };

  // Scroll logs to bottom
  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  // Initialize
  useEffect(() => {
    sync.initialize();

    window.photosync.settings.get().then((s: AppSettings) => {
      setAppSettings(s);
      if (s?.watchFolder) {
        setHasFolder(true);
        setFolderPath(s.watchFolder);
      }
    }).catch(() => {});

    // Restore syncing state from global store on mount
    const activePhases = ['cataloging', 'uploading', 'tagging', 'embeddings'];
    if (activePhases.includes(sync.phase)) {
      setIsSyncing(true);
      setCurrentPhase(sync.phase);
    }

    refreshStats();
    const interval = setInterval(refreshStats, 3000);
    return () => clearInterval(interval);
  }, []);

  // Listen to sync state changes
  useEffect(() => {
    if (sync.phaseMessage && sync.phaseMessage !== currentPhase) {
      addLog('info', sync.phaseMessage);
    }
    if (sync.currentFile && sync.currentFile !== currentFile) {
      setCurrentFile(sync.currentFile);
    }
    setCurrentPhase(sync.phase);

    // Keep isSyncing in sync with global phase
    const activePhases = ['cataloging', 'uploading', 'tagging', 'embeddings'];
    if (activePhases.includes(sync.phase)) {
      setIsSyncing(true);
    } else if (sync.phase === 'idle' || sync.phase === 'done') {
      // Only set to false when explicitly idle/done (not on initial mount)
      if (isSyncing) {
        setIsSyncing(false);
      }
    }
  }, [sync.phase, sync.phaseMessage, sync.currentFile]);

  // Listen to upload logs
  useEffect(() => {
    const unsubscribe = window.photosync.sync.onUploadLog((entry: any) => {
      if (entry.status === 'success') {
        // Show the full message which includes details (e.g., "IA 15/100: 12 tags, 1543 tokens — foto.jpg")
        addLog('success', entry.message || entry.fileName);
      } else if (entry.status === 'error') {
        addLog('error', `${entry.fileName}: ${entry.message}`);
        errorCount.current++;
        setStats(prev => ({ ...prev, errors: errorCount.current }));
      } else if (entry.status === 'skip') {
        addLog('warning', `${entry.fileName} (skip)`);
      } else if (entry.status === 'info') {
        addLog('info', entry.message);
      }
      refreshStats();
    });
    return unsubscribe;
  }, []);

  const refreshStats = async () => {
    try {
      const res = await window.photosync.sync.getCatalogCounts();
      if (res.success) {
        setStats(prev => ({
          total: res.total || 0,
          synced: (res.total || 0) - (res.nonUploaded || 0),
          pending: res.nonUploaded || 0,
          aiTagged: res.aiTagged || 0,
          aiPending: res.aiPending || 0,
          errors: prev.errors,
        }));
      }
    } catch { /* ignore */ }
  };

  const handleSync = async () => {
    if (isSyncing) return;

    setIsSyncing(true);
    errorCount.current = 0;
    setStats(prev => ({ ...prev, errors: 0 }));
    setLogs([]);

    try {
      // 1. Catalog
      addLog('info', '📂 Iniciando catalogación...');
      setCurrentPhase('cataloging');
      await (window as any).photosync.sync.catalog();

      // Wait a bit for catalog to complete
      await new Promise(resolve => setTimeout(resolve, 2000));
      addLog('success', '✓ Catalogación completada');
      await refreshStats();

      // 2. Upload
      addLog('info', '☁️ Iniciando subida de archivos...');
      setCurrentPhase('uploading');
      await (window as any).photosync.sync.uploadOnly();

      // Wait for uploads to complete
      let uploading = true;
      while (uploading) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        await refreshStats();
        const state = sync.getState();
        if (state.status === 'watching' || state.status === 'idle' || state.phase === 'done') {
          uploading = false;
        }
      }
      addLog('success', '✓ Subida completada');

      // 3. AI Tagging
      const aiConcurrency = appSettings?.aiConcurrency || 3;
      addLog('info', `🤖 Iniciando etiquetado IA (${aiConcurrency} hilos)...`);
      setCurrentPhase('tagging');
      await (window as any).photosync.sync.processAI(aiConcurrency);

      // Wait for AI to complete
      let tagging = true;
      while (tagging) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        await refreshStats();
        if (stats.aiPending === 0) {
          tagging = false;
        }
        // Check if still processing
        const res = await window.photosync.sync.getCatalogCounts();
        if (res.success && res.aiPending === 0) {
          tagging = false;
        }
      }
      addLog('success', '✓ Etiquetado IA completado');

      // 4. Embeddings
      addLog('info', `🧠 Generando embeddings (${aiConcurrency} hilos)...`);
      setCurrentPhase('embeddings');
      await (window as any).photosync.sync.processEmbeddings(aiConcurrency);

      await new Promise(resolve => setTimeout(resolve, 2000));
      addLog('success', '✓ Embeddings completados');

      // 5. Sync tag embeddings with server
      addLog('info', '🏷️ Sincronizando tag embeddings con el servidor...');
      try {
        const tagResult = await (window as any).photosync.api.syncTagEmbeddings();
        if (tagResult.success) {
          addLog('success', '✓ Tag embeddings sincronizados');
        } else {
          addLog('warning', `Tag embeddings: ${tagResult.error}`);
        }
      } catch (tagErr: any) {
        addLog('warning', `Tag embeddings: ${tagErr.message}`);
      }

      // Done
      setCurrentPhase('done');
      addLog('success', '🎉 Sincronización completa');

    } catch (err: any) {
      addLog('error', `Error: ${err.message}`);
    } finally {
      setIsSyncing(false);
      setCurrentPhase('idle');
      setCurrentFile(null);
      await refreshStats();
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const handleSelectFolder = async () => {
    const result = await window.photosync.sync.selectFolder();
    if (result.success && result.folderPath) {
      setHasFolder(true);
      setFolderPath(result.folderPath);
      await window.photosync.settings.save({ watchFolder: result.folderPath });

      // Auto-trigger reassign to update local paths
      try {
        addLog('info', '🔄 Reasignando rutas automáticamente...');
        const reassignResult = await (window as any).photosync.sync.reassign(result.folderPath);
        if (reassignResult.success) {
          addLog('success', `✓ Reasignados: ${reassignResult.matched} de ${reassignResult.scanned}`);
          if (reassignResult.notFound > 0) {
            addLog('warning', `${reassignResult.notFound} archivos no encontrados en BBDD`);
          }
        }
      } catch (err: any) {
        addLog('warning', `Reasignación: ${err.message}`);
      }
    }
  };

  const handleProcessAI = async () => {
    if (isSyncing) return;

    setIsSyncing(true);
    errorCount.current = 0;
    setStats(prev => ({ ...prev, errors: 0 }));

    try {
      // AI Tagging
      const aiConcurrency = appSettings?.aiConcurrency || 3;
      addLog('info', `🤖 Iniciando etiquetado IA (${aiConcurrency} hilos)...`);
      setCurrentPhase('tagging');
      await (window as any).photosync.sync.processAI(aiConcurrency);

      // Wait for AI to complete
      let tagging = true;
      while (tagging) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        await refreshStats();
        const res = await window.photosync.sync.getCatalogCounts();
        if (res.success && res.aiPending === 0) {
          tagging = false;
        }
      }
      addLog('success', '✓ Etiquetado IA completado');

      // Embeddings
      addLog('info', `🧠 Generando embeddings (${aiConcurrency} hilos)...`);
      setCurrentPhase('embeddings');
      await (window as any).photosync.sync.processEmbeddings(aiConcurrency);

      await new Promise(resolve => setTimeout(resolve, 2000));
      addLog('success', '✓ Embeddings completados');

      // Sync tag embeddings with server
      addLog('info', '🏷️ Sincronizando tag embeddings con el servidor...');
      try {
        const tagResult = await (window as any).photosync.api.syncTagEmbeddings();
        if (tagResult.success) {
          addLog('success', '✓ Tag embeddings sincronizados');
        } else {
          addLog('warning', `Tag embeddings: ${tagResult.error}`);
        }
      } catch (tagErr: any) {
        addLog('warning', `Tag embeddings: ${tagErr.message}`);
      }

      // Done
      setCurrentPhase('done');
      addLog('success', '🎉 Procesamiento IA completo');

    } catch (err: any) {
      addLog('error', `Error: ${err.message}`);
    } finally {
      setIsSyncing(false);
      setCurrentPhase('idle');
      setCurrentFile(null);
      await refreshStats();
    }
  };

  const handleTagEmbeddings = async () => {
    if (isSyncing) return;

    setIsSyncing(true);
    addLog('info', '🏷️ Sincronizando tag embeddings con el servidor...');

    try {
      const result = await (window as any).photosync.api.syncTagEmbeddings();

      if (!result.success) {
        throw new Error(result.error || 'Unknown error');
      }

      addLog('success', `✓ Tag embeddings sincronizados: ${JSON.stringify(result.data)}`);
    } catch (err: any) {
      addLog('error', `Error sincronizando tag embeddings: ${err.message}`);
    } finally {
      setIsSyncing(false);
    }
  };

  const getPhaseIcon = () => {
    switch (currentPhase) {
      case 'cataloging': return '📂';
      case 'uploading': return '☁️';
      case 'tagging': return '🤖';
      case 'embeddings': return '🧠';
      case 'done': return '✅';
      default: return '⏸️';
    }
  };

  const getPhaseLabel = () => {
    switch (currentPhase) {
      case 'cataloging': return 'Catalogando...';
      case 'uploading': return 'Subiendo...';
      case 'tagging': return 'Etiquetando IA...';
      case 'embeddings': return 'Generando embeddings...';
      case 'done': return 'Completado';
      default: return 'En espera';
    }
  };

  return (
    <div className="page sync-page-v2">
      {/* Header */}
      <header className="sync-header-v2">
        <div className="header-left">
          <span className="app-title">PhotoSync</span>
        </div>
        <div className="header-actions">
          <button className="btn-icon" onClick={() => navigate('/settings')} title="Ajustes">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
              <circle cx="10" cy="10" r="3" />
              <path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4" />
            </svg>
          </button>
          <button className="btn-icon" onClick={handleLogout} title="Cerrar sesión">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M7 19H3a1 1 0 01-1-1V2a1 1 0 011-1h4M14 15l5-5-5-5M19 10H7" />
            </svg>
          </button>
        </div>
      </header>

      {/* Stats Cards */}
      <div className="stats-grid">
        <div className="stat-card stat-total">
          <span className="stat-value">{stats.total}</span>
          <span className="stat-label">Total</span>
        </div>
        <div className="stat-card stat-synced">
          <span className="stat-value">{stats.synced}</span>
          <span className="stat-label">Subidos</span>
        </div>
        <div className="stat-card stat-pending">
          <span className="stat-value">{stats.pending}</span>
          <span className="stat-label">Pendientes</span>
        </div>
        <div className="stat-card stat-ai">
          <span className="stat-value">{stats.aiTagged}</span>
          <span className="stat-label">Con IA</span>
        </div>
        <div className="stat-card stat-ai-pending">
          <span className="stat-value">{stats.aiPending}</span>
          <span className="stat-label">Sin IA</span>
        </div>
        {stats.errors > 0 && (
          <div className="stat-card stat-errors">
            <span className="stat-value">{stats.errors}</span>
            <span className="stat-label">Errores</span>
          </div>
        )}
      </div>

      {/* Current Activity */}
      {isSyncing && (
        <div className="current-activity">
          <div className="activity-indicator">
            <span className="activity-icon">{getPhaseIcon()}</span>
            <span className="activity-phase">{getPhaseLabel()}</span>
          </div>
          {currentFile && (
            <div className="activity-file">{currentFile}</div>
          )}
          <div className="activity-spinner" />
        </div>
      )}

      {/* Folder Info */}
      {hasFolder && folderPath && (
        <div className="folder-info">
          <span className="folder-icon">📁</span>
          <span className="folder-path">{folderPath}</span>
          <button className="btn-link" onClick={handleSelectFolder}>Cambiar</button>
        </div>
      )}

      {/* Log Panel */}
      <div className="log-panel">
        <div className="log-header">
          <span>Actividad</span>
          {logs.length > 0 && (
            <button className="btn-link" onClick={() => setLogs([])}>Limpiar</button>
          )}
        </div>
        <div className="log-content">
          {logs.length === 0 ? (
            <div className="log-empty">
              Sin actividad reciente
            </div>
          ) : (
            logs.map(log => (
              <div key={log.id} className={`log-entry log-${log.type}`}>
                <span className="log-time">{log.timestamp}</span>
                <span className="log-message">{log.message}</span>
              </div>
            ))
          )}
          <div ref={logsEndRef} />
        </div>
      </div>

      {/* Bottom Actions */}
      <div className="bottom-actions">
        {!hasFolder ? (
          <button className="btn btn-primary btn-large" onClick={handleSelectFolder}>
            Seleccionar Carpeta
          </button>
        ) : (
          <>
            <button
              className={`btn btn-sync btn-large ${isSyncing ? 'syncing' : ''}`}
              onClick={handleSync}
              disabled={isSyncing}
            >
              {isSyncing ? (
                <>
                  <span className="btn-spinner" />
                  Sincronizando...
                </>
              ) : (
                'Sincronizar'
              )}
            </button>
            <button
              className="btn btn-secondary"
              onClick={handleProcessAI}
              disabled={isSyncing}
              title="Procesar etiquetado IA y embeddings"
            >
              Procesar IA
            </button>
            <button
              className="btn btn-secondary"
              onClick={handleTagEmbeddings}
              disabled={isSyncing}
              title="Sincronizar tag embeddings con el servidor"
            >
              Tag embeddings
            </button>
          </>
        )}
      </div>
    </div>
  );
};
