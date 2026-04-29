import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import watermarkSrc from '../assets/watermark.png';

type SearchMode = 'text' | 'similar';

interface FileResult {
  id: string;
  file_name: string;
  bunny_view_url: string | null;
  ai_categories: string | null;
  ai_categories_es: string | null;
  caption: string | null;
  caption_es: string | null;
  local_path: string;
  synced_at: string | null;
  file_size: number;
  width: number | null;
  height: number | null;
  shared?: number;
  total?: number;
}

export const SearchPage: React.FC = () => {
  const navigate = useNavigate();
  const [mode, setMode] = useState<SearchMode>('text');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FileResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [literal, setLiteral] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // For "similar" mode: list of uploaded files to pick from
  const [uploadedFiles, setUploadedFiles] = useState<FileResult[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileResult | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  // Lightbox state
  const [lightboxFile, setLightboxFile] = useState<FileResult | null>(null);

  // Load uploaded files when switching to similar mode
  useEffect(() => {
    if (mode === 'similar' && uploadedFiles.length === 0) {
      window.photosync.sync.getUploaded().then((res: any) => {
        if (res.success) setUploadedFiles(res.results);
      });
    }
  }, [mode]);

  // Close lightbox on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxFile(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  const PAGE_SIZE = 50;

  const handleTextSearch = async () => {
    if (!query.trim()) return;
    setLoading(true);
    setSearched(true);
    setHasMore(false);
    try {
      const searchQuery = literal ? `"${query.trim()}"` : query.trim();
      const res = await window.photosync.sync.searchByText(searchQuery, 0);
      const items = res.success ? res.results : [];
      setResults(items);
      setHasMore(items.length >= PAGE_SIZE);
    } catch {
      setResults([]);
    }
    setLoading(false);
  };

  const handleLoadMore = async () => {
    setLoadingMore(true);
    try {
      const searchQuery = literal ? `"${query.trim()}"` : query.trim();
      const res = await window.photosync.sync.searchByText(searchQuery, results.length);
      const items = res.success ? res.results : [];
      setResults(prev => [...prev, ...items]);
      setHasMore(items.length >= PAGE_SIZE);
    } catch {
      setHasMore(false);
    }
    setLoadingMore(false);
  };

  // State for external file search
  const [externalPath, setExternalPath] = useState<string | null>(null);

  const handleExternalImageSearch = async () => {
    const res = await (window as any).photosync.sync.selectImage();
    if (!res.success || !res.path) return;
    setExternalPath(res.path);
    setSelectedFile(null);
    setShowPicker(false);
    setLoading(true);
    setSearched(true);
    try {
      const searchRes = await (window as any).photosync.sync.searchByImage(res.path);
      setResults(searchRes.success ? searchRes.results : []);
    } catch {
      setResults([]);
    }
    setLoading(false);
  };

  const handleSimilarSearch = async (file: FileResult) => {
    setSelectedFile(file);
    setExternalPath(null);
    setShowPicker(false);
    setLoading(true);
    setSearched(true);
    try {
      const res = await window.photosync.sync.findSimilar(file.id);
      setResults(res.success ? res.results : []);
    } catch {
      setResults([]);
    }
    setLoading(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleTextSearch();
  };

  const parseCategories = (json: string | null): string[] => {
    if (!json) return [];
    try {
      const arr = JSON.parse(json);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  };

  // Always prefer Spanish categories, fall back to English
  const getCategories = (file: FileResult): string[] => {
    const es = parseCategories(file.ai_categories_es);
    if (es.length > 0) return es;
    return parseCategories(file.ai_categories);
  };

  const getCaption = (file: FileResult): string | null => {
    return file.caption_es || file.caption || null;
  };

  const getImageUrl = (file: FileResult): string | null => {
    if (file.bunny_view_url) return file.bunny_view_url;
    if (file.local_path) return 'local-photo://file/' + encodeURIComponent(file.local_path);
    return null;
  };

  const openImagePopup = (file: FileResult) => {
    const url = getImageUrl(file);
    if (!url) return;
    (window as any).photosync.imageDetail.open({
      imageUrl: url,
      fileName: file.file_name,
      meta: formatMeta(file),
      caption: getCaption(file) || undefined,
      categories: getCategories(file),
    });
  };

  const formatSize = (bytes: number): string => {
    if (!bytes || bytes === 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatDimensions = (file: FileResult): string | null => {
    if (file.width && file.height) return `${file.width}×${file.height}`;
    return null;
  };

  const formatMeta = (file: FileResult): string => {
    const parts: string[] = [];
    const dims = formatDimensions(file);
    if (dims) parts.push(dims);
    const size = formatSize(file.file_size);
    if (size) parts.push(size);
    return parts.join(' · ');
  };

  const resetSearch = () => {
    setResults([]);
    setSearched(false);
    setSelectedFile(null);
    setExternalPath(null);
    setQuery('');
    setHasMore(false);
  };

  // Navigate lightbox with arrow keys
  useEffect(() => {
    if (!lightboxFile || results.length === 0) return;
    const handleNav = (e: KeyboardEvent) => {
      const idx = results.findIndex((r) => r.id === lightboxFile.id);
      if (e.key === 'ArrowRight' && idx < results.length - 1) {
        setLightboxFile(results[idx + 1]);
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        setLightboxFile(results[idx - 1]);
      }
    };
    window.addEventListener('keydown', handleNav);
    return () => window.removeEventListener('keydown', handleNav);
  }, [lightboxFile, results]);

  const placeholderSvg = (size: number) => (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill="none" stroke="#9CA3AF" strokeWidth="1.5">
      <rect x="2" y="2" width={size - 4} height={size - 4} rx="2" />
      <circle cx={size * 0.35} cy={size * 0.4} r={size * 0.1} />
      <path d={`M${size - 2} ${size * 0.7}L${size * 0.65} ${size * 0.45}L${size * 0.3} ${size * 0.8}`} />
    </svg>
  );

  return (
    <div className="page search-page">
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
        <span className="sync-header-title">Buscar Fotos</span>
        <div style={{ width: 36 }} />
      </div>

      {/* Mode tabs */}
      <div className="search-tabs">
        <button
          className={`search-tab ${mode === 'text' ? 'active' : ''}`}
          onClick={() => { setMode('text'); resetSearch(); }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="7" cy="7" r="5" />
            <path d="M14 14L11 11" />
          </svg>
          Buscar por texto
        </button>
        <button
          className={`search-tab ${mode === 'similar' ? 'active' : ''}`}
          onClick={() => { setMode('similar'); resetSearch(); }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="1" y="1" width="6" height="6" rx="1" />
            <rect x="9" y="1" width="6" height="6" rx="1" />
            <rect x="1" y="9" width="6" height="6" rx="1" />
            <rect x="9" y="9" width="6" height="6" rx="1" />
          </svg>
          Similares
        </button>
      </div>

      {/* Search input area */}
      {mode === 'text' && (
        <div className="search-input-area">
          <div className="search-input-row">
            <input
              type="text"
              className="search-input"
              placeholder="Buscar por etiqueta, categoria, descripcion, archivo..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              autoFocus
            />
            <button className="btn btn-primary search-btn" onClick={handleTextSearch} disabled={loading || !query.trim()}>
              {loading ? 'Buscando...' : 'Buscar'}
            </button>
          </div>
          <label className="search-literal-check">
            <input
              type="checkbox"
              checked={literal}
              onChange={(e) => setLiteral(e.target.checked)}
            />
            <span>Literal</span>
          </label>
        </div>
      )}

      {mode === 'similar' && (
        <div className="search-similar-controls">
          {selectedFile ? (
            <div className="selected-source">
              {getImageUrl(selectedFile) ? (
                <img src={getImageUrl(selectedFile)!} className="selected-source-thumb" alt="" />
              ) : (
                <div className="selected-source-thumb selected-source-thumb-placeholder">
                  {placeholderSvg(36)}
                </div>
              )}
              <div className="selected-source-info">
                <span className="selected-source-name">{selectedFile.file_name}</span>
                <span className="selected-source-cats">
                  {getCategories(selectedFile).slice(0, 5).join(', ') || 'Sin categorias'}
                </span>
              </div>
              <button className="btn btn-outline btn-sm" onClick={() => setShowPicker(true)}>
                Cambiar
              </button>
            </div>
          ) : externalPath ? (
            <div className="selected-source">
              <img
                src={'local-photo://file/' + encodeURIComponent(externalPath)}
                className="selected-source-thumb"
                alt=""
              />
              <div className="selected-source-info">
                <span className="selected-source-name">{externalPath.split(/[/\\]/).pop()}</span>
                <span className="selected-source-cats">Archivo externo (embeddings)</span>
              </div>
              <button className="btn btn-outline btn-sm" onClick={handleExternalImageSearch}>
                Cambiar
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-outline" style={{ flex: 1 }} onClick={() => setShowPicker(true)}>
                Elegir de subidas
              </button>
              <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleExternalImageSearch} disabled={loading}>
                Seleccionar archivo
              </button>
            </div>
          )}
        </div>
      )}

      {/* Photo picker modal */}
      {showPicker && (
        <div className="picker-overlay" onClick={() => setShowPicker(false)}>
          <div className="picker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="picker-header">
              <span className="picker-title">Selecciona una foto</span>
              <button className="btn-icon" onClick={() => setShowPicker(false)}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 4L12 12M12 4L4 12" />
                </svg>
              </button>
            </div>
            <div className="picker-grid">
              {uploadedFiles.length === 0 ? (
                <div className="empty-state"><p>No hay fotos subidas</p></div>
              ) : (
                uploadedFiles.map((f) => (
                  <div
                    key={f.id}
                    className="picker-grid-item"
                    onClick={() => handleSimilarSearch(f)}
                    title={`${f.file_name}${formatMeta(f) ? ' — ' + formatMeta(f) : ''}`}
                  >
                    {getImageUrl(f) ? (
                      <img
                        src={getImageUrl(f)! + (getImageUrl(f)!.startsWith('http') ? '?width=150&height=150' : '')}
                        className="picker-grid-thumb"
                        alt=""
                        loading="lazy"
                      />
                    ) : (
                      <div className="picker-grid-thumb picker-grid-thumb-placeholder">
                        {placeholderSvg(40)}
                      </div>
                    )}
                    {formatMeta(f) && (
                      <span className="picker-grid-meta">{formatMeta(f)}</span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Lightbox */}
      {lightboxFile && (
        <div className="lightbox-overlay" onClick={() => setLightboxFile(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            {/* Close button */}
            <button className="lightbox-close" onClick={() => setLightboxFile(null)}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 6L18 18M18 6L6 18" />
              </svg>
            </button>

            {/* Nav arrows */}
            {results.findIndex((r) => r.id === lightboxFile.id) > 0 && (
              <button
                className="lightbox-nav lightbox-nav-prev"
                onClick={() => {
                  const idx = results.findIndex((r) => r.id === lightboxFile.id);
                  if (idx > 0) setLightboxFile(results[idx - 1]);
                }}
              >
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 6L9 14L17 22" />
                </svg>
              </button>
            )}
            {results.findIndex((r) => r.id === lightboxFile.id) < results.length - 1 && (
              <button
                className="lightbox-nav lightbox-nav-next"
                onClick={() => {
                  const idx = results.findIndex((r) => r.id === lightboxFile.id);
                  if (idx < results.length - 1) setLightboxFile(results[idx + 1]);
                }}
              >
                <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 6L19 14L11 22" />
                </svg>
              </button>
            )}

            {/* Image with watermark */}
            {getImageUrl(lightboxFile) ? (
              <div className="lightbox-image-wrap">
                <img
                  src={getImageUrl(lightboxFile)!}
                  className="lightbox-image"
                  alt={lightboxFile.file_name}
                />
                <img src={watermarkSrc} className="lightbox-watermark" alt="" />
              </div>
            ) : (
              <div className="lightbox-no-image">Imagen no disponible</div>
            )}

            {/* Bottom info bar */}
            <div className="lightbox-info">
              <span className="lightbox-filename">{lightboxFile.file_name}</span>
              {formatMeta(lightboxFile) && (
                <span className="lightbox-meta">{formatMeta(lightboxFile)}</span>
              )}
              {getCaption(lightboxFile) && (
                <span className="lightbox-caption">
                  {getCaption(lightboxFile)}
                </span>
              )}
              <div className="lightbox-tags">
                {getCategories(lightboxFile).map((cat, i) => (
                  <span key={i} className="search-tag">{cat}</span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Results */}
      <div className="search-results-container">
        {loading && (
          <div className="empty-state">
            <div className="spinner" />
          </div>
        )}

        {!loading && searched && results.length === 0 && (
          <div className="empty-state">
            <p>Sin resultados</p>
          </div>
        )}

        {!loading && results.length > 0 && (
          <>
            <div className="search-results-count">
              {results.length} resultado{results.length !== 1 ? 's' : ''}
            </div>
            <ul className="search-results-list">
              {results.map((file) => {
                const cats = getCategories(file);
                return (
                  <li key={file.id} className="search-result-item">
                    <div className="search-result-header">
                      <div
                        className="search-result-thumb-wrap"
                        onClick={() => openImagePopup(file)}
                        title="Clic para ver a pantalla completa"
                      >
                        {getImageUrl(file) ? (
                          <img src={getImageUrl(file)!} className="search-result-thumb" alt="" />
                        ) : (
                          <div className="search-result-thumb search-result-thumb-placeholder">
                            {placeholderSvg(24)}
                          </div>
                        )}
                        <div className="search-result-zoom-icon">
                          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="white" strokeWidth="1.5">
                            <circle cx="6" cy="6" r="4.5" />
                            <path d="M12.5 12.5L9.5 9.5" />
                            <path d="M6 4V8M4 6H8" />
                          </svg>
                        </div>
                      </div>
                      <div className="search-result-info">
                        <span className="search-result-name">{file.file_name}</span>
                        {formatMeta(file) && (
                          <span className="search-result-meta">{formatMeta(file)}</span>
                        )}
                        {getCaption(file) && (
                          <span className="search-result-caption">{getCaption(file)}</span>
                        )}
                        {(file as any).shared && (
                          <span className="search-result-similarity">
                            {(file as any).shared}/{(file as any).total} categorias en comun
                          </span>
                        )}
                      </div>
                    </div>
                    {cats.length > 0 && (
                      <div className="search-result-tags">
                        {cats.map((cat, i) => (
                          <span key={i} className="search-tag">{cat}</span>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {hasMore && (
              <div style={{ textAlign: 'center', padding: '16px 0' }}>
                <button
                  className="btn btn-outline"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? 'Cargando...' : 'Cargar más resultados'}
                </button>
              </div>
            )}
          </>
        )}

        {!loading && !searched && mode === 'text' && (
          <div className="empty-state">
            <p>Busca tus fotos por etiquetas, categorias, descripciones o nombres de archivo</p>
          </div>
        )}

        {!loading && !searched && mode === 'similar' && !selectedFile && (
          <div className="empty-state">
            <p>Selecciona una foto para encontrar imagenes similares por categorias IA</p>
          </div>
        )}
      </div>
    </div>
  );
};
