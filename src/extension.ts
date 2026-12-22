import * as vscode from 'vscode';
import { ContextUsageState } from './contextUsageState';
import { GenericAIProvider } from './providers/genericProvider';
import { LMChatProviderAdapter } from './providers/lmChatProviderAdapter';
import { ConfigStore, VendorValidationError } from './config/configStore';
import {
  isSafeEndpointUrl,
  serializeChatLanguageModelsModelConfig,
  toChatLanguageModelsModelConfig,
} from './config/chatLanguageModelsConfig';
import { CodingPlanStatusBarController, PlanUsagePollingController, PlanUsageState } from './planUsageStatus';
import { initI18n, getMessage } from './i18n/i18n';
import { getCompactErrorMessage } from './providers/baseProvider';
import {
  generateCommitMessage,
  invalidateCommitMessageModelSelectionCache,
  registerCommitMessageModelSource,
  registerRecentCommitMessagesProvider,
  type RecentCommitMessagesProvider,
  selectCommitMessageModel,
} from './commitMessageGenerator';
import { NativeCustomEndpoint } from './nativeCustomEndpoint';
import {
  CODING_PLANS_VENDOR,
  COPY_MODEL_AS_CHAT_LANGUAGE_MODELS_COMMAND,
  LANGUAGE_MODELS_REFRESH_LOG_PREFIX,
  NATIVE_ENDPOINT_SETTING_KEY,
  PREFERRED_LANGUAGE_MODELS_REFRESH_COMMANDS,
  REFRESH_MODELS_COMMAND,
  TERMINAL_INTENT_MAX_ENTRIES_SETTING_KEY,
  UPDATE_MODELS_COMMAND,
} from './constants';
import { logger } from './logging/outputChannelLogger';
import { readTerminalIntentMaxEntries } from './terminalIntent/settings';
import { TerminalIntentStore } from './terminalIntent/store';
import { registerTerminalIntentView } from './terminalIntent/viewProvider';

const providers = new Map<string, GenericAIProvider>();
let refreshModelsCommandInProgress = false;
let activeAdapter: LMChatProviderAdapter | undefined;
let languageModelProviderRegistration: vscode.Disposable | undefined;
let reRegisterLanguageModelProviderInProgress = false;
let languageModelsUiSyncInFlight: Promise<void> | undefined;
let languageModelsUiSyncPending = false;
const pendingLanguageModelsUiSyncReasons = new Set<string>();
let suppressProviderModelChangeUiSyncDepth = 0;

type RefreshVendorModels = (vendorName?: string, afterKeyChange?: boolean) => Promise<void>;
type ManageVendorAction = 'apiKey' | 'refreshModels' | 'openSettings' | 'setup' | 'usage' | 'stopUsage';

function isLikelyLanguageModelsRefreshCommand(command: string): boolean {
  const lower = command.toLowerCase();
  return (
    lower.includes('refresh') &&
    (lower.includes('languagemodel') || lower.includes('language-model') || lower.includes('languagemodels'))
  );
}

function isPotentialLanguageModelsRefreshCommand(command: string): boolean {
  const lower = command.toLowerCase();
  return (
    lower.includes('refresh') &&
    (lower.includes('language') || lower.includes('model') || lower.includes('chat') || lower.includes('lm'))
  );
}

function isSafeWorkbenchRefreshCommand(command: string): boolean {
  if (command === REFRESH_MODELS_COMMAND) {
    return false;
  }

  // Avoid invoking other extension commands to prevent re-entrancy loops.
  return command.startsWith('workbench.action.');
}

function uniqueCommands(commands: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const command of commands) {
    if (seen.has(command)) {
      continue;
    }
    seen.add(command);
    deduped.push(command);
  }
  return deduped;
}

function summarizeConfiguredVendorsForLog(configStore: ConfigStore): Array<Record<string, unknown>> {
  return configStore.getVendors().map((vendor) => ({
    name: vendor.name,
    baseUrl: vendor.baseUrl,
    defaultApiStyle: vendor.defaultApiStyle,
    useModelsEndpoint: vendor.useModelsEndpoint,
    defaultVision: vendor.defaultVision,
    modelCount: vendor.models.length,
    modelNamesPreview: vendor.models.slice(0, 20).map((model) => model.name),
  }));
}

