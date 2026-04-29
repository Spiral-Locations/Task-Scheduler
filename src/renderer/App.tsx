import React, { useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import { LoginPage } from './pages/LoginPage';
import { FolderSelectPage } from './pages/FolderSelectPage';
import { SyncStatusPage } from './pages/SyncStatusPage';
import { SettingsPage } from './pages/SettingsPage';
import { SearchPage } from './pages/SearchPage';
import { ErrorLogPage } from './pages/ErrorLogPage';
import { BrowsePage } from './pages/BrowsePage';

/**
 * Main App component with routing.
 * Uses HashRouter (required for Electron file:// protocol).
 */
export const App: React.FC = () => {
  const { isAuthenticated, isLoading, initialize } = useAuthStore();

  useEffect(() => {
    initialize();
  }, [initialize]);

  if (isLoading) {
    return (
      <div className="app-loading">
        <div className="spinner" />
        <p>Loading PhotoSync...</p>
      </div>
    );
  }

  return (
    <HashRouter>
      <div className="app">
        <Routes>
          <Route
            path="/login"
            element={
              isAuthenticated ? <Navigate to="/sync" replace /> : <LoginPage />
            }
          />
          <Route
            path="/folder"
            element={
              isAuthenticated ? <FolderSelectPage /> : <Navigate to="/login" replace />
            }
          />
          <Route
            path="/sync"
            element={
              isAuthenticated ? <SyncStatusPage /> : <Navigate to="/login" replace />
            }
          />
          <Route
            path="/search"
            element={
              isAuthenticated ? <SearchPage /> : <Navigate to="/login" replace />
            }
          />
          <Route
            path="/errors"
            element={
              isAuthenticated ? <ErrorLogPage /> : <Navigate to="/login" replace />
            }
          />
          <Route
            path="/browse"
            element={
              isAuthenticated ? <BrowsePage /> : <Navigate to="/login" replace />
            }
          />
          <Route
            path="/settings"
            element={
              isAuthenticated ? <SettingsPage /> : <Navigate to="/login" replace />
            }
          />
          <Route
            path="*"
            element={<Navigate to={isAuthenticated ? '/sync' : '/login'} replace />}
          />
        </Routes>
      </div>
    </HashRouter>
  );
};
