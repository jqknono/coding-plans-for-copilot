import * as vscode from 'vscode';
import type { ConfigStore, VendorConfig, VendorModelConfig } from '../config/configStore';
import { DEFAULT_MODEL_TOOLS } from '../constants';
import { getMessage } from '../i18n/i18n';
import { logger } from '../logging/outputChannelLogger';
import { AIModelConfig, buildRequestInit, normalizeHttpBaseUrl } from './baseProvider';
import { ModelLimits, resolveModelBudget } from './contextBudget';
import {
  buildVendorDiscoverySignature,
  isLikelyChatModel,
  mergeConfiguredModelOverrides,
  readModelId,
  readRuntimeFromGenericModelEntry,
  toVendorModelConfigs,
} from './genericProviderDiscovery';
import {
  ModelsDevCatalog,
  fetchModelsDevCatalog,
  inferDefaultApiStyleForModel,
  resolveModelsDevModelConfig,
} from './modelsDevCatalog';

type DiscoveryResult =
  | { kind: 'failed'; status?: number }
  | { kind: 'stale' }
  | { kind: 'resolved'; vendor: VendorConfig; models: VendorModelConfig[] };

/** GET-only discovery. Callers own fallback, persistence and (only in extension mode) publishing models. */
export class ModelDiscoveryService implements vscode.Disposable {
  private readonly lifetime = new AbortController();
  private catalog?: Promise<ModelsDevCatalog | undefined>;

  constructor(
    private readonly configStore: ConfigStore,
    private readonly loadCatalog: () => Promise<ModelsDevCatalog | undefined> = fetchModelsDevCatalog,
  ) {}

  get disposed(): boolean { return this.lifetime.signal.aborted; }

  dispose(): void { this.lifetime.abort(); }

  private async currentVendor(snapshot: VendorConfig, key: string): Promise<VendorConfig | undefined> {
    const currentKey = await this.configStore.getApiKey(snapshot.name);
    const current = this.configStore.getVendor(snapshot.name);
    return !this.disposed && current && currentKey === key && current.baseUrl === snapshot.baseUrl
      && buildVendorDiscoverySignature(current, currentKey) === buildVendorDiscoverySignature(snapshot, key)
      ? current : undefined;
  }

  async discoverAndMerge(vendor: VendorConfig, apiKey: string): Promise<DiscoveryResult> {
    const baseUrl = normalizeHttpBaseUrl(vendor.baseUrl);
    if (!baseUrl || !apiKey || !vendor.useModelsEndpoint || this.disposed) {
      return { kind: 'failed' };
    }
    try {
      const resolved = await this.withOptionalV1Retry(vendor, baseUrl, apiKey);
      if (!resolved) { return { kind: 'stale' }; }
      const { response, snapshot } = resolved;
      if (!response.ok) {
        await response.body?.cancel();
        return { kind: 'failed', status: response.status };
      }
      const models = await this.parseModels(snapshot, await response.json());
      const current = await this.currentVendor(snapshot, apiKey);
      if (!current) { return { kind: 'stale' }; }
      return {
        kind: 'resolved',
        vendor: current,
        models: mergeConfiguredModelOverrides(current.models, toVendorModelConfigs(models), current.defaultVision, current.name),
      };
    } catch {
      if (!this.disposed) { logger.warn('Model discovery failed', { vendor: vendor.name }); }
      return { kind: 'failed' };
    }
  }

  private async withOptionalV1Retry(vendor: VendorConfig, baseUrl: string, key: string) {
    const request = (url: string) => fetch(`${url}/models`, {
      method: 'GET',
      ...buildRequestInit(key, vendor.defaultApiStyle ?? 'chat-completions', vendor.authType, this.lifetime.signal),
    });
    const response = await request(baseUrl);
    if (response.status !== 404 || !this.canAppendV1ToBaseUrl(new URL(baseUrl)) || this.disposed) {
      return { response, snapshot: vendor };
    }
    const next = this.buildBaseUrlWithV1(baseUrl);
    const retry = getMessage('retryWithV1Action');
    const choice = await vscode.window.showWarningMessage(getMessage('retryWithV1Prompt', vendor.name, next), retry);
    if (choice !== retry) { return { response, snapshot: vendor }; }
    await response.body?.cancel();
    if (!await this.currentVendor(vendor, key)) { return undefined; }
    await this.configStore.updateVendorBaseUrl(vendor.name, next);
    const snapshot = { ...vendor, baseUrl: next };
    if (!await this.currentVendor(snapshot, key)) { return undefined; }
    return { response: await request(next), snapshot };
  }