function summarizeInternalLanguageModelsForLog(
  models: ReturnType<GenericAIProvider['getAvailableModels']>,
): Array<Record<string, unknown>> {
  return models.slice(0, 20).map((model) => ({
    id: model.id,
    vendor: model.vendor,
    family: model.family,
    name: model.name,
    version: model.version,
    apiStyle: model.apiStyle,
    maxInputTokens: model.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens,
    capabilities: model.capabilities,
  }));
}

function summarizeVSCodeLanguageModelsForLog(
  models: readonly vscode.LanguageModelChat[],
): Array<Record<string, unknown>> {
  return models.slice(0, 20).map((model) => {
    const modelWithOutputLimit = model as vscode.LanguageModelChat & { maxOutputTokens?: number };
    return {
      id: model.id,
      vendor: model.vendor,
      family: model.family,
      name: model.name,
      version: model.version,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: modelWithOutputLimit.maxOutputTokens,
    };
  });
}

async function logLanguageModelInventorySnapshot(
  reason: string,
  genericProvider: GenericAIProvider,
  configStore: ConfigStore,
): Promise<void> {
  const internalModels = genericProvider.getAvailableModels();
  const configuredVendors = summarizeConfiguredVendorsForLog(configStore);
  logger.debug(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} inventory snapshot start`, {
    reason,
    configuredVendors,
    internalModelCount: internalModels.length,
    internalModels: summarizeInternalLanguageModelsForLog(internalModels),
  });

  if (!vscode.lm || typeof vscode.lm.selectChatModels !== 'function') {
    logger.warn(
      `${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} inventory snapshot skipped because selectChatModels API is unavailable`,
      {
        reason,
      },
    );
    return;
  }

  try {
    const models = await vscode.lm.selectChatModels({ vendor: CODING_PLANS_VENDOR });
    logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} inventory snapshot resolved`, {
      reason,
      configuredVendorCount: configuredVendors.length,
      internalModelCount: internalModels.length,
      internalModelIds: internalModels.map((model) => model.id),
      selectChatModelsCount: models.length,
      selectChatModelsModels: summarizeVSCodeLanguageModelsForLog(models),
    });
  } catch (error) {
    logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} inventory snapshot failed`, {
      reason,
      configuredVendors,
      internalModelCount: internalModels.length,
      internalModelIds: internalModels.map((model) => model.id),
      error: getCompactErrorMessage(error),
    });
  }
}

async function refreshLanguageModelsWorkbenchView(): Promise<string | undefined> {
  try {
    const allCommands = await vscode.commands.getCommands(true);
    const commandSet = new Set(allCommands);
    const preferredAvailable = PREFERRED_LANGUAGE_MODELS_REFRESH_COMMANDS.filter((command) =>
      commandSet.has(command),
    ).filter((command) => isSafeWorkbenchRefreshCommand(command));
    const discoveredStrict = allCommands
      .filter((command) => isLikelyLanguageModelsRefreshCommand(command))
      .filter((command) => isSafeWorkbenchRefreshCommand(command))
      .filter((command) => !PREFERRED_LANGUAGE_MODELS_REFRESH_COMMANDS.includes(command))
      .sort();
    const discoveredLoose = allCommands
      .filter((command) => isPotentialLanguageModelsRefreshCommand(command))
      .filter((command) => isSafeWorkbenchRefreshCommand(command))
      .filter((command) => !PREFERRED_LANGUAGE_MODELS_REFRESH_COMMANDS.includes(command))
      .sort();

    const refreshCommands = uniqueCommands([
      ...PREFERRED_LANGUAGE_MODELS_REFRESH_COMMANDS,
      ...discoveredStrict,
      ...discoveredLoose,
    ]);

    logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} candidates`, {
      preferredAvailable,
      discoveredStrictCount: discoveredStrict.length,
      discoveredStrictPreview: discoveredStrict.slice(0, 20),
      discoveredLooseCount: discoveredLoose.length,
      discoveredLoosePreview: discoveredLoose.slice(0, 20),
    });

    const attempted: string[] = [];
    for (const command of refreshCommands) {
      if (!commandSet.has(command)) {
        continue;
      }
      attempted.push(command);
      try {
        await vscode.commands.executeCommand(command);
        logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} executed refresh command`, { command, attempted });
        return command;
      } catch (error) {
        logger.debug(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} failed refresh command`, { command, error });
      }
    }
    logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} no refresh command executed`, { attempted });
  } catch (error) {
    logger.debug(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} failed to resolve refresh commands`, { error });
  }

  return undefined;
}

