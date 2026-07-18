import { useEffect, useState } from 'react';
import {
  ArrowRight, Bot, Braces, Compass, FileCode2, FolderTree, GitBranch,
  Github, HardDrive, Network, Search, Settings,
} from 'lucide-react';
import { getAIProviderStatus } from '../api';
import { useI18n } from '../i18n';
import BrandMark from './BrandMark';
import LanguageSwitch from './LanguageSwitch';
import LocalProjectPicker from './LocalProjectPicker';
import ThemeToggle from './ThemeToggle';
import '../styles/homepage.css';

function ProjectAtlasPreview() {
  const { t } = useI18n();

  return (
    <div className="hero-product-preview" role="img" aria-label={t('atlasPreviewLabel')}>
      <div className="atlas-preview-shell" aria-hidden="true">
        <div className="atlas-preview-toolbar">
          <div className="atlas-preview-project">
            <BrandMark size={18} />
            <strong>code-atlas</strong>
          </div>
          <div className="atlas-preview-tabs">
            <span className="active"><Network size={12} />{t('dependencyGraph')}</span>
            <span><GitBranch size={12} />{t('projectCallGraph')}</span>
            <span><Compass size={12} />{t('codeGuide')}</span>
          </div>
          <div className="atlas-preview-status"><i />{t('previewAIReady')}</div>
        </div>

        <div className="atlas-preview-workspace">
          <aside className="atlas-preview-tree">
            <div className="atlas-preview-panel-title">
              <span><FolderTree size={12} />{t('previewFileTree')}</span><b>169</b>
            </div>
            <div className="atlas-preview-folder">⌄&nbsp; src</div>
            <div className="atlas-preview-tree-file"><FileCode2 size={11} />App.jsx</div>
            <div className="atlas-preview-folder nested">⌄&nbsp; components</div>
            <div className="atlas-preview-tree-file nested active"><FileCode2 size={11} />FileOverviewGraph.jsx</div>
            <div className="atlas-preview-tree-file nested"><FileCode2 size={11} />GraphSearchBox.jsx</div>
            <div className="atlas-preview-folder nested">⌄&nbsp; lib</div>
            <div className="atlas-preview-tree-file nested"><Braces size={11} />graphSearch.js</div>
          </aside>

          <section className="atlas-preview-map">
            <div className="atlas-preview-map-head">
              <span><Network size={12} /><strong>{t('previewDependencyMap')}</strong><small>{t('previewMapMeta')}</small></span>
              <i><Search size={11} />{t('previewSearch')}</i>
            </div>
            <div className="atlas-preview-canvas">
              <span className="atlas-preview-edge edge-entry" />
              <span className="atlas-preview-edge edge-stem" />
              <span className="atlas-preview-edge edge-rail" />
              <span className="atlas-preview-edge edge-left" />
              <span className="atlas-preview-edge edge-right" />

              <div className="atlas-preview-node node-entry"><FileCode2 size={12} /><span>App.jsx</span><small>{t('previewEntry')}</small></div>
              <div className="atlas-preview-node node-focus"><Network size={12} /><span>FileOverviewGraph.jsx</span><small>{t('previewSelected')}</small></div>
              <div className="atlas-preview-node node-left"><FileCode2 size={12} /><span>GraphSearchBox.jsx</span></div>
              <div className="atlas-preview-node node-right"><Braces size={12} /><span>graphSearch.js</span></div>

              <div className="atlas-preview-mobile-role"><Bot size={12} /><span>{t('previewRoleCompact')}</span></div>
            </div>
          </section>

          <aside className="atlas-preview-inspector">
            <div className="atlas-preview-panel-title"><span><Bot size={12} />{t('previewRoleLabel')}</span><b>{t('previewVerified')}</b></div>
            <code>FileOverviewGraph.jsx</code>
            <h3>{t('previewRoleTitle')}</h3>
            <p>{t('previewRoleDesc')}</p>
            <dl>
              <div><dt>{t('previewInput')}</dt><dd>fileOverviewData</dd></div>
              <div><dt>{t('previewUpstream')}</dt><dd>App.jsx</dd></div>
              <div><dt>{t('previewOutput')}</dt><dd>{t('previewTraceOutput')}</dd></div>
            </dl>
          </aside>
        </div>
      </div>
    </div>
  );
}

