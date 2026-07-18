import { useEffect, useMemo, useState } from 'react';
import { getAIConfig, getAIModels } from '../api';

export function useAIModelCatalog(enabled = true) {
  const [state, setState] = useState({
    provider: '',
    configuredModel: '',
    models: [],
    loading: false,
    error: '',
  });

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: '' }));
    getAIConfig()
      .then(async (config) => {
        if (cancelled) return;
        setState((current) => ({
          ...current,
          provider: config.provider || '',
          configuredModel: config.model || '',
          loading: true,
          error: '',
        }));
        const result = await getAIModels(config);
        if (cancelled) return;
        setState({
          provider: config.provider || '',
          configuredModel: config.model || '',
          models: result.models || [],
          loading: false,
          error: '',
        });
      })
      .catch((error) => {
        if (cancelled) return;
        setState((current) => ({ ...current, loading: false, error: error.message || '模型目录读取失败' }));
      });
    return () => { cancelled = true; };
  }, [enabled]);

  const modelOptions = useMemo(() => {
    const options = [...state.models];
    if (state.configuredModel && !options.some((model) => model.id === state.configuredModel)) {
      options.unshift({ id: state.configuredModel, label: state.configuredModel });
    }
    return options;
  }, [state.models, state.configuredModel]);

  const defaultModel = state.configuredModel
    || modelOptions.find((model) => model.isDefault && !model.hidden)?.id
    || modelOptions.find((model) => !model.hidden)?.id
    || modelOptions[0]?.id
    || '';

  return { ...state, modelOptions, defaultModel };
}
