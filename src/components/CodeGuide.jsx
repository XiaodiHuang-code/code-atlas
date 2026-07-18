import {
  ArrowRight,
  Boxes,
  Compass,
  FileCode2,
  FolderTree,
  GitBranch,
  Loader2,
  Network,
  Play,
  Route,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { getAIProjectGuide } from '../api';
import { useI18n } from '../i18n';

const ENTRY_FILE = /(^|\/)(main|index|app|server|client|cli|run|start|bootstrap|train|program)\.[^.]+$/i;
const SUPPORT_FILE = /(^|\/)(__init__|types?|constants?|config|settings|utils?|helpers?|test[^/]*)\.[^.]+$/i;
const TEST_FILE = /(^|\/)(__tests__|tests?|specs?|fixtures?|mocks?)(\/|\.)|\.(test|spec)\.[^.]+$/i;
const STRUCTURAL_ROOTS = new Set(['src', 'app', 'server', 'client', 'packages', 'modules', 'lib']);

function basename(path = '') {
  return path.split('/').pop() || path;
}

function moduleName(path = '') {
  const parts = path.split('/').filter(Boolean);
  if (parts.length <= 1) return '(root)';
  if (STRUCTURAL_ROOTS.has(parts[0]) && parts.length > 2) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

function unique(values = []) {
  return [...new Set(values.filter(Boolean))];
}

function relationBetween(previous, file, deps) {
  if (!previous) return 'entry';
  if (deps[previous]?.includes(file)) return 'supports';
  if (deps[file]?.includes(previous)) return 'uses';
  if (moduleName(previous) === moduleName(file)) return 'sameModule';
  return 'next';
}

export function buildCodeGuide(data) {
  const files = unique(data?.files?.length ? data.files : (data?.allPyFiles || []));
  const fileSet = new Set(files);
  const descriptionItems = Array.isArray(data?.descriptions)
    ? data.descriptions
    : Object.entries(data?.descriptions || {}).map(([path, value]) => ({ path, ...(typeof value === 'string' ? { summary: value } : value) }));
  const descriptions = Object.fromEntries(descriptionItems.map((item) => [item.path, item]));
  const core = new Set((data?.coreFiles || []).filter((file) => fileSet.has(file)));
  const deps = Object.fromEntries(files.map((file) => [
    file,
    unique(data?.dependencies?.[file] || []).filter((target) => fileSet.has(target) && target !== file),
  ]));
  const incoming = Object.fromEntries(files.map((file) => [file, 0]));
  for (const targets of Object.values(deps)) for (const target of targets) incoming[target] += 1;

  const score = (file) => {
    const description = descriptions[file] || {};
    const role = `${description.role || ''} ${description.summary || description.desc || ''}`;
    return (core.has(file) ? 18 : 0)
      + (ENTRY_FILE.test(file) ? 22 : 0)
      + (/入口|启动|装配|路由|entry|bootstrap|orchestrat/i.test(role) ? 14 : 0)
      + (incoming[file] === 0 && deps[file].length ? 7 : 0)
      + Math.min(8, deps[file].length * 2)
      + Math.min(6, incoming[file])
      - (SUPPORT_FILE.test(file) ? 6 : 0)
      - (TEST_FILE.test(file) ? 24 : 0);
  };

  const ranked = [...files].sort((a, b) => score(b) - score(a) || a.localeCompare(b));
  const preferred = ranked.filter((file) => !TEST_FILE.test(file));
  const entries = (preferred.length ? preferred : ranked).slice(0, Math.min(3, files.length));
  const reading = [];
  const seen = new Set();
  const follow = (start) => {
    const queue = [start];
    while (queue.length && reading.length < Math.min(8, files.length)) {
      const file = queue.shift();
      if (!file || seen.has(file)) continue;
      seen.add(file);
      reading.push(file);
      queue.push(...[...(deps[file] || [])].filter((target) => !seen.has(target)).sort((a, b) => score(b) - score(a)));
    }
  };
  if (entries[0]) follow(entries[0]);
  [...entries.slice(1), ...ranked.filter((file) => core.has(file)), ...preferred].forEach((file) => {
    if (reading.length < Math.min(8, files.length)) follow(file);
  });

  const route = reading.map((file, index) => ({
    path: file,
    name: basename(file),
    module: moduleName(file),
    description: descriptions[file] || {},
    incoming: incoming[file] || 0,
    outgoing: deps[file]?.length || 0,
    core: core.has(file),
    relation: relationBetween(reading[index - 1], file, deps),
    reason: '',
    focus: '',
  }));

  const moduleGroups = new Map();
  for (const file of files) {
    const name = moduleName(file);
    if (!moduleGroups.has(name)) moduleGroups.set(name, []);
    moduleGroups.get(name).push(file);
  }
  const modules = [...moduleGroups.entries()].map(([name, moduleFiles]) => ({
    name,
    files: [...moduleFiles].sort((a, b) => score(b) - score(a) || a.localeCompare(b)),
    coreCount: moduleFiles.filter((file) => core.has(file)).length,
    edgeCount: moduleFiles.reduce((count, file) => count + deps[file].filter((target) => moduleName(target) === name).length, 0),
    share: files.length ? Math.round((moduleFiles.length / files.length) * 100) : 0,
    responsibility: '',
  })).sort((a, b) => b.coreCount - a.coreCount || b.files.length - a.files.length || a.name.localeCompare(b.name));

  return {
    files,
    deps,
    descriptions,
    entries,
    route,
    modules,
    summary: '',
    architecture: '',
    verified: false,
    stats: {
      files: files.length,
      core: core.size,
      modules: modules.length,
      edges: Object.values(deps).reduce((count, targets) => count + targets.length, 0),
    },
  };
}

export function mergeAIProjectGuide(base, aiGuide) {
  if (!aiGuide?.route?.length) return base;
  const routeByPath = new Map(base.route.map((item) => [item.path, item]));
  const core = new Set(aiGuide.coreFiles || []);
  const route = aiGuide.route.map((item, index, all) => {
    const existing = routeByPath.get(item.path) || {
      path: item.path,
      name: basename(item.path),
      module: moduleName(item.path),
      description: base.descriptions[item.path] || {},
      incoming: base.files.filter((file) => base.deps[file]?.includes(item.path)).length,
      outgoing: base.deps[item.path]?.length || 0,
    };
    return {
      ...existing,
      core: core.has(item.path),
      relation: relationBetween(all[index - 1]?.path, item.path, base.deps),
      reason: item.reason || '',
      focus: item.focus || '',
    };
  });
  const aiModules = new Map((aiGuide.modules || []).map((module) => [module.name, module.responsibility || '']));
  const modules = base.modules.map((module) => ({
    ...module,
    coreCount: module.files.filter((file) => core.has(file)).length,
    responsibility: aiModules.get(module.name) || '',
  })).sort((a, b) => Number(aiModules.has(b.name)) - Number(aiModules.has(a.name)) || b.coreCount - a.coreCount || b.files.length - a.files.length);
  return {
    ...base,
    route,
    modules,
    summary: aiGuide.summary || '',
    architecture: aiGuide.architecture || '',
    verified: true,
    stats: { ...base.stats, core: core.size },
  };
}

function GuideMetric({ icon: Icon, value, label }) {
  return <div className="code-guide-metric"><Icon size={16} /><span><strong>{value}</strong><small>{label}</small></span></div>;
}

function Relationship({ item, t }) {
  const labels = {
    entry: t('guideRouteEntryReason'),
    supports: t('guideRouteSupportsReason'),
    uses: t('guideRouteUsesReason'),
    sameModule: t('guideRouteSameModuleReason'),
    next: t('guideRouteNextReason'),
  };
  return <span className="code-guide-reason"><Route size={13} />{item.reason || labels[item.relation]}</span>;
}

export default function CodeGuide({ data, repoName, projectKey, readme, onClose, onFileClick }) {
  const { t, language } = useI18n();
  const heuristicGuide = useMemo(() => buildCodeGuide(data), [data]);
  const [aiGuide, setAIGuide] = useState(null);
  const [validation, setValidation] = useState({ state: 'checking', error: '' });
  const [activeTab, setActiveTab] = useState('overview');
  const guide = useMemo(() => mergeAIProjectGuide(heuristicGuide, aiGuide), [heuristicGuide, aiGuide]);
  const first = guide.route[0];

  useEffect(() => {
    if (data?.loading || data?.aiDescriptionStatus === 'loading') return undefined;
    let active = true;
    setValidation({ state: 'checking', error: '' });
    getAIProjectGuide({
      repoName,
      projectKey,
      readme,
      language,
      files: heuristicGuide.files,
      coreFiles: data?.coreFiles || [],
      dependencies: data?.dependencies || {},
      descriptions: data?.descriptions || [],
      fileInfos: data?.fileInfos || [],
    }).then((result) => {
      if (!active) return;
      if (!result.enabled) {
        setAIGuide(null);
        setValidation({ state: 'disabled', error: '' });
      } else {
        setAIGuide(result.guide);
        setValidation({ state: 'ready', error: '' });
      }
    }).catch((error) => {
      if (!active) return;
      setAIGuide(null);
      setValidation({ state: 'error', error: error.message || t('guideAIFailed') });
    });
    return () => { active = false; };
  }, [data?.loading, data?.aiDescriptionStatus, data?.descriptions, projectKey, repoName, readme, language]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => { if (event.key === 'Escape') onClose(); };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const open = (file) => {
    if (!file) return;
    onClose();
    onFileClick(file);
  };
  const tabs = [
    { id: 'overview', label: t('guideOverview'), icon: Compass },
    { id: 'route', label: t('guideLearningRoute'), icon: Route },
    { id: 'modules', label: t('guideModuleMap'), icon: Boxes },
  ];

  return (
    <div className="code-guide-overlay" onMouseDown={onClose}>
      <section className="code-guide" role="dialog" aria-modal="true" aria-labelledby="code-guide-title" onMouseDown={(event) => event.stopPropagation()}>
        <header className="code-guide-topbar">
          <div className="code-guide-brand"><span className="code-guide-brand-icon"><Compass size={18} /></span><span><small>CODE ATLAS</small><strong>{repoName || t('codeGuide')}</strong></span></div>
          <div className="code-guide-topbar-actions">
            <span className={`code-guide-validation ${validation.state}`} title={validation.error || ''}>
              {validation.state === 'checking' && <Loader2 size={13} className="spin" />}
              {validation.state === 'ready' && <Sparkles size={13} />}
              {t(validation.state === 'ready' ? 'guideAIVerified' : validation.state === 'checking' ? 'guideAIChecking' : validation.state === 'disabled' ? 'guideStaticRoute' : 'guideAIFailed')}
            </span>
            <button className="code-guide-close" type="button" onClick={onClose} title={t('close')} aria-label={t('close')}><X size={18} /></button>
          </div>
        </header>

        <div className="code-guide-scroll">
          <section className="code-guide-hero compact">
            <div className="code-guide-hero-copy">
              <span className="code-guide-eyebrow"><Route size={14} />{t('guideReadingSpine')}</span>
              <h2 id="code-guide-title">{t('codeGuideTitle')}</h2>
              {guide.summary && <p>{guide.summary}</p>}
              <div className="code-guide-hero-actions">
                <button className="code-guide-primary" type="button" onClick={() => open(first?.path)} disabled={!first}><Play size={15} fill="currentColor" />{t('guideStartFirst')}<ArrowRight size={15} /></button>
                <button className="code-guide-secondary" type="button" onClick={() => setActiveTab('route')}><Route size={15} />{t('guideViewRoute')}</button>
              </div>
            </div>
            <div className="code-guide-metrics" aria-label={t('guideProjectSnapshot')}>
              <GuideMetric icon={FileCode2} value={guide.stats.files} label={t('guideSourceFiles')} />
              <GuideMetric icon={Sparkles} value={guide.stats.core} label={t('coreFiles')} />
              <GuideMetric icon={FolderTree} value={guide.stats.modules} label={t('guideModulesCount')} />
              <GuideMetric icon={Network} value={guide.stats.edges} label={t('guideRelationsCount')} />
            </div>
          </section>

          <div className="code-guide-workspace">
            <aside className="code-guide-sidebar">
              <div className="code-guide-tab-group" role="tablist" aria-label={t('guideNavigation')}>
                {tabs.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={activeTab === id} className={activeTab === id ? 'active' : ''} onClick={() => setActiveTab(id)}><Icon size={16} /><span>{label}</span>{activeTab === id && <ArrowRight size={13} />}</button>)}
              </div>
            </aside>

            <main className="code-guide-content">
              {activeTab === 'overview' && <div className="code-guide-panel" role="tabpanel">
                {guide.architecture && <section className="code-guide-architecture"><Network size={19} /><div><span>{t('guideArchitecture')}</span><p>{guide.architecture}</p></div></section>}
                {first ? <section className="code-guide-start-card">
                  <div className="code-guide-start-index">01</div>
                  <div className="code-guide-start-main">
                    <div className="code-guide-card-kicker"><span>{t('guideRecommendedStart')}</span>{first.core && <em>{t('guideCoreBadge')}</em>}{first.description.role && <em>{first.description.role}</em>}</div>
                    <h3>{first.name}</h3><code>{first.path}</code>
                    <p>{first.description.summary || first.description.desc || first.reason || t('guideStaticSummaryFallback')}</p>
                    {first.focus && <div className="code-guide-focus"><Sparkles size={13} />{first.focus}</div>}
                    <div className="code-guide-file-facts"><span><GitBranch size={13} />{t('guideDependsOn', { count: first.outgoing })}</span><span><Network size={13} />{t('guideUsedBy', { count: first.incoming })}</span></div>
                  </div>
                  <button type="button" onClick={() => open(first.path)}>{t('guideOpenFile')}<ArrowRight size={15} /></button>
                </section> : <div className="code-guide-empty">{t('guideNoData')}</div>}
              </div>}

              {activeTab === 'route' && <div className="code-guide-panel" role="tabpanel">
                <div className="code-guide-section-heading code-guide-section-heading-row"><div><span>{t('guideRouteKicker')}</span><h3>{t('guideRouteTitle')}</h3></div><div className="code-guide-route-summary"><strong>{guide.route.length}</strong><span>{t('guideStops')}</span></div></div>
                <div className="code-guide-timeline">
                  {guide.route.map((item, index) => <article key={item.path} className="code-guide-route-item">
                    <div className="code-guide-route-marker"><span>{String(index + 1).padStart(2, '0')}</span></div>
                    <div className="code-guide-route-card">
                      <div className="code-guide-route-topline"><div><span>{item.module === '(root)' ? t('guideRootModule') : item.module}</span>{item.core && <em>{t('guideCoreBadge')}</em>}{item.description.role && <em>{item.description.role}</em>}</div></div>
                      <h4>{item.name}</h4><code>{item.path}</code>
                      <Relationship item={item} t={t} />
                      {!item.reason && !item.focus && <p>{item.description.summary || item.description.desc || t('guideStaticSummaryFallback')}</p>}
                      {item.focus && <div className="code-guide-focus"><Sparkles size={13} />{item.focus}</div>}
                      <footer><div><span><GitBranch size={13} />{t('guideDependsOn', { count: item.outgoing })}</span><span><Network size={13} />{t('guideUsedBy', { count: item.incoming })}</span></div><button type="button" onClick={() => open(item.path)}>{t('guideOpenFile')}<ArrowRight size={14} /></button></footer>
                    </div>
                  </article>)}
                  {!guide.route.length && <div className="code-guide-empty">{t('guideNoData')}</div>}
                </div>
              </div>}

              {activeTab === 'modules' && <div className="code-guide-panel" role="tabpanel">
                <div className="code-guide-section-heading"><span>{t('guideModulesKicker')}</span><h3>{t('guideModulesTitle')}</h3></div>
                <div className="code-guide-module-grid">
                  {guide.modules.map((module) => <article key={module.name} className="code-guide-module-card">
                    <header><span className="code-guide-module-icon"><FolderTree size={17} /></span><div><h4>{module.name === '(root)' ? t('guideRootModule') : module.name}</h4><p>{t('moduleFiles', { count: module.files.length })} · {t('guideModuleShare', { count: module.share })}</p></div></header>
                    {module.responsibility && <p className="code-guide-module-responsibility">{module.responsibility}</p>}
                    <div className="code-guide-module-bar"><i style={{ width: `${Math.max(6, module.share)}%` }} /></div>
                    <div className="code-guide-module-stats"><span><strong>{module.coreCount}</strong>{t('guideModuleCore')}</span><span><strong>{module.edgeCount}</strong>{t('guideModuleRelations')}</span></div>
                    <ul>{module.files.slice(0, 3).map((file) => <li key={file}><FileCode2 size={13} /><span>{basename(file)}</span></li>)}{module.files.length > 3 && <li className="more">+{module.files.length - 3}</li>}</ul>
                    <button type="button" onClick={() => open(module.files[0])}>{t('guideOpenModule')}<ArrowRight size={14} /></button>
                  </article>)}
                  {!guide.modules.length && <div className="code-guide-empty">{t('guideNoData')}</div>}
                </div>
              </div>}
            </main>
          </div>
        </div>
      </section>
    </div>
  );
}
