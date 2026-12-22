import * as vscode from 'vscode';
import { ContextUsageState, LastContextUsageSnapshot } from '../contextUsageState';
import { TerminalIntentStore } from '../terminalIntent/store';
import { BaseAIProvider, BaseLanguageModel, getCompactErrorMessage, INTERNAL_REASONING_CONTENT_MIME_TYPE } from './baseProvider';
import { ConfigStore } from '../config/configStore';
import { IncompleteToolArgumentsError, isEmptyModelResponseError, RepeatingToolArgumentsError, RequestValidationError, StreamTimeoutError } from './genericProvider';
import {
  ANTHROPIC_EFFORT_VALUES,
  CHAT_THINKING_EFFORT_VALUES,
  ENABLE_THINKING_MODEL_OPTION_KEY,
  EFFORT_MODEL_OPTION_KEY,
  REASONING_EFFORT_MODEL_OPTION_KEY,
  REQUEST_SOURCE_COMMIT_MESSAGE,
  REQUEST_SOURCE_MODEL_OPTION_KEY,
  RESPONSE_TRACE_ID_FIELD,
  RESPONSES_REASONING_SUMMARY_OPTION_VALUES,
  RESPONSES_THINKING_EFFORT_VALUES,
  REASONING_SUMMARY_MODEL_OPTION_KEY,
  THINKING_EFFORT_MODEL_OPTION_KEY,
  THINKING_TYPE_MODEL_OPTION_KEY,
} from '../constants';
import { getMessage } from '../i18n/i18n';
import { logger } from '../logging/outputChannelLogger';
import { NormalizedTokenUsage, readAttachedTokenUsage } from './tokenUsage';
import { ResolvedModelBudget, resolveRequestBudget } from './contextBudget';
import { buildVendorDiscoverySignature } from './genericProviderDiscovery';

const MAX_EMPTY_MODEL_RESPONSE_RETRIES = 2;
const LANGUAGE_MODELS_PICKER_LOG_PREFIX = '[coding-plans][language-models-picker]';

interface CodingPlansRequestModelOptions {
  [REQUEST_SOURCE_MODEL_OPTION_KEY]?: unknown;
}

interface ProviderPickerConfiguration {
  vendorName?: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
}

type NormalizedPickerConfiguration = { vendorName?: string; baseUrl?: string; apiKey?: string };

interface PrepareLanguageModelChatModelOptionsWithConfiguration extends vscode.PrepareLanguageModelChatModelOptions {
  group?: unknown;
  configuration?: ProviderPickerConfiguration;
}

type LanguageModelConfigurationSchemaProperty = {
  type: 'string' | 'number';
  title: string;
  description?: string;
  enum?: Array<string | number>;
  default?: string | number;
  group?: 'navigation' | 'tokens';
  enumItemLabels?: string[];
  enumDescriptions?: string[];
};

type LanguageModelConfigurationSchema = {
  properties: Record<string, LanguageModelConfigurationSchemaProperty>;
};

type LanguageModelChatInformationWithHiddenFields = vscode.LanguageModelChatInformation & {
  maxContextWindowTokens?: number;
  configurationSchema?: LanguageModelConfigurationSchema;
  isUserSelectable?: boolean;
  apiType?: 'chat' | 'responses' | 'anthropic';
  supportsReasoningEffort?: readonly string[];
  reasoningEffortFormat?: string;
  zeroDataRetentionEnabled?: boolean;
  inputCost?: number;
  cacheCost?: number;
  outputCost?: number;
  longContextInputCost?: number;
  longContextCacheCost?: number;
  longContextOutputCost?: number;
};

type LanguageModelChatCapabilitiesWithHiddenFields = vscode.LanguageModelChatCapabilities & {
  editToolsHint?: readonly string[];
};

type ProvideLanguageModelChatResponseOptionsWithModelConfiguration = vscode.ProvideLanguageModelChatResponseOptions & {
  modelConfiguration?: Record<string, unknown>;
  modelOptions?: Record<string, unknown>;
};

