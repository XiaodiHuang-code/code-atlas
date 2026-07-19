import { Boxes, Gauge, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n';

const MODES = [
  { value: 'auto', icon: Sparkles, label: 'analysisModeAuto', hint: 'analysisModeAutoHint' },
  { value: 'standard', icon: Gauge, label: 'analysisModeStandard', hint: 'analysisModeStandardHint' },
  { value: 'architecture', icon: Boxes, label: 'analysisModeArchitecture', hint: 'analysisModeArchitectureHint' },
];

export default function AnalysisModeSelector({ value = 'auto', onChange, compact = false }) {
  const { t } = useI18n();

  return (
    <fieldset className={`analysis-mode-selector ${compact ? 'compact' : ''}`}>
      <legend>{t('analysisModeLabel')}</legend>
      <div role="radiogroup" aria-label={t('analysisModeLabel')}>
        {MODES.map(({ value: mode, icon: Icon, label, hint }) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={value === mode}
            className={value === mode ? 'active' : ''}
            onClick={() => onChange?.(mode)}
          >
            <Icon size={14} />
            <span><strong>{t(label)}</strong>{!compact && <small>{t(hint)}</small>}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