function registerLanguageModelProvider(adapter: LMChatProviderAdapter): boolean {
  if (activeAdapter !== adapter) { return false; }
  if (typeof vscode.lm.registerLanguageModelChatProvider !== 'function') {
    logger.warn('LanguageModelChatProvider API is unavailable; chat provider registration is skipped.');
    return false;
  }

  try {
    languageModelProviderRegistration?.dispose();
    languageModelProviderRegistration = vscode.lm.registerLanguageModelChatProvider('coding-plans', adapter);
    logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} language model provider registered`);
    return true;
  } catch (error) {
    logger.error('Failed to register language model chat provider.', error);
    return false;
  }
}

async function reRegisterLanguageModelProvider(adapter: LMChatProviderAdapter): Promise<boolean> {
  if (reRegisterLanguageModelProviderInProgress) {
    logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} skipped re-register while previous re-register is in progress`);
    return false;
  }

  reRegisterLanguageModelProviderInProgress = true;
  try {
    logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} re-registering language model provider`);
    return registerLanguageModelProvider(adapter);
  } finally {
    reRegisterLanguageModelProviderInProgress = false;
  }
}

async function synchronizeLanguageModelsUiOnce(
  reason: string,
  configStore: ConfigStore,
  genericProvider: GenericAIProvider,
  adapter: LMChatProviderAdapter,
): Promise<void> {
  adapter.notifyLanguageModelInformationChanged();
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} provider change event emitted`, { reason });

  const executedCommand = await refreshLanguageModelsWorkbenchView();
  const reRegistered = executedCommand ? false : await reRegisterLanguageModelProvider(adapter);
  const snapshotReason = executedCommand
    ? `after-workbench-refresh:${reason}:${executedCommand}`
    : reRegistered
      ? `after-provider-reregister:${reason}`
      : `after-provider-notified:${reason}`;

  await logLanguageModelInventorySnapshot(snapshotReason, genericProvider, configStore);
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} UI synchronization completed`, {
    reason,
    executedCommand,
    reRegistered,
  });
}

async function synchronizeLanguageModelsUi(
  reason: string,
  configStore: ConfigStore,
  genericProvider: GenericAIProvider,
  adapter: LMChatProviderAdapter,
): Promise<void> {
  pendingLanguageModelsUiSyncReasons.add(reason);

  if (languageModelsUiSyncInFlight) {
    languageModelsUiSyncPending = true;
    logger.debug(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} queued UI synchronization`, {
      reason,
      pendingReasons: Array.from(pendingLanguageModelsUiSyncReasons),
    });
    return languageModelsUiSyncInFlight;
  }

  const running = (async () => {
    do {
      languageModelsUiSyncPending = false;
      const reasons = Array.from(pendingLanguageModelsUiSyncReasons);
      pendingLanguageModelsUiSyncReasons.clear();
      const mergedReason = reasons.join(',');
      logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} UI synchronization start`, {
        reason: mergedReason,
        internalModelCount: genericProvider.getAvailableModels().length,
        internalModelIds: genericProvider.getAvailableModels().map((model) => model.id),
      });
      await synchronizeLanguageModelsUiOnce(mergedReason, configStore, genericProvider, adapter);
    } while (languageModelsUiSyncPending || pendingLanguageModelsUiSyncReasons.size > 0);
  })();

  languageModelsUiSyncInFlight = running;
  try {
    await running;
  } finally {
    if (languageModelsUiSyncInFlight === running) {
      languageModelsUiSyncInFlight = undefined;
    }
  }
}

async function withSuppressedProviderModelChangeUiSync<T>(callback: () => Promise<T>): Promise<T> {
  suppressProviderModelChangeUiSyncDepth += 1;
  try {
    return await callback();
  } finally {
    suppressProviderModelChangeUiSyncDepth = Math.max(0, suppressProviderModelChangeUiSyncDepth - 1);
  }
}

async function refreshCodingPlansModels(
  configStore: ConfigStore,
  genericProvider: GenericAIProvider,
  adapter: LMChatProviderAdapter,
): Promise<void> {
  const vendorSummary = configStore.getVendors().map((vendor) => ({
    name: vendor.name,
    useModelsEndpoint: vendor.useModelsEndpoint,
    modelCount: vendor.models.length,
  }));
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} effective vendors`, vendorSummary);

  const beforeModels = genericProvider.getAvailableModels().map((model) => model.id);
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} command start`, {
    beforeCount: beforeModels.length,
    beforePreview: beforeModels.slice(0, 20),
  });

  await withSuppressedProviderModelChangeUiSync(() =>
    genericProvider.refreshModels({ forceDiscoveryRetry: true, discoverFromEndpoint: true }),
  );
  const afterModels = genericProvider.getAvailableModels().map((model) => model.id);
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} provider refreshed`, {
    afterCount: afterModels.length,
    afterPreview: afterModels.slice(0, 20),
  });
  await logLanguageModelInventorySnapshot('after-provider-refresh', genericProvider, configStore);
  await synchronizeLanguageModelsUi('refresh-command', configStore, genericProvider, adapter);
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} command completed`);
}

async function runModelsUpdateCommand(
  configStore: ConfigStore,
  genericProvider: GenericAIProvider,
  adapter: LMChatProviderAdapter,
): Promise<void> {
  if (refreshModelsCommandInProgress) {
    logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} skipped re-entrant refresh command`);
    return;
  }

  refreshModelsCommandInProgress = true;
  try {
    await refreshCodingPlansModels(configStore, genericProvider, adapter);
    vscode.window.showInformationMessage(getMessage('modelsRefreshed', 'Coding Plan'));
  } catch (error) {
    vscode.window.showErrorMessage(getMessage('refreshModelsFailed', getCompactErrorMessage(error)));
  } finally {
    refreshModelsCommandInProgress = false;
  }
}