function createModelConfigurationSchema(model: BaseLanguageModel): LanguageModelConfigurationSchema {
  const properties: Record<string, LanguageModelConfigurationSchemaProperty> = {};
  properties.contextSize = {
    type: 'number',
    title: getMessage('contextSizeTitle'),
    description: getMessage('contextSizeDescription'),
    enum: [...model.contextBudget.presets],
    default: model.contextBudget.inputTokens,
    group: 'tokens',
  };

  if (model.capabilities.thinking !== false) {
    if (model.apiStyle === 'messages') {
      const effortOptions = resolveReasoningEffortOptions(model, [...ANTHROPIC_EFFORT_VALUES]);
      if (effortOptions.length > 0) {
        properties[REASONING_EFFORT_MODEL_OPTION_KEY] = {
          type: 'string',
          title: getMessage('thinkingEffortTitle'),
          description: getMessage('anthropicEffortDescription'),
          enum: effortOptions,
          default: resolveReasoningEffortDefault(effortOptions, 'high'),
          group: 'navigation',
        };
      }
      properties[THINKING_TYPE_MODEL_OPTION_KEY] = {
        type: 'string',
        title: getMessage('anthropicThinkingTitle'),
        description: getMessage('anthropicThinkingDescription'),
        enum: ['think', 'non-think'],
        default: 'think',
        group: 'navigation',
      };
    } else if (model.apiStyle === 'responses') {
      const effortOptions = resolveReasoningEffortOptions(model, [...RESPONSES_THINKING_EFFORT_VALUES]);
      if (effortOptions.length > 0) {
        properties[REASONING_EFFORT_MODEL_OPTION_KEY] = {
          type: 'string',
          title: getMessage('thinkingEffortTitle'),
          description: getMessage('responsesThinkingEffortDescription'),
          enum: effortOptions,
          default: resolveReasoningEffortDefault(effortOptions, 'high'),
          group: 'navigation',
        };
      }
      properties[REASONING_SUMMARY_MODEL_OPTION_KEY] = {
        type: 'string',
        title: getMessage('reasoningSummaryTitle'),
        description: getMessage('reasoningSummaryDescription'),
        enum: [...RESPONSES_REASONING_SUMMARY_OPTION_VALUES],
        default: 'auto',
        group: 'navigation',
      };
    } else {
      const effortOptions = resolveReasoningEffortOptions(model, [...CHAT_THINKING_EFFORT_VALUES]);
      if (effortOptions.length > 0) {
        properties[REASONING_EFFORT_MODEL_OPTION_KEY] = {
          type: 'string',
          title: getMessage('thinkingEffortTitle'),
          description: getMessage('thinkingEffortDescription'),
          enum: effortOptions,
          default: resolveReasoningEffortDefault(effortOptions, 'high'),
          group: 'navigation',
        };
        properties[THINKING_TYPE_MODEL_OPTION_KEY] = {
          type: 'string',
          title: getMessage('chatThinkingTitle'),
          description: getMessage('chatThinkingDescription'),
          enum: ['enabled', 'disabled', 'default'],
          default: 'default',
          group: 'navigation',
        };
      }
    }
  }

  return {
    properties,
  };
}

function resolveReasoningEffortOptions(model: BaseLanguageModel, protocolValues: readonly string[]): string[] {
  const supported = model.supportsReasoningEffort;
  if (!supported || supported.length === 0) {
    return [...protocolValues];
  }
  return protocolValues.filter((value) => supported.includes(value as never));
}

function resolveReasoningEffortDefault(options: readonly string[], preferred: string): string {
  return options.includes(preferred) ? preferred : (options[0] ?? preferred);
}

function toLanguageModelInfo(model: BaseLanguageModel): vscode.LanguageModelChatInformation {
  return {
    id: model.id,
    name: model.name,
    family: model.family,
    tooltip: model.description,
    detail: model.version,
    version: model.version,
    maxInputTokens: model.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens,
    maxContextWindowTokens: model.tokenLimits.contextWindow,
    capabilities: {
      ...model.capabilities,
      editToolsHint: model.editTools,
    } as LanguageModelChatCapabilitiesWithHiddenFields,
    configurationSchema: createModelConfigurationSchema(model),
    // isUserSelectable is an internal VS Code field not yet in public typings.
    // Without it the chat model picker filters the model out (AIo() filter).
    ...({
      isUserSelectable: true,
      // 宿主隐藏字段使用其自身枚举，仅在适配边界转换。
      apiType: model.apiStyle === 'messages' ? 'anthropic' : model.apiStyle === 'responses' ? 'responses' : 'chat',
      supportsReasoningEffort: model.supportsReasoningEffort,
      reasoningEffortFormat: model.reasoningEffortFormat,
      zeroDataRetentionEnabled: model.zeroDataRetentionEnabled,
      inputCost: model.inputCost,
      cacheCost: model.cacheCost,
      outputCost: model.outputCost,
      longContextInputCost: model.longContextInputCost,
      longContextCacheCost: model.longContextCacheCost,
      longContextOutputCost: model.longContextOutputCost,
    } as object),
  } as LanguageModelChatInformationWithHiddenFields;
}

function hasPendingSkillLoadFailure(messages: readonly vscode.LanguageModelChatRequestMessage[]): boolean {
  // Only inspect the pending batch of tool results, never a prior user turn.
  const failedCalls = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === vscode.LanguageModelChatMessageRole.Assistant) {
      return message.content.some((part) => part instanceof vscode.LanguageModelToolCallPart
        && part.name === 'skill' && failedCalls.has(part.callId));
    }
    if (message.role !== vscode.LanguageModelChatMessageRole.User) {
      continue;
    }
    const results = message.content.filter((part) => part instanceof vscode.LanguageModelToolResultPart);
    if (!results.length) {
      break;
    }
    for (const result of results) {
      if (result.content.some((part) => part instanceof vscode.LanguageModelTextPart
        && /^\s*(?:Error:\s*)?Failed to load skill\b/i.test(part.value))) {
        failedCalls.add(result.callId);
      }
    }
  }
  return false;
}

export class LMChatProviderAdapter implements vscode.LanguageModelChatProvider, vscode.Disposable {
  private readonly onDidChangeLanguageModelChatInformationEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeLanguageModelChatInformation = this.onDidChangeLanguageModelChatInformationEmitter.event;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly pickerDiscoveries = new Map<string, { signature: string; pending: Promise<void> }>();

  constructor(
    private readonly provider: BaseAIProvider,
    private readonly configStore?: ConfigStore,
    private readonly contextUsageState?: ContextUsageState,
    private readonly terminalIntentStore?: TerminalIntentStore,
  ) {
    this.disposables.push(
      this.provider.onDidChangeModels(() => {
        this.logLanguageModelInformationDiagnostic('provider-models-changed', {
          providerVendor: this.provider.getVendor(),
          availableModels: this.summarizeBaseLanguageModels(this.provider.getAvailableModels()),
        });
        this.onDidChangeLanguageModelChatInformationEmitter.fire();
      }),
    );
  }

