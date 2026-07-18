import { Languages } from 'lucide-react';
import { useI18n } from '../i18n';

export default function LanguageSwitch({ compact = false }) {
  const { language, setLanguage, t } = useI18n();
  return (
    <div className={`language-switch ${compact ? 'compact' : ''}`} aria-label={t('language')}>
      {!compact && <Languages size={15} />}
      <button type="button" className={language === 'zh' ? 'active' : ''} onClick={() => setLanguage('zh')} aria-pressed={language === 'zh'}>中</button>
      <button type="button" className={language === 'en' ? 'active' : ''} onClick={() => setLanguage('en')} aria-pressed={language === 'en'}>EN</button>
    </div>
  );
}