export async function manageVendorConfiguration(
  configStore: ConfigStore,
  refresh: RefreshVendorModels,
  native?: NativeCustomEndpoint,
): Promise<void> {
  const vendors = configStore.getVendors();
  if (vendors.length === 0) {
    if (native) { return native.setup(); }
    const action = getMessage('manageActionOpenSettings');
    const picked = await vscode.window.showWarningMessage(getMessage('vendorNotConfigured'), action);
    if (picked === action) {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'coding-plans.vendors');
    }
    return;
  }

  const items: (vscode.QuickPickItem & { vendor?: (typeof vendors)[number] })[] = vendors.map((vendor) => ({
    label: vendor.name,
    description: vendor.defaultApiStyle,
    detail: isSafeEndpointUrl(vendor.baseUrl) ? vendor.baseUrl : getMessage('nativeUnsafeEndpoint'),
    vendor,
  }));
  if (native) {
    items.unshift({ label: getMessage('nativeSetup'), detail: getMessage('nativeReuse') });
  }
  const pickedVendor = await vscode.window.showQuickPick(items, {
    placeHolder: getMessage('manageActionSelectVendor'),
    ignoreFocusOut: true,
  });
  if (!pickedVendor) { return; }
  if (!pickedVendor.vendor) { return native?.setup(); }

  const vendor = pickedVendor.vendor;
  const actions: { label: string; action: ManageVendorAction }[] = [
    { label: getMessage(native ? 'nativeSetKey' : 'manageActionApiKey'), action: 'apiKey' },
    { label: getMessage('manageActionRefreshModels'), action: 'refreshModels' },
  ];
  if (native) {
    actions.push({ label: getMessage('nativeSetup'), action: 'setup' });
    if (vendor.usageUrl && native.usage.vendorName !== vendor.name) {
      actions.push({ label: getMessage('nativeStartUsage'), action: 'usage' });
    }
    if (native.usage.vendorName) {
      actions.push({ label: getMessage('nativeStopUsage', native.usage.vendorName), action: 'stopUsage' });
    }
  }
  actions.push({ label: getMessage('manageActionOpenSettings'), action: 'openSettings' });
  const pickedAction = await vscode.window.showQuickPick(actions, {
    placeHolder: getMessage('manageActionPlaceholder', vendor.name),
    ignoreFocusOut: true,
  });
  if (!pickedAction) {
    return;
  }

  if (pickedAction.action === 'openSettings') {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'coding-plans.vendors');
    return;
  }

  if (pickedAction.action === 'refreshModels') { return refresh(vendor.name); }
  if (pickedAction.action === 'setup') { return native?.setup(vendor); }
  if (pickedAction.action === 'usage') { return native?.selectUsage(vendor); }
  if (pickedAction.action === 'stopUsage') { return native?.usage.select(); }

  const apiKey = await vscode.window.showInputBox({
    prompt: getMessage(native ? 'nativeKeyPrompt' : 'inputApiKey', vendor.name),
    placeHolder: getMessage('inputPlaceholder'),
    password: true,
    ignoreFocusOut: true,
  });
  if (apiKey === undefined) {
    return;
  }

  await configStore.setApiKey(vendor.name, apiKey);
  void vscode.window.showInformationMessage(getMessage('apiKeySaved', vendor.name));
  if (!native) { await refresh(vendor.name, true); }
}

