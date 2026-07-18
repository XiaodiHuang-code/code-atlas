import { useRef } from 'react';
import { FileArchive, FolderOpen, ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';

export default function LocalProjectPicker({ onImport, disabled = false, compact = false }) {
  const { t } = useI18n();
  const folderInputRef = useRef(null);
  const zipInputRef = useRef(null);

  const handleFiles = (kind, event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    onImport?.({ kind, files });
  };

  return (
    <div className={`local-project-picker ${compact ? 'compact' : ''}`}>
      <input
        ref={folderInputRef}
        className="local-project-input"
        type="file"
        webkitdirectory=""
        directory=""
        multiple
        onChange={(event) => handleFiles('folder', event)}
        aria-label={t('folderAria')}
      />
      <input
        ref={zipInputRef}
        className="local-project-input"
        type="file"
        accept=".zip,application/zip"
        onChange={(event) => handleFiles('zip', event)}
        aria-label={t('zipAria')}
      />
      <div className="local-project-actions">
        <button type="button" className="local-project-btn" disabled={disabled} onClick={() => folderInputRef.current?.click()}>
          <FolderOpen size={17} /> {t('chooseFolder')}
        </button>
        <button type="button" className="local-project-btn" disabled={disabled} onClick={() => zipInputRef.current?.click()}>
          <FileArchive size={17} /> {t('uploadZip')}
        </button>
      </div>
      {!compact && (
        <p className="local-project-privacy">
          <ShieldCheck size={14} /> {t('localPrivacy')}
        </p>
      )}
    </div>
  );
}
