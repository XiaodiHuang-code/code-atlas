import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  FileCode2,
  Files,
  Folder,
  FolderTree,
  LoaderCircle,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';

function translated(t, key, fallback, params) {
  const value = t(key, params);
  return !value || value === key ? fallback : value;
}

function normalizeFile(item) {
  if (typeof item === 'string') return { path: item, eligible: true };
  const path = item?.path || item?.filePath || item?.name || '';
  return {
    ...item,
    path,
    eligible: item?.eligible !== false && item?.supported !== false,
  };
}

function uniqueFiles(files) {
  const byPath = new Map();
  (Array.isArray(files) ? files : []).map(normalizeFile).forEach((file) => {
    if (file.path && !byPath.has(file.path)) byPath.set(file.path, file);
  });
  return [...byPath.values()];
}

function directoryOf(filePath) {
  const parts = String(filePath || '').split('/').filter(Boolean);
  parts.pop();
  return parts.join('/') || '.';
}

export default function NewReviewBatchDialog({
  show,
  onClose,
  coreFiles = [],
  allFiles = [],
  onStart,
  busy = false,
  maxFiles = 30,
}) {
  const { t } = useI18n();
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const previousFocusRef = useRef(null);
  const safeLimit = Math.max(1, Number(maxFiles) || 30);
  const normalizedCoreFiles = useMemo(() => uniqueFiles(coreFiles), [coreFiles]);
  const normalizedAllFiles = useMemo(() => uniqueFiles([...allFiles, ...coreFiles]), [allFiles, coreFiles]);
  const eligibleCorePaths = useMemo(() => normalizedCoreFiles.filter((file) => file.eligible).map((file) => file.path), [normalizedCoreFiles]);
  const [scopeMode, setScopeMode] = useState(eligibleCorePaths.length ? 'core' : 'custom');
  const [customSelection, setCustomSelection] = useState(() => new Set(eligibleCorePaths.slice(0, safeLimit)));
  const [query, setQuery] = useState('');
  const [expandedDirectories, setExpandedDirectories] = useState(() => new Set());

  const coreSignature = eligibleCorePaths.join('\n');
  useEffect(() => {
    if (!show) return undefined;
    previousFocusRef.current = document.activeElement;
    const initialCore = eligibleCorePaths.slice(0, safeLimit);
    setScopeMode(initialCore.length ? 'core' : 'custom');
    setCustomSelection(new Set(initialCore));
    setQuery('');
    setExpandedDirectories(new Set());
    const frame = requestAnimationFrame(() => dialogRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      if (previousFocusRef.current instanceof HTMLElement) previousFocusRef.current.focus();
    };
  }, [show, coreSignature, safeLimit]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!show) return undefined;
    const onDocumentKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => document.removeEventListener('keydown', onDocumentKeyDown);
  }, [onClose, show]);

  const coreSelection = eligibleCorePaths.slice(0, safeLimit);
  const selectedPaths = scopeMode === 'core' ? coreSelection : [...customSelection];
  const selectedSet = scopeMode === 'core' ? new Set(coreSelection) : customSelection;
  const atLimit = selectedPaths.length >= safeLimit;

  const groups = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = normalizedAllFiles.filter((file) => !normalizedQuery || file.path.toLowerCase().includes(normalizedQuery));
    const byDirectory = new Map();
    filtered.forEach((file) => {
      const directory = directoryOf(file.path);
      if (!byDirectory.has(directory)) byDirectory.set(directory, []);
      byDirectory.get(directory).push(file);
    });
    return [...byDirectory.entries()]
      .map(([directory, files]) => ({ directory, files: files.sort((left, right) => left.path.localeCompare(right.path)) }))
      .sort((left, right) => left.directory.localeCompare(right.directory));
  }, [normalizedAllFiles, query]);

  if (!show) return null;

  const close = () => onClose?.();

  const togglePath = (file) => {
    if (!file.eligible || busy) return;
    setCustomSelection((current) => {
      const next = new Set(current);
      if (next.has(file.path)) next.delete(file.path);
      else if (next.size < safeLimit) next.add(file.path);
      return next;
    });
  };

  const toggleDirectory = (files) => {
    if (busy) return;
    const eligiblePaths = files.filter((file) => file.eligible).map((file) => file.path);
    setCustomSelection((current) => {
      const next = new Set(current);
      const allSelected = eligiblePaths.length > 0 && eligiblePaths.every((path) => next.has(path));
      if (allSelected) eligiblePaths.forEach((path) => next.delete(path));
      else {
        eligiblePaths.forEach((path) => {
          if (next.size < safeLimit) next.add(path);
        });
      }
      return next;
    });
  };

  const submit = (event) => {
    event.preventDefault();
    if (!selectedPaths.length || busy) return;
    onStart?.({
      scope: scopeMode,
      filePaths: selectedPaths,
      targets: selectedPaths.map((filePath) => ({ filePath })),
    });
  };

  const trapFocus = (event) => {
    if (event.key !== 'Tab') return;
    const focusable = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="review-batch-dialog-backdrop review-v2-surface" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section
        className="review-batch-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-batch-dialog-title"
        aria-describedby="review-batch-dialog-description"
        tabIndex={-1}
        onKeyDown={trapFocus}
      >
        <form onSubmit={submit}>
          <header className="review-batch-dialog-header">
            <span className="review-batch-dialog-icon"><Sparkles size={17} /></span>
            <div>
              <h2 id="review-batch-dialog-title">{translated(t, 'reviewNewBatch', 'New review batch')}</h2>
              <p id="review-batch-dialog-description">{translated(t, 'reviewNewBatchHint', 'Choose a bounded set of source files. This review remains read-only.')}</p>
            </div>
            <button type="button" className="review-v2-icon-button" onClick={close} aria-label={t('close')} title={t('close')}>
              <X size={16} />
            </button>
          </header>

          <div className="review-batch-dialog-body">
            <fieldset className="review-scope-options">
              <legend>{translated(t, 'reviewChooseScope', 'Review scope')}</legend>
              <button
                type="button"
                className={scopeMode === 'core' ? 'active' : ''}
                onClick={() => setScopeMode('core')}
                disabled={!eligibleCorePaths.length || busy}
                aria-pressed={scopeMode === 'core'}
              >
                <span><Sparkles size={16} /></span>
                <strong>{t('coreFiles')}</strong>
                <small>{translated(t, 'reviewCoreFilesHint', `${eligibleCorePaths.length} project entry points and core modules`, { count: eligibleCorePaths.length })}</small>
                {scopeMode === 'core' && <Check size={15} className="review-scope-check" />}
              </button>
              <button
                type="button"
                className={scopeMode === 'custom' ? 'active' : ''}
                onClick={() => setScopeMode('custom')}
                disabled={busy}
                aria-pressed={scopeMode === 'custom'}
              >
                <span><FolderTree size={16} /></span>
                <strong>{translated(t, 'reviewCustomScope', 'Choose files or folders')}</strong>
                <small>{translated(t, 'reviewCustomScopeHint', 'Select only the areas relevant to this review.')}</small>
                {scopeMode === 'custom' && <Check size={15} className="review-scope-check" />}
              </button>
            </fieldset>

            {scopeMode === 'core' ? (
              <section className="review-core-file-preview" aria-label={t('coreFiles')}>
                <div className="review-batch-section-title">
                  <span><Files size={14} /> {t('coreFiles')}</span>
                  <strong>{coreSelection.length}</strong>
                </div>
                <div>
                  {normalizedCoreFiles.map((file) => (
                    <span className={!file.eligible ? 'disabled' : ''} key={file.path} title={file.reason || file.path}>
                      <FileCode2 size={12} /> {file.path}
                    </span>
                  ))}
                </div>
                {eligibleCorePaths.length > safeLimit && (
                  <p className="review-v2-notice"><AlertCircle size={13} /> {translated(t, 'reviewScopeLimitApplied', `Only the first ${safeLimit} eligible core files will be included.`, { max: safeLimit })}</p>
                )}
              </section>
            ) : (
              <section className="review-custom-file-picker" aria-label={translated(t, 'reviewCustomScope', 'Choose files or folders')}>
                <label className="review-file-search">
                  <Search size={14} />
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={translated(t, 'reviewSearchFiles', 'Search source files…')}
                    aria-label={translated(t, 'reviewSearchFiles', 'Search source files')}
                    disabled={busy}
                  />
                  {query && <button type="button" onClick={() => setQuery('')} aria-label={translated(t, 'reviewClearSearch', 'Clear search')}><X size={13} /></button>}
                </label>
                <div className="review-file-groups">
                  {groups.length ? groups.map(({ directory, files }) => {
                    const expanded = query || expandedDirectories.has(directory);
                    const eligiblePaths = files.filter((file) => file.eligible).map((file) => file.path);
                    const selectedCount = eligiblePaths.filter((path) => selectedSet.has(path)).length;
                    const allSelected = eligiblePaths.length > 0 && selectedCount === eligiblePaths.length;
                    const mixed = selectedCount > 0 && !allSelected;
                    return (
                      <div className="review-file-group" key={directory}>
                        <div className="review-file-group-heading">
                          <button
                            type="button"
                            className="review-file-group-expand"
                            onClick={() => setExpandedDirectories((current) => {
                              const next = new Set(current);
                              if (next.has(directory)) next.delete(directory);
                              else next.add(directory);
                              return next;
                            })}
                            aria-expanded={Boolean(expanded)}
                            aria-label={translated(t, 'reviewToggleFolder', `Toggle ${directory}`, { folder: directory })}
                          >
                            <ChevronDown size={13} /> <Folder size={14} /> <span>{directory}</span>
                          </button>
                          <button
                            type="button"
                            className={`review-folder-select${allSelected ? ' checked' : ''}${mixed ? ' mixed' : ''}`}
                            onClick={() => toggleDirectory(files)}
                            disabled={!eligiblePaths.length || busy || (atLimit && !selectedCount)}
                            role="checkbox"
                            aria-checked={mixed ? 'mixed' : allSelected}
                          >
                            {selectedCount}/{eligiblePaths.length}
                          </button>
                        </div>
                        {expanded && (
                          <div className="review-file-group-items">
                            {files.map((file) => {
                              const checked = selectedSet.has(file.path);
                              return (
                                <label className={!file.eligible ? 'disabled' : ''} key={file.path} title={file.reason || file.path}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => togglePath(file)}
                                    disabled={!file.eligible || busy || (atLimit && !checked)}
                                  />
                                  <span className="review-file-check" aria-hidden="true">{checked && <Check size={11} />}</span>
                                  <FileCode2 size={13} />
                                  <span>{file.path.split('/').pop()}</span>
                                  {!file.eligible && <small>{file.reason || translated(t, 'reviewFileUnsupported', 'Unsupported')}</small>}
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  }) : (
                    <div className="review-v2-empty compact">
                      <Search size={19} />
                      <strong>{translated(t, 'reviewNoMatchingFiles', 'No matching files')}</strong>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>

          <footer className="review-batch-dialog-footer">
            <div aria-live="polite">
              <strong>{translated(t, 'reviewSelectedFiles', `${selectedPaths.length}/${safeLimit} files selected`, { selected: selectedPaths.length, max: safeLimit })}</strong>
              <small>{translated(t, 'reviewBatchReadOnlyFooter', 'The model can comment on these files but cannot change them.')}</small>
            </div>
            <span>
              <button type="button" className="review-v2-quiet-button" onClick={close}>{t('cancel')}</button>
              <button type="submit" className="review-v2-primary-button" disabled={!selectedPaths.length || busy}>
                {busy ? <LoaderCircle size={14} className="review-spin" /> : <Sparkles size={14} />}
                {translated(t, busy ? 'reviewStartingBatch' : 'reviewStartBatch', busy ? 'Starting…' : 'Start review')}
              </button>
            </span>
          </footer>
        </form>
      </section>
    </div>
  );
}