/**
 * 将指定供应商下的一个模型序列化为 chatLanguageModels.json 模型对象并拷贝到剪贴板。
 * 生成的 JSON 可直接粘贴到 VS Code 的 chatLanguageModels.json（Custom Endpoint 模型配置）。
 */
export async function copyModelAsChatLanguageModel(configStore: ConfigStore): Promise<void> {
  const vendors = configStore.getVendors().filter((vendor) => vendor.models.length > 0);
  if (vendors.length === 0) {
    vscode.window.showInformationMessage(getMessage('copyModelAsChatLanguageModelNoVendor'));
    return;
  }

  const pickedVendor = await vscode.window.showQuickPick(
    vendors.map((vendor) => ({
      label: vendor.name,
      description: vendor.defaultApiStyle,
      detail: `${vendor.models.length} model${vendor.models.length > 1 ? 's' : ''}`,
      vendor,
    })),
    {
      placeHolder: getMessage('copyModelAsChatLanguageModelSelectVendor'),
      ignoreFocusOut: true,
    },
  );
  if (!pickedVendor) {
    return;
  }

  const pickedModel = await vscode.window.showQuickPick(
    pickedVendor.vendor.models.map((model) => ({
      label: model.name,
      description: model.apiStyle ?? pickedVendor.vendor.defaultApiStyle,
      detail: model.contextWindow ? `${model.contextWindow} tokens` : undefined,
      model,
    })),
    {
      placeHolder: getMessage('copyModelAsChatLanguageModelSelectModel'),
      ignoreFocusOut: true,
    },
  );
  if (!pickedModel) {
    return;
  }

  try {
    const modelConfig = toChatLanguageModelsModelConfig(
      pickedVendor.vendor,
      pickedModel.model,
    );
    const serialized = serializeChatLanguageModelsModelConfig(modelConfig);
    await vscode.env.clipboard.writeText(serialized);
    vscode.window.showInformationMessage(getMessage('copyModelAsChatLanguageModelCopied'));
  } catch (error) {
    vscode.window.showErrorMessage(getMessage('copyModelAsChatLanguageModelFailed', getCompactErrorMessage(error)));
  }
}