  private canAppendV1ToBaseUrl(url: URL): boolean {
    const segments = url.pathname
      .split('/')
      .map((segment) => segment.trim().toLowerCase())
      .filter((segment) => segment.length > 0);

    if (segments.includes('v1')) {
      return false;
    }

    return segments.length === 0 || (segments.length === 1 && segments[0] === 'api');
  }

  private buildBaseUrlWithV1(baseUrl: string): string {
    const url = new URL(baseUrl);
    const pathname = url.pathname.replace(/\/$/, '');
    url.pathname = pathname + '/v1';
    return url.toString().replace(/\/$/, '');
  }

  private getModelsDevCatalog(): Promise<ModelsDevCatalog | undefined> {
    this.catalog ??= this.loadCatalog().catch(() => undefined).then((catalog) => {
      if (!catalog) { this.catalog = undefined; }
      return catalog;
    });
    return this.catalog;
  }

  async parseModels(vendor: VendorConfig, data: unknown): Promise<AIModelConfig[]> {
    const payload = data as { data?: unknown; models?: unknown } | null;
    const entries = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : data;
    if (!Array.isArray(entries)) { throw new Error('Invalid /models response'); }
    const modelsDevCatalog = entries.length ? await this.getModelsDevCatalog() : undefined;
    const models: AIModelConfig[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') { continue; }
      const modelId = readModelId(entry);
      if (!modelId || seen.has(modelId.toLowerCase()) || !isLikelyChatModel(modelId)) { continue; }
      seen.add(modelId.toLowerCase());
      try {
        const modelsDevConfig = resolveModelsDevModelConfig(modelsDevCatalog, modelId);
        // Leave inherited styles unset so later vendor changes also apply to these models.
        const inferredApiStyle = vendor.defaultApiStyle === undefined
          ? modelsDevConfig?.apiStyle ?? inferDefaultApiStyleForModel(modelId)
          : undefined;
        const runtime = readRuntimeFromGenericModelEntry(entry);
        const hasRuntimeLimits = runtime.maxTokens !== undefined ||
          runtime.maxInputTokens !== undefined || runtime.maxOutputTokens !== undefined;
        const tokenLimits: ModelLimits = {
          contextWindow: runtime.maxTokens ?? modelsDevConfig?.contextWindow,
          maxInputTokens: runtime.maxInputTokens ?? modelsDevConfig?.maxInputTokens,
          maxOutputTokens: runtime.maxOutputTokens ?? modelsDevConfig?.maxOutputTokens,
          limitSource: hasRuntimeLimits ? 'endpoint' : modelsDevConfig?.limitSource,
        };
        const resolvedTokens = resolveModelBudget(tokenLimits);
        const compositeId = `${vendor.name}/${modelId}`;
        const modelsDevToolCalling = modelsDevConfig?.capabilities?.tools;
        const modelsDevVision = modelsDevConfig?.capabilities?.vision;
        const modelsDevThinking = modelsDevConfig?.capabilities?.thinking;
        models.push({
          id: compositeId,
          vendor: 'coding-plans',
          family: vendor.name,
          name: modelId,
          version: vendor.name,
          maxTokens: tokenLimits.contextWindow ?? resolvedTokens.effectiveContextWindow,
          ...tokenLimits,
          tokenLimits,
          capabilities: {
            toolCalling: modelsDevToolCalling ?? runtime.toolCalling ?? DEFAULT_MODEL_TOOLS,
            imageInput: modelsDevVision ?? runtime.imageInput ?? vendor.defaultVision,
            ...(typeof modelsDevThinking === 'boolean' ? { thinking: modelsDevThinking } : {}),
          },
          apiStyle: inferredApiStyle,
          inputCost: modelsDevConfig?.price?.inputCost,
          cacheCost: modelsDevConfig?.price?.cacheCost,
          outputCost: modelsDevConfig?.price?.outputCost,
          longContextInputCost: modelsDevConfig?.price?.longContextInputCost,
          longContextCacheCost: modelsDevConfig?.price?.longContextCacheCost,
          longContextOutputCost: modelsDevConfig?.price?.longContextOutputCost,
          modelsDevEnriched: modelsDevConfig !== undefined,
          description: modelsDevConfig?.description ?? getMessage('genericDynamicModelDescription', vendor.name, modelId),
        });
      } catch {
        logger.warn('Skip discovered model with invalid limits', { vendor: vendor.name, modelId });
      }
    }
    logger.info('Completed /models discovery', { vendor: vendor.name, entries: entries.length, accepted: models.length });
    return models;
  }
}