export default function HomePage({ onSearch, onImportLocal, onShowAISettings, onShowCache }) {
  const { t } = useI18n();
  const [provider, setProvider] = useState({ ready: false, message: t('checking') });

  useEffect(() => {
    getAIProviderStatus()
      .then((status) => setProvider({ ready: Boolean(status.ready), message: status.message || t('modelConnected') }))
      .catch((error) => setProvider({ ready: false, message: error.message || t('modelDisconnected') }));
  }, [t]);

  return (
    <main className="local-home">
      <nav className="local-home-nav">
        <div className="local-brand" aria-label={t('appName')}>
          <BrandMark size={31} />
          <span>{t('appName')}</span>
          <small>{t('local')}</small>
        </div>
        <div className="local-nav-actions">
          <span className={`local-provider-state ${provider.ready ? 'ready' : ''}`} title={provider.message}>
            <span />{provider.ready ? t('modelConnected') : t('modelDisconnected')}
          </span>
          <LanguageSwitch />
          <ThemeToggle />
          <button type="button" onClick={onShowCache} title={t('localCache')}><HardDrive size={16} /><span>{t('cache')}</span></button>
          <button type="button" onClick={onShowAISettings} title={t('modelSettings')}><Settings size={16} /><span>{t('model')}</span></button>
        </div>
      </nav>

      <section className="local-home-hero">
        <div className="hero-brand-lockup">
          <BrandMark className="hero-brand-mark" size={76} />
          <strong>{t('heroTitle')}</strong>
        </div>
        <h1>{t('heroTagline')}</h1>
        <p>{t('heroDesc')}</p>

        <ProjectAtlasPreview />

        <div className="local-import-card">
          <div className="local-import-copy">
            <strong>{t('openLocal')}</strong>
            <span>{t('restoreHint')}</span>
          </div>
          <LocalProjectPicker onImport={onImportLocal} />
        </div>

        <button type="button" className="local-github-entry" onClick={onSearch}>
          <span><Github size={18} /> {t('importGithub')}</span>
          <ArrowRight size={16} />
        </button>

      </section>

      <section className="local-capabilities" aria-label={t('coreCapabilities')}>
        <header className="local-capabilities-head">
          <span>{t('coreCapabilities')}</span>
          <h2>{t('capabilitiesTitle')}</h2>
          <p>{t('capabilitiesDesc')}</p>
        </header>

        <article>
          <div className="capability-meta"><i><Network size={18} /></i><span>01 · {t('capabilityFileLayer')}</span></div>
          <h3>{t('capabilityMapTitle')}</h3>
          <p>{t('capabilityMapDesc')}</p>
          <div className="capability-points"><span>{t('capabilityMapPoint1')}</span><span>{t('capabilityMapPoint2')}</span><span>{t('capabilityMapPoint3')}</span></div>
        </article>
        <article>
          <div className="capability-meta"><i><GitBranch size={18} /></i><span>02 · {t('capabilitySymbolLayer')}</span></div>
          <h3>{t('capabilityCallsTitle')}</h3>
          <p>{t('capabilityCallsDesc')}</p>
          <div className="capability-points"><span>{t('capabilityCallsPoint1')}</span><span>{t('capabilityCallsPoint2')}</span><span>{t('capabilityCallsPoint3')}</span></div>
        </article>
        <article>
          <div className="capability-meta"><i><Bot size={18} /></i><span>03 · {t('capabilityAILayer')}</span></div>
          <h3>{t('capabilityGuideTitle')}</h3>
          <p>{t('capabilityGuideDesc')}</p>
          <div className="capability-points"><span>{t('capabilityGuidePoint1')}</span><span>{t('capabilityGuidePoint2')}</span><span><HardDrive size={11} />{t('capabilityGuidePoint3')}</span></div>
        </article>
      </section>
    </main>
  );
}
