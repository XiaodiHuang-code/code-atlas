import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Database, Github, HardDrive, Loader2, Trash2, X } from 'lucide-react';
import { deleteProjectCache, listProjectCaches } from '../lib/projectCache';
import { deleteFileOverviewCache } from '../api';
import { useI18n } from '../i18n';
import BrandMark from './BrandMark';

export default function LocalCacheManager({ isOpen, onClose, onDeleted, onOpenProject }) {
  const { language, t } = useI18n();
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(false);
  const [openingId, setOpeningId] = useState('');
  const [error, setError] = useState('');
  const fileCount = useMemo(() => records.reduce((sum, item) => sum + (item.fileCount || 0), 0), [records]);

  const load = async () => { setLoading(true); setError(''); try { setRecords(await listProjectCaches()); } catch (err) { setError(err.message || t('cacheReadFailed')); } finally { setLoading(false); } };
  useEffect(() => { if (isOpen) load(); }, [isOpen]);

  const remove = async (record) => {
    if (!window.confirm(t('deleteConfirm', { name: record.name }))) return;
    try { await deleteFileOverviewCache(record.name, record.id); await deleteProjectCache(record.id); setRecords((current) => current.filter((item) => item.id !== record.id)); onDeleted?.(record.id); }
    catch (err) { setError(err.message || t('cacheDeleteFailed')); }
  };

  const openProject = async (record) => {
    if (!onOpenProject || openingId) return;
    setOpeningId(record.id);
    setError('');
    try {
      await onOpenProject(record);
      onClose();
    } catch (err) {
      setError(err.message || t('cacheOpenFailed'));
    } finally {
      setOpeningId('');
    }
  };

  if (!isOpen) return null;
  return <div className="modal-overlay local-modal-overlay" onClick={onClose}>
    <section className="modal-content local-cache-modal" onClick={(event) => event.stopPropagation()} aria-labelledby="cache-title">
      <header className="local-modal-header"><div className="local-modal-heading"><BrandMark size={38} /><div><h2 id="cache-title">{t('cacheTitle')}</h2><p>{t('cacheSubtitle')}</p></div></div><button className="local-modal-close" onClick={onClose} aria-label={t('close')}><X size={18} /></button></header>
      <div className="cache-stats"><div><HardDrive size={16} /><strong>{t('cacheProjects', { count: records.length })}</strong></div><div><Database size={16} /><strong>{t('cacheFiles', { count: fileCount })}</strong></div><span>{t('manualDeleteOnly')}</span></div>
      <div className="local-cache-body">
        {loading && <p className="local-cache-empty">{t('cacheLoading')}</p>}
        {error && <p className="provider-message error">{error}</p>}
        {!loading && !records.length && !error && <p className="local-cache-empty">{t('cacheEmpty')}</p>}
        <div className="local-cache-list">{records.map((record) => {
          const isOpening = openingId === record.id;
          const modeLabel = record.analysisMode === 'architecture'
            ? t('cacheModeArchitecture')
            : record.analysisMode === 'standard'
              ? t('cacheModeStandard')
              : t('cacheModeUnknown');
          const modeBadge = record.analysisPreference === 'auto' && record.analysisMode
            ? t('cacheModeAutoSelected', { mode: modeLabel })
            : modeLabel;
          return <article
            key={record.id}
            className={`local-cache-record ${isOpening ? 'opening' : ''}`}
            role="button"
            tabIndex={0}
            aria-label={t('openCachedProject', { name: record.name })}
            onClick={() => openProject(record)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openProject(record);
              }
            }}
          >
            <div className="local-cache-icon">{record.source === 'local' ? <Database size={18} /> : <Github size={18} />}</div>
            <div className="local-cache-copy"><div><strong>{record.name}</strong><em>{record.source === 'local' ? t('localImport') : t('githubImport')}</em><em className={`cache-mode-badge mode-${record.analysisMode || 'unknown'}`}>{modeBadge}</em></div><span>{record.fileCount || 0} {t('files')}</span><small>{isOpening ? t('cacheOpening') : `${t('lastSaved')}: ${record.updatedAt ? new Date(record.updatedAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN') : t('unknown')}`}</small></div>
            <span className="local-cache-open" aria-hidden="true">{isOpening ? <Loader2 size={17} className="spin" /> : <ChevronRight size={17} />}</span>
            <button type="button" className="local-cache-delete" disabled={Boolean(openingId)} onKeyDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); remove(record); }} title={t('deleteCache')} aria-label={t('deleteCache')}><Trash2 size={16} /></button>
          </article>;
        })}</div>
      </div>
      <footer className="local-modal-footer"><button className="provider-cancel" onClick={onClose}>{t('close')}</button></footer>
    </section>
  </div>;
}