function watchModeChanges(context: vscode.ExtensionContext, store: ConfigStore, native: boolean): void {
  let pending = false;
  let revision = 0;
  context.subscriptions.push(new vscode.Disposable(() => { revision++; }),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (!event.affectsConfiguration(`coding-plans.${NATIVE_ENDPOINT_SETTING_KEY}`)) { return; }
      if (store.useNativeCustomEndpoint() === native) {
        pending = false;
        revision++;
        return;
      }
      if (pending) { return; }
      pending = true;
      const current = ++revision;
      const reload = getMessage('modeReloadNow');
      const choice = await vscode.window.showInformationMessage(
        getMessage('modeReloadPrompt', native ? 'Coding Plans' : 'Custom Endpoint'), reload, getMessage('modeReloadLater'),
      );
      if (current === revision && choice === reload && store.useNativeCustomEndpoint() !== native) {
        await vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    }),
  );
}

export async function activate(context: vscode.ExtensionContext, recentCommits?: RecentCommitMessagesProvider): Promise<void> {
  await initI18n();
  context.subscriptions.push(logger);
  await logger.configureNativeLogLevel(context.extension.id);
  logger.info(getMessage('extensionActivated'));
  logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} activation environment`, {
    vscodeVersion: vscode.version,
    hasLanguageModelsNamespace: !!vscode.lm,
    hasRegisterLanguageModelChatProvider: typeof vscode.lm?.registerLanguageModelChatProvider === 'function',
    hasSelectChatModels: typeof vscode.lm?.selectChatModels === 'function',
    hasOnDidChangeChatModels: typeof vscode.lm?.onDidChangeChatModels === 'function',
  });

  const configStore = new ConfigStore(context);
  context.subscriptions.push(configStore);
  await configStore.ready();
  const native = configStore.useNativeCustomEndpoint();
  watchModeChanges(context, configStore, native);
  await vscode.commands.executeCommand('setContext', 'coding-plans.activeMode', native ? 'native' : 'extension');
  context.subscriptions.push(vscode.commands.registerCommand(COPY_MODEL_AS_CHAT_LANGUAGE_MODELS_COMMAND,
    () => copyModelAsChatLanguageModel(configStore)));
  if (native) {
    const endpoint = new NativeCustomEndpoint(context, configStore);
    registerVendorCommands(context, configStore, (name) => endpoint.refresh(name), endpoint);
    return;
  }
  activateChatProvider(context, configStore, recentCommits);
}

function activateChatProvider(
  context: vscode.ExtensionContext, configStore: ConfigStore, recentCommits?: RecentCommitMessagesProvider,
): void {
  registerRecentCommitMessagesProvider(recentCommits);
  context.subscriptions.push(
    vscode.commands.registerCommand('coding-plans.generateCommitMessage', generateCommitMessage),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('coding-plans.selectCommitMessageModel', selectCommitMessageModel),
  );
  if (typeof vscode.lm?.onDidChangeChatModels === 'function') {
    context.subscriptions.push(
      vscode.lm.onDidChangeChatModels(() => {
        invalidateCommitMessageModelSelectionCache('vscode.lm.onDidChangeChatModels');
        logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} vscode.lm.onDidChangeChatModels fired`);
        void logLanguageModelInventorySnapshot('vscode.lm.onDidChangeChatModels', genericProvider, configStore).catch(
          (error) => {
            logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} failed to log inventory after onDidChangeChatModels`, {
              error: getCompactErrorMessage(error),
            });
          },
        );
      }),
    );
  }

  const contextUsageState = new ContextUsageState();
  context.subscriptions.push(contextUsageState);
  const terminalIntentStore = new TerminalIntentStore(readTerminalIntentMaxEntries());
  context.subscriptions.push(terminalIntentStore);
  registerTerminalIntentView(context, terminalIntentStore);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`coding-plans.${TERMINAL_INTENT_MAX_ENTRIES_SETTING_KEY}`)) {
        terminalIntentStore.setMaxEntries(readTerminalIntentMaxEntries());
      }
    }),
  );
  const planUsageState = new PlanUsageState();
  context.subscriptions.push(planUsageState);
  const codingPlanStatusBarController = new CodingPlanStatusBarController(contextUsageState, planUsageState);
  context.subscriptions.push(codingPlanStatusBarController);
  const planUsagePollingController = new PlanUsagePollingController(configStore, planUsageState, contextUsageState);
  context.subscriptions.push(planUsagePollingController);

  const genericProvider = new GenericAIProvider(context, configStore);
  providers.set('coding-plans', genericProvider);
  registerCommitMessageModelSource({
    getAvailableModels: () => genericProvider.getAvailableModels(),
  });

  const adapter = new LMChatProviderAdapter(genericProvider, configStore, contextUsageState, terminalIntentStore);
  context.subscriptions.push(adapter);
  activeAdapter = adapter;
  registerLanguageModelProvider(adapter);
  context.subscriptions.push(
    genericProvider.onDidChangeModels(() => {
      if (suppressProviderModelChangeUiSyncDepth > 0) {
        logger.debug(
          `${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} skipped automatic UI synchronization for managed provider refresh`,
          {
            suppressionDepth: suppressProviderModelChangeUiSyncDepth,
          },
        );
        return;
      }
      if (!configStore.isAutoRefreshModelsEnabled()) {
        logger.debug(
          `${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} skipped automatic UI synchronization because coding-plans.autoRefreshModels is disabled`,
        );
        return;
      }
      void synchronizeLanguageModelsUi('provider-models-changed', configStore, genericProvider, adapter).catch(
        (error) => {
          logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} failed to synchronize UI after provider model change`, {
            error: getCompactErrorMessage(error),
          });
        },
      );
    }),
  );
  context.subscriptions.push(
    new vscode.Disposable(() => {
      if (activeAdapter !== adapter) { return; }
      activeAdapter = undefined;
      languageModelProviderRegistration?.dispose();
      languageModelProviderRegistration = undefined;
    }),
  );
  void withSuppressedProviderModelChangeUiSync(() => genericProvider.initialize())
    .then(async () => {
      if (activeAdapter !== adapter) { return; }
      logger.info(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} generic provider initialization completed`, {
        internalModelCount: genericProvider.getAvailableModels().length,
        internalModelIds: genericProvider.getAvailableModels().map((model) => model.id),
      });
      if (!languageModelProviderRegistration) {
        registerLanguageModelProvider(adapter);
      }
      void logLanguageModelInventorySnapshot(
        'after-register-language-model-provider',
        genericProvider,
        configStore,
      ).catch((error) => {
        logger.warn(`${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} failed to log inventory after provider registration`, {
          error: getCompactErrorMessage(error),
        });
      });
      if (genericProvider.getAvailableModels().length > 0) {
        if (configStore.isAutoRefreshModelsEnabled()) {
          await synchronizeLanguageModelsUi('after-generic-provider-initialize', configStore, genericProvider, adapter);
        } else {
          logger.debug(
            `${LANGUAGE_MODELS_REFRESH_LOG_PREFIX} skipped initialization UI synchronization because coding-plans.autoRefreshModels is disabled`,
          );
          await logLanguageModelInventorySnapshot('after-generic-provider-initialize', genericProvider, configStore);
        }
      } else {
        await logLanguageModelInventorySnapshot('after-generic-provider-initialize', genericProvider, configStore);
      }
    })
    .catch((error) => {
      logger.error('Failed to initialize generic provider models.', error);
      if (!languageModelProviderRegistration) {
        registerLanguageModelProvider(adapter);
      }
    });

  registerVendorCommands(context, configStore, (_name, afterKeyChange) => afterKeyChange
    ? refreshCodingPlansModels(configStore, genericProvider, adapter)
    : runModelsUpdateCommand(configStore, genericProvider, adapter));
}

function registerVendorCommands(
  context: vscode.ExtensionContext, store: ConfigStore, refresh: RefreshVendorModels, native?: NativeCustomEndpoint,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('coding-plans.manage', () => manageVendorConfiguration(store, refresh, native)),
    vscode.commands.registerCommand(REFRESH_MODELS_COMMAND, () => refresh()),
    vscode.commands.registerCommand(UPDATE_MODELS_COMMAND, () => refresh()),
  );
}

export function deactivate(): void {
  logger.info(getMessage('extensionDeactivated'));
  activeAdapter = undefined;
  languageModelProviderRegistration?.dispose();
  languageModelProviderRegistration = undefined;
  registerRecentCommitMessagesProvider(undefined);
  registerCommitMessageModelSource(undefined);
  providers.forEach((provider) => provider.dispose());
  providers.clear();
}