  public notifyLanguageModelInformationChanged(): void {
    this.logLanguageModelInformationDiagnostic('notifyLanguageModelInformationChanged', {
      providerVendor: this.provider.getVendor(),
      availableModels: this.summarizeBaseLanguageModels(this.provider.getAvailableModels()),
    });
    this.onDidChangeLanguageModelChatInformationEmitter.fire();
  }

  async provideLanguageModelChatInformation(
    options: vscode.PrepareLanguageModelChatModelOptions,
    _token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelChatInformation[]> {
    const pickerOptions = options as PrepareLanguageModelChatModelOptionsWithConfiguration;
    if (_token.isCancellationRequested) {
      return [];
    }
    const pickerGroup = this.normalizePickerGroup(pickerOptions.group);
    const normalizedConfiguration = this.normalizePickerConfiguration(pickerOptions.configuration);
    const resolvedVendorName = this.resolvePickerVendorName(pickerGroup, normalizedConfiguration);
    this.logLanguageModelInformationRequest('start', options, undefined, {
      group: pickerGroup,
      configuration: this.summarizePickerConfiguration(normalizedConfiguration),
      resolvedVendorName,
      configuredVendors: this.summarizeConfiguredVendors(),
      availableModels: this.summarizeBaseLanguageModels(this.provider.getAvailableModels()),
    });

    // Hide the contributed provider root in "Manage Language Models".
    // VS Code can query the default provider group with only a `group` label.
    // Only expose models once the query resolves to a real configured vendor.
    if (!resolvedVendorName) {
      this.logLanguageModelInformationRequest('skipped-unscoped-root', options, [], {
        group: pickerGroup,
        resolvedVendorName,
      });
      return [];
    }

    const resolvedConfiguration = normalizedConfiguration
      ? { ...normalizedConfiguration, vendorName: resolvedVendorName }
      : { vendorName: resolvedVendorName };

    await this.applyPickerConfiguration(resolvedConfiguration);
    if (resolvedConfiguration.baseUrl && !_token.isCancellationRequested) {
      await this.discoverPickerModels(resolvedVendorName);
    }
    const result = await this.buildModelInformation(resolvedVendorName);
    this.logLanguageModelInformationRequest('resolved', options, result, {
      group: pickerGroup,
      resolvedVendorName,
      resultCount: result.length,
      resultPreview: this.summarizeLanguageModelInfos(result),
    });
    return result;
  }

  private async discoverPickerModels(vendorName: string): Promise<void> {
    const vendor = this.configStore?.getVendor(vendorName);
    if (!vendor?.useModelsEndpoint || !this.configStore) {
      return;
    }
    const apiKey = await this.configStore.getApiKey(vendorName);
    if (!apiKey) {
      return;
    }
    // Ignore model writeback in the signature so discovery cannot retrigger itself.
    const signature = JSON.stringify([vendor.baseUrl, buildVendorDiscoverySignature({ ...vendor, models: [] }, apiKey)]);
    const previous = this.pickerDiscoveries.get(vendorName);
    if (previous?.signature === signature) {
      await previous.pending;
      return;
    }
    // Defer the refresh until the entry is installed, including for reentrant model-change events.
    const pending = Promise.resolve().then(() => this.provider.refreshModels({
      discoverFromEndpoint: true,
      forceDiscoveryRetry: true,
      vendorNames: [vendorName],
    }));
    this.pickerDiscoveries.set(vendorName, { signature, pending });
    await pending;
  }

  private async buildModelInformation(vendorName?: string): Promise<vscode.LanguageModelChatInformation[]> {
    this.logLanguageModelInformationDiagnostic('build-model-information-start', {
      providerVendor: this.provider.getVendor(),
      optionsShape: 'vscode-1.120',
      vendorName,
      configuredVendors: this.summarizeConfiguredVendors(),
    });
    let models = this.provider.getAvailableModels();
    let scopedModels = this.scopeModels(models, vendorName);
    this.logLanguageModelInformationDiagnostic('build-model-information-before-refresh', {
      providerVendor: this.provider.getVendor(),
      vendorName,
      availableModels: this.summarizeBaseLanguageModels(models),
      scopedModels: this.summarizeBaseLanguageModels(scopedModels),
    });

    // Settings updates and model picker queries can race each other.
    // If we currently see nothing, refresh once and re-check before returning.
    const canAutoRefreshModels = this.configStore?.isAutoRefreshModelsEnabled() ?? true;
    if (scopedModels.length === 0 && canAutoRefreshModels) {
      logger.info(
        `${LANGUAGE_MODELS_PICKER_LOG_PREFIX} filtered model set is empty before refresh; refreshing provider models once`,
        {
          providerVendor: this.provider.getVendor(),
          vendorName,
        },
      );
      this.logLanguageModelInformationDiagnostic('build-model-information-trigger-refresh', {
        providerVendor: this.provider.getVendor(),
        vendorName,
      });
      await this.provider.refreshModels();
      models = this.provider.getAvailableModels();
      scopedModels = this.scopeModels(models, vendorName);
      this.logLanguageModelInformationDiagnostic('build-model-information-after-refresh', {
        providerVendor: this.provider.getVendor(),
        vendorName,
        availableModels: this.summarizeBaseLanguageModels(models),
        scopedModels: this.summarizeBaseLanguageModels(scopedModels),
      });
    } else if (scopedModels.length === 0) {
      logger.info(
        `${LANGUAGE_MODELS_PICKER_LOG_PREFIX} filtered model set is empty and automatic refresh is disabled`,
        {
          providerVendor: this.provider.getVendor(),
          vendorName,
        },
      );
      this.logLanguageModelInformationDiagnostic('build-model-information-refresh-skipped', {
        providerVendor: this.provider.getVendor(),
        vendorName,
      });
    }

    if (scopedModels.length === 0) {
      logger.info(`${LANGUAGE_MODELS_PICKER_LOG_PREFIX} returning empty real-model list`, {
        providerVendor: this.provider.getVendor(),
        vendorName,
      });
      this.logLanguageModelInformationDiagnostic('build-model-information-empty', {
        providerVendor: this.provider.getVendor(),
        vendorName,
      });
      return [];
    }

    const infos = scopedModels.map((model) => toLanguageModelInfo(model));
    this.logLanguageModelInformationDiagnostic('build-model-information-success', {
      providerVendor: this.provider.getVendor(),
      vendorName,
      models: this.summarizeBaseLanguageModels(scopedModels),
      infos: this.summarizeLanguageModelInfos(infos),
    });
    return infos;
  }

  private scopeModels(models: readonly BaseLanguageModel[], vendorName?: string): BaseLanguageModel[] {
    const normalizedVendorName = vendorName?.trim().toLowerCase();
    if (!normalizedVendorName) {
      return [...models];
    }

    return models.filter((model) => model.family.toLowerCase() === normalizedVendorName);
  }

  private resolvePickerVendorName(
    group: string | undefined,
    configuration?: NormalizedPickerConfiguration,
  ): string | undefined {
    if (configuration?.vendorName) {
      return configuration.vendorName;
    }

    if (!group) {
      return undefined;
    }

    const normalizedGroup = group.trim().toLowerCase();
    if (!normalizedGroup) {
      return undefined;
    }

    const configuredVendor = this.configStore
      ?.getVendors()
      .find((vendor) => vendor.name.trim().toLowerCase() === normalizedGroup);
    if (configuredVendor) {
      return configuredVendor.name;
    }

    return this.provider.getAvailableModels().find((model) => model.family.trim().toLowerCase() === normalizedGroup)
      ?.family;
  }

  async provideLanguageModelChatResponse(
    model: vscode.LanguageModelChatInformation,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: vscode.ProvideLanguageModelChatResponseOptions,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const vendor = this.provider.getVendor();
    const targetModel = this.provider.getModel(model.id);
    if (!targetModel) {
      throw vscode.LanguageModelError.NotFound(`Model not found: ${model.id}`);
    }

    if (!token.isCancellationRequested && hasPendingSkillLoadFailure(messages)) {
      const message = getMessage('skillLoadFailed');
      logger.warn('Stopped turn after skill load failure', { modelId: model.id });
      return this.stopTurnWithError(progress, message);
    }

    let traceId = this.generateTraceId('adapter');
    const requestMessageSummaries = messages.map((message) => this.summarizeRequestMessage(message));
    const forwardedOptions = targetModel.prepareRequestOptions(this.toForwardedRequestOptions(options));
    const savedContextSize = (options as ProvideLanguageModelChatResponseOptionsWithModelConfiguration)
      .modelConfiguration?.contextSize;
    if (typeof savedContextSize === 'number' && Number.isSafeInteger(savedContextSize)
      && savedContextSize > targetModel.contextBudget.inputCeiling
      && forwardedOptions.modelOptions?.contextSize === savedContextSize) {
      // 宿主保留的旧档位随能力收缩，原始选择仍由宿主保存。
      forwardedOptions.modelOptions = {
        ...forwardedOptions.modelOptions,
        contextSize: targetModel.contextBudget.inputCeiling,
      };
    }
    const budget = resolveRequestBudget(targetModel.contextBudget, forwardedOptions.modelOptions?.contextSize);
    logger.info('Adapter received language model chat request', {
      traceId,
      provider: vendor,
      modelId: model.id,
      modelName: model.name,
      messageCount: messages.length,
      toolCount: options?.tools?.length ?? 0,
      toolMode: options?.toolMode,
      thinking: this.summarizeForwardedThinkingOptions(forwardedOptions.modelOptions),
    });
    logger.debug('Adapter request message details', {
      traceId,
      provider: vendor,
      modelId: model.id,
      messages: requestMessageSummaries,
      modelOptions: forwardedOptions.modelOptions,
      thinking: this.summarizeForwardedThinkingOptions(forwardedOptions.modelOptions),
    });

    let recoveryOf: string | undefined;
    try {
      for (let attempt = 0; ; attempt += 1) {
        if (token.isCancellationRequested) { return; }
        const response = await targetModel.sendRequest(
          messages.map((message) => this.toChatMessage(message)),
          forwardedOptions,
          token,
          recoveryOf,
        );
        const responseTraceId = (response as unknown as Record<string, unknown>)[RESPONSE_TRACE_ID_FIELD];
        if (typeof responseTraceId === 'string' && responseTraceId.trim().length > 0) {
          traceId = responseTraceId;
        }
        logger.info('Adapter received language model response object', {
          traceId,
          provider: vendor,
          modelId: model.id,
          hasStream: !!response.stream,
          hasText: !!response.text,
          attempt: attempt + 1,
        });
        let reportedPartCount = 0;
        let thinkingPartCount = 0;
        let onlyPlainThinking = true;
        try {
          for await (const part of response.stream as AsyncIterable<vscode.LanguageModelResponsePart>) {
            const summarizedPart = this.summarizeResponsePart(part);
            logger.debug('Adapter reporting response part to VS Code', {
              traceId,
              provider: vendor,
              modelId: model.id,
              index: reportedPartCount,
              part: summarizedPart,
            });
            if (summarizedPart.type === 'thinking') {
              thinkingPartCount += 1;
            }
            if (!this.isPlainThinking(part)) { onlyPlainThinking = false; }
            progress.report(part as vscode.LanguageModelResponsePart);
            this.captureTerminalIntent(part);
            reportedPartCount += 1;
          }
        } catch (error) {
          const retryWhitespace = error instanceof RepeatingToolArgumentsError && error.retryWhitespace &&
            attempt === 0 && onlyPlainThinking && !token.isCancellationRequested;
          const shouldRetry = retryWhitespace || (!recoveryOf &&
            reportedPartCount === 0 &&
            isEmptyModelResponseError(error) &&
            attempt < MAX_EMPTY_MODEL_RESPONSE_RETRIES &&
            !token.isCancellationRequested);
          logger.warn('Adapter response stream failed', {
            traceId,
            provider: vendor,
            modelId: model.id,
            attempt: attempt + 1,
            reportedPartCount,
            thinkingPartCount,
            retryWhitespace,
            shouldRetry,
            error: this.summarizeError(error),
          });
          if (shouldRetry) {
            if (retryWhitespace) { recoveryOf = traceId; }
            continue;
          }
          throw error;
        }

        logger.info('Adapter completed language model response stream', {
          traceId,
          provider: vendor,
          modelId: model.id,
          reportedPartCount,
          thinkingPartCount,
          attempt: attempt + 1,
        });
        if (!token.isCancellationRequested) {
          this.reportUsageToProgress(progress, response, traceId, vendor, model, budget, options);
        }
        return;
      }
    } catch (error) {
      logger.error('Adapter failed to provide language model chat response', {
        traceId,
        provider: vendor,
        modelId: model.id,
        error: this.summarizeError(error),
      });
      if (error instanceof RepeatingToolArgumentsError && !token.isCancellationRequested) {
        // Return text rather than a retryable host error. No partial tool calls are delivered.
        progress.report(new vscode.LanguageModelTextPart(error.message));
        return;
      }
      if (error instanceof IncompleteToolArgumentsError && !token.isCancellationRequested) {
        progress.report(new vscode.LanguageModelTextPart(error.message));
        return;
      }
      if (error instanceof StreamTimeoutError && !token.isCancellationRequested) {
        return this.stopTurnWithError(progress, error.message);
      }
      if (error instanceof RequestValidationError && !token.isCancellationRequested) {
        return this.stopTurnWithError(progress, getMessage(error.toolSchema ? 'toolSchemaRejected' : 'requestParametersRejected'));
      }
      throw this.toCompactLanguageModelError(error);
    }
  }

  private stopTurnWithError(progress: vscode.Progress<vscode.LanguageModelResponsePart>, message: string): void {
    void vscode.window.showErrorMessage(message, { modal: true });
    // Throwing here would allow the host to replay a timed-out or invalid request as a gateway error.
    progress.report(new vscode.LanguageModelTextPart(message));
  }

  provideTokenCount(
    model: vscode.LanguageModelChatInformation,
    text: string | vscode.LanguageModelChatRequestMessage,
    token: vscode.CancellationToken,
  ): Thenable<number> {
    const targetModel = this.provider.getModel(model.id);
    if (!targetModel) {
      return Promise.resolve(0);
    }
    return targetModel.countTokens(
      typeof text === 'string' ? text : this.toChatMessage(text),
      token,
    );
  }

  private toChatMessage(message: vscode.LanguageModelChatRequestMessage): vscode.LanguageModelChatMessage {
    return new vscode.LanguageModelChatMessage(
      message.role,
      [...message.content] as vscode.LanguageModelInputPart[],
      message.name,
    );
  }

  private normalizePickerConfiguration(
    configuration?: ProviderPickerConfiguration,
  ): NormalizedPickerConfiguration | undefined {
    if (!configuration || typeof configuration !== 'object') {
      return undefined;
    }

    const normalized: NormalizedPickerConfiguration = {};
    if (typeof configuration.vendorName === 'string' && configuration.vendorName.trim().length > 0) {
      normalized.vendorName = configuration.vendorName.trim();
    }
    if (typeof configuration.baseUrl === 'string' && configuration.baseUrl.trim().length > 0) {
      normalized.baseUrl = configuration.baseUrl.trim();
    }
    if (typeof configuration.apiKey === 'string' && configuration.apiKey.trim().length > 0) {
      normalized.apiKey = configuration.apiKey.trim();
    }

    return Object.keys(normalized).length > 0 ? normalized : undefined;
  }

  private async applyPickerConfiguration(configuration?: NormalizedPickerConfiguration): Promise<void> {
    if (!configuration?.vendorName || !this.configStore) {
      return;
    }

    if (configuration.baseUrl) {
      await this.configStore.savePickerVendor(configuration.vendorName, configuration.baseUrl);
    }
    if (!configuration.apiKey) {
      return;
    }
    const vendor = this.configStore.getVendor(configuration.vendorName);
    if (!vendor && !configuration.baseUrl) {
      return;
    }

    const vendorName = vendor?.name ?? configuration.vendorName;
    const currentApiKey = await this.configStore.getApiKey(vendorName);
    if (currentApiKey === configuration.apiKey) {
      return;
    }

    await this.configStore.setApiKey(vendorName, configuration.apiKey);
  }

  private toCompactLanguageModelError(error: unknown): vscode.LanguageModelError {
    const compactMessage = getCompactErrorMessage(error) || getMessage('unknownError');
    const code = error instanceof vscode.LanguageModelError ? error.code : undefined;
    const inferredBlocked = /(?:rate\s*limit|quota|429|速率限制|配额|当前订阅套餐暂未开放)/i.test(compactMessage);

    let wrapped: vscode.LanguageModelError;
    if (code === vscode.LanguageModelError.Blocked.name || inferredBlocked) {
      wrapped = vscode.LanguageModelError.Blocked(compactMessage);
    } else if (code === vscode.LanguageModelError.NoPermissions.name) {
      wrapped = vscode.LanguageModelError.NoPermissions(compactMessage);
    } else if (code === vscode.LanguageModelError.NotFound.name) {
      wrapped = vscode.LanguageModelError.NotFound(compactMessage);
    } else {
      wrapped = new vscode.LanguageModelError(compactMessage);
    }

    return this.compactLanguageModelError(wrapped, compactMessage);
  }

  private compactLanguageModelError(
    error: vscode.LanguageModelError,
    compactMessage: string,
  ): vscode.LanguageModelError {
    const sanitizedMessage = compactMessage || getMessage('unknownError');
    this.overwriteErrorMessage(error, sanitizedMessage);
    this.overwriteErrorStack(error, `${error.name}: ${sanitizedMessage}`);
    this.clearErrorCause(error);
    return error;
  }

  private overwriteErrorMessage(error: Error, message: string): void {
    try {
      Object.defineProperty(error, 'message', {
        value: message,
        configurable: true,
        writable: true,
      });
    } catch {
      // ignore: keep original message when runtime prevents overriding.
    }
  }

  private overwriteErrorStack(error: Error, stack: string): void {
    try {
      Object.defineProperty(error, 'stack', {
        value: stack,
        configurable: true,
        writable: true,
      });
    } catch {
      // ignore: keep original stack when runtime prevents overriding.
    }
  }

  private clearErrorCause(error: Error): void {
    try {
      Object.defineProperty(error, 'cause', {
        value: undefined,
        configurable: true,
        writable: true,
      });
    } catch {
      // ignore: some runtimes define cause as non-configurable.
    }
  }

  dispose(): void {
    this.disposables.forEach((disposable) => disposable.dispose());
    this.disposables.length = 0;
    this.onDidChangeLanguageModelChatInformationEmitter.dispose();
  }

  private generateTraceId(prefix: string): string {
    return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  }

  private summarizeRequestMessage(message: vscode.LanguageModelChatRequestMessage): Record<string, unknown> {
    return {
      role: message.role,
      name: message.name,
      partCount: message.content.length,
      parts: [...message.content].map((part) => this.summarizeInputPart(part as vscode.LanguageModelInputPart)),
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

    if (this.isThinkingResponsePart(part)) {
      const thinkingPart = part as { id?: unknown; value?: unknown; metadata?: { signature?: unknown; _completeThinking?: unknown } };
      return {
        type: 'thinking',
        id: typeof thinkingPart.id === 'string' ? thinkingPart.id : undefined,
        length: typeof thinkingPart.value === 'string' ? thinkingPart.value.length : 0,
        constructorName: (part as { constructor?: { name?: string } }).constructor?.name,
        hasSignature: typeof thinkingPart.metadata?.signature === 'string',
        hasCompleteThinking: typeof thinkingPart.metadata?._completeThinking === 'string',
      };
    }

    const unknownPart = part as unknown as { constructor?: { name?: string } };
    return {
      type: unknownPart.constructor?.name ?? typeof part,
    };
  }

  private isPlainThinking(part: unknown): boolean {
    if (part instanceof vscode.LanguageModelDataPart) {
      return part.mimeType === INTERNAL_REASONING_CONTENT_MIME_TYPE;
    }
    const ctor = (vscode as unknown as { LanguageModelThinkingPart?: new (...args: unknown[]) => { metadata?: unknown } })
      .LanguageModelThinkingPart;
    return !!ctor && part instanceof ctor && part.metadata === undefined;
  }

  private isThinkingResponsePart(part: unknown): boolean {
    if (!part || typeof part !== 'object') {
      return false;
    }
    const thinkingCtor = (vscode as unknown as { LanguageModelThinkingPart?: new (...args: unknown[]) => unknown })
      .LanguageModelThinkingPart;
    if (thinkingCtor && part instanceof thinkingCtor) {
      return true;
    }
    const constructorName = (part as { constructor?: { name?: string } }).constructor?.name;
    if (typeof constructorName === 'string' && constructorName.includes('ThinkingPart')) {
      return true;
    }
    const value = (part as { value?: unknown }).value;
    const id = (part as { id?: unknown }).id;
    const metadata = (part as { metadata?: unknown }).metadata;
    const hasThinkingMetadata =
      !!metadata &&
      typeof metadata === 'object' &&
      ('signature' in metadata || '_completeThinking' in metadata);
    return typeof value === 'string' && (typeof id === 'string' || hasThinkingMetadata);
  }

  private summarizeError(error: unknown): Record<string, unknown> {
    if (error instanceof Error) {
      return {
        name: error.name,
        message: getCompactErrorMessage(error),
      };
    }

    return {
      type: typeof error,
      message: getCompactErrorMessage(error),
    };
  }

  private reportUsageToProgress(
    _progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    response: vscode.LanguageModelChatResponse,
    traceId: string,
    vendor: string,
    model: vscode.LanguageModelChatInformation,
    budget: ResolvedModelBudget,
    options?: vscode.ProvideLanguageModelChatResponseOptions,
  ): void {
    if (!this.shouldTrackContextUsage(options)) {
      logger.debug('Adapter skipped CodingPlans Context usage update for excluded request', {
        traceId,
        provider: vendor,
        modelId: model.id,
      });
      return;
    }

    const usage = readAttachedTokenUsage(response);
    this.updateContextUsageState(traceId, vendor, model, usage, budget);
  }

  private updateContextUsageState(
    traceId: string,
    vendor: string,
    model: vscode.LanguageModelChatInformation,
    usage: NormalizedTokenUsage | undefined,
    budget: ResolvedModelBudget,
  ): void {
    if (!this.contextUsageState) {
      return;
    }

    const snapshot: LastContextUsageSnapshot = {
      provider: vendor,
      modelId: model.id,
      modelName: model.name,
      totalContextWindow: budget.effectiveContextWindow,
      inputBudget: budget.inputTokens,
      outputBudget: budget.outputTokens,
      modelContextWindow: budget.modelContextWindow,
      traceId,
      recordedAt: Date.now(),
      usageAvailable: usage !== undefined,
      promptTokens: usage?.promptTokens ?? 0,
      completionTokens: usage?.completionTokens ?? 0,
      totalTokens: usage?.totalTokens ?? 0,
      outputBuffer: budget.outputTokens,
    };
    this.contextUsageState.update(snapshot);
    logger.info('Adapter cached last completed request usage for CodingPlans Context status bar', {
      traceId,
      provider: vendor,
      modelId: model.id,
      snapshot: this.summarizeSnapshot(snapshot),
    });
  }

  private captureTerminalIntent(part: vscode.LanguageModelResponsePart | unknown): void {
    if (!this.terminalIntentStore || !(part instanceof vscode.LanguageModelToolCallPart)) {
      return;
    }

    const captured = this.terminalIntentStore.captureFromToolCall(part);
    if (!captured) {
      return;
    }

    logger.debug('Adapter captured terminal intent for panel', {
      callId: captured.callId,
      toolName: captured.toolName,
      hasGoal: captured.goal.length > 0,
      hasExplanation: captured.explanation.length > 0,
      hasCommand: !!captured.command,
    });
  }

  private summarizeSnapshot(snapshot: LastContextUsageSnapshot): Record<string, unknown> {
    return {
      provider: snapshot.provider,
      modelId: snapshot.modelId,
      modelName: snapshot.modelName,
      totalContextWindow: snapshot.totalContextWindow,
      promptTokens: snapshot.promptTokens,
      completionTokens: snapshot.completionTokens,
      totalTokens: snapshot.totalTokens,
      outputBuffer: snapshot.outputBuffer,
      recordedAt: new Date(snapshot.recordedAt).toISOString(),
      traceId: snapshot.traceId,
    };
  }

  private shouldTrackContextUsage(options?: vscode.ProvideLanguageModelChatResponseOptions): boolean {
    return this.readRequestSource(options) !== REQUEST_SOURCE_COMMIT_MESSAGE;
  }

  private readRequestSource(options?: vscode.ProvideLanguageModelChatResponseOptions): string | undefined {
    const modelOptions = this.readObjectRecord(options?.modelOptions) as CodingPlansRequestModelOptions | undefined;
    const source = modelOptions?.[REQUEST_SOURCE_MODEL_OPTION_KEY];
    return typeof source === 'string' && source.trim().length > 0 ? source.trim() : undefined;
  }

  private toForwardedRequestOptions(
    options: vscode.ProvideLanguageModelChatResponseOptions,
  ): vscode.LanguageModelChatRequestOptions {
    const responseOptions = options as ProvideLanguageModelChatResponseOptionsWithModelConfiguration;
    const modelConfiguration = this.readObjectRecord(responseOptions.modelConfiguration);
    const modelOptions = this.readObjectRecord(responseOptions.modelOptions);
    if (!modelConfiguration && !modelOptions) {
      return options as unknown as vscode.LanguageModelChatRequestOptions;
    }

    const forwardedModelOptions = this.normalizeForwardedModelOptions({
      ...(modelConfiguration ?? {}),
      ...(modelOptions ?? {}),
    });
    if (modelConfiguration?.contextSize !== undefined) {
      if (modelOptions?.contextSize !== undefined && modelOptions.contextSize !== modelConfiguration.contextSize) {
        logger.warn('使用宿主已选择的输入预算，调用参数中的上下文值保留为诊断信息。');
      }
      forwardedModelOptions.contextSize = modelConfiguration.contextSize;
    }

    return {
      ...options,
      modelOptions: Object.keys(forwardedModelOptions).length > 0 ? forwardedModelOptions : undefined,
    } as unknown as vscode.LanguageModelChatRequestOptions;
  }

  private normalizeForwardedModelOptions(modelOptions: Record<string, unknown>): Record<string, unknown> {
    const forwardedModelOptions = { ...modelOptions };
    delete forwardedModelOptions[REQUEST_SOURCE_MODEL_OPTION_KEY];

    // 原生菜单与 harness 使用同一字段；协议别名在入口归一，当前选择优先于别名默认值。
    const reasoningEffort = this.readNormalizedOptionString(forwardedModelOptions, REASONING_EFFORT_MODEL_OPTION_KEY)
      ?? this.readNormalizedOptionString(forwardedModelOptions, THINKING_EFFORT_MODEL_OPTION_KEY)
      ?? this.readNormalizedOptionString(forwardedModelOptions, EFFORT_MODEL_OPTION_KEY);
    if (reasoningEffort) {
      forwardedModelOptions[REASONING_EFFORT_MODEL_OPTION_KEY] = reasoningEffort;
    }
    delete forwardedModelOptions[THINKING_EFFORT_MODEL_OPTION_KEY];
    delete forwardedModelOptions[EFFORT_MODEL_OPTION_KEY];

    const thinkingType = this.readNormalizedOptionString(forwardedModelOptions, THINKING_TYPE_MODEL_OPTION_KEY);
    const enableThinking = this.readBooleanOption(forwardedModelOptions, ENABLE_THINKING_MODEL_OPTION_KEY);
    if (enableThinking === false && !this.isExplicitThinkingType(thinkingType)) {
      forwardedModelOptions[THINKING_TYPE_MODEL_OPTION_KEY] = 'disabled';
    }

    return forwardedModelOptions;
  }

  private summarizeForwardedThinkingOptions(modelOptions: unknown): Record<string, unknown> {
    const record = this.readObjectRecord(modelOptions);
    if (!record) {
      return {};
    }

    return {
      thinkingEffort: record[THINKING_EFFORT_MODEL_OPTION_KEY],
      reasoningEffort: record[REASONING_EFFORT_MODEL_OPTION_KEY],
      reasoningSummary: record[REASONING_SUMMARY_MODEL_OPTION_KEY],
      effort: record[EFFORT_MODEL_OPTION_KEY],
      thinkingType: record[THINKING_TYPE_MODEL_OPTION_KEY],
      enableThinking: record[ENABLE_THINKING_MODEL_OPTION_KEY],
    };
  }

  private isExplicitThinkingType(thinkingType: string | undefined): boolean {
    if (!thinkingType) {
      return false;
    }
    const normalized = thinkingType.trim().toLowerCase();
    return (
      normalized === 'enabled' ||
      normalized === 'disabled' ||
      normalized === 'non-think' ||
      normalized === 'true' ||
      normalized === 'false'
    );
  }

  private readNormalizedOptionString(modelOptions: Record<string, unknown>, key: string): string | undefined {
    const raw = modelOptions[key];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
  }

  private readBooleanOption(modelOptions: Record<string, unknown>, key: string): boolean | undefined {
    const raw = modelOptions[key];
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

  private readObjectRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  }

  private logLanguageModelInformationRequest(
    stage: string,
    options: vscode.PrepareLanguageModelChatModelOptions,
    result: vscode.LanguageModelChatInformation[] | undefined,
    extra: Record<string, unknown> = {},
  ): void {
    this.logLanguageModelInformationDiagnostic(stage, {
      providerVendor: this.provider.getVendor(),
      options: this.summarizePickerOptions(options),
      result: this.summarizeLanguageModelInfos(result ?? []),
      ...extra,
    });
  }

  private logLanguageModelInformationDiagnostic(stage: string, payload: Record<string, unknown>): void {
    const entry = {
      at: new Date().toISOString(),
      stage,
      ...payload,
    };
    logger.debug(`${LANGUAGE_MODELS_PICKER_LOG_PREFIX} ${stage}`, entry);
  }

  private summarizePickerOptions(options: vscode.PrepareLanguageModelChatModelOptions): Record<string, unknown> {
    const pickerOptions = options as PrepareLanguageModelChatModelOptionsWithConfiguration;
    return {
      silent: options.silent,
      group: this.normalizePickerGroup(pickerOptions.group),
      configuration: this.summarizePickerConfiguration(this.normalizePickerConfiguration(pickerOptions.configuration)),
    };
  }

  private normalizePickerGroup(group: unknown): string | undefined {
    if (typeof group !== 'string') {
      return undefined;
    }

    const normalized = group.trim();
    return normalized.length > 0 ? normalized : undefined;
  }

  private summarizePickerConfiguration(configuration?: {
    vendorName?: string;
    apiKey?: string;
  }): Record<string, unknown> | undefined {
    if (!configuration) {
      return undefined;
    }

    return {
      vendorName: configuration.vendorName,
      hasApiKey: typeof configuration.apiKey === 'string' && configuration.apiKey.length > 0,
    };
  }

  private summarizeConfiguredVendors(): Array<Record<string, unknown>> {
    if (!this.configStore) {
      return [];
    }
    return this.configStore.getVendors().map((vendor) => ({
      name: vendor.name,
      baseUrl: vendor.baseUrl,
      defaultApiStyle: vendor.defaultApiStyle,
      useModelsEndpoint: vendor.useModelsEndpoint,
      defaultVision: vendor.defaultVision,
      modelCount: vendor.models.length,
      modelNamesPreview: vendor.models.slice(0, 20).map((model) => model.name),
    }));
  }

  private summarizeBaseLanguageModels(models: readonly BaseLanguageModel[]): Array<Record<string, unknown>> {
    return models.slice(0, 20).map((model) => ({
      id: model.id,
      vendor: model.vendor,
      family: model.family,
      name: model.name,
      apiStyle: model.apiStyle,
      version: model.version,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      capabilities: model.capabilities,
      inputCost: model.inputCost,
      cacheCost: model.cacheCost,
      outputCost: model.outputCost,
    }));
  }

  private summarizeLanguageModelInfos(
    models: readonly vscode.LanguageModelChatInformation[],
  ): Array<Record<string, unknown>> {
    return models.slice(0, 20).map((model) => ({
      id: model.id,
      name: model.name,
      family: model.family,
      detail: model.detail,
      version: model.version,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      capabilities: model.capabilities,
      inputCost: (model as LanguageModelChatInformationWithHiddenFields).inputCost,
      cacheCost: (model as LanguageModelChatInformationWithHiddenFields).cacheCost,
      outputCost: (model as LanguageModelChatInformationWithHiddenFields).outputCost,
    }));
  }
}
