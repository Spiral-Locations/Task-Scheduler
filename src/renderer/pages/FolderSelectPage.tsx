import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useSyncStore } from '../store/syncStore';

export const FolderSelectPage: React.FC = () => {
  const navigate = useNavigate();
  const { selectFolder, start, watchFolder } = useSyncStore();

  const handleSelectFolder = async () => {
    const folder = await selectFolder();
    if (folder) {
      // Folder selected, user can now start sync
    }
  };

  const handleStartSync = async () => {
    // Navigate to sync page immediately so user sees progress
    navigate('/sync');
    await start();
  };

  return (
    <div className="page folder-page">
      <div className="folder-container">
        <h2>Select Folder to Sync</h2>
        <p className="description">
          Choose a folder containing your photos. PhotoSync will watch this
          folder and automatically upload new and changed photos.
        </p>

        <div className="folder-selector">
          <button
            className="btn btn-outline btn-full folder-btn"
            onClick={handleSelectFolder}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
            </svg>
            {watchFolder ? 'Change Folder' : 'Select Folder'}
          </button>

          {watchFolder && (
            <div className="selected-folder">
              <span className="folder-path">{watchFolder}</span>
            </div>
          )}
        </div>

        <div className="info-box">
          <h3>What happens next?</h3>
          <ul>
            <li>All existing photos will be uploaded</li>
            <li>New photos added to this folder are synced automatically</li>
            <li>Photos are optimized to 1920x1080 max before uploading</li>
            <li>AI will tag your photos for easy searching</li>
            <li>Original directory structure is preserved</li>
          </ul>
        </div>

        <button
          className="btn btn-primary btn-full"
          onClick={handleStartSync}
          disabled={!watchFolder}
        >
          Start Syncing
        </button>
      </div>
    </div>
  );
};
