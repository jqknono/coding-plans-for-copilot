import * as vscode from 'vscode';
import {
  BaseAIProvider,
  RefreshModelsOptions,
  BaseLanguageModel,
  AIModelConfig,
  ChatMessage,
  ChatThinkingBlock,
  ChatToolCall,
  ChatToolDefinition,
  ReasoningEffortValue,
  ReasoningEffortFormat,
  getCompactErrorMessage,
  normalizeHttpBaseUrl,
} from './baseProvider';
import { ConfigStore, readStreamTimeouts, VendorApiStyle, VendorAuthType, VendorConfig, VendorModelConfig } from '../config/configStore';
import { StreamMonitor } from './streamMonitor';
import {
  ANTHROPIC_EFFORT_VALUES,
  AnthropicEffort,
  resolveAnthropicThinkingBudgetTokens,
  CHAT_THINKING_EFFORT_VALUES,
  ChatThinkingEffort,
  DEFAULT_MODEL_TOOLS,
  DEFAULT_RESPONSES_REASONING_SUMMARY,
  ENABLE_THINKING_MODEL_OPTION_KEY,
  EFFORT_MODEL_OPTION_KEY,
  REASONING_EFFORT_MODEL_OPTION_KEY,
  REASONING_SUMMARY_MODEL_OPTION_KEY,
  RESPONSE_TRACE_ID_FIELD,
  RESPONSES_REASONING_SUMMARY_VALUES,
  RESPONSES_THINKING_EFFORT_VALUES,
  ResponsesReasoningSummary,
  ResponsesThinkingEffort,
  THINKING_EFFORT_MODEL_OPTION_KEY,
  THINKING_TYPE_MODEL_OPTION_KEY,
} from '../constants';
import { getMessage, isChinese } from '../i18n/i18n';
import { logger } from '../logging/outputChannelLogger';
import {
  ModelDiscoveryResult,
  ModelVendorMapping,
  VendorDiscoveryState,
  buildVendorDiscoverySignature,
  mergeConfiguredModelOverrides,
  shouldSuppressDiscoveryRetry,
  toVendorModelConfigs,
  toVendorStateKey,
} from './genericProviderDiscovery';
import {
  ModelsDevCatalog,
  fetchModelsDevCatalog,
  inferDefaultApiStyleForModel,
  resolveModelsDevModelConfig,
} from './modelsDevCatalog';
import {
  AnthropicStreamEvent,
  AnthropicChatRequest,
  AnthropicChatResponse,
  OpenAIChatStreamChunk,
  OpenAIChatRequest,
  OpenAIChatResponse,
  OpenAIResponsesInputItem,
  OpenAIResponsesStreamEvent,
  OpenAIResponsesRequest,
  OpenAIResponsesResponse,
  applyAnthropicStreamEvent,
  applyOpenAIChatStreamChunk,
  applyOpenAIResponsesStreamEvent,
  buildAnthropicToolChoice,
  buildAnthropicToolDefinitions,
  buildOpenAIResponsesToolDefinitions,
  createAnthropicStreamState,
  createOpenAIChatStreamState,
  createOpenAIResponsesStreamState,
  finalizeAnthropicStreamState,
  finalizeOpenAIChatStreamState,
  finalizeOpenAIResponsesStreamState,
  parseAnthropicResponse,
  parseOpenAIResponsesResponse,
  readOpenAIChatMessageContentText,
  readOpenAIChatMessageReasoningText,
  restoreResponsesToolArguments,
  summarizeAnthropicResponseForLogging,
  summarizeOpenAIChatResponse,
  summarizeOpenAIResponsesResponse,
  toAnthropicMessages,
  toOpenAIChatMessages,
  toOpenAIResponsesInputWithoutInstructions,
} from './genericProviderProtocols';
import { attachTokenUsage, normalizeTokenUsage, NormalizedTokenUsage } from './tokenUsage';
import { resolveModelBudget, resolveRequestBudget } from './contextBudget';
import type { ModelLimits, ResolvedModelBudget } from './contextBudget';

interface RequestLifetime {
  signal: AbortSignal;
  streaming: boolean;
  monitor?: StreamMonitor;
  timeoutError?: vscode.LanguageModelError;
  dispose(): void;
}

interface CapturedRequestContext {
  readonly modelId: string;
  readonly mapping: ModelVendorMapping;
  readonly configuredModel?: VendorModelConfig;
  readonly modelSnapshot: BaseLanguageModel;
  readonly apiKeyResult: Promise<{ ok: true; apiKey: string } | { ok: false; error: unknown }>;
}

interface GenericChatRequest {
  modelId: string;
  messages: vscode.LanguageModelChatMessage[];
  options?: vscode.LanguageModelChatRequestOptions;
  capabilities: vscode.LanguageModelChatCapabilities;
  budget: ResolvedModelBudget;
  modelSnapshot: BaseLanguageModel;
  configuredModel?: VendorModelConfig;
  lifetime?: RequestLifetime;
}

/** 直接调用 provider 时也在入口补齐快照；模型入口始终传入已解析的预算。 */
type GenericChatRequestInput = Omit<GenericChatRequest, 'budget' | 'modelSnapshot'> &
  Partial<Pick<GenericChatRequest, 'budget' | 'modelSnapshot'>>;

interface RetryWithV1PromptResult {
  baseUrl: string;
  vendor: VendorConfig;
}

interface RequestTraceContext {
  traceId: string;
  vendorName: string;
  modelId: string;
  modelName: string;
  protocol: VendorApiStyle;
}

interface RequestModelOptions {
  [THINKING_EFFORT_MODEL_OPTION_KEY]?: unknown;
  [REASONING_EFFORT_MODEL_OPTION_KEY]?: unknown;
  [EFFORT_MODEL_OPTION_KEY]?: unknown;
  [THINKING_TYPE_MODEL_OPTION_KEY]?: unknown;
  [ENABLE_THINKING_MODEL_OPTION_KEY]?: unknown;
  [REASONING_SUMMARY_MODEL_OPTION_KEY]?: unknown;
}

interface ResolvedThinkingOptions<Effort extends string> {
  thinking?: {
    type: 'enabled' | 'disabled';
  };
  effort?: Effort;
}

interface ResolvedOpenAIResponsesReasoningOptions {
  reasoning: {
    effort: ResponsesThinkingEffort;
    summary?: ResponsesReasoningSummary;
  };
}

interface ResolvedAnthropicThinkingOptions {
  thinking?:
    | {
        type: 'enabled';
        budget_tokens: number;
        display?: 'summarized';
      }
    | {
        type: 'disabled';
      };
  effort?: AnthropicEffort;
}

interface ParsedSseEvent {
  event?: string;
  data: string;
}

interface StreamingCompletionResult {
  content: string;
  reasoningContent?: string;
  thinkingBlocks?: ChatThinkingBlock[];
  toolCalls: ChatToolCall[];
  usage?: Record<string, unknown>;
  responseId?: string;
  streamedReasoning?: boolean;
}

/** Only local hard deadlines stop the chat turn; upstream timeouts keep their error policy. */
export class StreamTimeoutError extends vscode.LanguageModelError {}

export class RequestValidationError extends vscode.LanguageModelError {
  constructor(message: string, readonly toolSchema: boolean) {
    super(message);
  }
}

const EMPTY_MODEL_RESPONSE_ERROR_CODE = 'coding-plans.empty-model-response';

function markEmptyModelResponseError(error: vscode.LanguageModelError): vscode.LanguageModelError {
  try {
    Object.defineProperty(error, 'code', {
      value: EMPTY_MODEL_RESPONSE_ERROR_CODE,
      configurable: true,
      writable: true,
    });
  } catch {
    // ignore when runtime prevents overriding the code field
  }
  return error;
}

export function isEmptyModelResponseError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  return (error as { code?: unknown }).code === EMPTY_MODEL_RESPONSE_ERROR_CODE;
}

class AsyncIterableQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<T>) => void;
    reject: (reason?: unknown) => void;
  }> = [];
  private closed = false;
  private failure: unknown;

  push(item: T): void {
    if (this.closed || this.failure) {
      return;
    }

    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ value: item, done: false });
      return;
    }

    this.items.push(item);
  }

  close(): void {
    if (this.closed || this.failure) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.resolve({ value: undefined as T, done: true });
    }
  }

  fail(error: unknown): void {
    if (this.closed || this.failure) {
      return;
    }
    this.failure = error;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.reject(error);
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length > 0) {
          const value = this.items.shift() as T;
          return Promise.resolve({ value, done: false });
        }
        if (this.failure) {
          return Promise.reject(this.failure);
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as T, done: true });
        }

        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
    };
  }
}

const LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX = '[coding-plans][language-models-discovery]';
const REQUEST_MESSAGE_CONTENT_LOG_LIMIT = 1000;

export class GenericLanguageModel extends BaseLanguageModel {
  constructor(provider: BaseAIProvider, modelInfo: AIModelConfig) {
    super(provider, modelInfo);
  }

  public prepareRequestOptions(
    options?: vscode.LanguageModelChatRequestOptions,
  ): vscode.LanguageModelChatRequestOptions {
    return (this.provider as GenericAIProvider).prepareRequestOptions(this.id, options);
  }

  async sendRequest(
    messages: vscode.LanguageModelChatMessage[],
    options?: vscode.LanguageModelChatRequestOptions,
    token?: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelChatResponse> {
    if (token?.isCancellationRequested) {
      throw new vscode.LanguageModelError(getMessage('requestCancelled'));
    }
    const provider = this.provider as GenericAIProvider;
    const preparedOptions = this.prepareRequestOptions(options);
    const budget = resolveRequestBudget(this.contextBudget, preparedOptions.modelOptions?.contextSize);
    const request: GenericChatRequest = {
      modelId: this.id,
      messages,
      options: preparedOptions,
      capabilities: this.capabilities,
      budget,
      modelSnapshot: this,
    };

    try {
      return await provider.sendRequest(request, token);
    } catch (error) {
      if (error instanceof vscode.LanguageModelError) {
        throw error;
      }
      throw new vscode.LanguageModelError(getMessage('requestFailed', getCompactErrorMessage(error)));
    }
  }
}

export class GenericAIProvider extends BaseAIProvider {
  private modelVendorMap = new Map<string, ModelVendorMapping>();
  private readonly requestContexts = new WeakMap<vscode.LanguageModelChatRequestOptions, CapturedRequestContext>();
  private readonly vendorDiscoveryState = new Map<string, VendorDiscoveryState>();
  private readonly emptyOpenAIChatPromptedModelKeys = new Set<string>();
  private refreshModelsInFlight: Promise<void> | undefined;
  private refreshModelsPending = false;
  private forceDiscoveryRetryRequested = false;
  private endpointDiscoveryRequested = false;
  private readonly endpointDiscoveryVendors = new Set<string>();
  private modelsSnapshot = '';
  private modelsDevCatalogPromise: Promise<ModelsDevCatalog | undefined> | undefined;

  constructor(
    context: vscode.ExtensionContext,
    private readonly configStore: ConfigStore,
  ) {
    super(context);
    this.disposables.push(
      this.configStore.onDidChange(() => {
        void this.refreshModels();
      }),
    );
  }

  async initialize(): Promise<void> {
    await this.refreshModels();
  }

  getVendor(): string {
    return 'coding-plans';
  }

  getConfigSection(): string {
    return 'coding-plans';
  }

  getBaseUrl(): string {
    const vendors = this.configStore.getVendors();
    return vendors[0]?.baseUrl || '';
  }

  getApiKey(): string {
    return this.configStore.getVendors().length > 0 ? 'configured' : '';
  }

  async setApiKey(_apiKey: string): Promise<void> {
    // Per-vendor API keys are managed via configStore.setApiKey(vendorName, apiKey)
  }

  getPredefinedModels(): AIModelConfig[] {
    return [];
  }

  convertMessages(messages: vscode.LanguageModelChatMessage[]): ChatMessage[] {
    return this.toProviderMessages(messages);
  }

  private convertRequestMessages(messages: vscode.LanguageModelChatMessage[]): ChatMessage[] {
    const providerMessages = this.convertMessages(messages);
    const locale = vscode.workspace.getConfiguration('coding-plans').get<string>('locale', '').trim();
    if (locale.length === 0) {
      return providerMessages;
    }

    const localeInstruction =
      `Use ${locale} for all natural-language reasoning/thinking content you emit and for the final response. ` +
      'Preserve code, identifiers, file paths, commands, API fields, and literal text when required by the task.';
    let insertionIndex = 0;
    for (let index = 0; index < providerMessages.length; index += 1) {
      if (providerMessages[index].role === 'system') {
        insertionIndex = index + 1;
      }
    }
    providerMessages.splice(insertionIndex, 0, {
      role: 'system',
      content: localeInstruction,
    });
    return providerMessages;
  }

  async refreshModels(options: RefreshModelsOptions = {}): Promise<void> {
    if (options.forceDiscoveryRetry) {
      this.forceDiscoveryRetryRequested = true;
    }
    if (options.discoverFromEndpoint) {
      if (options.vendorNames) {
        options.vendorNames.forEach((name) => this.endpointDiscoveryVendors.add(name));
      } else {
        this.endpointDiscoveryRequested = true;
      }
    }

    if (this.refreshModelsInFlight) {
      this.refreshModelsPending = true;
      return this.refreshModelsInFlight;
    }

    const running = (async () => {
      try {
        do {
          const forceDiscoveryRetry = this.forceDiscoveryRetryRequested;
          const discoverFromEndpoint = this.endpointDiscoveryRequested || this.endpointDiscoveryVendors.size > 0;
          const vendorNames = this.endpointDiscoveryRequested ? undefined : [...this.endpointDiscoveryVendors];
          this.forceDiscoveryRetryRequested = false;
          this.endpointDiscoveryRequested = false;
          this.endpointDiscoveryVendors.clear();
          this.refreshModelsPending = false;
          await this.refreshModelsInternal({ forceDiscoveryRetry, discoverFromEndpoint, vendorNames });
        } while (this.refreshModelsPending || this.forceDiscoveryRetryRequested || this.endpointDiscoveryRequested
          || this.endpointDiscoveryVendors.size > 0);
      } finally {
        // Clear before resolving: a new request must not attach to a finished loop.
        this.refreshModelsInFlight = undefined;
      }
    })();

    this.refreshModelsInFlight = running;
    await running;
  }

