import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import watermarkSrc from '../assets/watermark.png';

interface StorageEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  lastModified: string;
}

const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp',
  '.tiff', '.tif', '.heic', '.avif', '.svg',
]);

const IMAGES_PER_PAGE = 25;

export const BrowsePage: React.FC = () => {
  const navigate = useNavigate();
  const [currentPath, setCurrentPath] = useState('');
  const [entries, setEntries] = useState<StorageEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cdnBase, setCdnBase] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxName, setLightboxName] = useState('');
  const [lightboxIndex, setLightboxIndex] = useState(-1);
  const [page, setPage] = useState(0);
  const [fileMeta, setFileMeta] = useState<Record<string, { width: number | null; height: number | null; file_size: number; caption_es: string | null; ai_categories_es: string | null }>>({});

  // Get CDN base URL once
  useEffect(() => {
    (window as any).photosync.browse.getCdnBase().then((res: any) => {
      if (res.success) setCdnBase(res.cdnBase);
    });
  }, []);

  // Load directory contents
  useEffect(() => {
    setPage(0);
    loadDirectory(currentPath);
  }, [currentPath]);

  // Fetch DB metadata (dimensions) for image entries
  useEffect(() => {
    const images = entries.filter((e) => !e.isDirectory && isImage(e.name));
    if (images.length === 0) return;
    const remotePaths = images.map((img) => {
      return currentPath ? `${currentPath}/${img.name}` : img.name;
    });
    (window as any).photosync.browse.getFileMeta(remotePaths).then((res: any) => {
      if (res.success) setFileMeta(res.meta);
    }).catch(() => {});
  }, [entries, currentPath]);

  // Close lightbox on Escape, navigate with arrows
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxUrl(null);
      if (!lightboxUrl) return;
      const allImages = getImageEntries();
      if (e.key === 'ArrowRight' && lightboxIndex < allImages.length - 1) {
        openLightboxByGlobalIndex(lightboxIndex + 1);
      } else if (e.key === 'ArrowLeft' && lightboxIndex > 0) {
        openLightboxByGlobalIndex(lightboxIndex - 1);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [lightboxUrl, lightboxIndex, entries]);

  const loadDirectory = async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await (window as any).photosync.browse.list(path);
      if (res.success) {
        const sorted = res.entries.sort((a: StorageEntry, b: StorageEntry) => {
          if (a.isDirectory && !b.isDirectory) return -1;
          if (!a.isDirectory && b.isDirectory) return 1;
          return a.name.localeCompare(b.name);
        });
        setEntries(sorted);
      } else {
        setError(res.error || 'Error al cargar carpeta');
      }
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  };

  const navigateToFolder = (entry: StorageEntry) => {
    const fullPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
    setCurrentPath(fullPath);
  };

  const goUp = () => {
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    setCurrentPath(parts.join('/'));
  };

  const isImage = (name: string): boolean => {
    const ext = '.' + name.split('.').pop()?.toLowerCase();
    return IMAGE_EXTENSIONS.has(ext);
  };

  const getImageEntries = (): StorageEntry[] => {
    return entries.filter((e) => !e.isDirectory && isImage(e.name));
  };

  const getCdnUrl = (entry: StorageEntry): string => {
    const fullPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
    return `${cdnBase}/${fullPath}`;
  };

  const getThumbnailUrl = (entry: StorageEntry): string => {
    return getCdnUrl(entry) + '?width=300&height=300';
  };

  const openLightboxByGlobalIndex = (globalIdx: number) => {
    const allImages = getImageEntries();
    const entry = allImages[globalIdx];
    if (!entry) return;
    // Switch page if needed
    const targetPage = Math.floor(globalIdx / IMAGES_PER_PAGE);
    if (targetPage !== page) setPage(targetPage);
    setLightboxUrl(getCdnUrl(entry));
    setLightboxName(entry.name);
    setLightboxIndex(globalIdx);
  };

  const openLightbox = (globalIdx: number) => {
    openLightboxByGlobalIndex(globalIdx);
  };

  const allImages = getImageEntries();
  const folders = entries.filter((e) => e.isDirectory);
  const totalPages = Math.ceil(allImages.length / IMAGES_PER_PAGE);
  const pagedImages = allImages.slice(page * IMAGES_PER_PAGE, (page + 1) * IMAGES_PER_PAGE);
  const breadcrumbs = currentPath ? currentPath.split('/').filter(Boolean) : [];

  const formatSize = (bytes: number): string => {
    if (bytes === 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getRemotePath = (entry: StorageEntry): string => {
    return currentPath ? `${currentPath}/${entry.name}` : entry.name;
  };

  const openImagePopup = (entry: StorageEntry) => {
    const url = getCdnUrl(entry);
    const meta = fileMeta[getRemotePath(entry)];
    const metaStr = getEntryMeta(entry);
    let categories: string[] = [];
    if (meta?.ai_categories_es) {
      try {
        const parsed = JSON.parse(meta.ai_categories_es);
        if (Array.isArray(parsed)) categories = parsed;
      } catch {}
    }
    (window as any).photosync.imageDetail.open({
      imageUrl: url,
      fileName: decodeURIComponent(entry.name),
      meta: metaStr || undefined,
      caption: meta?.caption_es || undefined,
      categories,
    });
  };

  const getEntryMeta = (entry: StorageEntry): string => {
    const parts: string[] = [];
    const meta = fileMeta[getRemotePath(entry)];
    if (meta?.width && meta?.height) {
      parts.push(`${meta.width}×${meta.height}`);
    }
    const size = entry.size || meta?.file_size || 0;
    if (size > 0) parts.push(formatSize(size));
    return parts.join(' · ');
  };

  return (
    <div className="page browse-page">
      {/* Header */}
      <div className="sync-header">
        <button className="btn-icon" onClick={() => navigate('/sync')} title="Volver">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 10H5" />
            <path d="M10 15L5 10L10 5" />
          </svg>
        </button>
        <span className="sync-header-title">Explorar Fotos</span>
        <div style={{ width: 36 }} />
      </div>

      {/* Breadcrumbs */}
      <div className="browse-breadcrumbs">
        <button
          className={`browse-crumb ${currentPath === '' ? 'active' : ''}`}
          onClick={() => setCurrentPath('')}
        >
          Raiz
        </button>
        {breadcrumbs.map((part, i) => {
          const path = breadcrumbs.slice(0, i + 1).join('/');
          return (
            <React.Fragment key={i}>
              <span className="browse-crumb-sep">/</span>
              <button
                className={`browse-crumb ${i === breadcrumbs.length - 1 ? 'active' : ''}`}
                onClick={() => setCurrentPath(path)}
              >
                {decodeURIComponent(part)}
              </button>
            </React.Fragment>
          );
        })}
      </div>

      {/* Content */}
      {loading && (
        <div className="empty-state"><div className="spinner" /></div>
      )}

      {error && (
        <div className="empty-state"><p style={{ color: '#EF4444' }}>{error}</p></div>
      )}

      {!loading && !error && (
        <>
          {/* Folders */}
          {folders.length > 0 && (
            <div className="browse-folders">
              {currentPath !== '' && (
                <button className="browse-folder-item" onClick={goUp}>
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="#9CA3AF" strokeWidth="1.5">
                    <path d="M10 15V5M5 10l5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>. .</span>
                </button>
              )}
              {folders.map((folder) => (
                <button
                  key={folder.name}
                  className="browse-folder-item"
                  onClick={() => navigateToFolder(folder)}
                >
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="#F59E0B" stroke="#D97706" strokeWidth="1">
                    <path d="M2 5a1 1 0 011-1h4.586a1 1 0 01.707.293L9.707 5.707A1 1 0 0010.414 6H17a1 1 0 011 1v8a1 1 0 01-1 1H3a1 1 0 01-1-1V5z" />
                  </svg>
                  <span>{decodeURIComponent(folder.name)}</span>
                </button>
              ))}
            </div>
          )}

          {/* Image grid */}
          {pagedImages.length > 0 && (
            <div className="browse-grid">
              {pagedImages.map((img, idx) => {
                const globalIdx = page * IMAGES_PER_PAGE + idx;
                return (
                  <div
                    key={img.name}
                    className="browse-grid-item"
                    onClick={() => openImagePopup(img)}
                    title={`${decodeURIComponent(img.name)} (${formatSize(img.size)})`}
                  >
                    <img
                      src={getThumbnailUrl(img)}
                      alt={img.name}
                      className="browse-grid-img"
                      loading="lazy"
                    />
                    <div className="browse-grid-overlay">
                      <span className="browse-grid-name">{decodeURIComponent(img.name)}</span>
                      {getEntryMeta(img) && (
                        <span className="browse-grid-meta">{getEntryMeta(img)}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="browse-pagination">
              <button
                className="browse-page-btn"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                Anterior
              </button>
              <span className="browse-page-info">
                Pagina {page + 1} de {totalPages} ({allImages.length} imagenes)
              </span>
              <button
                className="browse-page-btn"
                disabled={page >= totalPages - 1}
                onClick={() => setPage(page + 1)}
              >
                Siguiente
              </button>
            </div>
          )}

          {/* Empty */}
          {folders.length === 0 && allImages.length === 0 && (
            <div className="empty-state">
              <p>Carpeta vacia</p>
            </div>
          )}

          {/* Summary */}
          {(folders.length > 0 || allImages.length > 0) && totalPages <= 1 && (
            <div className="browse-summary">
              {folders.length > 0 && <span>{folders.length} carpeta{folders.length !== 1 ? 's' : ''}</span>}
              {folders.length > 0 && allImages.length > 0 && <span> · </span>}
              {allImages.length > 0 && <span>{allImages.length} imagen{allImages.length !== 1 ? 'es' : ''}</span>}
            </div>
          )}
        </>
      )}

      {/* Lightbox */}
      {lightboxUrl && (
        <div className="lightbox-overlay" onClick={() => setLightboxUrl(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <button className="lightbox-close" onClick={() => setLightboxUrl(null)}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 6L18 18M18 6L6 18" />
              </svg>
            </button>

            {/* Nav arrows */}
            {lightboxIndex > 0 && (
              <button
                className="lightbox-nav lightbox-nav-prev"
                onClick={() => openLightboxByGlobalIndex(lightboxIndex - 1)}
              >
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 6L9 14L17 22" />
                </svg>
              </button>
            )}
            {lightboxIndex < allImages.length - 1 && (
              <button
                className="lightbox-nav lightbox-nav-next"
                onClick={() => openLightboxByGlobalIndex(lightboxIndex + 1)}
              >
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 6L19 14L11 22" />
                </svg>
              </button>
            )}

            <div className="lightbox-image-wrap">
              <img
                src={lightboxUrl}
                className="lightbox-image"
                alt={lightboxName}
              />
              <img src={watermarkSrc} className="lightbox-watermark" alt="" />
            </div>

            <div className="lightbox-info">
              <span className="lightbox-filename">{decodeURIComponent(lightboxName)}</span>
              {lightboxIndex >= 0 && allImages[lightboxIndex] && getEntryMeta(allImages[lightboxIndex]) && (
                <span className="lightbox-meta">{getEntryMeta(allImages[lightboxIndex])}</span>
              )}
              {lightboxIndex >= 0 && allImages[lightboxIndex] && (() => {
                const meta = fileMeta[getRemotePath(allImages[lightboxIndex])];
                if (!meta) return null;
                return (
                  <>
                    {meta.caption_es && (
                      <span className="lightbox-caption">{meta.caption_es}</span>
                    )}
                    {meta.ai_categories_es && (() => {
                      try {
                        const cats = JSON.parse(meta.ai_categories_es);
                        if (Array.isArray(cats) && cats.length > 0) {
                          return (
                            <div className="lightbox-tags">
                              {cats.map((cat: string, i: number) => (
                                <span key={i} className="lightbox-tag">{cat}</span>
                              ))}
                            </div>
                          );
                        }
                      } catch {}
                      return null;
                    })()}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
