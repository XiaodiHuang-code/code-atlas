import { Moon, Sun } from 'lucide-react';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

export default function ThemeToggle({ compact = false }) {
  const { t } = useI18n();
  const { isDark, toggleTheme } = useTheme();
  const label = isDark ? t('lightTheme') : t('darkTheme');
  return (
    <button type="button" className={`global-theme-toggle ${compact ? 'compact' : ''}`} onClick={toggleTheme} title={label} aria-label={label}>
      {isDark ? <Sun size={16} /> : <Moon size={16} />}
      {!compact && <span>{isDark ? t('lightMode') : t('darkMode')}</span>}
    </button>
  );
}