  private async refreshModelsInternal(options: RefreshModelsOptions = {}): Promise<void> {
    const forceDiscoveryRetry = options.forceDiscoveryRetry === true;
    const discoverFromEndpoint = options.discoverFromEndpoint === true;
    const vendors = structuredClone(this.configStore.getVendors());
    const maxContextWindowOverride = this.configStore.getMaxContextWindowOverride();
    logger.info('Refreshing Coding Plans vendor models', {
      vendorCount: vendors.length,
      forceDiscoveryRetry,
      discoverFromEndpoint,
      maxContextWindowOverride,
      vendors: vendors.map((vendor) => this.summarizeVendorForLog(vendor)),
    });
    logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} existing discovery state before refresh`, {
      states: Array.from(this.vendorDiscoveryState.entries()).map(([vendorKey, state]) => ({
        vendorKey,
        state: this.summarizeDiscoveryStateForLog(state),
      })),
    });
    const nextModelVendorMap = new Map<string, ModelVendorMapping>();
    const allModelConfigs: AIModelConfig[] = [];
    const activeVendorKeys = new Set(vendors.map((vendor) => toVendorStateKey(vendor.name)));

    for (const vendorKey of Array.from(this.vendorDiscoveryState.keys())) {
      if (!activeVendorKeys.has(vendorKey)) {
        this.vendorDiscoveryState.delete(vendorKey);
      }
    }

    for (const vendor of vendors) {
      if (!vendor.baseUrl) {
        logger.warn('Skip vendor with empty baseUrl', {
          vendor: this.summarizeVendorForLog(vendor),
        });
        continue;
      }
      const vendorKey = toVendorStateKey(vendor.name);
      const configuredModels = this.buildConfiguredModelsForVendor(vendor, maxContextWindowOverride);
      const apiKey = await this.configStore.getApiKey(vendor.name);
      const diagnosticSignature = apiKey ? buildVendorDiscoverySignature(vendor, apiKey) : undefined;
      const previousState = this.vendorDiscoveryState.get(vendorKey);
      logger.info('Evaluating vendor models', {
        vendor: vendor.name,
        useModelsEndpoint: vendor.useModelsEndpoint,
        configuredCount: configuredModels.length,
      });
      logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} vendor evaluation details`, {
        vendor: this.summarizeVendorForLog(vendor),
        vendorKey,
        configuredModels: this.summarizeResolvedModelsForLog(configuredModels),
        apiKeyPresent: apiKey.trim().length > 0,
        apiKeyLength: apiKey.length,
        signature: diagnosticSignature,
        previousState: this.summarizeDiscoveryStateForLog(previousState),
        forceDiscoveryRetry,
      });

      if (!vendor.useModelsEndpoint || !discoverFromEndpoint
        || (options.vendorNames && !options.vendorNames.includes(vendor.name))) {
        this.vendorDiscoveryState.delete(vendorKey);
        logger.info('Using settings models for vendor', {
          vendor: vendor.name,
          discoveryEnabled: vendor.useModelsEndpoint && discoverFromEndpoint,
          modelCount: configuredModels.length,
        });
        this.appendResolvedModels(vendor, configuredModels, allModelConfigs, nextModelVendorMap);
        continue;
      }

      const signature = buildVendorDiscoverySignature(vendor, apiKey);

      if (!apiKey) {
        this.vendorDiscoveryState.delete(vendorKey);
        logger.warn('Missing API key; falling back to settings models', {
          vendor: vendor.name,
          fallbackCount: configuredModels.length,
        });
        this.appendResolvedModels(vendor, configuredModels, allModelConfigs, nextModelVendorMap);
        continue;
      }

      if (
        previousState &&
        previousState.signature === signature &&
        previousState.suppressRetry &&
        !forceDiscoveryRetry
      ) {
        const cached = previousState.cachedModels.length > 0 ? previousState.cachedModels : configuredModels;
        logger.warn('Using cached/settings models because discovery retry is suppressed', {
          vendor: vendor.name,
          cachedCount: previousState.cachedModels.length,
          fallbackCount: configuredModels.length,
          resolvedCount: cached.length,
        });
        this.appendResolvedModels(vendor, cached, allModelConfigs, nextModelVendorMap);
        continue;
      }

      if (
        previousState &&
        previousState.signature === signature &&
        previousState.suppressRetry &&
        forceDiscoveryRetry
      ) {
        logger.info('Force refresh bypassed suppressed discovery retry', { vendor: vendor.name });
      }

      const discovered = await this.discoverModelsFromApi(vendor, apiKey);
      if (discovered.failed) {
        const fallbackModels =
          previousState && previousState.signature === signature && previousState.cachedModels.length > 0
            ? previousState.cachedModels
            : configuredModels;
        logger.warn('Model discovery failed; using fallback models', {
          vendor: vendor.name,
          status: discovered.status,
          cachedCount: previousState?.cachedModels.length ?? 0,
          configuredCount: configuredModels.length,
          resolvedCount: fallbackModels.length,
        });
        this.vendorDiscoveryState.set(vendorKey, {
          signature,
          suppressRetry: shouldSuppressDiscoveryRetry(discovered.status),
          cachedModels: fallbackModels,
        });
        this.appendResolvedModels(vendor, fallbackModels, allModelConfigs, nextModelVendorMap);
        continue;
      }

      const currentVendor = await this.getCurrentVendorIfDiscoverySnapshotIsCurrent(vendor, signature);
      if (!currentVendor) {
        logger.info('Skip stale /models discovery write because vendor config changed during refresh', {
          vendor: vendor.name,
          signature,
        });
        this.refreshModelsPending = true;
        if (discoverFromEndpoint) {
          if (options.vendorNames) {
            this.endpointDiscoveryVendors.add(vendor.name);
          } else {
            this.endpointDiscoveryRequested = true;
          }
        }
        continue;
      }

