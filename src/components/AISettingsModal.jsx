import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, BrainCircuit, Check, ChevronDown, Database, FolderSearch, Github, RefreshCw, Route, Server, Settings, Sparkles, Terminal, X } from 'lucide-react';
import { getAIConfig, getAIModels, getAIProviderStatus, saveAIConfig } from '../api';
import { useI18n } from '../i18n';
import { filterModelCatalog } from '../lib/modelCatalog';
import BrandMark from './BrandMark';

const EMPTY_CONFIG = {
  provider: 'codex',
  baseURL: '',
  apiKey: '',
  hasApiKey: false,
  model: '',
  apiProtocol: 'responses',
  modelsPath: '/models',
  apiKeyHeader: 'Authorization',
  apiKeyPrefix: 'Bearer',
  temperature: 0.7,
  reasoningEffort: 'low',
  autoFileOverview: true,
  aiCoreSelection: false,
  githubToken: '',
};

const DEFAULT_REASONING = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

export default function AISettingsModal({ isOpen, onClose }) {
  const { t } = useI18n();
  const [config, setConfig] = useState(EMPTY_CONFIG);
  const [models, setModels] = useState([]);
  const [modelSource, setModelSource] = useState('');
  const [modelError, setModelError] = useState('');
  const [status, setStatus] = useState(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const configRequestedRef = useRef(false);
  const modelsRequestRef = useRef(0);
  const statusRequestRef = useRef(0);

  const providers = useMemo(() => [
    { id: 'codex', label: t('codexSubscription'), desc: t('codexDesc') },
    { id: 'openai', label: t('openaiApi'), desc: t('openaiDesc') },
    { id: 'compatible', label: t('compatibleApi'), desc: t('compatibleDesc') },
  ], [t]);

  const checkStatus = async () => {
    const requestId = ++statusRequestRef.current;
    setCheckingStatus(true);
    try {
      const nextStatus = await getAIProviderStatus();
      if (requestId === statusRequestRef.current) setStatus(nextStatus);
    } catch (err) {
      if (requestId === statusRequestRef.current) setStatus({ ready: false, message: err.message });
    } finally {
      if (requestId === statusRequestRef.current) setCheckingStatus(false);
    }
  };

  const discoverModels = async (draft, { silent = false } = {}) => {
    const requestId = ++modelsRequestRef.current;
    const usesApi = draft.provider !== 'codex';
    if (usesApi && (!draft.baseURL || (!draft.apiKey && !draft.hasApiKey))) {
      setFetchingModels(false);
      setModelError(t('fillApiFirst'));
      if (!silent) setError(t('fillApiFirst'));
      return;
    }
    setFetchingModels(true);
    setModelError('');
    if (!silent) setError('');
    try {
      const result = await getAIModels(draft);
      const list = result.models || [];
      if (requestId !== modelsRequestRef.current) return;
      setModels(list);
      setModelSource(result.source || '');
      if (!list.length) {
        setModelError(t('modelListEmpty'));
        if (!silent) setError(t('modelListEmpty'));
        return;
      }
      setConfig((current) => {
        if (current.provider !== draft.provider) return current;
        const selectedExists = list.some((model) => model.id === current.model);
        if (current.model && (selectedExists || current.provider !== 'codex')) return current;
        const preferred = list.find((model) => model.isDefault && !model.hidden)
          || list.find((model) => !model.hidden)
          || list[0];
        return { ...current, model: preferred?.id || current.model };
      });
    } catch (err) {
      if (requestId !== modelsRequestRef.current) return;
      setModelError(`${t('fetchModelsFailed')}: ${err.message}`);
      if (!silent) setError(`${t('fetchModelsFailed')}: ${err.message}`);
    } finally {
      if (requestId === modelsRequestRef.current) setFetchingModels(false);
    }
  };

  useEffect(() => {
    if (!isOpen || configLoaded || configRequestedRef.current) return;
    configRequestedRef.current = true;
    setLoadingConfig(true);
    setError('');
    setMessage('');
    getAIConfig()
      .then((saved) => {
        const next = { ...EMPTY_CONFIG, ...saved, apiKey: '', githubToken: '' };
        setConfig(next);
        setConfigLoaded(true);
        setLoadingConfig(false);
        void discoverModels(next, { silent: true });
        void checkStatus();
      })
      .catch((err) => {
        configRequestedRef.current = false;
        setError(`${t('fetchConfigFailed')}: ${err.message}`);
        setLoadingConfig(false);
      });
  }, [isOpen, configLoaded]);

  const update = (field, value) => setConfig((current) => ({ ...current, [field]: value }));
  const selectProvider = (provider) => {
    const next = { ...config, provider, model: provider === config.provider ? config.model : '' };
    if (provider === 'openai') {
      next.baseURL = 'https://api.openai.com/v1';
      next.apiProtocol = 'responses';
    } else if (provider === 'compatible') {
      if (config.provider !== 'compatible') next.baseURL = '';
      next.apiProtocol = config.provider === 'compatible' ? config.apiProtocol : 'chat-completions';
    } else {
      next.apiProtocol = 'responses';
    }
    modelsRequestRef.current += 1;
    statusRequestRef.current += 1;
    setConfig(next);
    setModels([]);
    setModelSource('');
    setModelError('');
    setFetchingModels(false);
    setCheckingStatus(false);
    setStatus(null);
    if (provider === 'codex' || (next.baseURL && (next.apiKey || next.hasApiKey))) {
      discoverModels(next, { silent: true });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const saved = await saveAIConfig(config);
      setConfig((current) => ({ ...current, ...saved, apiKey: '', githubToken: '' }));
      window.dispatchEvent(new CustomEvent('code-atlas-ai-config', { detail: saved }));
      setMessage(t('configSaved'));
      await checkStatus();
    } catch (err) { setError(`${t('saveFailed')}: ${err.message}`); }
    finally { setSaving(false); }
  };

  if (!isOpen) return null;
  const usesApi = config.provider !== 'codex';
  const usesResponses = config.provider === 'codex' || config.provider === 'openai' || config.apiProtocol === 'responses';
  const selectedModel = models.find((model) => model.id === config.model);
  const reasoningOptions = selectedModel?.supportedReasoningEfforts?.length
    ? selectedModel.supportedReasoningEfforts
    : DEFAULT_REASONING;
  const completeReasoningOptions = [...new Set([config.reasoningEffort, ...reasoningOptions].filter(Boolean))];
  const selectedProvider = providers.find((item) => item.id === config.provider);
  const routeDestination = config.provider === 'codex'
    ? `${selectedProvider?.label || t('codexSubscription')} · ${config.model || t('providerDefaultModel')}`
    : `${config.baseURL || t('baseUrlNotSet')} · ${config.model || t('modelNotSet')}`;

  return (
    <div className="modal-overlay local-modal-overlay" onClick={onClose}>
      <section className="modal-content settings-modal" onClick={(event) => event.stopPropagation()} aria-labelledby="settings-title">
        <header className="local-modal-header">
          <div className="local-modal-heading"><BrandMark size={38} /><div><h2 id="settings-title">{t('settingsTitle')}</h2><p>{t('settingsSubtitle')}</p></div></div>
          <button className="local-modal-close" onClick={onClose} aria-label={t('close')}><X size={18} /></button>
        </header>

        <div className="settings-scroll">
          {loadingConfig && <div className="settings-inline-loading" role="status"><RefreshCw size={14} className="spin" />{t('loadingSettings')}</div>}
          <fieldset className={`settings-form ${loadingConfig ? 'is-loading' : ''}`} disabled={loadingConfig} aria-busy={loadingConfig}>
            <section className="settings-section">
              <div className="settings-section-label"><span>{t('provider')}</span><small>{t('savedLocally')}</small></div>
              <div className="ai-provider-grid">
                {providers.map((item) => <button key={item.id} type="button" className={`ai-provider-option ${config.provider === item.id ? 'active' : ''}`} onClick={() => selectProvider(item.id)}><span className="provider-radio" /><strong>{item.label}</strong><small>{item.desc}</small></button>)}
              </div>
            </section>

            {config.provider === 'codex' && <div className="codex-login-card">
              <Terminal size={19} /><div><strong>{t('localSubscription')}</strong><p>{t('localSubscriptionDesc')}</p>
                <div className={`provider-status ${status?.ready ? 'ready' : 'not-ready'}`}><span>{checkingStatus || loadingConfig ? t('checking') : (status?.message || (status?.ready ? t('connected') : t('unavailable')))}</span><button type="button" onClick={checkStatus} disabled={checkingStatus}><RefreshCw size={14} className={checkingStatus ? 'spin' : ''} />{t('checkAgain')}</button></div>
              </div>
            </div>}

            {usesApi && <>
              <section className="settings-field-grid">
                <Field label={t('baseUrl')} hint={config.provider === 'openai' ? t('baseUrlHintOpenAI') : t('baseUrlHintCompatible')}><input value={config.baseURL} onChange={(event) => update('baseURL', event.target.value)} placeholder="https://api.example.com/v1" /></Field>
                <Field label={t('apiKey')} hint={config.hasApiKey ? t('apiKeySavedHint') : t('apiKeyHint')}><input type="password" placeholder={config.hasApiKey ? t('apiKeySaved') : 'sk-…'} value={config.apiKey} onChange={(event) => update('apiKey', event.target.value)} /></Field>
              </section>
              {config.provider === 'compatible' && <Field label={t('apiProtocol')} hint={t('apiProtocolHint')}>
                <div className="select-wrap"><select value={config.apiProtocol} onChange={(event) => update('apiProtocol', event.target.value)}><option value="chat-completions">Chat Completions</option><option value="responses">Responses API</option></select><ChevronDown size={15} /></div>
              </Field>}
            </>}

            <Field label={t('modelLabel')} hint={t('modelHintDynamic')}>
              <div className="model-input-row">
                <ModelPicker
                  value={config.model}
                  models={models}
                  loading={fetchingModels}
                  error={modelError}
                  placeholder={config.provider === 'codex' ? t('providerDefaultModel') : t('modelPlaceholder')}
                  onChange={(value) => update('model', value)}
                  t={t}
                />
                <button className="provider-refresh" type="button" onClick={() => discoverModels(config)} disabled={fetchingModels} title={t('refreshModels')}><RefreshCw size={16} className={fetchingModels ? 'spin' : ''} /></button>
              </div>
              {(fetchingModels || models.length > 0 || selectedModel?.description || modelError) && <div className={`model-discovery-meta ${modelError ? 'error' : ''}`} aria-live="polite">
                <span>{fetchingModels ? t('loadingModels') : (modelError || `${t('modelsDiscovered', { count: models.length })}${modelSource === 'codex-account' ? ` · ${t('currentSubscription')}` : ''}`)}</span>
                {!fetchingModels && selectedModel?.description && <small>{selectedModel.description}</small>}
              </div>}
            </Field>

            <div className="settings-field-grid">
              {usesResponses && <Field label={t('reasoning')} hint={selectedModel?.defaultReasoningEffort ? t('modelDefaultReasoning', { level: selectedModel.defaultReasoningEffort }) : t('reasoningHintDynamic')}><div className="select-wrap"><select value={config.reasoningEffort} onChange={(event) => update('reasoningEffort', event.target.value)}>{completeReasoningOptions.map((level) => <option key={level} value={level}>{level}</option>)}</select><ChevronDown size={15} /></div></Field>}
              {usesApi && config.apiProtocol === 'chat-completions' && <Field label={t('temperature')} hint={t('currentValue', { value: config.temperature })}><input className="settings-range" type="range" min="0" max="1" step="0.1" value={config.temperature} onChange={(event) => update('temperature', Number(event.target.value))} /></Field>}
            </div>

            <section className="ai-path-section" aria-labelledby="ai-path-title">
              <header className="ai-path-heading">
                <Route size={18} />
                <div><strong id="ai-path-title">{t('aiProcessingPath')}</strong><small>{t('aiProcessingPathHint')}</small></div>
              </header>
              <div className="ai-path-flow">
                <PathStep icon={FolderSearch} label={t('aiPathLocal')} detail={t('aiPathLocalDetail')} />
                <ArrowRight className="ai-path-arrow" size={15} aria-hidden="true" />
                <PathStep icon={Server} label={t('aiPathServer')} detail={t('aiPathServerDetail')} />
                <ArrowRight className="ai-path-arrow" size={15} aria-hidden="true" />
                <PathStep icon={Sparkles} label={t('aiPathProvider')} detail={routeDestination} />
                <ArrowRight className="ai-path-arrow" size={15} aria-hidden="true" />
                <PathStep icon={Database} label={t('aiPathStorage')} detail={t('aiPathStorageDetail')} />
              </div>
              <div className="ai-scope-list">
                <div><span className="ai-scope-badge automatic">{t('aiPathAutomatic')}</span><p>{t('aiPathAutomaticDetail')}</p></div>
                <div><span className="ai-scope-badge manual">{t('aiPathManual')}</span><p>{t('aiPathManualDetail')}</p></div>
              </div>
              <p className="ai-path-safety"><Check size={14} />{t('aiPathSafety')}</p>
            </section>

            <section className="ai-guide-setting">
              <Sparkles size={19} />
              <div><strong>{t('autoFileOverview')}</strong><small>{t('autoFileOverviewHint')}</small></div>
              <label className="settings-switch"><input type="checkbox" checked={config.autoFileOverview} onChange={(event) => update('autoFileOverview', event.target.checked)} /><span /></label>
            </section>

            <section className="ai-guide-setting">
              <BrainCircuit size={19} />
              <div><strong>{t('aiCoreSelection')}</strong><small>{t('aiCoreSelectionHint')}</small></div>
              <label className="settings-switch"><input type="checkbox" checked={config.aiCoreSelection} onChange={(event) => update('aiCoreSelection', event.target.checked)} /><span /></label>
            </section>

            {usesApi && <details className="provider-advanced"><summary>{t('connectionAdvanced')}<ChevronDown size={15} /></summary>
              <section className="settings-field-grid">
                <Field label={t('modelsPath')} hint={t('modelsPathHint')}><input value={config.modelsPath} onChange={(event) => update('modelsPath', event.target.value)} placeholder="/models" /></Field>
                <Field label={t('apiKeyHeader')} hint={t('apiKeyHeaderHint')}><input value={config.apiKeyHeader} onChange={(event) => update('apiKeyHeader', event.target.value)} placeholder="Authorization" /></Field>
              </section>
              <Field label={t('apiKeyPrefix')} hint={t('apiKeyPrefixHint')}><input value={config.apiKeyPrefix} onChange={(event) => update('apiKeyPrefix', event.target.value)} placeholder="Bearer" /></Field>
            </details>}

            <details className="provider-advanced"><summary><span><Github size={15} />{t('githubAdvanced')}</span><ChevronDown size={15} /></summary><Field label={t('githubToken')} hint={config.hasGithubToken ? t('githubTokenSavedHint') : t('githubTokenHint')}><input type="password" placeholder={config.hasGithubToken ? t('apiKeySaved') : 'github_pat_…'} value={config.githubToken} onChange={(event) => update('githubToken', event.target.value)} /></Field></details>
            {message && <p className="provider-message success"><Check size={16} />{message}</p>}
            {error && <p className="provider-message error"><AlertCircle size={16} />{error}</p>}
          </fieldset>
        </div>
        <footer className="local-modal-footer"><button className="provider-cancel" onClick={onClose} disabled={saving}>{t('close')}</button><button className="provider-save" onClick={handleSave} disabled={saving || loadingConfig}><Settings size={15} />{saving ? t('saving') : t('saveSettings')}</button></footer>
      </section>
    </div>
  );
}

function PathStep({ icon: Icon, label, detail }) {
  return <article className="ai-path-step"><Icon size={16} /><div><strong>{label}</strong><small>{detail}</small></div></article>;
}

function ModelPicker({ value, models, loading, error, placeholder, onChange, t }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef(null);
  const visibleModels = useMemo(() => filterModelCatalog(models, query), [models, query]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const showAllModels = () => {
    setQuery('');
    setOpen(true);
  };

  return <div className={`model-picker ${open ? 'open' : ''}`} ref={rootRef}>
    <div className="model-picker-control">
      <input
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls="ai-model-options"
        aria-label={t('modelLabel')}
        autoComplete="off"
        value={value}
        onFocus={showAllModels}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            showAllModels();
          }
        }}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next);
          setQuery(next);
          setOpen(true);
        }}
        placeholder={placeholder}
      />
      <button
        type="button"
        className="model-picker-toggle"
        aria-label={t('openModelList')}
        aria-expanded={open}
        title={t('openModelList')}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (open) setOpen(false);
          else showAllModels();
        }}
      ><ChevronDown size={16} /></button>
    </div>

    {open && <div className="model-picker-menu" id="ai-model-options" role="listbox" aria-label={t('availableModels')}>
      {loading && <div className="model-picker-state"><RefreshCw size={14} className="spin" />{t('loadingModels')}</div>}
      {!loading && visibleModels.map((model) => <button
        key={model.id}
        type="button"
        role="option"
        aria-selected={model.id === value}
        className={`model-picker-option ${model.id === value ? 'selected' : ''}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onChange(model.id);
          setQuery('');
          setOpen(false);
        }}
      >
        <span><strong>{model.label || model.id}</strong>{model.label && model.label !== model.id && <code>{model.id}</code>}</span>
        {model.id === value && <Check size={15} />}
      </button>)}
      {!loading && !visibleModels.length && <div className={`model-picker-state ${error ? 'error' : ''}`}>{error || (models.length ? t('noMatchingModels') : t('noModelsAvailable'))}</div>}
    </div>}
  </div>;
}

function Field({ label, hint, children }) {
  return <label className="settings-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
