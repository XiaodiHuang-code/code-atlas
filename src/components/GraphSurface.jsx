export function GraphHeader({ icon, title, titleId, subtitle, actions, className = '' }) {
  return (
    <header className={`graph-header ${className}`.trim()}>
      <div className="graph-header-title">
        {icon && <span className="graph-header-icon" aria-hidden="true">{icon}</span>}
        <div>
          {subtitle && <span>{subtitle}</span>}
          <h3 id={titleId}>{title}</h3>
        </div>
      </div>
      {actions && <div className="graph-header-actions">{actions}</div>}
    </header>
  );
}

export function GraphStatusPill({ tone = 'neutral', children, title }) {
  return <span className={`graph-status-pill ${tone}`} title={title}>{children}</span>;
}

export function GraphTraceToggle({ value, onChange, directLabel, transitiveLabel }) {
  return (
    <div className="graph-trace-toggle" role="group" aria-label={`${directLabel} / ${transitiveLabel}`}>
      <button type="button" className={value === 'direct' ? 'active' : ''} aria-pressed={value === 'direct'} onClick={() => onChange('direct')}>{directLabel}</button>
      <button type="button" className={value === 'transitive' ? 'active' : ''} aria-pressed={value === 'transitive'} onClick={() => onChange('transitive')}>{transitiveLabel}</button>
    </div>
  );
}