      // When useModelsEndpoint is enabled, discovered model names are the source of truth.
      // User-authored overrides are preserved while models.dev metadata refreshes automatic fields.
      const discoveredVendorModels = toVendorModelConfigs(discovered.models);
      const mergedVendorModels = mergeConfiguredModelOverrides(
        currentVendor.models,
        discoveredVendorModels,
        currentVendor.defaultVision,
        currentVendor.name,
      );
      const resolvedModels = this.buildConfiguredModelsFromVendorModels(
        currentVendor,
        mergedVendorModels,
        maxContextWindowOverride,
      );
      const discoveredSignature = buildVendorDiscoverySignature({ ...currentVendor, models: mergedVendorModels }, apiKey);
      logger.info('Using /models discovery results for vendor', {
        vendor: vendor.name,
        discoveredCount: discovered.models.length,
        normalizedCount: discoveredVendorModels.length,
        mergedCount: mergedVendorModels.length,
      });
      logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} vendor discovery merge details`, {
        vendor: vendor.name,
        discoveredModels: this.summarizeResolvedModelsForLog(discovered.models),
        discoveredVendorModels: this.summarizeVendorModelConfigsForLog(discoveredVendorModels),
        mergedVendorModels: this.summarizeVendorModelConfigsForLog(mergedVendorModels),
        resolvedModels: this.summarizeResolvedModelsForLog(resolvedModels),
        discoveredSignature,
      });

      try {
        await this.configStore.updateVendorModels(currentVendor.name, mergedVendorModels);
      } catch (error) {
        logger.warn(`Failed to update models config for ${vendor.name}.`, error);
      }

      this.vendorDiscoveryState.set(vendorKey, {
        signature: discoveredSignature,
        suppressRetry: false,
        cachedModels: resolvedModels,
      });
      this.appendResolvedModels(currentVendor, resolvedModels, allModelConfigs, nextModelVendorMap);
    }

    const nextModelsSnapshot = this.buildModelsSnapshot(allModelConfigs);
    const modelsChanged = nextModelsSnapshot !== this.modelsSnapshot;
    const nextModels = allModelConfigs.map((m) => this.createModel(m));
    // 新模型与映射在同一同步段发布，刷新等待期间继续服务当前模型。
    this.modelVendorMap = nextModelVendorMap;
    this.models = nextModels;
    this.modelsSnapshot = nextModelsSnapshot;
    logger.info('Coding Plans models refreshed', {
      modelCount: this.models.length,
      modelIds: this.models.map((m) => m.id),
      modelsChanged,
      modelVendorMapCount: this.modelVendorMap.size,
    });
    logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} final refresh snapshot`, {
      models: this.summarizeResolvedModelsForLog(allModelConfigs),
      modelVendorMappings: Array.from(this.modelVendorMap.entries())
        .slice(0, 50)
        .map(([id, mapping]) => ({
          id,
          vendor: mapping.vendor.name,
          modelName: mapping.modelName,
          apiStyle: mapping.apiStyle,
        })),
      discoveryStates: Array.from(this.vendorDiscoveryState.entries()).map(([vendorKey, state]) => ({
        vendorKey,
        state: this.summarizeDiscoveryStateForLog(state),
      })),
    });
    if (modelsChanged) {
      this.modelChangedEmitter.fire();
    } else {
      logger.debug('Coding Plans model change event skipped because model information is unchanged');
    }
  }

  private async getCurrentVendorIfDiscoverySnapshotIsCurrent(
    vendor: VendorConfig,
    signature: string,
  ): Promise<VendorConfig | undefined> {
    const currentVendor = this.configStore.getVendor(vendor.name);
    if (!currentVendor) {
      return undefined;
    }

    const currentApiKey = await this.configStore.getApiKey(currentVendor.name);
    const currentSignature = buildVendorDiscoverySignature(currentVendor, currentApiKey);
    return currentSignature === signature ? currentVendor : undefined;
  }

  public prepareRequestOptions(
    modelId: string,
    options?: vscode.LanguageModelChatRequestOptions,
  ): vscode.LanguageModelChatRequestOptions {
    if (options && this.requestContexts.get(options)?.modelId === modelId) {
      return options;
    }
    const currentMapping = this.modelVendorMap.get(modelId);
    const modelSnapshot = this.getModel(modelId);
    if (!currentMapping || !modelSnapshot) {
      throw new vscode.LanguageModelError(getMessage('vendorNotConfigured'));
    }
    // 配置深拷贝与凭据读取同步启动；WeakMap 将私有数据与公开 options 隔离。
    const mapping = structuredClone(currentMapping);
    const preparedOptions = {
      ...options,
      modelOptions: options?.modelOptions && { ...options.modelOptions },
    };
    const apiKeyResult: CapturedRequestContext['apiKeyResult'] = this.configStore.getApiKey(mapping.vendor.name).then(
      (apiKey) => ({ ok: true as const, apiKey }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    this.requestContexts.set(preparedOptions, Object.freeze({
      modelId,
      mapping,
      configuredModel: this.findConfiguredModel(mapping.vendor, mapping.modelName),
      modelSnapshot,
      apiKeyResult,
    }));
    return preparedOptions;
  }

  async sendRequest(
    input: GenericChatRequestInput,
    token?: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelChatResponse> {
    if (token?.isCancellationRequested) {
      throw new vscode.LanguageModelError(getMessage('requestCancelled'));
    }
    const options = this.prepareRequestOptions(input.modelId, input.options);
    const context = this.requestContexts.get(options)!;
    const { mapping } = context;
    const modelSnapshot = input.modelSnapshot ?? context.modelSnapshot;
    const request: GenericChatRequest = {
      ...input,
      options,
      modelSnapshot,
      capabilities: { ...modelSnapshot.capabilities },
      budget: input.budget ?? resolveRequestBudget(modelSnapshot.contextBudget, options?.modelOptions?.contextSize),
      configuredModel: context.configuredModel,
    };

    const baseUrl = normalizeHttpBaseUrl(mapping.vendor.baseUrl);
    if (!baseUrl) {
      throw new vscode.LanguageModelError(getMessage('baseUrlInvalid'));
    }

    const traceId = this.generateTraceId('lmreq');
    const trace: RequestTraceContext = {
      traceId,
      vendorName: mapping.vendor.name,
      modelId: request.modelId,
      modelName: mapping.modelName,
      protocol: mapping.apiStyle,
    };
    const controller = new AbortController();
    const cancellation = token?.onCancellationRequested(() => {
      logger.warn('Language model cancellation requested', trace);
      controller.abort();
    });
    if (token?.isCancellationRequested) {
      controller.abort();
    }
    const lifetime: RequestLifetime = {
      signal: controller.signal,
      streaming: false,
      dispose: () => {
        lifetime.monitor?.dispose();
        cancellation?.dispose();
      },
    };
    request.lifetime = lifetime;
    try {
      controller.signal.throwIfAborted();
      const apiKeyResult = await context.apiKeyResult;
      controller.signal.throwIfAborted();
      if (!apiKeyResult.ok) {
        throw apiKeyResult.error;
      }
      const apiKey = apiKeyResult.apiKey;
      if (!apiKey) {
        throw new vscode.LanguageModelError(getMessage('apiKeyRequired', mapping.vendor.name));
      }
      const requestSummary = this.summarizeGenericChatRequest(request);
      logger.info('Language model request start', {
        ...trace,
        baseUrl,
        messageCount: request.messages.length,
        toolCount: request.options?.tools?.length ?? 0,
        toolMode: request.options?.toolMode,
      });
      logger.debug('Language model request payload details', {
        ...trace,
        request: requestSummary,
      });

      if (this.isStreamingAllowed(request)) {
        lifetime.monitor = new StreamMonitor(readStreamTimeouts(), (key, seconds) => {
          if (controller.signal.aborted) { return; }
          lifetime.timeoutError = new StreamTimeoutError(getMessage(key, seconds));
          logger.warn('Language model streaming request timed out', {
            ...trace, timeout: key, timeoutSeconds: seconds, ...lifetime.monitor?.snapshot(),
          });
          controller.abort(lifetime.timeoutError);
        }, () => {
          logger.info('Language model streaming progress', { ...trace, ...lifetime.monitor?.snapshot() });
        }, (warningSeconds) => {
          logger.warn('Language model streaming request still running', {
            ...trace, warningSeconds, ...lifetime.monitor?.snapshot(),
          });
        });
      }
      const result = await (mapping.apiStyle === 'messages'
        ? this.sendAnthropicRequest(request, mapping.vendor, mapping.modelName, baseUrl, apiKey, trace)
        : mapping.apiStyle === 'responses'
          ? this.sendOpenAIResponsesRequest(request, mapping.vendor, mapping.modelName, baseUrl, apiKey, trace)
          : this.sendOpenAIChatRequest(request, mapping.vendor, mapping.modelName, baseUrl, apiKey, trace));
      Object.defineProperty(result, 'contextBudget', { value: request.budget, enumerable: true });
      return result;
    } catch (error) {
      if (controller.signal.aborted) {
        throw lifetime.timeoutError ?? new vscode.LanguageModelError(getMessage('requestCancelled'));
      }
      throw error;
    } finally {
      if (!lifetime.streaming) {
        lifetime.dispose();
      }
    }
  }

  private findConfiguredModel(vendor: VendorConfig, modelName: string): VendorModelConfig | undefined {
    const normalizedModelName = modelName.trim().toLowerCase();
    return vendor.models.find((model) => model.name.trim().toLowerCase() === normalizedModelName);
  }

  private buildChatThinkingOptions(
    request: GenericChatRequest,
  ): ResolvedThinkingOptions<Exclude<ChatThinkingEffort, 'none'>> | undefined {
    if (!this.isModelThinkingEnabled(request)) {
      return undefined;
    }

    const thinkingToggle = this.readChatThinkingFromModelOptions(request.options?.modelOptions);

    // Explicitly disabled → force disable
    if (thinkingToggle === 'disabled') {
      return {
        thinking: {
          type: 'disabled',
        },
      };
    }

    const thinkingEffort = this.readChatThinkingEffortFromModelOptions(request.options?.modelOptions);
    if (!thinkingEffort || !this.isReasoningEffortSupported(request, thinkingEffort)) {
      // Explicitly enabled but no effort → enable without reasoning_effort
      if (thinkingToggle === 'enabled') {
        return {
          thinking: {
            type: 'enabled',
          },
        };
      }
      return undefined;
    }

    if (thinkingEffort === 'none') {
      return {
        thinking: {
          type: 'disabled',
        },
      };
    }

    if (thinkingToggle === 'enabled') {
      return {
        thinking: {
          type: 'enabled',
        },
        effort: thinkingEffort,
      };
    }

    return {
      effort: thinkingEffort,
    };
  }

  private buildOpenAIResponsesReasoningOptions(
    request: GenericChatRequest,
  ): ResolvedOpenAIResponsesReasoningOptions | undefined {
    if (!this.isModelThinkingEnabled(request)) {
      return undefined;
    }

    if (this.isResponsesThinkingDisabled(request.options?.modelOptions)) {
      return undefined;
    }

    const effort = this.readOpenAIResponsesThinkingEffortFromModelOptions(request.options?.modelOptions);
    if (!effort || !this.isReasoningEffortSupported(request, effort)) {
      return undefined;
    }

    const summary = this.readOpenAIResponsesReasoningSummaryFromModelOptions(request.options?.modelOptions);
    return {
      reasoning: {
        effort,
        // OpenAI 不会默认返回可见推理摘要；none 表示明确关闭摘要。
        ...(summary ? { summary } : {}),
      },
    };
  }

  private buildAnthropicThinkingOptions(
    request: GenericChatRequest,
    maxTokens?: number,
  ): ResolvedAnthropicThinkingOptions | undefined {
    if (!this.isModelThinkingEnabled(request)) {
      return undefined;
    }
    const modelOptions = request.options?.modelOptions;
    const thinking = this.readAnthropicThinkingFromModelOptions(modelOptions);
    const effort = this.readAnthropicEffortFromModelOptions(modelOptions);
    const supportedEffort = effort && this.isReasoningEffortSupported(request, effort) ? effort : undefined;
    if (thinking === undefined && !supportedEffort) {
      return undefined;
    }

    return {
      ...(thinking === undefined
        ? {}
        : {
            thinking: thinking
              ? ({
                  type: 'enabled',
                  budget_tokens: resolveAnthropicThinkingBudgetTokens(supportedEffort, maxTokens),
                  display: 'summarized',
                } as const)
              : ({ type: 'disabled' } as const),
          }),
      ...(supportedEffort ? { effort: supportedEffort } : {}),
    };
  }

  private isModelThinkingEnabled(request: GenericChatRequest): boolean {
    return request.modelSnapshot.capabilities.thinking !== false;
  }

  private isReasoningEffortSupported(request: GenericChatRequest, effort: ReasoningEffortValue): boolean {
    const supported = request.modelSnapshot.supportsReasoningEffort;
    if (!supported || supported.length === 0) {
      return true;
    }
    return supported.includes(effort);
  }

  private readChatThinkingEffortFromModelOptions(modelOptions: unknown): ChatThinkingEffort | undefined {
    const normalized = this.readFirstNormalizedModelOptionString(modelOptions, [
      REASONING_EFFORT_MODEL_OPTION_KEY,
      THINKING_EFFORT_MODEL_OPTION_KEY,
    ]);
    if (!normalized) {
      return undefined;
    }
    if (normalized === 'disabled') {
      return 'none';
    }
    return CHAT_THINKING_EFFORT_VALUES.includes(normalized as ChatThinkingEffort)
      ? (normalized as ChatThinkingEffort)
      : undefined;
  }

  private readOpenAIResponsesThinkingEffortFromModelOptions(
    modelOptions: unknown,
  ): ResponsesThinkingEffort | undefined {
    const normalized = this.readFirstNormalizedModelOptionString(modelOptions, [
      REASONING_EFFORT_MODEL_OPTION_KEY,
      THINKING_EFFORT_MODEL_OPTION_KEY,
    ]);
    if (!normalized) {
      return undefined;
    }
    return RESPONSES_THINKING_EFFORT_VALUES.includes(normalized as ResponsesThinkingEffort)
      ? (normalized as ResponsesThinkingEffort)
      : undefined;
  }

  private readOpenAIResponsesReasoningSummaryFromModelOptions(
    modelOptions: unknown,
  ): ResponsesReasoningSummary | undefined {
    const normalized = this.readFirstNormalizedModelOptionString(modelOptions, [REASONING_SUMMARY_MODEL_OPTION_KEY]);
    if (normalized === 'none') {
      return undefined;
    }
    if (!normalized) {
      return DEFAULT_RESPONSES_REASONING_SUMMARY;
    }
    return RESPONSES_REASONING_SUMMARY_VALUES.includes(normalized as ResponsesReasoningSummary)
      ? (normalized as ResponsesReasoningSummary)
      : DEFAULT_RESPONSES_REASONING_SUMMARY;
  }

  private readAnthropicEffortFromModelOptions(modelOptions: unknown): AnthropicEffort | undefined {
    const normalized = this.readFirstNormalizedModelOptionString(modelOptions, [
      REASONING_EFFORT_MODEL_OPTION_KEY,
      EFFORT_MODEL_OPTION_KEY,
      THINKING_EFFORT_MODEL_OPTION_KEY,
    ]);
    if (!normalized) {
      return undefined;
    }
    if (normalized === 'none' || normalized === 'disabled') {
      return undefined;
    }
    return ANTHROPIC_EFFORT_VALUES.includes(normalized as AnthropicEffort)
      ? (normalized as AnthropicEffort)
      : undefined;
  }

  private readAnthropicThinkingFromModelOptions(modelOptions: unknown): boolean | undefined {
    if (!modelOptions || typeof modelOptions !== 'object' || Array.isArray(modelOptions)) {
      return undefined;
    }

    const raw = (modelOptions as RequestModelOptions)[THINKING_TYPE_MODEL_OPTION_KEY];
    if (typeof raw === 'boolean') {
      return raw;
    }
    if (typeof raw === 'string') {
      const normalized = raw.trim().toLowerCase();
      if (normalized === 'true' || normalized === 'enabled' || normalized === 'adaptive') {
        return true;
      }
      if (normalized === 'false' || normalized === 'disabled' || normalized === 'none' || normalized === 'non-think') {
        return false;
      }
      if (normalized === 'think') {
        return this.readBooleanModelOption(modelOptions, ENABLE_THINKING_MODEL_OPTION_KEY) === false ? false : true;
      }
    }

    return this.readBooleanModelOption(modelOptions, ENABLE_THINKING_MODEL_OPTION_KEY) === false ? false : undefined;
  }

  private isResponsesThinkingDisabled(modelOptions: unknown): boolean {
    if (!modelOptions || typeof modelOptions !== 'object' || Array.isArray(modelOptions)) {
      return false;
    }

    const raw = (modelOptions as RequestModelOptions)[THINKING_TYPE_MODEL_OPTION_KEY];
    if (typeof raw === 'string') {
      const normalized = raw.trim().toLowerCase();
      if (
        normalized === 'disabled' ||
        normalized === 'false' ||
        normalized === 'none' ||
        normalized === 'non-think'
      ) {
        return true;
      }
    } else if (raw === false) {
      return true;
    }

    return this.readBooleanModelOption(modelOptions, ENABLE_THINKING_MODEL_OPTION_KEY) === false;
  }

  private readChatThinkingFromModelOptions(modelOptions: unknown): 'enabled' | 'disabled' | 'default' | undefined {
    if (!modelOptions || typeof modelOptions !== 'object' || Array.isArray(modelOptions)) {
      return undefined;
    }

    const raw = (modelOptions as RequestModelOptions)[THINKING_TYPE_MODEL_OPTION_KEY];
    if (typeof raw === 'string') {
      const normalized = raw.trim().toLowerCase();
      if (normalized === 'enabled') {
        return 'enabled';
      }
      if (normalized === 'disabled') {
        return 'disabled';
      }
      if (normalized === 'default') {
        return this.readBooleanModelOption(modelOptions, ENABLE_THINKING_MODEL_OPTION_KEY) === false
          ? 'disabled'
          : 'default';
      }
    }

    const enableThinking = this.readBooleanModelOption(modelOptions, ENABLE_THINKING_MODEL_OPTION_KEY);
    return enableThinking === false ? 'disabled' : undefined;
  }

  private readFirstNormalizedModelOptionString(
    modelOptions: unknown,
    keys: Array<keyof RequestModelOptions>,
  ): string | undefined {
    for (const key of keys) {
      const normalized = this.readNormalizedModelOptionString(modelOptions, key);
      if (normalized) {
        return normalized;
      }
    }
    return undefined;
  }

  private readNormalizedModelOptionString(modelOptions: unknown, key: keyof RequestModelOptions): string | undefined {
    if (!modelOptions || typeof modelOptions !== 'object' || Array.isArray(modelOptions)) {
      return undefined;
    }

    const raw = (modelOptions as RequestModelOptions)[key];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().toLowerCase() : undefined;
  }

  private readBooleanModelOption(modelOptions: unknown, key: keyof RequestModelOptions): boolean | undefined {
    if (!modelOptions || typeof modelOptions !== 'object' || Array.isArray(modelOptions)) {
      return undefined;
    }

    const raw = (modelOptions as RequestModelOptions)[key];
    if (typeof raw === 'boolean') {
      return raw;
    }
    if (typeof raw !== 'string') {
      return undefined;
    }

    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
    return undefined;
  }

  protected createModel(modelInfo: AIModelConfig): BaseLanguageModel {
    return new GenericLanguageModel(this, modelInfo);
  }

  private buildModelFromVendorConfig(
    model: VendorModelConfig,
    vendor: VendorConfig,
    compositeId: string,
    contextWindowOverride: number | undefined,
  ): AIModelConfig {
    const effectiveLimits: ModelLimits = {
      contextWindow: contextWindowOverride ?? model.contextWindow,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      limitSource: model.limitSource,
    };
    const resolvedTokens = resolveModelBudget(effectiveLimits, model.contextBudget);
    const tokenLimits: ModelLimits = {
      ...effectiveLimits,
    };
    const toolCalling = model.capabilities?.tools ?? DEFAULT_MODEL_TOOLS;
    const imageInput = model.capabilities?.vision ?? vendor.defaultVision;
    const thinking = model.capabilities?.thinking;
    const apiStyle = model.apiStyle ?? vendor.defaultApiStyle ?? 'chat-completions';

    return {
      id: compositeId,
      vendor: 'coding-plans',
      family: vendor.name,
      name: model.name,
      version: vendor.name,
      maxTokens: effectiveLimits.contextWindow ?? resolvedTokens.effectiveContextWindow,
      maxInputTokens: resolvedTokens.inputCeiling,
      maxOutputTokens: resolvedTokens.outputTokens,
      tokenLimits,
      contextWindow: effectiveLimits.contextWindow,
      limitSource: model.limitSource,
      contextBudget: model.contextBudget,
      capabilities: { toolCalling, imageInput, ...(typeof thinking === 'boolean' ? { thinking } : {}) },
      apiStyle,
      streaming: model.streaming,
      editTools: model.editTools,
      supportsReasoningEffort: model.supportsReasoningEffort,
      reasoningEffortFormat: model.reasoningEffortFormat ?? this.apiStyleToReasoningEffortFormat(apiStyle),
      zeroDataRetentionEnabled: model.zeroDataRetentionEnabled,
      inputCost: model.price?.inputCost,
      cacheCost: model.price?.cacheCost,
      outputCost: model.price?.outputCost,
      longContextInputCost: model.price?.longContextInputCost,
      longContextCacheCost: model.price?.longContextCacheCost,
      longContextOutputCost: model.price?.longContextOutputCost,
      description: model.description || getMessage('genericDynamicModelDescription', vendor.name, model.name),
    };
  }

  private apiStyleToReasoningEffortFormat(apiStyle: VendorApiStyle): ReasoningEffortFormat | undefined {
    if (apiStyle === 'responses') {
      return 'responses';
    }
    if (apiStyle === 'chat-completions') {
      return 'chat-completions';
    }
    // messages 协议通过 thinking 与 effort 字段控制推理。
    return undefined;
  }

  private buildConfiguredModelsForVendor(
    vendor: VendorConfig,
    contextWindowOverride = this.configStore.getMaxContextWindowOverride(),
  ): AIModelConfig[] {
    return this.buildConfiguredModelsFromVendorModels(vendor, vendor.models, contextWindowOverride);
  }

  private buildConfiguredModelsFromVendorModels(
    vendor: VendorConfig,
    vendorModels: VendorModelConfig[],
    contextWindowOverride = this.configStore.getMaxContextWindowOverride(),
  ): AIModelConfig[] {
    const models: AIModelConfig[] = [];
    for (const model of vendorModels) {
      if (model.enabled === false) {
        continue;
      }
      const compositeId = `${vendor.name}/${model.name}`;
      try {
        models.push(this.buildModelFromVendorConfig(model, vendor, compositeId, contextWindowOverride));
      } catch (error) {
        logger.warn('Skip configured model with invalid limits', {
          vendor: vendor.name,
          modelId: compositeId,
          error: this.summarizeError(error),
        });
      }
    }
    return models;
  }

  private appendResolvedModels(
    vendor: VendorConfig,
    models: AIModelConfig[],
    target: AIModelConfig[],
    mappings: Map<string, ModelVendorMapping>,
  ): void {
    const vendorSnapshot = structuredClone(vendor);
    const defaultApiStyle = vendor.defaultApiStyle ?? 'chat-completions';
    const configuredApiStyleByName = new Map<string, VendorApiStyle>();
    for (const vendorModel of vendor.models) {
      configuredApiStyleByName.set(
        vendorModel.name.trim().toLowerCase(),
        vendorModel.apiStyle ?? defaultApiStyle,
      );
    }
    logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} append resolved models`, {
      vendor: vendor.name,
      incomingCount: models.length,
      incomingModels: this.summarizeResolvedModelsForLog(models),
      configuredApiStyles: Array.from(configuredApiStyleByName.entries())
        .slice(0, 20)
        .map(([name, apiStyle]) => ({
          name,
          apiStyle,
        })),
    });

    for (const model of models) {
      const actualName = model.id.includes('/') ? model.id.substring(model.id.indexOf('/') + 1) : model.id;
      const apiStyle = model.apiStyle ?? configuredApiStyleByName.get(actualName.trim().toLowerCase()) ?? defaultApiStyle;
      mappings.set(model.id, { vendor: vendorSnapshot, modelName: actualName, apiStyle });
    }
    target.push(...models);
  }

  private buildModelsSnapshot(models: AIModelConfig[]): string {
    return JSON.stringify(
      models.map((model) => ({
        id: model.id,
        vendor: model.vendor,
        family: model.family,
        name: model.name,
        apiStyle: model.apiStyle,
        version: model.version,
        maxTokens: model.maxTokens,
        maxInputTokens: model.maxInputTokens,
        maxOutputTokens: model.maxOutputTokens,
        tokenLimits: model.tokenLimits,
        contextWindow: model.contextWindow,
        limitSource: model.limitSource,
        contextBudget: model.contextBudget,
        capabilities: model.capabilities,
        inputCost: model.inputCost,
        cacheCost: model.cacheCost,
        outputCost: model.outputCost,
        longContextInputCost: model.longContextInputCost,
        longContextCacheCost: model.longContextCacheCost,
        longContextOutputCost: model.longContextOutputCost,
        description: model.description,
      })),
    );
  }

  private async getModelsDevCatalog(): Promise<ModelsDevCatalog | undefined> {
    if (!this.modelsDevCatalogPromise) {
      this.modelsDevCatalogPromise = fetchModelsDevCatalog().then((catalog) => {
        if (!catalog) {
          this.modelsDevCatalogPromise = undefined;
        }
        return catalog;
      }).catch((error) => {
        logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} models.dev catalog unavailable`, {
          error: this.summarizeError(error),
        });
        this.modelsDevCatalogPromise = undefined;
        return undefined;
      });
    }
    return this.modelsDevCatalogPromise;
  }

  private async discoverModelsFromApi(vendor: VendorConfig, apiKey: string): Promise<ModelDiscoveryResult> {
    try {
      const baseUrl = normalizeHttpBaseUrl(vendor.baseUrl);
      if (!baseUrl) {
        logger.warn(
          `${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} skip /models discovery because normalized baseUrl is empty`,
          {
            vendor: this.summarizeVendorForLog(vendor),
          },
        );
        return { models: [], failed: false };
      }
      logger.info(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} starting /models discovery`, {
        vendor: vendor.name,
        baseUrl,
        defaultApiStyle: vendor.defaultApiStyle,
        configuredModelCount: vendor.models.length,
        apiKeyPresent: apiKey.trim().length > 0,
        apiKeyLength: apiKey.length,
      });

      const resolved = await this.withOptionalV1Retry(vendor, baseUrl, async (retryBaseUrl) => {
        const response = await this.fetchJson<any>(`${retryBaseUrl}/models`, {
          method: 'GET',
          ...this.buildRequestInit(apiKey, vendor.defaultApiStyle ?? 'chat-completions', vendor.authType),
        });
        return { response, baseUrl: retryBaseUrl };
      });
      const response = resolved.response;
      const data = response.data;
      const entries: any[] = Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.models)
          ? data.models
          : Array.isArray(data)
            ? data
            : [];
      const modelsDevCatalog = entries.length > 0 ? await this.getModelsDevCatalog() : undefined;
      logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} raw /models response`, {
        vendor: vendor.name,
        requestedBaseUrl: baseUrl,
        resolvedBaseUrl: resolved.baseUrl,
        status: response.status,
        modelsDevCatalogAvailable: modelsDevCatalog !== undefined,
        topLevelType: Array.isArray(data) ? 'array' : typeof data,
        topLevelKeys:
          data && typeof data === 'object' && !Array.isArray(data)
            ? Object.keys(data as Record<string, unknown>).slice(0, 20)
            : [],
        entryCount: entries.length,
        entryPreview: entries.slice(0, 10).map((entry) => this.summarizeRawDiscoveryEntryForLog(entry)),
      });

      const models: AIModelConfig[] = [];
      const seen = new Set<string>();
      let skippedMissingIdCount = 0;
      let skippedDuplicateCount = 0;
      let skippedNonChatCount = 0;
      const skippedPreview: Array<Record<string, unknown>> = [];

      for (const entry of entries) {
        const modelId = this.readModelId(entry);
        if (!modelId) {
          skippedMissingIdCount += 1;
          if (skippedPreview.length < 10) {
            skippedPreview.push({
              reason: 'missing-id',
              entry: this.summarizeRawDiscoveryEntryForLog(entry),
            });
          }
          continue;
        }
        if (seen.has(modelId.toLowerCase())) {
          skippedDuplicateCount += 1;
          if (skippedPreview.length < 10) {
            skippedPreview.push({
              reason: 'duplicate',
              modelId,
            });
          }
          continue;
        }
        if (!this.isLikelyChatModel(modelId)) {
          skippedNonChatCount += 1;
          if (skippedPreview.length < 10) {
            skippedPreview.push({
              reason: 'non-chat-model',
              modelId,
            });
          }
          continue;
        }
        seen.add(modelId.toLowerCase());

        try {
          const modelsDevConfig = resolveModelsDevModelConfig(modelsDevCatalog, modelId);
          // Leave inherited styles unset so later vendor changes also apply to these models.
          const inferredApiStyle = vendor.defaultApiStyle === undefined
            ? modelsDevConfig?.apiStyle ?? inferDefaultApiStyleForModel(modelId)
            : undefined;
          const runtime = this.readRuntimeFromGenericModelEntry(entry);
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
        } catch (error) {
          logger.warn('Skip discovered model with invalid limits', {
            vendor: vendor.name,
            modelId,
            error: this.summarizeError(error),
          });
        }
      }

      logger.info(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} completed /models discovery`, {
        vendor: vendor.name,
        resolvedBaseUrl: resolved.baseUrl,
        status: response.status,
        entryCount: entries.length,
        acceptedCount: models.length,
        skippedMissingIdCount,
        skippedDuplicateCount,
        skippedNonChatCount,
      });
      logger.debug(`${LANGUAGE_MODELS_DISCOVERY_LOG_PREFIX} /models discovery details`, {
        vendor: vendor.name,
        models: this.summarizeResolvedModelsForLog(models),
        skippedPreview,
      });

      return { models, failed: false };
    } catch (error) {
      logger.warn(`Failed to discover models from ${vendor.name}`, {
        vendor: this.summarizeVendorForLog(vendor),
        error: this.summarizeError(error),
      });
      return {
        models: [],
        failed: true,
        status:
          typeof (error as { response?: { status?: unknown } })?.response?.status === 'number'
            ? (error as { response: { status: number } }).response.status
            : undefined,
      };
    }
  }

  private async sendOpenAIChatRequest(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    baseUrl: string,
    apiKey: string,
    trace: RequestTraceContext,
  ): Promise<vscode.LanguageModelChatResponse> {
    const providerMessages = this.convertRequestMessages(request.messages);
    this.logRequestMessageContentPreviews(trace, providerMessages);
    const messages = toOpenAIChatMessages(providerMessages);
    const supportsToolCalling = !!request.capabilities.toolCalling;
    const thinkingOptions = this.buildChatThinkingOptions(request);
    const tools = supportsToolCalling ? this.buildToolDefinitions(request.options) : undefined;
    const toolChoice = supportsToolCalling ? this.buildToolChoice(request.options) : undefined;
    const streamAllowed = this.isStreamingAllowed(request);
    const requestedOutputLimit = this.resolveRequestedOutputLimit(request);
    const maxTokens = requestedOutputLimit;

    const payload: OpenAIChatRequest = {
      model: modelName,
      messages,
      tools,
      tool_choice: toolChoice,
      stream: streamAllowed,
      ...(thinkingOptions?.thinking ? { thinking: thinkingOptions.thinking } : {}),
      ...(thinkingOptions?.effort ? { reasoning_effort: thinkingOptions.effort } : {}),
      ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
    };

    try {
      logger.debug('Prepared chat-completions payload', {
        ...trace,
        baseUrl,
        payload: {
          thinking: payload.thinking,
          reasoningEffort: payload.reasoning_effort,
          maxTokens: payload.max_tokens,
          stream: payload.stream,
          toolChoice: payload.tool_choice,
          toolCount: payload.tools?.length ?? 0,
          messages: this.summarizeProviderMessages(providerMessages),
        },
      });
      const requestInit = this.buildRequestInit(apiKey, 'chat-completions', vendor.authType, request.lifetime?.signal);
      const response = await this.postWithRetry(`${baseUrl}/chat/completions`, payload, requestInit, trace);
      if (this.isSseResponse(response)) {
        return this.buildStreamingChatResponse(
          trace,
          'chat-completions',
          request,
          vendor,
          modelName,
          async (queue) => {
            const state = createOpenAIChatStreamState();
            let streamedReasoning = false;
            for await (const event of this.readSseEvents(response, request.lifetime)) {
              if (event.data === '[DONE]') {
                break;
              }
              const chunk = this.tryParseJson<OpenAIChatStreamChunk>(event.data);
              if (!chunk) {
                continue;
              }
              this.checkResponseError(chunk, event.event);
              const update = applyOpenAIChatStreamChunk(state, chunk, () => this.generateToolCallId());
              request.lifetime?.monitor?.record(update);
              if (this.enqueueStreamContent(queue, update)) {
                streamedReasoning = true;
              }
            }
            const finalized = finalizeOpenAIChatStreamState(state, () => this.generateToolCallId());
            this.logUpstreamResponseSummary('chat-completions', vendor, modelName, {
              mode: 'stream',
              responseId: state.responseId,
              contentLength: finalized.content.length,
              toolCallCount: finalized.toolCalls.length,
              usage: finalized.usage,
            });
            return {
              content: finalized.content,
              reasoningContent: finalized.reasoningContent,
              toolCalls: finalized.toolCalls,
              usage: finalized.usage as Record<string, unknown> | undefined,
              responseId: state.responseId,
              streamedReasoning,
            };
          },
        );
      }

      logger.warn('chat-completions stream request returned non-SSE response; parsing response body directly', trace);
      const parsedResponse = await this.readParsedResponse<OpenAIChatResponse>(response);
      return this.buildOpenAIChatResponseFromPayload(
        request,
        vendor,
        modelName,
        trace,
        parsedResponse,
      );
    } catch (error: any) {
      const providerError = this.toProviderError(error);
      logger.error('chat-completions request failed', {
        ...trace,
        error: this.summarizeError(error),
        translatedError: providerError.message,
      });
      throw providerError;
    }
  }

  private buildOpenAIChatResponseFromPayload(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    trace: RequestTraceContext,
    response: OpenAIChatResponse,
  ): vscode.LanguageModelChatResponse {
    request.lifetime?.signal.throwIfAborted();
    const responseMessage = response.choices[0]?.message;
    const directContent = readOpenAIChatMessageContentText(responseMessage);
    const reasoningContent = readOpenAIChatMessageReasoningText(responseMessage);
    const content = directContent || ((responseMessage?.tool_calls?.length ?? 0) > 0 ? '' : reasoningContent);
    const usageData = response.usage;
    this.ensureNonEmptyCompletion('chat-completions', trace, vendor, modelName, content, responseMessage?.tool_calls, request.configuredModel);
    this.logUpstreamResponseSummary('chat-completions', vendor, modelName, summarizeOpenAIChatResponse(response));
    logger.debug('Parsed chat-completions response', {
      ...trace,
      responseId: response.id,
      content,
      contentLength: content.length,
      reasoningContentLength: reasoningContent.length,
      toolCallCount: responseMessage?.tool_calls?.length ?? 0,
      usage: usageData,
    });
    const normalizedUsage = normalizeTokenUsage(
      'chat-completions',
      usageData as Record<string, unknown> | undefined,
      this.resolveOutputBuffer(request),
    );
    const responseParts = this.buildResponseParts(content, responseMessage?.tool_calls, reasoningContent);
    if (normalizedUsage) {
      responseParts.push(this.createUsageResponsePart(normalizedUsage));
    }
    const result = this.buildLoggedChatResponse(trace, content, responseParts);
    attachTokenUsage(result as unknown as Record<string, unknown>, normalizedUsage);
    this.logModelTokenUsage(request, vendor, modelName, normalizedUsage);
    return result;
  }

  private async sendOpenAIResponsesRequest(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    baseUrl: string,
    apiKey: string,
    trace: RequestTraceContext,
  ): Promise<vscode.LanguageModelChatResponse> {
    const providerMessages = this.convertRequestMessages(request.messages);
    this.logRequestMessageContentPreviews(trace, providerMessages);
    const reasoningOptions = this.buildOpenAIResponsesReasoningOptions(request);
    const definitions = request.capabilities.toolCalling ? this.buildToolDefinitions(request.options) : undefined;
    const tools = buildOpenAIResponsesToolDefinitions(definitions, vendor.strictMode);
    const strictDefinitions = vendor.strictMode === false ? undefined : definitions;
    const toolChoice = request.capabilities.toolCalling ? this.buildToolChoice(request.options) : undefined;
    const responsesToolChoice = toolChoice === 'required' ? toolChoice : undefined;
    const streamAllowed = this.isStreamingAllowed(request);
    const requestedOutputLimit = this.resolveRequestedOutputLimit(request);
    const maxOutputTokens = requestedOutputLimit;
    const payload: OpenAIResponsesRequest = {
      model: modelName,
      input: toOpenAIResponsesInputWithoutInstructions(providerMessages, () => this.generateToolCallId()),
      tools,
      tool_choice: responsesToolChoice,
      ...(reasoningOptions?.reasoning ? { reasoning: reasoningOptions.reasoning } : {}),
      stream: streamAllowed,
      ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
    };

    const sendPayload = async (nextPayload: OpenAIResponsesRequest): Promise<vscode.LanguageModelChatResponse> => {
      logger.debug('Prepared responses payload', {
        ...trace,
        baseUrl,
        payload: {
          reasoning: nextPayload.reasoning,
          maxOutputTokens: nextPayload.max_output_tokens,
          toolChoice: nextPayload.tool_choice,
          toolCount: nextPayload.tools?.length ?? 0,
          strictMode: nextPayload.tools?.[0]?.strict,
          providerMessages: this.summarizeProviderMessages(providerMessages),
          instructionsLength: nextPayload.instructions?.length ?? 0,
          input: this.summarizeOpenAIResponsesInput(nextPayload.input),
        },
      });
      const requestInit = this.buildRequestInit(apiKey, 'responses', vendor.authType, request.lifetime?.signal);
      const response = await this.postWithRetry(`${baseUrl}/responses`, nextPayload, requestInit, trace);
      if (this.isSseResponse(response)) {
        return this.buildStreamingChatResponse(
          trace,
          'responses',
          request,
          vendor,
          modelName,
          async (queue) => {
            const state = createOpenAIResponsesStreamState();
            let streamedReasoning = false;
            for await (const event of this.readSseEvents(response, request.lifetime)) {
              if (event.data === '[DONE]') {
                break;
              }
              const streamEvent = this.tryParseJson<OpenAIResponsesStreamEvent>(event.data);
              if (!streamEvent) {
                continue;
              }
              this.checkResponseError(streamEvent, event.event);
              const update = applyOpenAIResponsesStreamEvent(state, event.event, streamEvent, () =>
                this.generateToolCallId(),
              );
              const monitor = request.lifetime?.monitor;
              monitor?.record(update);
              if (this.enqueueStreamContent(queue, update)) {
                streamedReasoning = true;
              }
              if ((event.event || streamEvent.type) === 'response.completed') {
                if (monitor) { monitor.responseCompleted = true; }
                break;
              }
            }
            const finalized = finalizeOpenAIResponsesStreamState(state, () => this.generateToolCallId());
            restoreResponsesToolArguments(finalized.toolCalls, strictDefinitions);
            this.logUpstreamResponseSummary('responses', vendor, modelName, {
              mode: 'stream',
              responseId: state.responseId,
              contentLength: finalized.content.length,
              toolCallCount: finalized.toolCalls.length,
              usage: finalized.usage,
            });
            return {
              content: finalized.content,
              reasoningContent: finalized.reasoningContent,
              toolCalls: finalized.toolCalls,
              usage: finalized.usage as Record<string, unknown> | undefined,
              responseId: state.responseId,
              streamedReasoning,
            };
          },
        );
      }

      logger.warn(
        'responses stream request returned non-SSE response; parsing response body directly',
        trace,
      );
      const parsedResponse = await this.readParsedResponse<OpenAIResponsesResponse>(response);
      return this.buildOpenAIResponsesResponseFromPayload(
        request,
        vendor,
        modelName,
        trace,
        parsedResponse,
        strictDefinitions,
      );
    };

    try {
      return await sendPayload(payload);
    } catch (error: any) {
      const providerError = this.toProviderError(error);
      logger.error('responses request failed', {
        ...trace,
        error: this.summarizeError(error),
        translatedError: providerError.message,
      });
      throw providerError;
    }
  }

  private buildOpenAIResponsesResponseFromPayload(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    trace: RequestTraceContext,
    response: OpenAIResponsesResponse,
    strictDefinitions?: ChatToolDefinition[],
  ): vscode.LanguageModelChatResponse {
    request.lifetime?.signal.throwIfAborted();
    this.logUpstreamResponseSummary('responses', vendor, modelName, summarizeOpenAIResponsesResponse(response));
    const parsed = parseOpenAIResponsesResponse(response, () => this.generateToolCallId());
    restoreResponsesToolArguments(parsed.toolCalls, strictDefinitions);
    this.ensureNonEmptyCompletion('responses', trace, vendor, modelName, parsed.content, parsed.toolCalls);
    logger.debug('Parsed responses payload', {
      ...trace,
      responseId: response.id,
      outputCount: response.output?.length ?? 0,
      outputText: response.output_text,
      outputTextLength: typeof response.output_text === 'string' ? response.output_text.length : 0,
      parsedContent: parsed.content,
      parsedContentLength: parsed.content.length,
      parsedReasoningContentLength: parsed.reasoningContent?.length ?? 0,
      parsedToolCallCount: parsed.toolCalls.length,
      parsedToolCalls: parsed.toolCalls.map((toolCall) => ({
        id: toolCall.id,
        name: toolCall.function.name,
        argumentsLength: typeof toolCall.function.arguments === 'string' ? toolCall.function.arguments.length : 0,
      })),
      usage: response.usage,
    });
    const normalizedUsage = normalizeTokenUsage(
      'responses',
      response.usage as Record<string, unknown> | undefined,
      this.resolveOutputBuffer(request),
    );
    const responseParts = this.buildResponseParts(parsed.content, parsed.toolCalls, parsed.reasoningContent);
    if (normalizedUsage) {
      responseParts.push(this.createUsageResponsePart(normalizedUsage));
    }
    logger.debug('Built responses result parts', {
      ...trace,
      responseParts: this.summarizeResponseParts(responseParts),
    });
    const result = this.buildLoggedChatResponse(trace, parsed.content, responseParts);
    attachTokenUsage(result as unknown as Record<string, unknown>, normalizedUsage);
    this.logModelTokenUsage(request, vendor, modelName, normalizedUsage);
    return result;
  }

  private async sendAnthropicRequest(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    baseUrl: string,
    apiKey: string,
    trace: RequestTraceContext,
  ): Promise<vscode.LanguageModelChatResponse> {
    const providerMessages = this.convertRequestMessages(request.messages);
    this.logRequestMessageContentPreviews(trace, providerMessages);
    const { system, messages } = toAnthropicMessages(providerMessages, () => this.generateToolCallId());
    const tools = request.capabilities.toolCalling
      ? buildAnthropicToolDefinitions(this.buildToolDefinitions(request.options))
      : undefined;
    const streamAllowed = this.isStreamingAllowed(request);
    const requestedOutputLimit = this.resolveRequestedOutputLimit(request);
    const maxTokens = requestedOutputLimit;
    const thinkingOptions = this.buildAnthropicThinkingOptions(request, maxTokens);
    const payload: AnthropicChatRequest = {
      model: modelName,
      system: system || undefined,
      messages,
      tools,
      tool_choice: tools ? buildAnthropicToolChoice(request.options) : undefined,
      ...(thinkingOptions?.thinking ? { thinking: thinkingOptions.thinking } : {}),
      ...(thinkingOptions?.effort ? { output_config: { effort: thinkingOptions.effort } } : {}),
      stream: streamAllowed,
      ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
    };

    try {
      logger.info('Prepared messages thinking request', {
        ...trace,
        thinking: payload.thinking,
        outputConfig: payload.output_config,
        thinkingBlockCount: providerMessages.reduce(
          (count, message) => count + (message.thinkingBlocks?.length ?? 0),
          0,
        ),
        assistantThinkingBlocks: providerMessages
          .filter((message) => message.role === 'assistant')
          .map((message) => this.summarizeThinkingBlocksForLog(message.thinkingBlocks)),
      });
      logger.debug('Prepared messages payload', {
        ...trace,
        baseUrl,
        payload: {
          maxTokens: payload.max_tokens,
          thinking: payload.thinking,
          outputConfig: payload.output_config,
          stream: payload.stream,
          toolChoice: payload.tool_choice,
          toolCount: payload.tools?.length ?? 0,
          systemLength: typeof payload.system === 'string' ? payload.system.length : 0,
          providerMessages: this.summarizeProviderMessages(providerMessages),
          messageCount: payload.messages.length,
        },
      });
      const requestInit = this.buildRequestInit(apiKey, 'messages', vendor.authType, request.lifetime?.signal);
      const response = await this.postWithRetry(`${baseUrl}/messages`, payload, requestInit, trace);
      if (this.isSseResponse(response)) {
        return this.buildStreamingChatResponse(
          trace,
          'messages',
          request,
          vendor,
          modelName,
          async (queue) => {
            const state = createAnthropicStreamState();
            const streamEventSummaries: Array<Record<string, unknown>> = [];
            let streamedReasoning = false;
            for await (const event of this.readSseEvents(response, request.lifetime)) {
              if (event.data === '[DONE]') {
                break;
              }
              const streamEvent = this.tryParseJson<AnthropicStreamEvent>(event.data);
              if (!streamEvent) {
                continue;
              }
              const eventSummary = this.summarizeAnthropicStreamEvent(event.event, streamEvent);
              if (streamEventSummaries.length < 40) {
                streamEventSummaries.push(eventSummary);
              }
              logger.debug('messages stream event received', {
                ...trace,
                event: eventSummary,
              });
              if (this.isAnthropicErrorStreamEvent(event.event, streamEvent)) {
                logger.warn('messages stream returned error event', {
                  ...trace,
                  event: eventSummary,
                });
                throw this.toProviderError(this.buildAnthropicStreamError(streamEvent));
              }
              const update = applyAnthropicStreamEvent(state, event.event, streamEvent);
              request.lifetime?.monitor?.record(update);
              if (this.enqueueStreamContent(queue, update)) {
                streamedReasoning = true;
              }
              if ((event.event || streamEvent.type) === 'message_stop') { break; }
            }
            const finalized = finalizeAnthropicStreamState(state, () => this.generateToolCallId());
            logger.info('messages stream thinking summary', {
              ...trace,
              responseId: state.responseId,
              stopReason: state.stopReason,
              streamedReasoning,
              reasoningContentLength: finalized.reasoningContent?.length ?? 0,
              thinkingBlockCount: finalized.thinkingBlocks?.length ?? 0,
              thinkingBlocks: this.summarizeThinkingBlocksForLog(finalized.thinkingBlocks),
              contentBlockTypes: [...state.blocks.values()].map((block) => block.type),
              usage: finalized.usage,
              recentEventTypes: streamEventSummaries.map((event) => ({
                eventType: event.eventType,
                payloadType: event.payloadType,
                deltaType: event.deltaType,
                contentBlockType: event.contentBlockType,
                deltaThinkingLength: event.deltaThinkingLength,
                hasSignatureDelta: event.hasSignatureDelta,
              })),
            });
            if (finalized.content.trim().length === 0 && finalized.toolCalls.length === 0) {
              logger.warn('messages stream finalized without text or tool calls', {
                ...trace,
                responseId: state.responseId,
                stopReason: state.stopReason,
                usage: state.usage,
                recentEvents: streamEventSummaries,
              });
            }
            this.logUpstreamResponseSummary('messages', vendor, modelName, {
              mode: 'stream',
              responseId: state.responseId,
              contentLength: finalized.content.length,
              reasoningContentLength: finalized.reasoningContent?.length ?? 0,
              thinkingBlockCount: finalized.thinkingBlocks?.length ?? 0,
              toolCallCount: finalized.toolCalls.length,
              usage: finalized.usage,
              stopReason: state.stopReason,
            });
            return {
              content: finalized.content,
              reasoningContent: finalized.reasoningContent,
              thinkingBlocks: finalized.thinkingBlocks,
              toolCalls: finalized.toolCalls,
              usage: finalized.usage as Record<string, unknown> | undefined,
              responseId: state.responseId,
              streamedReasoning,
            };
          },
        );
      }

      logger.warn('messages stream request returned non-SSE response; parsing response body directly', trace);
      const parsedResponse = await this.readParsedResponse<AnthropicChatResponse>(response);
      return this.buildAnthropicResponseFromPayload(
        request,
        vendor,
        modelName,
        trace,
        parsedResponse,
      );
    } catch (error: any) {
      const providerError = this.toProviderError(error);
      logger.error('messages request failed', {
        ...trace,
        error: this.summarizeError(error),
        translatedError: providerError.message,
      });
      throw providerError;
    }
  }

  private buildAnthropicResponseFromPayload(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    trace: RequestTraceContext,
    response: AnthropicChatResponse,
  ): vscode.LanguageModelChatResponse {
    request.lifetime?.signal.throwIfAborted();
    const finalized = this.parseAnthropicCompletion(vendor, modelName, trace, response);
    const normalizedUsage = normalizeTokenUsage(
      'messages',
      finalized.usage,
      this.resolveOutputBuffer(request),
    );
    const responseParts = this.buildResponseParts(
      finalized.content,
      finalized.toolCalls,
      finalized.reasoningContent,
      finalized.thinkingBlocks,
    );
    if (normalizedUsage) {
      responseParts.push(this.createUsageResponsePart(normalizedUsage));
    }
    const result = this.buildLoggedChatResponse(trace, finalized.content, responseParts);
    attachTokenUsage(result as unknown as Record<string, unknown>, normalizedUsage);
    this.logModelTokenUsage(request, vendor, modelName, normalizedUsage);
    return result;
  }

  private parseAnthropicCompletion(
    vendor: VendorConfig,
    modelName: string,
    trace: RequestTraceContext,
    response: AnthropicChatResponse,
  ): StreamingCompletionResult {
    this.logUpstreamResponseSummary('messages', vendor, modelName, summarizeAnthropicResponseForLogging(response));
    logger.debug('messages raw response shape', {
      ...trace,
      responseShape: this.summarizeRawResponseShape(response),
      responseContent: response.content,
    });
    const parsed = parseAnthropicResponse(response, () => this.generateToolCallId());
    this.ensureNonEmptyCompletion('messages', trace, vendor, modelName, parsed.content, parsed.toolCalls);
    logger.debug('Parsed messages response', {
      ...trace,
      responseId: response.id,
      parsedContent: parsed.content,
      parsedContentLength: parsed.content.length,
      parsedReasoningContentLength: parsed.reasoningContent?.length ?? 0,
      parsedToolCallCount: parsed.toolCalls.length,
      usage: response.usage,
    });
    logger.info('Parsed messages thinking summary', {
      ...trace,
      responseId: response.id,
      parsedReasoningContentLength: parsed.reasoningContent?.length ?? 0,
      thinkingBlockCount: parsed.thinkingBlocks?.length ?? 0,
      thinkingBlocks: this.summarizeThinkingBlocksForLog(parsed.thinkingBlocks),
      contentBlockTypes: (response.content ?? []).map((block) => block.type),
      usage: response.usage,
    });
    return {
      content: parsed.content,
      reasoningContent: parsed.reasoningContent,
      thinkingBlocks: parsed.thinkingBlocks,
      toolCalls: parsed.toolCalls,
      usage: response.usage as Record<string, unknown> | undefined,
      responseId: response.id,
    };
  }

  private async postWithRetry(
    url: string,
    payload: unknown,
    requestInit: RequestInit,
    trace?: RequestTraceContext,
  ): Promise<Response> {
    const maxRetries = 2;
    let attempt = 0;

    while (true) {
      requestInit.signal?.throwIfAborted();
      const startedAt = Date.now();
      logger.debug('Upstream POST attempt start', {
        ...trace,
        attempt: attempt + 1,
        maxAttempts: maxRetries + 1,
        url,
        payloadSize: JSON.stringify(payload).length,
      });
      try {
        const response = await this.fetchResponse(url, {
          ...requestInit,
          method: 'POST',
          body: JSON.stringify(payload),
        });
        logger.info('Upstream POST attempt success', {
          ...trace,
          attempt: attempt + 1,
          url,
          status: response.status,
          durationMs: Date.now() - startedAt,
        });
        return response;
      } catch (error: any) {
        if (requestInit.signal?.aborted || this.isAbortError(error)) {
          logger.warn('Upstream POST aborted', {
            ...trace,
            attempt: attempt + 1,
            url,
            durationMs: Date.now() - startedAt,
          });
          throw error;
        }

        const status = error?.response?.status;
        const shouldRetry = (status === 429 || (typeof status === 'number' && status >= 500))
          && attempt < maxRetries && !this.isRequestValidationFailure(error);
        logger.warn('Upstream POST attempt failed', {
          ...trace,
          attempt: attempt + 1,
          url,
          status,
          durationMs: Date.now() - startedAt,
          shouldRetry,
          error: this.summarizeError(error),
        });
        if (!shouldRetry) {
          throw error;
        }

        const delayMs = 800 * (attempt + 1);
        logger.info('Scheduling upstream POST retry', {
          ...trace,
          nextAttempt: attempt + 2,
          delayMs,
          url,
        });
        await this.waitForRetry(delayMs, requestInit.signal);
        attempt += 1;
      }
    }
  }

  private async waitForRetry(delayMs: number, signal?: AbortSignal | null): Promise<void> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private logUpstreamResponseSummary(
    protocol: 'chat-completions' | 'responses' | 'messages',
    vendor: VendorConfig,
    modelName: string,
    summary: Record<string, unknown>,
  ): void {
    logger.debug('Language model upstream response summary', {
      protocol,
      vendor: vendor.name,
      modelName,
      ...summary,
    });
  }

  private logModelTokenUsage(
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    usage: NormalizedTokenUsage | undefined,
  ): void {
    const model = request.modelSnapshot;
    const totalContextWindow = request.budget.effectiveContextWindow;
    logger.debug('Language model token usage', {
      vendor: vendor.name,
      modelId: request.modelId,
      modelName,
      maxTokens: model.maxTokens,
      maxInputTokens: request.budget.inputTokens,
      maxOutputTokens: request.budget.outputTokens,
      contextBudget: request.budget,
      tokenLimits: model.tokenLimits,
      totalContextWindow,
      promptTokens: usage?.promptTokens,
      completionTokens: usage?.completionTokens,
      totalTokens: usage?.totalTokens,
      outputBuffer: usage?.outputBuffer,
      contextWindowPercentage:
        totalContextWindow && usage ? Number(((usage.totalTokens / totalContextWindow) * 100).toFixed(4)) : undefined,
    });
  }

  private resolveRequestedOutputLimit(request: GenericChatRequest): number {
    return request.budget.outputTokens;
  }

  private resolveOutputBuffer(request: GenericChatRequest): number {
    return request.budget.outputTokens;
  }

  private async withOptionalV1Retry<T>(
    vendor: VendorConfig,
    baseUrl: string,
    execute: (resolvedBaseUrl: string) => Promise<T>,
    trace?: RequestTraceContext,
  ): Promise<T> {
    let currentBaseUrl = baseUrl;
    let retriedWithV1 = false;

    while (true) {
      try {
        logger.debug('Executing upstream request', {
          ...trace,
          baseUrl: currentBaseUrl,
          retriedWithV1,
        });
        return await execute(currentBaseUrl);
      } catch (error: any) {
        logger.warn('Upstream request failed before optional /v1 retry handling', {
          ...trace,
          baseUrl: currentBaseUrl,
          retriedWithV1,
          status: error?.response?.status,
          error: this.summarizeError(error),
        });
        if (retriedWithV1 || !this.shouldOfferV1Retry(currentBaseUrl, error)) {
          throw error;
        }

        logger.info('Attempting optional /v1 retry flow', {
          ...trace,
          baseUrl: currentBaseUrl,
        });
        const retryTarget = await this.promptToAppendV1(vendor, currentBaseUrl);
        if (!retryTarget) {
          logger.warn('Optional /v1 retry declined or unavailable', {
            ...trace,
            baseUrl: currentBaseUrl,
          });
          throw error;
        }

        currentBaseUrl = retryTarget.baseUrl;
        vendor = retryTarget.vendor;
        retriedWithV1 = true;
        logger.info('Optional /v1 retry accepted', {
          ...trace,
          nextBaseUrl: currentBaseUrl,
        });
      }
    }
  }

  private shouldOfferV1Retry(baseUrl: string, error: any): boolean {
    if (error?.response?.status !== 404) {
      return false;
    }

    try {
      const url = new URL(baseUrl);
      return this.canAppendV1ToBaseUrl(url);
    } catch {
      return false;
    }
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

  private async promptToAppendV1(vendor: VendorConfig, baseUrl: string): Promise<RetryWithV1PromptResult | undefined> {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      return undefined;
    }

    if (!this.canAppendV1ToBaseUrl(url)) {
      return undefined;
    }

    const nextBaseUrl = this.buildBaseUrlWithV1(baseUrl);
    const action = this.getRetryWithV1ActionLabel();
    const picked = await vscode.window.showWarningMessage(
      this.getRetryWithV1PromptText(vendor.name, nextBaseUrl),
      action,
    );

    if (picked !== action) {
      return undefined;
    }

    await this.configStore.updateVendorBaseUrl(vendor.name, nextBaseUrl);
    return {
      baseUrl: nextBaseUrl,
      vendor: {
        ...vendor,
        baseUrl: nextBaseUrl,
      },
    };
  }

  private getRetryWithV1PromptText(vendorName: string, nextBaseUrl: string): string {
    const message = getMessage('retryWithV1Prompt', vendorName, nextBaseUrl);
    if (message !== 'retryWithV1Prompt') {
      return message;
    }

    if (isChinese()) {
      return `${vendorName} 请求返回 404，当前 baseUrl 可能缺少 /v1。是否改为 ${nextBaseUrl} 并立即重试？`;
    }

    return `${vendorName} returned 404. The current baseUrl may be missing /v1. Update it to ${nextBaseUrl} and retry now?`;
  }

  private getRetryWithV1ActionLabel(): string {
    const action = getMessage('retryWithV1Action');
    if (action !== 'retryWithV1Action') {
      return action;
    }

    return isChinese() ? '添加 /v1 并重试' : 'Add /v1 and retry';
  }

  private buildRequestInit(
    apiKey: string,
    apiStyle: VendorApiStyle,
    authType?: VendorAuthType,
    signal?: AbortSignal,
  ): RequestInit {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const effectiveAuthType = authType ?? (apiStyle === 'messages' ? 'x-api-key' : 'bearer');
    if (effectiveAuthType === 'x-api-key') {
      headers['x-api-key'] = apiKey;
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    if (apiStyle === 'messages') {
      headers['anthropic-version'] = '2023-06-01';
    }

    return { headers, ...(signal ? { signal } : {}) };
  }

  private isRequestValidationFailure(error: any): boolean {
    const status = error?.response?.status;
    const type = this.readApiErrorType(error);
    if ([401, 403, 429].includes(status) || type === 'rate_limit_error' || type === 'authentication_error'
      || type === 'permission_error') {
      return false;
    }
    const code = error?.response?.data?.error?.code;
    return status === 400 || status === 422 || type === 'invalid_request_error' || type === 'validation_error'
      || ['invalid_request_error', 'invalid_function_parameters', 'invalid_tool_schema', 'invalid_json_schema',
        'invalid_parameter', 'unsupported_parameter', 'invalid_type', 'invalid_value', 'missing_required_parameter'].includes(code);
  }

  private toProviderError(error: any): vscode.LanguageModelError {
    const detail = this.readApiErrorMessage(error);
    const compactDetail = detail ? getCompactErrorMessage(detail) : undefined;
    const apiErrorType = this.readApiErrorType(error);

    if (this.isAbortError(error)) {
      return new vscode.LanguageModelError(getMessage('requestCancelled'));
    }

    if (
      error.response?.status === 401 ||
      error.response?.status === 403 ||
      apiErrorType === 'authentication_error' ||
      apiErrorType === 'permission_error'
    ) {
      return new vscode.LanguageModelError(compactDetail || getMessage('apiKeyInvalid'));
    }
    if (error.response?.status === 429 || apiErrorType === 'rate_limit_error') {
      return vscode.LanguageModelError.Blocked(
        compactDetail ? `${getMessage('rateLimitExceeded')}: ${compactDetail}` : getMessage('rateLimitExceeded'),
      );
    }
    if (this.isRequestValidationFailure(error)) {
      const code = error.response?.data?.error?.code;
      const toolSchema = code === 'invalid_function_parameters' || code === 'invalid_tool_schema'
        || /invalid schema for (?:function|tool)|strict schema/i.test(compactDetail ?? '');
      return new RequestValidationError(getMessage('invalidRequest', compactDetail ?? ''), toolSchema);
    }

    const message = compactDetail || getCompactErrorMessage(error) || getMessage('unknownError');
    return new vscode.LanguageModelError(getMessage('requestFailed', message));
  }

  private readApiErrorMessage(error: any): string | undefined {
    const responseData = error?.response?.data;
    if (!responseData) {
      return undefined;
    }

    const message =
      responseData?.error?.message || responseData?.message || this.readApiDetailMessage(responseData?.detail);
    if (typeof message === 'string' && message.trim().length > 0) {
      return message.trim();
    }

    if (typeof responseData === 'string' && responseData.trim().length > 0) {
      return responseData.trim();
    }

    return undefined;
  }

  private readApiDetailMessage(detail: unknown): string | undefined {
    if (typeof detail === 'string' && detail.trim().length > 0) {
      return detail.trim();
    }

    if (Array.isArray(detail)) {
      const messages = detail
        .map((entry) => this.formatApiDetailEntry(entry))
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
      return messages.length > 0 ? messages.join('; ') : undefined;
    }

    if (detail && typeof detail === 'object') {
      return this.formatApiDetailEntry(detail);
    }

    return undefined;
  }

  private formatApiDetailEntry(entry: unknown): string | undefined {
    if (typeof entry === 'string' && entry.trim().length > 0) {
      return entry.trim();
    }

    if (!entry || typeof entry !== 'object') {
      return undefined;
    }

    const source = entry as Record<string, unknown>;
    const message = this.readFirstString(source, ['message', 'msg', 'error', 'detail', 'reason']);
    const location = Array.isArray(source.loc)
      ? source.loc.filter((part) => typeof part === 'string' || typeof part === 'number').join('.')
      : undefined;
    const type = typeof source.type === 'string' && source.type.trim().length > 0 ? source.type.trim() : undefined;

    const parts = [
      location ? `${location}:` : undefined,
      message,
      type && type !== message ? `(${type})` : undefined,
    ].filter((part): part is string => typeof part === 'string' && part.trim().length > 0);

    if (parts.length > 0) {
      return parts.join(' ');
    }

    return undefined;
  }

  private readFirstString(source: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
      const value = source[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
    return undefined;
  }

  private readApiErrorType(error: any): string | undefined {
    const type = error?.response?.data?.error?.type;
    if (typeof type === 'string' && type.trim().length > 0) {
      return type.trim();
    }
    return undefined;
  }

  private generateToolCallId(): string {
    return `tool_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  }

  private generateTraceId(prefix: string): string {
    return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  }

  private summarizeGenericChatRequest(request: GenericChatRequest): Record<string, unknown> {
    return {
      messageCount: request.messages.length,
      messages: request.messages.map((message) => ({
        role: message.role,
        name: message.name,
        partCount: message.content.length,
        parts: message.content.map((part) => this.summarizeInputPart(part)),
      })),
      toolCount: request.options?.tools?.length ?? 0,
      toolMode: request.options?.toolMode,
      capabilities: request.capabilities,
      contextBudget: request.budget,
    };
  }

  private summarizeInputPart(part: vscode.LanguageModelInputPart): Record<string, unknown> {
    if (part instanceof vscode.LanguageModelTextPart) {
      return {
        type: 'text',
        length: part.value.length,
      };
    }

    if (part instanceof vscode.LanguageModelToolCallPart) {
      return {
        type: 'tool_call',
        callId: part.callId,
        name: part.name,
        inputKeys: part.input && typeof part.input === 'object' ? Object.keys(part.input as object) : [],
      };
    }

    if (part instanceof vscode.LanguageModelToolResultPart) {
      return {
        type: 'tool_result',
        callId: part.callId,
        partCount: part.content.length,
      };
    }

    if (part instanceof vscode.LanguageModelDataPart) {
      return {
        type: 'data',
        mimeType: part.mimeType,
        bytes: part.data.byteLength,
      };
    }

    const unknownPart = part as unknown as { constructor?: { name?: string } };
    return {
      type: unknownPart.constructor?.name ?? typeof part,
    };
  }

  private summarizeThinkingBlocksForLog(thinkingBlocks?: ChatThinkingBlock[]): Array<Record<string, unknown>> {
    return (thinkingBlocks ?? []).map((block) => ({
      type: block.type,
      id: block.id,
      thinkingLength: block.thinking?.length ?? 0,
      hasSignature: typeof block.signature === 'string' && block.signature.length > 0,
      hasData: typeof block.data === 'string' && block.data.length > 0,
    }));
  }

  private summarizeProviderMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
    return messages.map((message) => ({
      role: message.role,
      contentLength: message.content.length,
      reasoningContentLength: message.reasoning_content?.length ?? 0,
      thinkingBlockCount: message.thinkingBlocks?.length ?? 0,
      thinkingBlocks: this.summarizeThinkingBlocksForLog(message.thinkingBlocks),
      toolCallCount: message.tool_calls?.length ?? 0,
      toolCalls: (message.tool_calls ?? []).map((toolCall) => ({
        id: toolCall.id,
        name: toolCall.function.name,
        argumentsLength: typeof toolCall.function.arguments === 'string' ? toolCall.function.arguments.length : 0,
      })),
      toolCallId: message.tool_call_id,
    }));
  }

  private logRequestMessageContentPreviews(trace: RequestTraceContext, messages: ChatMessage[]): void {
    if (!logger.isTraceEnabled()) {
      return;
    }

    const previews: Array<Record<string, unknown>> = [];
    for (const [index, message] of messages.entries()) {
      if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') {
        continue;
      }

      const content = this.readProviderMessageTextContent(message.content);
      previews.push({
        index,
        role: message.role,
        contentLength: content.length,
        contentPreview: content.slice(0, REQUEST_MESSAGE_CONTENT_LOG_LIMIT),
        truncated: content.length > REQUEST_MESSAGE_CONTENT_LOG_LIMIT,
      });
    }

    logger.trace('Language model request message content previews', {
      ...trace,
      contentLimit: REQUEST_MESSAGE_CONTENT_LOG_LIMIT,
      messages: previews,
    });
  }

  private readProviderMessageTextContent(content: ChatMessage['content']): string {
    if (typeof content === 'string') {
      return content;
    }

    return content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('');
  }

  private summarizeOpenAIResponsesInput(input: OpenAIResponsesInputItem[]): Array<Record<string, unknown>> {
    return input.map((item) => {
      if (item.type === 'function_call') {
        return {
          type: item.type,
          callId: item.call_id,
          name: item.name,
          argumentsLength: typeof item.arguments === 'string' ? item.arguments.length : 0,
        };
      }

      if (item.type === 'function_call_output') {
        return {
          type: item.type,
          callId: item.call_id,
          outputLength: typeof item.output === 'string' ? item.output.length : 0,
        };
      }

      return {
        type: item.type ?? 'message',
        role: item.role,
        contentKind: Array.isArray(item.content) ? 'array' : typeof item.content,
        contentLength:
          typeof item.content === 'string'
            ? item.content.length
            : Array.isArray(item.content)
              ? item.content.reduce(
                  (total, part) => total + ('text' in part && typeof part.text === 'string' ? part.text.length : 0),
                  0,
                )
              : 0,
        imagePartCount: Array.isArray(item.content)
          ? item.content.filter((part) => part.type === 'input_image').length
          : 0,
      };
    });
  }

  private summarizeResponseParts(parts: Array<vscode.LanguageModelResponsePart | unknown>): Array<Record<string, unknown>> {
    return parts.map((part) => this.summarizeResponsePart(part));
  }

  private summarizeAnthropicStreamEvent(
    eventType: string | undefined,
    payload: AnthropicStreamEvent,
  ): Record<string, unknown> {
    const payloadRecord = payload as unknown as Record<string, unknown>;
    const payloadError =
      payloadRecord.error && typeof payloadRecord.error === 'object'
        ? (payloadRecord.error as Record<string, unknown>)
        : undefined;
    return {
      eventType,
      payloadType: payload.type,
      index: payload.index,
      hasMessage: !!payload.message,
      messageContentBlocks: Array.isArray(payload.message?.content) ? payload.message?.content.length : undefined,
      deltaType: payload.delta?.type,
      deltaTextLength: typeof payload.delta?.text === 'string' ? payload.delta.text.length : 0,
      deltaThinkingLength: typeof payload.delta?.thinking === 'string' ? payload.delta.thinking.length : 0,
      hasSignatureDelta: typeof payload.delta?.signature === 'string' && payload.delta.signature.length > 0,
      hasPartialJson: typeof payload.delta?.partial_json === 'string' && payload.delta.partial_json.length > 0,
      contentBlockType: payload.content_block?.type,
      contentBlockName: payload.content_block?.name,
      contentBlockTextLength: typeof payload.content_block?.text === 'string' ? payload.content_block.text.length : 0,
      contentBlockThinkingLength:
        typeof payload.content_block?.thinking === 'string' ? payload.content_block.thinking.length : 0,
      hasContentBlockSignature:
        typeof payload.content_block?.signature === 'string' && payload.content_block.signature.length > 0,
      hasContentBlockInput: payload.content_block?.input !== undefined,
      usage: payload.usage,
      errorType: typeof payloadError?.type === 'string' ? payloadError.type : undefined,
      errorMessage:
        typeof payloadError?.message === 'string'
          ? payloadError.message
          : typeof payloadRecord.message === 'string'
            ? payloadRecord.message
            : undefined,
      requestId: typeof payloadRecord.request_id === 'string' ? payloadRecord.request_id : undefined,
    };
  }

  private isStreamingAllowed(request: GenericChatRequest): boolean {
    return request.modelSnapshot.streaming !== false;
  }

  private isAnthropicErrorStreamEvent(eventType: string | undefined, payload: AnthropicStreamEvent): boolean {
    if (eventType === 'error' || payload.type === 'error') {
      return true;
    }

    const payloadRecord = payload as unknown as Record<string, unknown>;
    return !!payloadRecord.error;
  }

  private buildAnthropicStreamError(
    payload: AnthropicStreamEvent,
  ): Error & { response?: { status?: number; data: unknown } } {
    const payloadRecord = payload as unknown as Record<string, unknown>;
    const payloadError =
      payloadRecord.error && typeof payloadRecord.error === 'object'
        ? (payloadRecord.error as Record<string, unknown>)
        : undefined;
    const message =
      (typeof payloadError?.message === 'string' && payloadError.message.trim().length > 0
        ? payloadError.message.trim()
        : undefined) ??
      (typeof payloadRecord.message === 'string' && payloadRecord.message.trim().length > 0
        ? payloadRecord.message.trim()
        : undefined) ??
      'messages stream returned an error event.';
    const status = this.readAnthropicStreamErrorStatus(payloadRecord, payloadError);
    const error: Error & { response?: { status?: number; data: unknown } } = new Error(message);
    error.response = {
      ...(status === undefined ? {} : { status }),
      data: payloadRecord,
    };
    return error;
  }

  private readAnthropicStreamErrorStatus(
    payload: Record<string, unknown>,
    payloadError?: Record<string, unknown>,
  ): number | undefined {
    const directStatus =
      typeof payload.status === 'number' && Number.isFinite(payload.status) ? payload.status : undefined;
    if (directStatus !== undefined) {
      return directStatus;
    }

    const nestedStatus =
      typeof payloadError?.status === 'number' && Number.isFinite(payloadError.status)
        ? payloadError.status
        : undefined;
    if (nestedStatus !== undefined) {
      return nestedStatus;
    }

    const errorType = typeof payloadError?.type === 'string' ? payloadError.type.trim().toLowerCase() : '';
    if (errorType === 'overloaded_error') {
      return 529;
    }

    return undefined;
  }

  private summarizeResponsePart(part: vscode.LanguageModelResponsePart | unknown): Record<string, unknown> {
    if (part instanceof vscode.LanguageModelTextPart) {
      return {
        type: 'text',
        length: part.value.length,
      };
    }

    if (part instanceof vscode.LanguageModelToolCallPart) {
      return {
        type: 'tool_call',
        callId: part.callId,
        name: part.name,
        inputKeys: part.input && typeof part.input === 'object' ? Object.keys(part.input as object) : [],
      };
    }

    if (part instanceof vscode.LanguageModelDataPart) {
      return {
        type: 'data',
        mimeType: part.mimeType,
        bytes: part.data.byteLength,
      };
    }

    if (
      part &&
      typeof part === 'object' &&
      (part as { constructor?: { name?: string } }).constructor?.name?.includes('ThinkingPart')
    ) {
      return {
        type: 'thinking',
        id: typeof (part as { id?: unknown }).id === 'string' ? (part as { id: string }).id : undefined,
        length: typeof (part as { value?: unknown }).value === 'string' ? (part as { value: string }).value.length : 0,
        hasSignature: typeof (part as { metadata?: { signature?: unknown } }).metadata?.signature === 'string',
        hasCompleteThinking:
          typeof (part as { metadata?: { _completeThinking?: unknown } }).metadata?._completeThinking === 'string',
      };
    }

    const unknownPart = part as unknown as { constructor?: { name?: string } };
    return {
      type: unknownPart.constructor?.name ?? typeof part,
    };
  }

  private buildLoggedChatResponse(
    trace: RequestTraceContext,
    content: string,
    responseParts: Array<vscode.LanguageModelResponsePart | unknown>,
  ): vscode.LanguageModelChatResponse {
    const provider = this;

    async function* streamText(text: string): AsyncIterable<string> {
      logger.debug('Language model response.text iterator start', {
        ...trace,
        textLength: text.length,
      });
      if (text.trim().length > 0) {
        logger.debug('Language model response.text iterator yield', {
          ...trace,
          textLength: text.length,
        });
        yield text;
      }
      logger.debug('Language model response.text iterator complete', {
        ...trace,
        yielded: text.trim().length > 0,
      });
    }

    async function* streamParts(
      parts: Array<vscode.LanguageModelResponsePart | unknown>,
    ): AsyncIterable<vscode.LanguageModelResponsePart | unknown> {
      logger.debug('Language model response.stream iterator start', {
        ...trace,
        partCount: parts.length,
        parts: provider.summarizeResponseParts(parts),
      });
      for (const [index, part] of parts.entries()) {
        logger.debug('Language model response.stream iterator yield', {
          ...trace,
          index,
          part: provider.summarizeResponsePart(part),
        });
        yield part;
      }
      logger.debug('Language model response.stream iterator complete', {
        ...trace,
        yieldedPartCount: parts.length,
      });
    }

    const result = {
      stream: streamParts(responseParts),
      text: streamText(content),
    } as vscode.LanguageModelChatResponse & Record<string, unknown>;
    result[RESPONSE_TRACE_ID_FIELD] = trace.traceId;
    logger.info('Language model request response created', {
      ...trace,
      contentLength: content.length,
      responsePartCount: responseParts.length,
    });
    return result;
  }

  private ensureNonEmptyCompletion(
    protocol: VendorApiStyle,
    trace: RequestTraceContext,
    vendor: VendorConfig,
    modelName: string,
    content: string,
    toolCalls: ChatToolCall[] | undefined,
    configuredModel?: VendorModelConfig,
  ): void {
    if (content.trim().length > 0 || (toolCalls?.length ?? 0) > 0) {
      return;
    }

    logger.warn('Language model returned empty completion', {
      ...trace,
      protocol,
      vendor: vendor.name,
      modelName,
    });
    if (protocol === 'chat-completions') {
      this.promptToSwitchModelToResponsesApi(vendor, modelName, trace, configuredModel);
    }
    throw markEmptyModelResponseError(
      new vscode.LanguageModelError(getMessage('requestFailed', getMessage('emptyModelResponse'))),
    );
  }

  private promptToSwitchModelToResponsesApi(
    vendor: VendorConfig,
    modelName: string,
    trace: RequestTraceContext,
    configuredModel?: VendorModelConfig,
  ): void {
    const promptKey = `${vendor.name}\u0000${modelName}`;
    if (this.emptyOpenAIChatPromptedModelKeys.has(promptKey)) {
      return;
    }

    if (configuredModel?.apiStyle === 'responses') {
      return;
    }

    this.emptyOpenAIChatPromptedModelKeys.add(promptKey);
    const action = getMessage('switchToResponsesApiAction');
    void Promise.resolve(
      vscode.window.showWarningMessage(getMessage('switchToResponsesApiPrompt', vendor.name, modelName), action),
    )
      .then(async (picked) => {
        if (picked !== action) {
          return;
        }

        const changed = await this.configStore.updateVendorModelApiStyle(vendor.name, modelName, 'responses');
        if (!changed) {
          logger.warn('Failed to switch model to Responses API because the model config was not found', {
            ...trace,
            vendor: vendor.name,
            modelName,
          });
          return;
        }

        logger.info('Switched model to Responses API after empty chat-completions completion', {
          ...trace,
          vendor: vendor.name,
          modelName,
        });
        await this.refreshModels();
      })
      .catch((error: unknown) => {
        logger.warn('Failed to prompt for Responses API switch after empty chat-completions completion', {
          ...trace,
          vendor: vendor.name,
          modelName,
          error: this.summarizeError(error),
        });
      });
  }

  private enqueueStreamContent(
    queue: AsyncIterableQueue<vscode.LanguageModelResponsePart | unknown>,
    update: {
      textDelta: string;
      reasoningDelta?: string;
      thinkingId?: string;
      completedThinking?: ChatThinkingBlock;
    },
  ): boolean {
    const reasoningDelta = update.reasoningDelta ?? '';
    if (reasoningDelta.length > 0) {
      // Streamed reasoning deltas must not be trimmed: whitespace often sits at
      // chunk boundaries (e.g. "word ") and trimming per delta would join words.
      queue.push(this.createReasoningResponsePart(reasoningDelta, update.thinkingId));
    }
    if (update.completedThinking) {
      queue.push(this.createThinkingResponsePart(update.completedThinking));
    }
    if (update.textDelta.length > 0) {
      queue.push(new vscode.LanguageModelTextPart(update.textDelta));
    }
    return reasoningDelta.length > 0 || !!update.completedThinking;
  }

  private buildStreamingChatResponse(
    trace: RequestTraceContext,
    protocol: VendorApiStyle,
    request: GenericChatRequest,
    vendor: VendorConfig,
    modelName: string,
    execute: (
      queue: AsyncIterableQueue<vscode.LanguageModelResponsePart | unknown>,
    ) => Promise<StreamingCompletionResult>,
  ): vscode.LanguageModelChatResponse {
    const provider = this;
    const queue = new AsyncIterableQueue<vscode.LanguageModelResponsePart | unknown>();
    const result = {} as vscode.LanguageModelChatResponse & Record<string, unknown>;
    result[RESPONSE_TRACE_ID_FIELD] = trace.traceId;
    if (request.lifetime) {
      request.lifetime.streaming = true;
    }

    const completion = (async () => {
      try {
        const finalized = await execute(queue);
        request.lifetime?.signal.throwIfAborted();
        provider.ensureNonEmptyCompletion(protocol, trace, vendor, modelName, finalized.content, finalized.toolCalls, request.configuredModel);
        for (const part of provider.buildResponseParts(
          '',
          finalized.toolCalls,
          finalized.streamedReasoning ? undefined : finalized.reasoningContent,
          finalized.streamedReasoning ? undefined : finalized.thinkingBlocks,
        )) {
          queue.push(part);
        }

        const normalizedUsage = normalizeTokenUsage(
          protocol,
          finalized.usage,
          provider.resolveOutputBuffer(request),
        );
        if (normalizedUsage) {
          queue.push(provider.createUsageResponsePart(normalizedUsage));
        }
        attachTokenUsage(result, normalizedUsage);
        provider.logModelTokenUsage(request, vendor, modelName, normalizedUsage);
        logger.info('Language model streaming response completed', {
          ...trace,
          ...request.lifetime?.monitor?.snapshot(),
          responseId: finalized.responseId,
          contentLength: finalized.content.length,
          reasoningContentLength: finalized.reasoningContent?.length ?? 0,
          thinkingBlockCount: finalized.thinkingBlocks?.length ?? 0,
          thinkingBlocks: provider.summarizeThinkingBlocksForLog(finalized.thinkingBlocks),
          streamedReasoning: finalized.streamedReasoning === true,
          toolCallCount: finalized.toolCalls.length,
          usage: normalizedUsage,
        });
        queue.close();
        return finalized;
      } catch (error) {
        const providerError = request.lifetime?.signal.aborted
          ? request.lifetime.timeoutError ?? new vscode.LanguageModelError(getMessage('requestCancelled'))
          : error instanceof vscode.LanguageModelError ? error : provider.toProviderError(error);
        logger.error('Language model streaming response failed', {
          ...trace,
          ...request.lifetime?.monitor?.snapshot(),
          error: provider.summarizeError(request.lifetime?.timeoutError ?? error),
        });
        queue.fail(providerError);
        throw providerError;
      } finally {
        request.lifetime?.dispose();
      }
    })();
    // stream 消费方可独立消费；保留原 Promise 的拒绝供迭代器观察。
    void completion.catch(() => undefined);

    result.stream = queue;
    result.text = (async function* streamText(): AsyncIterable<string> {
      const finalized = await completion;
      if (finalized.content.trim().length > 0) {
        yield finalized.content;
      }
    })();

    logger.info('Language model streaming response created', trace);
    return result;
  }

  private isSseResponse(response: Response): boolean {
    const contentType = response.headers.get('content-type') || '';
    return contentType.toLowerCase().includes('text/event-stream');
  }

  private tryParseJson<T>(raw: string): T | undefined {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return undefined;
    }

    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return undefined;
    }
  }

  // A successful HTTP status can still carry a provider error instead of a completion.
  private checkResponseError(payload: unknown, event?: string): void {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    const frame = payload as Record<string, unknown>;
    const nested = frame.response as Record<string, unknown> | undefined;
    const detail = frame.error ?? nested?.error ?? (event === 'error' || frame.type === 'error' ? frame : undefined);
    if (!detail) {
      return;
    }
    const error = typeof detail === 'string' ? { message: detail } : detail as Record<string, unknown>;
    const status = typeof frame.status === 'number' ? frame.status : error.status;
    throw Object.assign(new Error('Provider returned an error payload'), { response: { status, data: { error } } });
  }

  private async readParsedResponse<T>(response: Response): Promise<T> {
    const data = await this.readResponseData(response);
    this.checkResponseError(data);
    return data as T;
  }

  private summarizeVendorForLog(vendor: VendorConfig): Record<string, unknown> {
    return {
      name: vendor.name,
      baseUrl: vendor.baseUrl,
      normalizedBaseUrl: normalizeHttpBaseUrl(vendor.baseUrl),
      defaultApiStyle: vendor.defaultApiStyle,
      useModelsEndpoint: vendor.useModelsEndpoint,
      defaultVision: vendor.defaultVision,
      configuredModelCount: vendor.models.length,
      configuredModels: this.summarizeVendorModelConfigsForLog(vendor.models),
    };
  }

  private summarizeVendorModelConfigsForLog(models: readonly VendorModelConfig[]): Array<Record<string, unknown>> {
    return models.slice(0, 20).map((model) => ({
      name: model.name,
      enabled: model.enabled !== false,
      apiStyle: model.apiStyle,
      description: model.description,
      contextWindow: model.contextWindow,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      limitSource: model.limitSource,
      contextBudget: model.contextBudget,
      capabilities: model.capabilities,
      price: model.price,
    }));
  }

  private summarizeResolvedModelsForLog(models: readonly AIModelConfig[]): Array<Record<string, unknown>> {
    return models.slice(0, 20).map((model) => ({
      id: model.id,
      vendor: model.vendor,
      family: model.family,
      name: model.name,
      apiStyle: model.apiStyle,
      version: model.version,
      maxTokens: model.maxTokens,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      capabilities: model.capabilities,
      inputCost: model.inputCost,
      cacheCost: model.cacheCost,
      outputCost: model.outputCost,
    }));
  }

  private summarizeDiscoveryStateForLog(state: VendorDiscoveryState | undefined): Record<string, unknown> | undefined {
    if (!state) {
      return undefined;
    }
    return {
      signature: state.signature,
      suppressRetry: state.suppressRetry,
      cachedModelCount: state.cachedModels.length,
      cachedModels: this.summarizeResolvedModelsForLog(state.cachedModels),
    };
  }

  private summarizeRawDiscoveryEntryForLog(entry: unknown): Record<string, unknown> {
    const raw = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : undefined;
    const genericEntry = raw as any;
    const runtime = genericEntry ? this.readRuntimeFromGenericModelEntry(genericEntry) : undefined;
    return {
      id: genericEntry ? this.readModelId(genericEntry) : undefined,
      keys: raw ? Object.keys(raw).slice(0, 20) : [],
      runtime,
      name: typeof raw?.name === 'string' ? raw.name : undefined,
      model: typeof raw?.model === 'string' ? raw.model : undefined,
    };
  }

  private async *readSseEvents(response: Response, lifetime?: RequestLifetime): AsyncIterable<ParsedSseEvent> {
    if (!response.body) {
      return;
    }

    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    lifetime?.signal.addEventListener('abort', cancel, { once: true });
    try {
      lifetime?.signal.throwIfAborted();
      yield* this.parseSseBody(reader, lifetime);
    } finally {
      lifetime?.signal.removeEventListener('abort', cancel);
      cancel();
      reader.releaseLock();
    }
  }

  private async *parseSseBody(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    lifetime?: RequestLifetime,
  ): AsyncIterable<ParsedSseEvent> {
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      lifetime?.signal.throwIfAborted();
      if (value && lifetime?.monitor) { lifetime.monitor.receivedBytes += value.byteLength; }
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });

      while (true) {
        const match = /\r?\n\r?\n/.exec(buffer);
        if (!match) {
          break;
        }
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const parsed = this.parseSseEventBlock(block);
        if (parsed) {
          yield parsed;
        }
      }

      if (done) {
        break;
      }
    }

    const trailing = buffer.trim();
    if (trailing.length > 0) {
      const parsed = this.parseSseEventBlock(trailing);
      if (parsed) {
        yield parsed;
      }
    }
  }

  private parseSseEventBlock(block: string): ParsedSseEvent | undefined {
    const lines = block
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0 && !line.startsWith(':'));
    if (lines.length === 0) {
      return undefined;
    }

    let event: string | undefined;
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim();
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
        continue;
      }
      dataLines.push(line);
    }

    return {
      event,
      data: dataLines.join('\n'),
    };
  }

  private summarizeError(error: any): Record<string, unknown> {
    return {
      name: error?.name,
      message: getCompactErrorMessage(error),
      status: error?.response?.status,
      response: this.summarizeErrorResponseData(error?.response?.data),
    };
  }

  private summarizeErrorResponseData(data: unknown): unknown {
    if (typeof data === 'string') {
      return {
        type: 'string',
        length: data.length,
        preview: data.slice(0, 200),
      };
    }

    if (data && typeof data === 'object') {
      const source = data as Record<string, unknown>;
      return {
        keys: Object.keys(source),
        errorType:
          typeof source.error === 'object' && source.error ? (source.error as Record<string, unknown>).type : undefined,
        errorCode:
          typeof source.error === 'object' && source.error ? (source.error as Record<string, unknown>).code : undefined,
        message: this.readApiErrorMessage({ response: { data } }),
      };
    }

    return data;
  }

  private summarizeRawResponseShape(response: unknown): Record<string, unknown> {
    if (typeof response === 'string') {
      return {
        type: 'string',
        rawPreview: this.truncateForLog(response, 100),
      };
    }

    if (!response || typeof response !== 'object') {
      return {
        type: typeof response,
      };
    }

    const source = response as Record<string, unknown>;
    return {
      keys: Object.keys(source),
      contentType: Array.isArray(source.content) ? 'array' : typeof source.content,
      contentBlockCount: Array.isArray(source.content) ? source.content.length : undefined,
      contentPreview: this.extractContentPreview(source, 100),
      usageKeys:
        source.usage && typeof source.usage === 'object'
          ? Object.keys(source.usage as Record<string, unknown>)
          : undefined,
    };
  }

  private extractContentPreview(source: Record<string, unknown>, maxLength: number): string | undefined {
    if (typeof source.content === 'string') {
      return this.truncateForLog(source.content, maxLength);
    }

    if (Array.isArray(source.content)) {
      const text = source.content
        .map((item) => {
          if (!item || typeof item !== 'object') {
            return '';
          }

          const block = item as Record<string, unknown>;
          return typeof block.text === 'string' ? block.text : '';
        })
        .filter((textPart) => textPart.length > 0)
        .join('');
      return text.length > 0 ? this.truncateForLog(text, maxLength) : undefined;
    }

    if (typeof source.output_text === 'string') {
      return this.truncateForLog(source.output_text, maxLength);
    }

    return undefined;
  }

  private truncateForLog(value: string, maxLength: number): string {
    if (value.length <= maxLength) {
      return value;
    }

    return `${value.slice(0, maxLength)}...`;
  }

  private isAbortError(error: any): boolean {
    return !!error && typeof error === 'object' && error.name === 'AbortError';
  }

  private async fetchJson<T>(url: string, init: RequestInit): Promise<{ data: T; status: number }> {
    const response = await this.fetchResponse(url, init);
    const data = await this.readResponseData(response);
    return { data: data as T, status: response.status };
  }

  private async fetchResponse(url: string, init: RequestInit): Promise<Response> {
    const response = await fetch(url, init);
    if (!response.ok) {
      const data = await this.readResponseData(response);
      const error: any = new Error(`Request failed with status ${response.status}`);
      error.response = { status: response.status, data };
      throw error;
    }
    return response;
  }

  private async readResponseData(response: Response): Promise<any> {
    const text = await response.text();
    if (!text) {
      return undefined;
    }

    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
}
