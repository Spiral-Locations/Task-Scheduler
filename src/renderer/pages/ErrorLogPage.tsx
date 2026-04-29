import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSyncStore } from '../store/syncStore';
import type { UploadLogEntry } from '../../shared/types';

interface ErrorFile {
  id: string;
  file_name: string;
  local_path: string;
  error_message: string | null;
  created_at: string;
}

export const ErrorLogPage: React.FC = () => {
  const navigate = useNavigate();
  const { uploadLog } = useSyncStore();
  const [errorFiles, setErrorFiles] = useState<ErrorFile[]>([]);
  const [activeTab, setActiveTab] = useState<'log' | 'errors'>('log');

  useEffect(() => {
    loadErrors();
    const interval = setInterval(loadErrors, 5000);
    return () => clearInterval(interval);
  }, []);

  const loadErrors = async () => {
    try {
      const res = await (window as any).photosync.sync.getErrors();
      if (res.success) {
        setErrorFiles(res.results);
      }
    } catch { /* ignore */ }
  };

  const errorLogs = uploadLog.filter((e) => e.status === 'error');
  const allLogs = [...uploadLog].reverse();

  const formatTime = (ts: string) => {
    try {
      const d = new Date(ts);
      return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return ts;
    }
  };

  const statusIcon = (status: string) => {
    switch (status) {
      case 'success': return '✓';
      case 'error': return '✗';
      case 'skip': return '→';
      case 'info': return '•';
      default: return '·';
    }
  };

  const statusColor = (status: string) => {
    switch (status) {
      case 'success': return '#10B981';
      case 'error': return '#EF4444';
      case 'skip': return '#F59E0B';
      case 'info': return '#6B7280';
      default: return '#6B7280';
    }
  };

  return (
    <div className="page error-log-page">
      {/* Header */}
      <div className="sync-header">
        <button
          className="btn-icon"
          onClick={() => navigate('/sync')}
          title="Volver"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 10H5" />
            <path d="M10 15L5 10L10 5" />
          </svg>
        </button>
        <span className="sync-header-title">Log de actividad</span>
        <div style={{ width: 36 }} />
      </div>

      {/* Tabs */}
      <div className="file-tabs" style={{ marginBottom: 12 }}>
        <button
          className={`file-tab ${activeTab === 'log' ? 'active' : ''}`}
          onClick={() => setActiveTab('log')}
        >
          Todo ({allLogs.length})
        </button>
        <button
          className={`file-tab ${activeTab === 'errors' ? 'active' : ''}`}
          onClick={() => setActiveTab('errors')}
        >
          Errores ({errorFiles.length + errorLogs.length})
        </button>
      </div>

      {/* Content */}
      <div className="error-log-content">
        {activeTab === 'log' ? (
          allLogs.length === 0 ? (
            <div className="empty-state">
              <p>No hay actividad registrada</p>
            </div>
          ) : (
            <ul className="error-log-list">
              {allLogs.map((entry, i) => (
                <li key={i} className="error-log-entry">
                  <div className="error-log-entry-header">
                    <span
                      className="error-log-status-icon"
                      style={{ color: statusColor(entry.status) }}
                    >
                      {statusIcon(entry.status)}
                    </span>
                    <span className="error-log-filename">{entry.fileName}</span>
                    <span className="error-log-time">{formatTime(entry.timestamp)}</span>
                  </div>
                  <div className="error-log-message" style={{
                    color: entry.status === 'error' ? '#EF4444' : 'var(--color-text-secondary)',
                  }}>
                    {entry.message}
                  </div>
                  {entry.endpoint && (
                    <div className="error-log-endpoint">{entry.endpoint}</div>
                  )}
                </li>
              ))}
            </ul>
          )
        ) : (
          <>
            {/* DB error files */}
            {errorFiles.length > 0 && (
              <div className="error-section">
                <div className="error-section-title">
                  Archivos con error en base de datos ({errorFiles.length})
                </div>
                <ul className="error-log-list">
                  {errorFiles.map((file) => (
                    <li key={file.id} className="error-log-entry error-log-entry-error">
                      <div className="error-log-entry-header">
                        <span className="error-log-status-icon" style={{ color: '#EF4444' }}>✗</span>
                        <span className="error-log-filename">{file.file_name}</span>
                      </div>
                      <div className="error-log-message" style={{ color: '#EF4444' }}>
                        {file.error_message || 'Error desconocido'}
                      </div>
                      <div className="error-log-path">{file.local_path}</div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Session error logs */}
            {errorLogs.length > 0 && (
              <div className="error-section">
                <div className="error-section-title">
                  Errores de esta sesion ({errorLogs.length})
                </div>
                <ul className="error-log-list">
                  {errorLogs.map((entry, i) => (
                    <li key={i} className="error-log-entry error-log-entry-error">
                      <div className="error-log-entry-header">
                        <span className="error-log-status-icon" style={{ color: '#EF4444' }}>✗</span>
                        <span className="error-log-filename">{entry.fileName}</span>
                        <span className="error-log-time">{formatTime(entry.timestamp)}</span>
                      </div>
                      <div className="error-log-message" style={{ color: '#EF4444' }}>
                        {entry.message}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {errorFiles.length === 0 && errorLogs.length === 0 && (
              <div className="empty-state">
                <p>No hay errores</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
