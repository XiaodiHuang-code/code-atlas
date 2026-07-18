import { Check, Circle, FolderSearch, GitBranch, Network, Sparkles } from 'lucide-react';
import BrandMark from './BrandMark';
import { useI18n } from '../i18n';
import '../styles/loading-screen.css';

function activeStep(status = '') {
  if (/恢复|restore|缓存|cache/i.test(status)) return 3;
  if (/分析|结构|识别|生成|analy|struct|generat/i.test(status)) return 2;
  if (/依赖|解析|depend|resolv/i.test(status)) return 1;
  return 0;
}

export default function LoadingScreen({ status }) {
  const { t } = useI18n();
  const current = activeStep(status);
  const steps = [
    { icon: FolderSearch, label: t('importStepRead') },
    { icon: GitBranch, label: t('importStepResolve') },
    { icon: Network, label: t('importStepStructure') },
    { icon: Sparkles, label: t('importStepRestore') },
  ];

  return (
    <div className="loading-screen" role="status" aria-live="polite">
      <section className="loading-panel">
        <div className="loading-brand"><BrandMark size={42} /><span>Code Atlas</span></div>
        <div className="loading-copy">
          <h2>{t('importingProject')}</h2>
          <p>{steps[current].label}</p>
        </div>
        <div className="loading-track"><span style={{ width: `${((current + 0.55) / steps.length) * 100}%` }} /></div>
        <ol className="loading-steps">
          {steps.map((step, index) => (
            <li key={step.label} className={index < current ? 'done' : index === current ? 'active' : ''}>
              <span>{index < current ? <Check size={14} /> : index === current ? <step.icon size={15} /> : <Circle size={12} />}</span>
              <small>{step.label}</small>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
