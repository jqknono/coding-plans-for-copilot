import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { resolveAnthropicThinkingBudgetTokens } from '../constants';
import { resolveModelBudget, resolveRequestBudget } from '../providers/contextBudget';

const ENABLE_THINKING_OPTION_KEY = '_enableThinking';

type ConfigChangeListener = (event: { affectsConfiguration: (section: string) => boolean }) => void;

type UpdateCall = {
  key: string;
  value: unknown;
  target: unknown;
};

type VendorModelRecord = import('../config/configStore').VendorModelConfig;

type VendorRecord = import('../config/configValidation').ValidatedVendor;

type MockState = {
  vendors: unknown[];
  settings: Record<string, unknown>;
  updates: UpdateCall[];
  listeners: Set<ConfigChangeListener>;
};

type ConfigStoreModule = typeof import('../config/configStore');
type ConfigStoreCtor = ConfigStoreModule['ConfigStore'];
type BaseProviderModule = typeof import('../providers/baseProvider');
type GenericProviderModule = typeof import('../providers/genericProvider');
type ModelsDevCatalogModule = typeof import('../providers/modelsDevCatalog');
type TokenUsageModule = typeof import('../providers/tokenUsage');
type ProtocolsModule = typeof import('../providers/genericProviderProtocols');
type ContextUsageStateModule = typeof import('../contextUsageState');
type LMChatProviderAdapterModule = typeof import('../providers/lmChatProviderAdapter');
type PlanUsageStatusModule = typeof import('../planUsageStatus');
type CommitMessageGeneratorModule = typeof import('../commitMessageGenerator');
type ExtensionModule = typeof import('../extension');
type I18nModule = typeof import('../i18n/i18n');
type TerminalIntentExtractModule = typeof import('../terminalIntent/extract');
type TerminalIntentStoreModule = typeof import('../terminalIntent/store');
type TerminalIntentViewProviderModule = typeof import('../terminalIntent/viewProvider');

type TestContext = {
  state: MockState;
  changeCount: () => number;
};

type TestCase = {
  name: string;
  initialVendors: VendorRecord[];
  discoveredModels?: VendorModelRecord[];
  run?: (configStore: InstanceType<ConfigStoreCtor>) => Promise<void>;
  verify: (context: TestContext) => void;
};

class FakeDisposable {
  constructor(private readonly callback: () => void = () => {}) {}

  dispose(): void {
    this.callback();
  }
}

class FakeEventEmitter<T> {
  private listeners = new Set<(event: T) => void>();

  public readonly event = (listener: (event: T) => void): FakeDisposable => {
    this.listeners.add(listener);
    return new FakeDisposable(() => {
      this.listeners.delete(listener);
    });
  };

  fire(event: T): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

function createState(vendors: unknown[], settings: Record<string, unknown> = {}): MockState {
  return {
    vendors,
    settings,
    updates: [],
    listeners: new Set<ConfigChangeListener>(),
  };
}

function createStaticVendorState(vendors: VendorRecord[]): MockState {
  return createState(vendors.map((vendor) => ({ ...vendor, useModelsEndpoint: vendor.useModelsEndpoint ?? false })));
}

let activeState = createState([]);
export type VscodeTestHost = ReturnType<typeof createVscodeMock>;

function createVscodeMock() {
  const configurationTarget = {
    WorkspaceFolder: 1,
    Workspace: 2,
    Global: 3,
  };
  const statusBarAlignment = {
    Left: 1,
    Right: 2,
  };
  const createdStatusBarItems: Array<Record<string, unknown>> = [];
  const shownWarningMessages: Array<{ message: string; items: unknown[] }> = [];
  const shownInformationMessages: Array<{ message: string; items: unknown[] }> = [];
  const shownErrorMessages: Array<{ message: string; items: unknown[] }> = [];
  const shownQuickPicks: Array<{ items: unknown[]; options: unknown }> = [];
  const shownInputBoxes: unknown[] = [];
  const executedCommands: Array<{ command: string; args: unknown[] }> = [];
  const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
  const registrations: { vendor: string; disposed: boolean }[] = [];
  const clipboardWrites: string[] = [];
  const modelChanges = new FakeEventEmitter<void>();
  const modelQueries: unknown[] = [];
  const informationSelections: unknown[] = [];
  const outputTraceMessages: string[] = [];
  const nextQuickPickSelections: unknown[] = [];
  const nextInputBoxValues: Array<string | undefined> = [];
  let nextWarningMessageSelection: unknown;
  let outputChannelLogLevel = 3;

  class FakeLanguageModelTextPart {
    constructor(public readonly value: string) {}
  }

  class FakeLanguageModelToolCallPart {
    constructor(
      public readonly callId: string,
      public readonly name: string,
      public readonly input: unknown,
    ) {}
  }

  class FakeLanguageModelToolResultPart {
    constructor(
      public readonly callId: string,
      public readonly content: unknown[],
    ) {}
  }

  class FakeLanguageModelDataPart {
    constructor(
      public readonly data: Uint8Array,
      public readonly mimeType: string,
    ) {}
  }

  class FakeLanguageModelThinkingPart {
    constructor(
      public readonly value: string,
      public readonly id?: string,
      public readonly metadata?: { readonly [key: string]: unknown },
    ) {}
  }

  class FakeLanguageModelChatMessage {
    public readonly content: unknown[];

    constructor(
      public readonly role: number,
      content: string | unknown[],
      public readonly name?: string,
    ) {
      this.content = typeof content === 'string' ? [new FakeLanguageModelTextPart(content)] : content;
    }
  }

  const fakeLanguageModelChatMessageCtor = FakeLanguageModelChatMessage as unknown as Record<string, unknown>;
  fakeLanguageModelChatMessageCtor['User'] = (content: string | unknown[], name?: string) =>
    new FakeLanguageModelChatMessage(1, content, name);
  fakeLanguageModelChatMessageCtor['Assistant'] = (content: string | unknown[], name?: string) =>
    new FakeLanguageModelChatMessage(2, content, name);

  class FakeChatRequestTurn {
    constructor(public readonly prompt: string) {}
  }

  class FakeMarkdownString {
    constructor(public readonly value: string) {}
  }

  class FakeChatResponseMarkdownPart {
    constructor(value: string) {
      this.value = new FakeMarkdownString(value);
    }

    public readonly value: FakeMarkdownString;
  }

  class FakeChatResponseTurn {
    constructor(public readonly response: unknown[]) {}
  }

  class FakeLanguageModelError extends Error {
    constructor(message?: string, public readonly code?: string) {
      super(message);
    }

    /* eslint-disable @typescript-eslint/naming-convention -- Match VS Code's LanguageModelError factory names. */
    static Blocked(message?: string) { return new FakeLanguageModelError(message, 'Blocked'); }
    static NoPermissions(message?: string) { return new FakeLanguageModelError(message, 'NoPermissions'); }
    static NotFound(message?: string) { return new FakeLanguageModelError(message, 'NotFound'); }
    /* eslint-enable @typescript-eslint/naming-convention */
  }

  return {
    EventEmitter: FakeEventEmitter,
    Disposable: FakeDisposable,
    ConfigurationTarget: configurationTarget,
    StatusBarAlignment: statusBarAlignment,
    MarkdownString: FakeMarkdownString,
    LanguageModelTextPart: FakeLanguageModelTextPart,
    LanguageModelToolCallPart: FakeLanguageModelToolCallPart,
    LanguageModelToolResultPart: FakeLanguageModelToolResultPart,
    LanguageModelDataPart: FakeLanguageModelDataPart,
    LanguageModelThinkingPart: FakeLanguageModelThinkingPart,
    LanguageModelChatMessage: FakeLanguageModelChatMessage,
    LanguageModelChatToolMode: {
      Auto: 1,
      Required: 2,
    },
    LanguageModelChatMessageRole: {
      User: 1,
      Assistant: 2,
    },
    LogLevel: {
      Off: 0,
      Trace: 1,
      Debug: 2,
      Info: 3,
      Warning: 4,
      Error: 5,
    },
    ChatRequestTurn: FakeChatRequestTurn,
    ChatResponseTurn: FakeChatResponseTurn,
    ChatResponseMarkdownPart: FakeChatResponseMarkdownPart,
    LanguageModelError: FakeLanguageModelError,
    Uri: {
      joinPath(...parts: unknown[]): string {
        return parts.map(String).join('/');
      },
    },
    window: {
      createOutputChannel(_name: string, options?: { log?: boolean }) {
        assert.equal(options?.log, true);
        return {
          get logLevel(): number {
            return outputChannelLogLevel;
          },
          trace(message: string): void {
            outputTraceMessages.push(message);
          },
          debug(): void {
            return undefined;
          },
          info(): void {
            return undefined;
          },
          warn(): void {
            return undefined;
          },
          error(): void {
            return undefined;
          },
          dispose(): void {
            return undefined;
          },
        };
      },
      registerWebviewViewProvider(): FakeDisposable {
        return new FakeDisposable();
      },
      createStatusBarItem() {
        const item = {
          text: '',
          tooltip: '',
          name: '',
          command: undefined,
          show(): void {
            return undefined;
          },
          hide(): void {
            return undefined;
          },
          dispose(): void {
            return undefined;
          },
        };
        createdStatusBarItems.push(item);
        return item;
      },
      async showWarningMessage(message: string, ...items: unknown[]): Promise<unknown> {
        shownWarningMessages.push({ message, items });
        const selection = nextWarningMessageSelection;
        nextWarningMessageSelection = undefined;
        return selection;
      },
      async showInformationMessage(message: string, ...items: unknown[]): Promise<unknown> {
        shownInformationMessages.push({ message, items });
        return informationSelections.shift();
      },
      async showErrorMessage(message: string, ...items: unknown[]): Promise<unknown> {
        shownErrorMessages.push({ message, items });
        return undefined;
      },
      async showQuickPick(items: unknown[] | Promise<unknown[]>, options?: unknown): Promise<unknown> {
        const resolvedItems = await Promise.resolve(items);
        shownQuickPicks.push({ items: resolvedItems, options });
        const selection = nextQuickPickSelections.shift();
        if (typeof selection === 'string') {
          return resolvedItems.find(
            (item) =>
              item && typeof item === 'object' && 'label' in item && (item as { label?: unknown }).label === selection,
          );
        }
        return selection;
      },
      async showInputBox(options?: unknown): Promise<string | undefined> {
        shownInputBoxes.push(options);
        return nextInputBoxValues.shift();
      },
    },
    testState: {
      createdStatusBarItems,
      shownWarningMessages,
      shownInformationMessages,
      shownErrorMessages,
      shownQuickPicks,
      shownInputBoxes,
      executedCommands,
      registeredCommands,
      registrations,
      clipboardWrites,
      informationSelections,
      modelChanges,
      modelQueries,
      outputTraceMessages,
      setOutputChannelLogLevel(logLevel: number): void {
        outputChannelLogLevel = logLevel;
      },
      setNextWarningMessageSelection(selection: unknown): void {
        nextWarningMessageSelection = selection;
      },
      enqueueQuickPickSelection(selection: unknown): void {
        nextQuickPickSelections.push(selection);
      },
      enqueueInputBoxValue(value: string | undefined): void {
        nextInputBoxValues.push(value);
      },
      clearQueuedInputs(): void {
        nextQuickPickSelections.length = 0;
        nextInputBoxValues.length = 0;
        informationSelections.length = 0;
        nextWarningMessageSelection = undefined;
      },
    },
    commands: {
      registerCommand(command: string, callback: (...args: unknown[]) => unknown): FakeDisposable {
        registeredCommands.set(command, callback);
        return new FakeDisposable(() => {
          registeredCommands.delete(command);
        });
      },
      async executeCommand(command: string, ...args: unknown[]): Promise<unknown> {
        executedCommands.push({ command, args });
        const registered = registeredCommands.get(command);
        return registered ? registered(...args) : undefined;
      },
      async getCommands(): Promise<string[]> {
        return Array.from(registeredCommands.keys());
      },
    },
    lm: {
      registerLanguageModelChatProvider(vendor: string): FakeDisposable {
        const item = { vendor, disposed: false };
        registrations.push(item);
        return new FakeDisposable(() => { item.disposed = true; });
      },
      onDidChangeChatModels: modelChanges.event,
      async selectChatModels(selector: unknown) { modelQueries.push(selector); return []; },
      async invokeTool(_name: string, _options: unknown): Promise<{ content: unknown[] }> {
        return { content: [new FakeLanguageModelTextPart('tool-result')] };
      },
    },
    env: {
      language: 'zh-cn',
      clipboard: { async writeText(text: string) { clipboardWrites.push(text); } },
    },
    workspace: {
      onDidChangeConfiguration(listener: ConfigChangeListener): FakeDisposable {
        activeState.listeners.add(listener);
        return new FakeDisposable(() => {
          activeState.listeners.delete(listener);
        });
      },
      getConfiguration(section: string) {
        assert.equal(section, 'coding-plans');
        return {
          get<T>(key: string, defaultValue: T): T {
            if (key === '') {
              return { ...activeState.settings, vendors: activeState.vendors } as T;
            }
            if (key === 'vendors') {
              return activeState.vendors as T;
            }
            return Object.prototype.hasOwnProperty.call(activeState.settings, key)
              ? (activeState.settings[key] as T)
              : defaultValue;
          },
          inspect<T>(key: string): { globalValue: T } {
            if (key === '') {
              return { globalValue: { ...activeState.settings, vendors: activeState.vendors } as T };
            }
            if (key === 'vendors') {
              return { globalValue: activeState.vendors as T };
            }
            return { globalValue: activeState.settings[key] as T };
          },
          async update(key: string, value: unknown, target: unknown): Promise<void> {
            activeState.updates.push({ key, value, target });
            if (key === 'vendors') {
              activeState.vendors = value as unknown[];
            } else {
              activeState.settings[key] = value;
            }
            for (const listener of [...activeState.listeners]) {
              listener({
                affectsConfiguration(changedSection: string): boolean {
                  return changedSection === `coding-plans.${key}`;
                },
              });
            }
          },
        };
      },
    },
  };
}

function readMarkdownStringValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    value &&
    typeof value === 'object' &&
    'value' in value &&
    typeof (value as { value?: unknown }).value === 'string'
  ) {
    return (value as { value: string }).value;
  }
  return String(value ?? '');
}

function installVscodeMock(): () => void {
  const moduleLoader = require('node:module') as Record<string, unknown>;
  const originalLoad = moduleLoader['_load'] as (request: string, parent: unknown, isMain: boolean) => unknown;
  const vscodeMock = createVscodeMock();

  moduleLoader['_load'] = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
    if (request === 'vscode') {
      return vscodeMock;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  return () => {
    moduleLoader['_load'] = originalLoad;
  };
}

function createExtensionContext(): ReturnType<typeof createExtensionContextWithSecrets>['context'] {
  return createExtensionContextWithSecrets().context;
}

function createExtensionContextWithSecrets(): {
  context: {
    secrets: {
      get(key: string): Promise<string | undefined>;
      store(key: string, value: string): Promise<void>;
      delete(key: string): Promise<void>;
    };
  };
  secrets: Map<string, string>;
} {
  const secrets = new Map<string, string>();
  return {
    context: {
      secrets: {
        async get(key: string): Promise<string | undefined> {
          return secrets.get(key);
        },
        async store(key: string, value: string): Promise<void> {
          secrets.set(key, value);
        },
        async delete(key: string): Promise<void> {
          secrets.delete(key);
        },
      },
    },
    secrets,
  };
}

function createVendorWithSpacedModelName(): VendorRecord {
  return {
    useModelsEndpoint: false,
    name: 'Vendor',
    baseUrl: 'https://example.test/v1',
    models: [
      {
        name: ' gpt-4o ',
        description: 'Keep me',

        capabilities: { tools: true, vision: false },
        contextWindow: 128000,
        maxInputTokens: 102400,
        maxOutputTokens: 25600,
        contextBudget: { inputTokens: 102400, outputTokens: 25600 },
      },
    ],
  };
}

function getUpdatedVendor(state: MockState): VendorRecord {
  return (state.vendors as VendorRecord[])[0];
}

async function waitForCondition(condition: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now();
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for test condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function refreshWithDiscovery(provider: {
  refreshModels(options?: { forceDiscoveryRetry?: boolean; discoverFromEndpoint?: boolean }): Promise<void>;
}): Promise<void> {
  await provider.refreshModels({ discoverFromEndpoint: true });
}

function verifyNoWriteback(context: TestContext, message: string): void {
  assert.equal(context.state.updates.length, 0, `${message}时不应写回 vendors 配置`);
  assert.equal(context.changeCount(), 0, `${message}时不应触发 ConfigStore 变更事件`);
}

const testCases: TestCase[] = [
  {
    name: '仅名称前后空格不同不写回',
    initialVendors: [createVendorWithSpacedModelName()],
    discoveredModels: [{ name: 'gpt-4o' }],
    verify(context) {
      verifyNoWriteback(context, '仅名称空格差异');
    },
  },
  {
    name: '仅大小写不同不写回',
    initialVendors: [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        models: [
          {
            name: 'GPT-4o',
            description: 'Case stable',
            capabilities: { tools: true, vision: false },
            contextWindow: 128000,
            maxInputTokens: 102400,
            maxOutputTokens: 25600,
            contextBudget: { inputTokens: 102400, outputTokens: 25600 },
          },
        ],
      },
    ],
    discoveredModels: [{ name: 'gpt-4o' }],
    verify(context) {
      verifyNoWriteback(context, '仅名称大小写差异');
    },
  },
  {
    name: '成员变化时规范化旧名称并保留字段',
    initialVendors: [createVendorWithSpacedModelName()],
    discoveredModels: [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }],
    verify(context) {
      assert.equal(context.state.updates.length, 1, '成员变化时应写回一次 vendors 配置');
      assert.equal(context.changeCount(), 1, '成员变化时应触发一次 ConfigStore 配置变更事件');

      const updatedVendor = getUpdatedVendor(context.state);
      const existingModel = updatedVendor.models.find((model) => model.name === 'gpt-4o');
      const newModel = updatedVendor.models.find((model) => model.name === 'gpt-4.1');

      assert.ok(existingModel, '已有模型应保留且名称被规范化');
      assert.equal(existingModel?.description, 'Keep me');
      assert.deepEqual(existingModel?.capabilities, { tools: true, vision: false });
      assert.equal(existingModel?.contextWindow, 128000);
      assert.deepEqual(existingModel?.contextBudget, { inputTokens: 102400, outputTokens: 25600 });
      assert.ok(newModel, '新模型应被追加到配置中');
      assert.equal(newModel?.description, undefined);
      assert.ok(!updatedVendor.models.some((model) => model.name === ' gpt-4o '), '写回配置时不应保留带空格名称');
    },
  },
  {
    name: '成员变化时保留模型 enabled 状态并为新增模型默认开启',
    initialVendors: [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        models: [
          {
            name: 'hidden-model',
            enabled: false,
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    discoveredModels: [{ name: 'hidden-model' }, { name: 'new-model' }],
    verify(context) {
      assert.equal(context.state.updates.length, 1, '成员变化时应写回一次 vendors 配置');

      const updatedVendor = getUpdatedVendor(context.state);
      const hiddenModel = updatedVendor.models.find((model) => model.name === 'hidden-model');
      const newModel = updatedVendor.models.find((model) => model.name === 'new-model');
      assert.equal(hiddenModel?.enabled, false);
      assert.equal(newModel?.enabled, true);
    },
  },
  {
    name: '新增模型写回保留显式能力与 token 上限',
    initialVendors: [createVendorWithSpacedModelName()],
    discoveredModels: [
      { name: 'gpt-4o' },
      {
        name: 'gpt-4.1',
        description: 'Fresh from /models',
        capabilities: { tools: true, vision: true },
        maxInputTokens: 128000,
        maxOutputTokens: 128000,
      },
    ],
    verify(context) {
      assert.equal(context.state.updates.length, 1, '新增模型时应写回一次 vendors 配置');

      const updatedVendor = getUpdatedVendor(context.state);
      const newModel = updatedVendor.models.find((model) => model.name === 'gpt-4.1');

      assert.ok(newModel, '新增模型应被写回到配置');
      assert.equal(newModel?.description, 'Fresh from /models');
      assert.deepEqual(newModel?.capabilities, { tools: true, vision: true });
      assert.equal(newModel?.maxInputTokens, 128000);
      assert.equal(newModel?.maxOutputTokens, 128000);
    },
  },
  {
    name: '重复刷新两次后不再写回',
    initialVendors: [createVendorWithSpacedModelName()],
    async run(configStore) {
      await configStore.updateVendorModels('Vendor', [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }]);
      await configStore.updateVendorModels('Vendor', [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }]);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 1, '同一发现结果连续刷新两次时只应写回一次');
      assert.equal(context.changeCount(), 1, '第二次刷新不应再触发新的 ConfigStore 变更事件');

      const updatedVendor = getUpdatedVendor(context.state);
      assert.ok(
        updatedVendor.models.some((model) => model.name === 'gpt-4o'),
        '第一次刷新后的规范化名称应被保留',
      );
      assert.ok(
        updatedVendor.models.some((model) => model.name === 'gpt-4.1'),
        '第一次刷新新增的模型应被保留',
      );
      assert.ok(!updatedVendor.models.some((model) => model.name === ' gpt-4o '), '第二次刷新后仍不应写回带空格名称');
    },
  },
  {
    name: '首次稳定顺序后相同集合换序不写回',
    initialVendors: [createVendorWithSpacedModelName()],
    async run(configStore) {
      await configStore.updateVendorModels('Vendor', [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }]);
      await configStore.updateVendorModels('Vendor', [{ name: 'gpt-4.1' }, { name: 'gpt-4o' }]);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 1, '相同集合仅顺序变化时第二次刷新不应再次写回');
      assert.equal(context.changeCount(), 1, '相同集合仅顺序变化时第二次刷新不应新增事件');

      const updatedVendor = getUpdatedVendor(context.state);
      assert.deepEqual(
        updatedVendor.models.map((model) => model.name),
        ['gpt-4.1', 'gpt-4o'],
        '第一次刷新后模型顺序应稳定，第二次换序不应改写顺序',
      );
    },
  },
  {
    name: '发现列表含重复模型名时只写回一次且结果去重',
    initialVendors: [createVendorWithSpacedModelName()],
    async run(configStore) {
      await configStore.updateVendorModels('Vendor', [
        { name: 'gpt-4o' },
        { name: 'gpt-4.1' },
        { name: 'gpt-4o' },
        { name: 'GPT-4.1' },
      ]);
      await configStore.updateVendorModels('Vendor', [
        { name: 'gpt-4o' },
        { name: 'gpt-4.1' },
        { name: 'gpt-4o' },
        { name: 'GPT-4.1' },
      ]);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 1, '发现列表有重复模型名时只应写回一次');
      assert.equal(context.changeCount(), 1, '第二次相同重复发现结果不应新增事件');

      const updatedVendor = getUpdatedVendor(context.state);
      assert.deepEqual(
        updatedVendor.models.map((model) => model.name),
        ['gpt-4.1', 'gpt-4o'],
        '写回配置时应按名称去重并保持稳定顺序',
      );
    },
  },
  {
    name: '未知 vendor 名称时不写回且不触发事件',
    initialVendors: [createVendorWithSpacedModelName()],
    async run(configStore) {
      await configStore.updateVendorModels('Unknown Vendor', [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }]);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 0, '未知 vendor 名称时不应写回 vendors 配置');
      assert.equal(context.changeCount(), 0, '未知 vendor 名称时不应触发 ConfigStore 变更事件');

      const updatedVendor = getUpdatedVendor(context.state);
      assert.deepEqual(
        updatedVendor.models.map((model) => model.name),
        [' gpt-4o '],
        '未知 vendor 名称时应保持原始配置不变',
      );
    },
  },
  {
    name: '空 vendorName 时直接 no-op',
    initialVendors: [createVendorWithSpacedModelName()],
    async run(configStore) {
      await configStore.updateVendorModels('', [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }]);
      await configStore.updateVendorModels('   ', [{ name: 'gpt-4o' }, { name: 'gpt-4.1' }]);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 0, '空 vendorName 或空白 vendorName 时不应写回 vendors 配置');
      assert.equal(context.changeCount(), 0, '空 vendorName 或空白 vendorName 时不应触发 ConfigStore 变更事件');

      const updatedVendor = getUpdatedVendor(context.state);
      assert.deepEqual(
        updatedVendor.models.map((model) => model.name),
        [' gpt-4o '],
        '空 vendorName 或空白 vendorName 时应保持原始配置不变',
      );
    },
  },
  {
    name: 'models 为空数组时清空已有模型且二次调用幂等',
    initialVendors: [createVendorWithSpacedModelName()],
    async run(configStore) {
      await configStore.updateVendorModels('Vendor', []);
      await configStore.updateVendorModels('Vendor', []);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 1, '首次传入空数组时应只写回一次以清空模型');
      assert.equal(context.changeCount(), 1, '二次传入空数组时不应新增事件');

      const updatedVendor = getUpdatedVendor(context.state);
      assert.deepEqual(updatedVendor.models, [], '传入空数组时应正确清空已有模型');
    },
  },
  {
    name: '可按模型写回 apiStyle 且保留已有模型配置',
    initialVendors: [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        models: [
          {
            name: 'gpt-5.5',
            description: 'Keep me',
            apiStyle: 'chat-completions',

            capabilities: { tools: true, vision: false },
          },
          {
            name: 'gpt-4o',
            apiStyle: 'chat-completions',
          },
        ],
      },
    ],
    async run(configStore) {
      const changed = await configStore.updateVendorModelApiStyle('Vendor', 'gpt-5.5', 'responses');
      assert.equal(changed, true);
    },
    verify(context) {
      assert.equal(context.state.updates.length, 1, '模型协议切换应写回一次 vendors 配置');
      assert.equal(context.changeCount(), 1, '模型协议切换应触发一次配置变更事件');

      const updatedVendor = getUpdatedVendor(context.state);
      const switchedModel = updatedVendor.models.find((model) => model.name === 'gpt-5.5');
      const untouchedModel = updatedVendor.models.find((model) => model.name === 'gpt-4o');
      assert.equal(switchedModel?.apiStyle, 'responses');
      assert.equal(switchedModel?.description, 'Keep me');
      assert.deepEqual(switchedModel?.capabilities, { tools: true, vision: false });
      assert.equal(untouchedModel?.apiStyle, 'chat-completions');
    },
  },
];

async function runTestCase(configStoreCtor: ConfigStoreCtor, testCase: TestCase): Promise<void> {
  activeState = createState(testCase.initialVendors);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  await configStore.ready();
  activeState.updates.length = 0;
  let changeCount = 0;
  const subscription = configStore.onDidChange(() => {
    changeCount += 1;
  });

  try {
    if (testCase.run) {
      await testCase.run(configStore as InstanceType<ConfigStoreCtor>);
    } else {
      await configStore.updateVendorModels('Vendor', testCase.discoveredModels ?? []);
    }

    testCase.verify({
      state: activeState,
      changeCount: () => changeCount,
    });
    console.log(`PASS ${testCase.name}`);
  } finally {
    subscription.dispose();
    configStore.dispose();
  }
}

async function runConfigStoreVendorApiKeySecretStorageTests(configStoreCtor: ConfigStoreCtor): Promise<void> {
  activeState = createState([
    {
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      useModelsEndpoint: false,
      models: [],
    },
  ]);

  let secretContext = createExtensionContextWithSecrets();
  secretContext.secrets.set('coding-plans.vendor.apiKey.Vendor', 'secret-key');
  let configStore = new configStoreCtor(secretContext.context as never);
  try {
    await configStore.ready();
    let vendorReads = 0;
    const getVendors = configStore.getVendors.bind(configStore);
    configStore.getVendors = () => {
      vendorReads += 1;
      return getVendors();
    };
    assert.equal(await configStore.getApiKey('Vendor'), 'secret-key');
    assert.equal(vendorReads, 0, '密钥直接读取 SecretStorage');
    console.log('PASS ConfigStore 从 Secret Storage 读取 API Key');
  } finally {
    configStore.dispose();
  }

  activeState = createState([
    {
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      useModelsEndpoint: false,
      models: [],
    },
  ]);

  secretContext = createExtensionContextWithSecrets();
  configStore = new configStoreCtor(secretContext.context as never);
  try {
    assert.equal(await configStore.getApiKey('Vendor'), '');
    console.log('PASS ConfigStore 无 Secret Storage 值时返回空 API Key');
  } finally {
    configStore.dispose();
  }

  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      models: [],
    },
  ]);

  secretContext = createExtensionContextWithSecrets();
  secretContext.secrets.set('coding-plans.vendor.apiKey.Vendor', 'secret-key');
  configStore = new configStoreCtor(secretContext.context as never);
  let changeCount = 0;
  const subscription = configStore.onDidChange(() => {
    changeCount += 1;
  });
  try {
    await configStore.setApiKey('Vendor', ' secret-key ');
    assert.equal(secretContext.secrets.get('coding-plans.vendor.apiKey.Vendor'), 'secret-key');
    assert.equal(changeCount, 0);
    console.log('PASS ConfigStore.setApiKey 对相同 Secret 值不重复触发变更事件');
  } finally {
    subscription.dispose();
    configStore.dispose();
  }
}

function runBaseProviderToolsAndMessagesTests(baseProviderModule: BaseProviderModule): void {
  const { BaseAIProvider } = baseProviderModule;
  const vscode = require('vscode') as typeof import('vscode');

  class TestProvider extends BaseAIProvider {
    getVendor(): string {
      return 'test';
    }

    getConfigSection(): string {
      return 'test';
    }

    getBaseUrl(): string {
      return 'https://example.test/v1';
    }

    getApiKey(): string {
      return 'configured';
    }

    getPredefinedModels(): any[] {
      return [];
    }

    convertMessages(_messages: any[]): any[] {
      return [];
    }

    async sendRequest(): Promise<never> {
      throw new Error('not implemented');
    }

    protected createModel(_modelInfo: any): any {
      throw new Error('not implemented');
    }
  }

  const provider = new TestProvider(createExtensionContext() as never) as unknown as {
    buildToolDefinitions(options?: {
      tools?: Array<{
        name?: string;
        description?: string;
        inputSchema?: object;
        function?: { name?: string; description?: string; parameters?: object };
      }>;
    }):
      | Array<{
          type: 'function';
          function: {
            name: string;
            description?: string;
            parameters?: object;
          };
        }>
      | undefined;
    toProviderMessages(messages: import('vscode').LanguageModelChatMessage[]): Array<{
      role: string;
      content: string;
      tool_calls?: unknown[];
      tool_call_id?: string;
    }>;
    dispose(): void;
  };

  try {
    const sanitizedTools = provider.buildToolDefinitions({
      tools: [
        {
          name: 'search_codebase',
          description: 'Searching codebase for "{1}"',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Use "{1}" as the semantic query.',
                enumDescriptions: ['Search "{1}"'],
              },
            },
            enumDescriptions: ['Root "{1}"'],
            markdownDescription: 'Pick "{1}"',
          },
        },
      ],
    });
    assert.deepEqual(sanitizedTools, [
      {
        type: 'function',
        function: {
          name: 'search_codebase',
          description: 'Searching codebase for "value"',
          parameters: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Use "value" as the semantic query.',
              },
            },
          },
        },
      },
    ]);
    const uuidPatternTools = provider.buildToolDefinitions({
      tools: [
        {
          name: 'kill_terminal',
          description: 'Kill a terminal by its ID.',
          inputSchema: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$',
              },
            },
          },
        },
      ],
    });
    assert.deepEqual(uuidPatternTools, [
      {
        type: 'function',
        function: {
          name: 'kill_terminal',
          description: 'Kill a terminal by its ID.',
          parameters: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$',
              },
            },
          },
        },
      },
    ]);
    console.log('PASS 工具定义转发前会清洗未替换占位符并移除 VS Code 扩展 schema 字段');
    console.log('PASS 工具 schema 清洗不会破坏 UUID pattern 中的正则量化符');

    const openAIShapeTools = provider.buildToolDefinitions({
      tools: [
        {
          function: {
            name: 'read_file',
            description: 'Read a file',
            parameters: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                },
              },
            },
          },
        },
      ],
    });
    assert.deepEqual(openAIShapeTools, [
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Read a file',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
              },
            },
          },
        },
      },
    ]);
    console.log('PASS 工具定义可接受运行时 OpenAI function 形态并保留 function.name');

    assert.throws(
      () =>
        provider.buildToolDefinitions({
          tools: [
            {
              description: 'Missing name',
            },
          ],
        }),
      /missing tool name/,
    );
    console.log('PASS 工具定义缺少 name 时会在扩展侧拒绝无效 payload');

    const providerMessages = provider.toProviderMessages([
      vscode.LanguageModelChatMessage.User([
        new vscode.LanguageModelTextPart('你好'),
        new vscode.LanguageModelDataPart(new TextEncoder().encode('{"ttl":300}'), 'cache_control'),
      ]),
    ] as unknown as import('vscode').LanguageModelChatMessage[]);
    assert.deepEqual(providerMessages, [
      {
        role: 'user',
        content: '你好',
      },
    ]);
    console.log('PASS 非文本 data part 不会被串成占位文本转发给上游模型');
  } finally {
    provider.dispose();
  }
}

function runDetectImageMimeTypeTests(baseProviderModule: BaseProviderModule): void {
  const { detectImageMimeType } = baseProviderModule;

  // PNG magic bytes: 89 50 4E 47
  assert.equal(detectImageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  console.log('PASS detectImageMimeType 识别 PNG');

  // JPEG magic bytes: FF D8 FF
  assert.equal(detectImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), 'image/jpeg');
  console.log('PASS detectImageMimeType 识别 JPEG');

  // GIF magic bytes: 47 49 46 38
  assert.equal(detectImageMimeType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'image/gif');
  console.log('PASS detectImageMimeType 识别 GIF');

  // WebP magic bytes: RIFF....WEBP
  const webpHeader = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  assert.equal(detectImageMimeType(webpHeader), 'image/webp');
  console.log('PASS detectImageMimeType 识别 WebP');

  // Unrecognized data returns undefined
  assert.equal(detectImageMimeType(new Uint8Array([0x00, 0x01, 0x02, 0x03])), undefined);
  console.log('PASS detectImageMimeType 未识别格式返回 undefined');

  // Data too short returns undefined
  assert.equal(detectImageMimeType(new Uint8Array([0x89, 0x50])), undefined);
  console.log('PASS detectImageMimeType 数据过短返回 undefined');
}

async function runGenericProviderContextWindowTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;

  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'context-budget',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    buildConfiguredModelsForVendor(vendor: VendorRecord): Array<{
      maxTokens: number;
      maxInputTokens: number;
      maxOutputTokens: number;
    }>;
    dispose(): void;
  };

  try {
    const vendor = configStore.getVendors()[0] as VendorRecord;
    const models = provider.buildConfiguredModelsForVendor(vendor);
    assert.equal(models[0]?.maxTokens, 64000);
    assert.equal(models[0]?.maxInputTokens, 51200);
    assert.equal(models[0]?.maxOutputTokens, 12800);
    console.log('PASS GenericAIProvider 使用显式 contextWindow 与输入输出预算');
  } finally {
    provider.dispose();
    configStore.dispose();
  }

  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'overridden-context',
          contextWindow: 1000000,
          maxInputTokens: 900000,
          maxOutputTokens: 100000,
          contextBudget: { inputTokens: 400000, outputTokens: 50000 },
        },
      ],
    },
  ], { maxContextWindowOverride: 256000 });

  const overrideConfigStore = new configStoreCtor(createExtensionContext() as never);
  const overrideProvider = new GenericAIProvider(createExtensionContext() as never, overrideConfigStore) as unknown as {
    buildConfiguredModelsForVendor(vendor: VendorRecord): Array<{
      contextWindow?: number;
      maxTokens: number;
      maxInputTokens: number;
      maxOutputTokens: number;
      tokenLimits: { contextWindow?: number };
    }>;
    refreshModels(): Promise<void>;
    getAvailableModels(): Array<{
      tokenLimits: { contextWindow?: number };
      maxInputTokens: number;
      maxOutputTokens: number;
    }>;
    dispose(): void;
  };
  try {
    const vendor = overrideConfigStore.getVendors()[0] as VendorRecord;
    const [model] = overrideProvider.buildConfiguredModelsForVendor(vendor);
    assert.equal(overrideConfigStore.getMaxContextWindowOverride(), 256000);
    assert.equal(model.contextWindow, 256000);
    assert.equal(model.maxTokens, 256000);
    assert.equal(model.maxInputTokens, 206000);
    assert.equal(model.maxOutputTokens, 50000);
    assert.equal(model.tokenLimits.contextWindow, 256000);
    assert.equal((activeState.vendors[0] as VendorRecord).models[0].contextWindow, 1000000);
    assert.equal(activeState.updates.length, 0);
    await overrideProvider.refreshModels();
    assert.equal(overrideProvider.getAvailableModels()[0]?.tokenLimits.contextWindow, 256000);
    const vscode = require('vscode') as typeof import('vscode');
    await vscode.workspace
      .getConfiguration('coding-plans')
      .update('maxContextWindowOverride', 128000, vscode.ConfigurationTarget.Global);
    await waitForCondition(() => overrideProvider.getAvailableModels()[0]?.tokenLimits.contextWindow === 128000);
    assert.equal(overrideProvider.getAvailableModels()[0]?.maxInputTokens, 78000);
    assert.equal(overrideProvider.getAvailableModels()[0]?.maxOutputTokens, 50000);
    await vscode.workspace
      .getConfiguration('coding-plans')
      .update('maxContextWindowOverride', 0, vscode.ConfigurationTarget.Global);
    await waitForCondition(() => overrideProvider.getAvailableModels()[0]?.tokenLimits.contextWindow === 1000000);
    assert.equal(overrideConfigStore.getMaxContextWindowOverride(), undefined);
    assert.equal(overrideProvider.getAvailableModels()[0]?.maxInputTokens, 900000);
    assert.deepEqual(
      activeState.updates.map((update) => update.key),
      ['maxContextWindowOverride', 'maxContextWindowOverride'],
    );
    assert.equal((activeState.vendors[0] as VendorRecord).models[0].contextWindow, 1000000);
    console.log('PASS 窗口级最大上下文覆盖约束运行时能力且不改写模型配置');
  } finally {
    overrideProvider.dispose();
    overrideConfigStore.dispose();
  }

  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'context-output-budget',
          contextWindow: 131072,
          maxInputTokens: 104858,
          maxOutputTokens: 26214,
          contextBudget: { inputTokens: 104858, outputTokens: 26214 },
        },
      ],
    },
  ]);

  const cappedConfigStore = new configStoreCtor(createExtensionContext() as never);
  const cappedProvider = new GenericAIProvider(createExtensionContext() as never, cappedConfigStore) as unknown as {
    buildConfiguredModelsForVendor(vendor: VendorRecord): Array<{
      id: string;
      maxTokens: number;
      maxInputTokens: number;
      maxOutputTokens: number;
    }>;
    models: Array<{
      id: string;
      maxTokens: number;
      maxOutputTokens: number;
    }>;
    resolveRequestedOutputLimit(request: { budget: ReturnType<typeof resolveModelBudget> }): number;
    dispose(): void;
  };

  try {
    const vendor = cappedConfigStore.getVendors()[0] as VendorRecord;
    const models = cappedProvider.buildConfiguredModelsForVendor(vendor);
    cappedProvider.models = models as Array<{ id: string; maxTokens: number; maxOutputTokens: number }>;
    assert.equal(models[0]?.maxTokens, 131072);
    assert.equal(models[0]?.maxInputTokens, 104858);
    assert.equal(models[0]?.maxOutputTokens, 26214);
    assert.equal(cappedProvider.resolveRequestedOutputLimit({
      budget: resolveModelBudget(vendor.models[0], vendor.models[0].contextBudget),
    }), 26214);
    assert.equal(cappedProvider.resolveRequestedOutputLimit({ budget: resolveModelBudget({}) }), 50000);
    console.log('PASS GenericAIProvider 请求上游时默认输出预算会按模型上限收敛');
  } finally {
    cappedProvider.dispose();
    cappedConfigStore.dispose();
  }

  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'default-edit-tool',
        },
      ],
    },
  ]);

  const defaultEditToolConfigStore = new configStoreCtor(createExtensionContext() as never);
  const defaultEditToolProvider = new GenericAIProvider(
    createExtensionContext() as never,
    defaultEditToolConfigStore,
  ) as unknown as {
    refreshModels(): Promise<void>;
    getAvailableModels(): Array<{
      editTools: readonly string[];
    }>;
    dispose(): void;
  };

  try {
    await defaultEditToolProvider.refreshModels();
    assert.deepEqual(defaultEditToolProvider.getAvailableModels()[0]?.editTools, [
      'apply-patch',
      'multi-find-replace',
      'find-replace',
      'code-rewrite',
    ]);
    console.log('PASS 运行时模型默认声明四种 editTools');
  } finally {
    defaultEditToolProvider.dispose();
    defaultEditToolConfigStore.dispose();
  }
}

function runGenericProviderRequestContentLoggingTests(genericProviderModule: GenericProviderModule): void {
  const vscodeMock = require('vscode') as {
    LogLevel: { Trace: number; Debug: number; Info: number };
    testState: {
      outputTraceMessages: string[];
      setOutputChannelLogLevel(logLevel: number): void;
    };
  };
  const { GenericAIProvider } = genericProviderModule;
  const provider = new GenericAIProvider(createExtensionContext() as never, {
    getVendors(): VendorRecord[] {
      return [];
    },
    onDidChange(): FakeDisposable {
      return new FakeDisposable();
    },
  } as never) as unknown as {
    logRequestMessageContentPreviews(
      trace: {
        traceId: string;
        vendorName: string;
        modelId: string;
        modelName: string;
        protocol: 'chat-completions';
      },
      messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>,
    ): void;
    dispose(): void;
  };
  const logPrefix = 'Language model request message content previews ';
  const longSystemContent = 's'.repeat(1200);
  const trace = {
    traceId: 'trace_content_preview',
    vendorName: 'Vendor',
    modelId: 'Vendor/coder',
    modelName: 'coder',
    protocol: 'chat-completions' as const,
  };
  const messages = [
    { role: 'system' as const, content: longSystemContent },
    { role: 'user' as const, content: 'user prompt' },
    { role: 'assistant' as const, content: 'assistant reply' },
    { role: 'tool' as const, content: 'tool output must not be logged' },
  ];

  try {
    vscodeMock.testState.outputTraceMessages.length = 0;
    vscodeMock.testState.setOutputChannelLogLevel(vscodeMock.LogLevel.Debug);
    provider.logRequestMessageContentPreviews(trace, messages);
    assert.equal(vscodeMock.testState.outputTraceMessages.length, 0);

    vscodeMock.testState.setOutputChannelLogLevel(vscodeMock.LogLevel.Trace);
    provider.logRequestMessageContentPreviews(trace, messages);
    assert.equal(vscodeMock.testState.outputTraceMessages.length, 1);
    const logMessage = vscodeMock.testState.outputTraceMessages[0] ?? '';
    assert.ok(logMessage.startsWith(logPrefix));
    const payload = JSON.parse(logMessage.slice(logPrefix.length)) as {
      contentLimit: number;
      messages: Array<{
        role: string;
        contentLength: number;
        contentPreview: string;
        truncated: boolean;
      }>;
    };
    assert.equal(payload.contentLimit, 1000);
    assert.deepEqual(
      payload.messages.map((message) => message.role),
      ['system', 'user', 'assistant'],
    );
    assert.equal(payload.messages[0]?.contentLength, 1200);
    assert.equal(payload.messages[0]?.contentPreview, 's'.repeat(1000));
    assert.equal(payload.messages[0]?.truncated, true);
    assert.equal(payload.messages[1]?.contentPreview, 'user prompt');
    assert.equal(payload.messages[1]?.truncated, false);
    assert.equal(payload.messages[2]?.contentPreview, 'assistant reply');
    assert.ok(!logMessage.includes('tool output must not be logged'));
    console.log('PASS 仅 Trace 日志记录 system/user/assistant content 前 1000 个字符并排除 tool content');
  } finally {
    vscodeMock.testState.setOutputChannelLogLevel(vscodeMock.LogLevel.Info);
    provider.dispose();
  }
}

async function runNativeLogLevelConfigurationTests(): Promise<void> {
  const vscodeMock = require('vscode') as {
    ConfigurationTarget: { Global: number };
    LogLevel: { Trace: number; Off: number };
    workspace: {
      getConfiguration(section: string): {
        update(key: string, value: unknown, target: unknown): Promise<void>;
      };
    };
    testState: {
      executedCommands: Array<{ command: string; args: unknown[] }>;
    };
  };
  const { logger: outputLogger } = require('../logging/outputChannelLogger') as typeof import('../logging/outputChannelLogger');
  const extensionId = 'techfetch-dev.coding-plans-for-copilot';
  activeState = createState([], { logLevel: 'trace' });
  vscodeMock.testState.executedCommands.length = 0;

  await outputLogger.configureNativeLogLevel(extensionId);
  assert.deepEqual(vscodeMock.testState.executedCommands.at(-1), {
    command: 'workbench.action.setDefaultLogLevel',
    args: [vscodeMock.LogLevel.Trace, extensionId],
  });

  await vscodeMock.workspace
    .getConfiguration('coding-plans')
    .update('logLevel', 'off', vscodeMock.ConfigurationTarget.Global);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(vscodeMock.testState.executedCommands.at(-1), {
    command: 'workbench.action.setDefaultLogLevel',
    args: [vscodeMock.LogLevel.Off, extensionId],
  });
  activeState = createState([]);
  console.log('PASS coding-plans.logLevel 会同步到 VS Code 原生扩展日志等级');
}

async function runModelsDevCatalogTests(modelsDevCatalogModule: ModelsDevCatalogModule): Promise<void> {
  const { normalizeModelsDevCatalog, resolveModelsDevModelConfig, inferDefaultApiStyleForModel } =
    modelsDevCatalogModule;
  const catalog = normalizeModelsDevCatalog({
    models: {
      'zhipuai/glm-5.2': {
        id: 'zhipuai/glm-5.2',
        name: 'GLM-5.2',
        family: 'glm',
        open_weights: true,
        release_date: '2026-06-13',
        reasoning: true,
        tool_call: true,
        modalities: {
          input: ['text'],
          output: ['text'],
        },
        limit: {
          context: 1000000,
          output: 131072,
        },
      },
    },
    google: {
      id: 'google',
      name: 'Google',
      models: {
        'gemini-3-flash-preview': {
          id: 'gemini-3-flash-preview',
          name: 'Gemini 3 Flash Preview',
          family: 'gemini-flash',
          open_weights: false,
          release_date: '2025-12-17',
          last_updated: '2025-12-18',
          knowledge: '2025-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image', 'video', 'audio', 'pdf'],
            output: ['text'],
          },
          limit: {
            context: 1048576,
            output: 65536,
          },
          cost: {
            input: 0.5,
            output: 3,
            cache_read: 0.05,
          },
        },
        'gemini-3.1-flash-lite-preview': {
          id: 'gemini-3.1-flash-lite-preview',
          name: 'Gemini 3.1 Flash Lite Preview',
          family: 'gemini-flash-lite',
          open_weights: false,
          release_date: '2026-03-03',
          last_updated: '2026-03-04',
          knowledge: '2025-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image', 'video', 'audio', 'pdf'],
            output: ['text'],
          },
          limit: {
            context: 1048576,
            output: 65536,
          },
          cost: {
            input: 0.25,
            output: 1.5,
            cache_read: 0.025,
          },
        },
      },
    },
    lab: {
      id: 'lab',
      name: 'Lab',
      models: {
        'gemini-3-flash-preview': {
          id: 'gemini-3-flash-preview',
          name: 'Gemini 3 Flash Preview',
          family: 'gemini-flash',
          open_weights: false,
          release_date: '2025-12-17',
          last_updated: '2025-12-18',
          knowledge: '2025-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 1048576,
            output: 65536,
          },
          cost: {
            input: 0.9,
            output: 4,
            cache_read: 0.09,
          },
        },
      },
    },
    budgetlab: {
      id: 'budgetlab',
      name: 'Budget Lab',
      models: {
        'gemini-3-flash-preview': {
          id: 'gemini-3-flash-preview',
          name: 'Gemini 3 Flash Preview',
          family: 'gemini-flash',
          open_weights: false,
          release_date: '2025-12-17',
          last_updated: '2025-12-18',
          knowledge: '2025-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 1048576,
            output: 65536,
          },
          cost: {
            input: 0.1,
            output: 1,
            cache_read: 0.01,
          },
        },
      },
    },
    midlab: {
      id: 'midlab',
      name: 'Mid Lab',
      models: {
        'gemini-3-flash-preview': {
          id: 'gemini-3-flash-preview',
          name: 'Gemini 3 Flash Preview',
          family: 'gemini-flash',
          open_weights: false,
          release_date: '2025-12-17',
          last_updated: '2025-12-18',
          knowledge: '2025-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 1048576,
            output: 65536,
          },
          cost: {
            input: 0.7,
            output: 3.4,
            cache_read: 0.07,
          },
        },
      },
    },
    'nano-gpt': {
      id: 'nano-gpt',
      name: 'NanoGPT',
      models: {
        'qwen3.7-max': {
          id: 'qwen3.7-max',
          name: 'Qwen3.7 Max',
          family: 'qwen',
          open_weights: false,
          release_date: '2026-05-21',
          last_updated: '2026-05-21',
          reasoning: false,
          tool_call: false,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 1000000,
            output: 65536,
          },
        },
        'tencent/hy3-preview': {
          id: 'tencent/hy3-preview',
          name: 'Tencent: Hy3 preview',
          family: 'hy3',
          open_weights: false,
          release_date: '2026-04-23',
          last_updated: '2026-04-23',
          reasoning: false,
          tool_call: false,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 262144,
            output: 262144,
          },
        },
      },
    },
    alibaba: {
      id: 'alibaba',
      name: 'Alibaba',
      models: {
        'qwen3.7-max': {
          id: 'qwen3.7-max',
          name: 'Qwen3.7 Max',
          family: 'qwen',
          open_weights: false,
          release_date: '2026-05-21',
          last_updated: '2026-05-21',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 1000000,
            output: 65536,
          },
        },
      },
    },
    'tencent-tokenhub': {
      id: 'tencent-tokenhub',
      name: 'Tencent TokenHub',
      models: {
        'hy3-preview': {
          id: 'hy3-preview',
          name: 'Hy3 preview',
          family: 'Hy',
          open_weights: true,
          release_date: '2026-04-20',
          last_updated: '2026-04-20',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 256000,
            output: 64000,
          },
        },
      },
    },
    openai: {
      id: 'openai',
      name: 'OpenAI',
      models: {
        'gpt-4.1': {
          id: 'openai/gpt-4.1',
          name: 'GPT 4.1',
          family: 'gpt-4.1',
          open_weights: false,
          release_date: '2025-04-14',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 1047576,
            output: 32768,
          },
        },
      },
    },
    anthropic: {
      id: 'anthropic',
      name: 'Anthropic',
      models: {
        'claude-sonnet-4.5': {
          id: 'anthropic/claude-sonnet-4.5',
          name: 'Claude Sonnet 4.5',
          family: 'claude-sonnet',
          open_weights: false,
          release_date: '2025-09-29',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 200000,
            output: 64000,
          },
        },
      },
    },
    openrouter: {
      id: 'openrouter',
      name: 'OpenRouter',
      api: 'https://openrouter.ai/api/v1',
      models: {
        'z-ai/glm-4.6': {
          id: 'z-ai/glm-4.6',
          name: 'GLM 4.6',
          family: 'glm',
          open_weights: false,
          release_date: '2026-01-02',
          last_updated: '2026-01-03',
          knowledge: '2025-12',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 202752,
            output: 131072,
          },
          cost: {
            input: 0.43,
            output: 1.74,
            cache_read: 0.08,
            context_over_200k: {
              input: 0.86,
              output: 2.2,
              cache_read: 0.16,
            },
          },
        },
        'z-ai/glm-4.5-air': {
          id: 'z-ai/glm-4.5-air',
          name: 'GLM 4.5 Air',
          family: 'glm',
          open_weights: false,
          release_date: '2025-08-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 128000,
            output: 32768,
          },
          cost: {
            input: 0.2,
            output: 0.8,
            cache_read: 0.04,
          },
        },
        'z-ai/glm-4.5-air-fast': {
          id: 'z-ai/glm-4.5-air-fast',
          name: 'GLM 4.5 Air Fast',
          family: 'glm',
          open_weights: false,
          release_date: '2025-08-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 64000,
            output: 16384,
          },
          cost: {
            input: 0.3,
            output: 1.1,
            cache_read: 0.05,
            context_over_200k: {
              input: 0.7,
              output: 2.1,
              cache_read: 0.1,
            },
          },
        },
      },
    },
    xai: {
      id: 'xai',
      name: 'xAI',
      models: {
        'grok-4.7': {
          id: 'xai/grok-4.7',
          name: 'Grok 4.7',
          family: 'grok',
          open_weights: false,
          release_date: '2026-09-01',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 500000,
            output: 64000,
          },
          cost: {
            input: 0.2,
            output: 0.6,
            cache_read: 0.05,
            context_over_200k: {
              input: 0.4,
              output: 1.2,
              cache_read: 0.1,
            },
          },
        },
      },
    },
    opencode: {
      id: 'opencode',
      name: 'OpenCode',
      models: {
        'glm-5.2': {
          id: 'glm-5.2',
          name: 'GLM-5.2',
          family: 'glm',
          open_weights: false,
          release_date: '2026-06-13',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          limit: {
            context: 1000000,
            output: 131072,
          },
          cost: {
            input: 1.4,
            output: 4.4,
            cache_read: 0.26,
          },
        },
      },
    },
    'umans-ai': {
      id: 'umans-ai',
      name: 'Umans AI',
      models: {
        'umans-glm-5.2': {
          id: 'umans-glm-5.2',
          name: 'GLM-5.2',
          family: 'glm',
          open_weights: false,
          release_date: '2026-06-13',
          reasoning: true,
          tool_call: true,
          modalities: {
            input: ['text', 'image'],
            output: ['text'],
          },
          limit: {
            context: 1000000,
            output: 131072,
          },
        },
      },
    },
  });

  assert.ok(catalog);
  const enriched = resolveModelsDevModelConfig(
    catalog,
    'z-ai/glm-4.6',
  );

  assert.equal(enriched?.contextWindow, 202752);
  assert.equal(enriched?.maxInputTokens, undefined);
  assert.equal(enriched?.maxOutputTokens, 131072);
  assert.deepEqual(enriched?.capabilities, { tools: true, vision: true, thinking: true });
  assert.equal('thinking' in ((enriched ?? {}) as Record<string, unknown>), false);
  assert.equal(enriched?.description, 'z-ai/glm-4.6 | z-ai | glm | Closed | 2026-01-02');
  assert.deepEqual(enriched?.price, {
    inputCost: 0.43,
    cacheCost: 0.08,
    outputCost: 1.74,
    longContextInputCost: 0.86,
    longContextCacheCost: 0.16,
    longContextOutputCost: 2.2,
  });

  const taggedVariant = resolveModelsDevModelConfig(
    catalog,
    'z-ai/glm-4.5-air:free',
  );
  assert.equal(taggedVariant?.contextWindow, 128000);
  assert.equal(taggedVariant?.description, 'z-ai/glm-4.5-air | z-ai | glm | Closed | 2025-08-01');
  assert.deepEqual(taggedVariant?.price, {
    inputCost: 0.2,
    cacheCost: 0.04,
    outputCost: 0.8,
  });

  const listedFastVariant = resolveModelsDevModelConfig(
    catalog,
    'z-ai/glm-4.5-air-fast',
  );
  assert.equal(listedFastVariant?.contextWindow, 64000);
  assert.deepEqual(listedFastVariant?.price, {
    inputCost: 0.3,
    cacheCost: 0.05,
    outputCost: 1.1,
    longContextInputCost: 0.7,
    longContextCacheCost: 0.1,
    longContextOutputCost: 2.1,
  });

  const derivedFastVariant = resolveModelsDevModelConfig(
    catalog,
    'xai/grok-4.7-fast:priority',
  );
  assert.equal(derivedFastVariant?.contextWindow, 500000);
  assert.equal(derivedFastVariant?.description, 'xai/grok-4.7 | xai | grok | Closed | 2026-09-01');
  assert.deepEqual(derivedFastVariant?.price, {
    inputCost: 0.4,
    cacheCost: 0.05,
    outputCost: 1.2,
    longContextInputCost: 0.8,
    longContextCacheCost: 0.1,
    longContextOutputCost: 2.4,
  });

  const unmatchedFastVariant = resolveModelsDevModelConfig(
    catalog,
    'missing-model-fast',
  );
  assert.equal(unmatchedFastVariant, undefined);

  const proxyGemini = resolveModelsDevModelConfig(
    catalog,
    'gemini-3-flash-preview',
  );
  assert.equal(proxyGemini?.contextWindow, 1048576);
  assert.equal(proxyGemini?.maxInputTokens, undefined);
  assert.equal(proxyGemini?.maxOutputTokens, 65536);
  assert.deepEqual(proxyGemini?.capabilities, { tools: true, vision: true, thinking: true });
  assert.equal('thinking' in ((proxyGemini ?? {}) as Record<string, unknown>), false);
  assert.equal(proxyGemini?.apiStyle, 'chat-completions');
  assert.equal(
    proxyGemini?.description,
    'gemini-3-flash-preview |  | gemini-flash | Closed | 2025-12-17',
  );
  assert.deepEqual(proxyGemini?.price, {
    inputCost: 0.6,
    cacheCost: 0.06,
    outputCost: 3.2,
  });

  const labGemini = resolveModelsDevModelConfig(
    catalog,
    'gemini-3-flash-preview',
  );
  assert.deepEqual(labGemini?.price, {
    inputCost: 0.6,
    cacheCost: 0.06,
    outputCost: 3.2,
  });

  const labCatalog = normalizeModelsDevCatalog({
    models: {
      'moonshotai/kimi-k2.6': {
        id: 'moonshotai/kimi-k2.6',
        name: 'Kimi K2.6',
        family: 'kimi-k2.6',
        open_weights: true,
        release_date: '2026-04-21',
        last_updated: '2026-04-21',
        knowledge: '2025-01',
        reasoning: true,
        tool_call: true,
        modalities: {
          input: ['text', 'image'],
          output: ['text'],
        },
        limit: {
          context: 262144,
          output: 262144,
        },
      },
    },
    providers: {
      openrouter: {
        id: 'openrouter',
        name: 'OpenRouter',
        models: {
          'moonshotai/kimi-k2.6': {
            id: 'moonshotai/kimi-k2.6',
            name: 'Kimi K2.6',
            family: 'kimi-k2.6',
            cost: {
              input: 0.95,
              output: 4,
              cache_read: 0.2,
            },
          },
        },
      },
    },
  });
  const moonshotKimi = resolveModelsDevModelConfig(
    labCatalog,
    'moonshotai/kimi-k2.6',
  );
  assert.equal(
    moonshotKimi?.description,
    'moonshotai/kimi-k2.6 | moonshotai | kimi-k2.6 | Open | 2026-04-21',
  );
  assert.deepEqual(moonshotKimi?.price, {
    inputCost: 0.95,
    cacheCost: 0.2,
    outputCost: 4,
  });

  const openAiGpt = resolveModelsDevModelConfig(
    catalog,
    'gpt-4.1',
  );
  assert.equal(openAiGpt?.apiStyle, 'responses');

  for (const id of ['openai/custom', 'OpenAI-o3', 'GPT-6-luna', 'proxy/gpt-6:free', 'xAI/custom', 'xai-new', 'Grok-4']) {
    assert.equal(inferDefaultApiStyleForModel(id, { id: 'anthropic/alias' }), 'responses', id);
  }
  for (const id of ['anthropic/custom', 'Anthropic-new', 'claude-opus', 'proxy/Claude-Sonnet:free']) {
    assert.equal(inferDefaultApiStyleForModel(id, { id: 'openai/alias' }), 'messages', id);
  }
  assert.equal(inferDefaultApiStyleForModel('proxy/other-gpt'), 'chat-completions');
  assert.equal(inferDefaultApiStyleForModel('grok-4.3'), 'responses');
  assert.equal(inferDefaultApiStyleForModel('xai/grok-build-0.1'), 'responses');
  assert.equal(inferDefaultApiStyleForModel('grok-composer-2.5-fast'), 'responses');

  const anthropicClaude = resolveModelsDevModelConfig(
    catalog,
    'claude-sonnet-4.5',
  );
  assert.equal(anthropicClaude?.apiStyle, 'messages');

  const proxyGeminiLite = resolveModelsDevModelConfig(
    catalog,
    'gemini-3.1-flash-lite-preview',
  );
  assert.equal(proxyGeminiLite?.contextWindow, 1048576);
  assert.equal(proxyGeminiLite?.maxInputTokens, undefined);
  assert.equal(proxyGeminiLite?.maxOutputTokens, 65536);
  assert.deepEqual(proxyGeminiLite?.capabilities, { tools: true, vision: true, thinking: true });
  assert.equal('thinking' in ((proxyGeminiLite ?? {}) as Record<string, unknown>), false);
  assert.equal(
    proxyGeminiLite?.description,
    'gemini-3.1-flash-lite-preview |  | gemini-flash-lite | Closed | 2026-03-03',
  );
  assert.deepEqual(proxyGeminiLite?.price, {
    inputCost: 0.25,
    cacheCost: 0.025,
    outputCost: 1.5,
  });

  const alibabaQwen = resolveModelsDevModelConfig(
    catalog,
    'qwen3.7-max',
  );
  assert.deepEqual(alibabaQwen?.capabilities, { tools: true, vision: false, thinking: true });
  assert.equal('thinking' in ((alibabaQwen ?? {}) as Record<string, unknown>), false);
  assert.equal(alibabaQwen?.description, 'qwen3.7-max |  | qwen | Closed | 2026-05-21');

  const prefixedAlibabaQwen = resolveModelsDevModelConfig(
    catalog,
    'alibaba/qwen3.7-max',
  );
  assert.deepEqual(prefixedAlibabaQwen?.capabilities, { tools: true, vision: false, thinking: true });
  assert.equal('thinking' in ((prefixedAlibabaQwen ?? {}) as Record<string, unknown>), false);

  const prefixedTencentHy3 = resolveModelsDevModelConfig(
    catalog,
    'tencent/hy3-preview',
  );
  assert.deepEqual(prefixedTencentHy3?.capabilities, { tools: true, vision: false, thinking: true });
  assert.equal('thinking' in ((prefixedTencentHy3 ?? {}) as Record<string, unknown>), false);
  assert.equal(prefixedTencentHy3?.description, 'tencent/hy3-preview | tencent | hy3 | Closed | 2026-04-23');

  const slashTencentHy3 = resolveModelsDevModelConfig(
    catalog,
    'tencent/hy3-preview/',
  );
  assert.deepEqual(slashTencentHy3?.capabilities, { tools: true, vision: false, thinking: true });
  assert.equal('thinking' in ((slashTencentHy3 ?? {}) as Record<string, unknown>), false);

  const opencodeGlm52 = resolveModelsDevModelConfig(
    catalog,
    'opencode/glm-5.2',
  );
  assert.deepEqual(opencodeGlm52?.capabilities, { tools: true, vision: false, thinking: true });
  assert.equal(opencodeGlm52?.description, 'zhipuai/glm-5.2 | zhipuai | glm | Open | 2026-06-13');

  console.log('PASS models.dev catalog 可按模型 ID/名称匹配并映射模型元数据');
}

function runGenericProviderDiscoveryMergeTests(): void {
  const { mergeConfiguredModelOverrides } = require('../providers/genericProviderDiscovery') as {
    mergeConfiguredModelOverrides: (
      currentModels: VendorModelRecord[],
      discoveredModels: VendorModelRecord[],
      defaultVisionForNewModels: boolean,
      vendorName?: string,
    ) => VendorModelRecord[];
  };

  const merged = mergeConfiguredModelOverrides(
    [
      {
        name: 'grok-4.3',
        apiStyle: 'chat-completions',
        limitSource: 'models.dev',
        description: 'xai/grok-4.3 | xai | grok | Closed | 2026-04-17',
        price: {
          inputCost: 1.25,
          outputCost: 2.5,
        },
      },
    ],
    [
      {
        name: 'grok-4.3',
        apiStyle: 'responses',
        limitSource: 'models.dev',
        description: 'xai/grok-4.3 | xai | grok | Closed | 2026-04-17',
        price: {
          inputCost: 1.25,
          outputCost: 2.5,
        },
      },
    ],
    false,
    'cliproxyapi',
  );
  assert.equal(merged[0]?.apiStyle, 'chat-completions');
  assert.equal(merged[0]?.description, 'xai/grok-4.3 | xai | grok | Closed | 2026-04-17');

  const untouched = mergeConfiguredModelOverrides(
    [
      {
        name: 'gemini-3-flash-preview',
        apiStyle: 'chat-completions',
        description: 'google/gemini-3-flash-preview | google | gemini-flash | Closed | 2025-12-17',
        price: {
          inputCost: 0.5,
          outputCost: 3,
        },
      },
    ],
    [
      {
        name: 'gemini-3-flash-preview',
        apiStyle: 'responses',
        description: 'google/gemini-3-flash-preview | google | gemini-flash | Closed | 2025-12-17',
        price: {
          inputCost: 0.5,
          outputCost: 3,
        },
      },
    ],
    false,
    'cliproxyapi',
  );
  assert.equal(untouched[0]?.apiStyle, 'chat-completions');

  const oldCappedModelsDevConfig = mergeConfiguredModelOverrides(
    [
      {
        name: 'gemini-3-flash-preview',
        contextWindow: 256000,
        limitSource: 'models.dev',
        description: 'google/gemini-3-flash-preview | google | gemini-flash | Closed | 2025-12-17',
        price: { inputCost: 0.5, outputCost: 3 },
      },
    ],
    [
      {
        name: 'gemini-3-flash-preview',
        contextWindow: 500000,
        limitSource: 'models.dev',
        description: 'google/gemini-3-flash-preview | google | gemini-flash | Closed | 2025-12-17',
        price: { inputCost: 0.5, outputCost: 3 },
      },
    ],
    false,
    'cliproxyapi',
  );
  assert.equal(oldCappedModelsDevConfig[0]?.contextWindow, 500000);

  console.log('PASS 发现刷新保留显式模型协议并更新自动来源能力');
}

function runChatLanguageModelsConfigTests(): void {
  const { resolveChatLanguageModelsModelUrl, toChatLanguageModelsApiType, toChatLanguageModelsModelConfig } =
    require('../config/chatLanguageModelsConfig') as typeof import('../config/chatLanguageModelsConfig');
  const { contextConfigTestVendor } = require('./contextConfig.test') as typeof import('./contextConfig.test');
  for (const url of ['https://api.example.com/v1', 'https://api.anthropic.com', 'https://gateway.example.com/v1/chat/completions']) {
    assert.equal(resolveChatLanguageModelsModelUrl(`${url}/`), url);
  }
  for (const apiStyle of ['chat-completions', 'responses', 'messages'] as const) {
    assert.equal(toChatLanguageModelsApiType(apiStyle), apiStyle);
    const model: VendorModelRecord = {
      name: 'model', apiStyle, contextWindow: 128000,
      maxInputTokens: 102400, maxOutputTokens: 25600,
      contextBudget: { inputTokens: 102400, outputTokens: 25600 },
      capabilities: { thinking: true, tools: true, vision: true }, streaming: false,
    };
    const result = toChatLanguageModelsModelConfig(contextConfigTestVendor, model);
    assert.equal(result.id, 'model');
    assert.equal(result.url, contextConfigTestVendor.baseUrl);
    assert.equal(result.apiType, apiStyle);
    assert.equal(result.reasoningEffortFormat, apiStyle);
    assert.equal(result.contextWindow, 128000);
    assert.equal(result.maxOutputTokens, 25600);
    assert.equal(result.thinking, true);
    assert.equal(result.toolCalling, true);
    assert.equal(result.vision, true);
    assert.equal(result.streaming, false);
  }
  console.log('PASS 当前模型导出协议、能力和预算契约');
}

async function runVendorAuthAndVolcengineTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;
  const { buildVendorDiscoverySignature } = require('../providers/genericProviderDiscovery') as
    typeof import('../providers/genericProviderDiscovery');
  const originalFetch = globalThis.fetch;
  const apiStyles = ['chat-completions', 'responses', 'messages'] as const;
  const authTypes = [undefined, 'bearer', 'x-api-key'] as const;
  const baseUrls = {
    'chat-completions': 'https://ark.cn-beijing.volces.com/api/coding/v3',
    'responses': 'https://ark.cn-beijing.volces.com/api/coding/v3',
    messages: 'https://ark.cn-beijing.volces.com/api/coding/v1',
  };
  const paths = { 'chat-completions': '/chat/completions', 'responses': '/responses', messages: '/messages' };

  for (const apiStyle of apiStyles) {
    for (const rawAuthType of authTypes) {
      activeState = createState([{
        useModelsEndpoint: false,
        name: 'Vendor', baseUrl: baseUrls[apiStyle], defaultApiStyle: apiStyle,
        authType: rawAuthType, models: [{ name: 'coder' }],
      }]);
      const configStore = new configStoreCtor(createExtensionContext() as never);
      try {
        const vendor = configStore.getVendors()[0];
        assert.ok(vendor, '合法认证配置保留厂商');
        const expected = rawAuthType === 'bearer' || rawAuthType === 'x-api-key' ? rawAuthType : undefined;
        assert.equal(Reflect.get(vendor, 'authType'), expected, '仅接受明确的认证枚举，其余保留协议默认行为');
        assert.equal(vendor.defaultApiStyle, apiStyle);
      } finally {
        configStore.dispose();
      }
    }
  }
  console.log('PASS authType 合法枚举与默认认证契约');

  function assertAuthHeaders(init: RequestInit | undefined, apiStyle: typeof apiStyles[number], authType: unknown): void {
    const headers = new Headers(init?.headers);
    const effectiveAuth = authType ?? (apiStyle === 'messages' ? 'x-api-key' : 'bearer');
    assert.equal(headers.get('authorization'), effectiveAuth === 'bearer' ? 'Bearer configured' : null);
    assert.equal(headers.get('x-api-key'), effectiveAuth === 'x-api-key' ? 'configured' : null);
    assert.equal(headers.get('anthropic-version'), apiStyle === 'messages' ? '2023-06-01' : null);
    assert.equal(headers.get('content-type'), 'application/json');
  }

  for (const apiStyle of apiStyles) {
    for (const authType of authTypes) {
      // 模型级协议必须优先；默认认证也必须按实际请求协议选择。
      activeState = createStaticVendorState([{
        useModelsEndpoint: false,
        name: 'Vendor', baseUrl: `${baseUrls[apiStyle]}/`, authType,
        defaultApiStyle: apiStyle === 'messages' ? 'chat-completions' : 'messages',
        models: [{ name: 'coder', apiStyle, streaming: false }],
      }]);
      const configStore = new configStoreCtor(createExtensionContext() as never);
      configStore.getApiKey = async () => 'configured';
      const provider = new GenericAIProvider(createExtensionContext() as never, configStore);
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      let responseStatus = 200;
      globalThis.fetch = (async (url, init) => {
        calls.push({ url: String(url), init });
        const body = responseStatus !== 200 ? { error: { message: 'mock upstream failure' } }
          : apiStyle === 'messages' ? { id: 'msg_auth', content: [{ type: 'text', text: 'ok' }] }
          : apiStyle === 'responses' ? { id: 'resp_auth', output_text: 'ok' }
          : { id: 'chat_auth', choices: [{ message: { role: 'assistant', content: 'ok' } }] };
        return new Response(JSON.stringify(body), {
          status: responseStatus, headers: { 'content-type': 'application/json' },
        });
      }) as typeof globalThis.fetch;
      try {
        await provider.refreshModels();
        const request = {
          modelId: 'Vendor/coder', messages: [], capabilities: { toolCalling: false, imageInput: false },
        };
        let cancel: (() => void) | undefined;
        const token = {
          isCancellationRequested: false,
          onCancellationRequested: (listener: () => void) => {
            cancel = listener;
            return new FakeDisposable();
          },
        };
        await provider.sendRequest(request, token as never);
        assert.equal(calls.length, 1, '静态配置和一次聊天只能产生一次请求');
        assert.equal(calls[0].url, `${baseUrls[apiStyle]}${paths[apiStyle]}`);
        assert.equal(calls[0].init?.method, 'POST');
        assertAuthHeaders(calls[0].init, apiStyle, authType);
        assert.equal(calls[0].init?.signal?.aborted, false);
        cancel?.();
        assert.equal(calls[0].init?.signal?.aborted, true, '新增认证参数不得破坏取消信号');

        for (const status of [401, 403, 404]) {
          responseStatus = status;
          calls.length = 0;
          await assert.rejects(provider.sendRequest(request));
          assert.equal(calls.length, 1, '认证或路径失败不应隐式切换认证、补 /v1 或重试');
          assert.equal(calls[0].url, `${baseUrls[apiStyle]}${paths[apiStyle]}`);
          assertAuthHeaders(calls[0].init, apiStyle, authType);
        }
      } finally {
        globalThis.fetch = originalFetch;
        provider.dispose();
        configStore.dispose();
      }
    }
  }
  console.log('PASS 三聊天协议默认/显式认证、互斥头、版本头、完整 coding URL、模型协议优先、取消及无隐式重试');

  for (const apiStyle of apiStyles) {
    const rawVendor: VendorRecord = {
      name: 'Vendor', baseUrl: `${baseUrls[apiStyle]}/`, defaultApiStyle: apiStyle,
      useModelsEndpoint: true, models: [{ name: 'configured-model' }],
    };
    activeState = createState([rawVendor]);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    await configStore.ready();
    activeState.updates.length = 0;
    configStore.getApiKey = async () => 'configured';
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore);
    let discoveryCount = 0;
    const signatures = new Set<string>();
    globalThis.fetch = (async (url, init) => {
      discoveryCount += 1;
      assert.equal(String(url), `${baseUrls[apiStyle]}/models`);
      assert.equal(init?.method, 'GET');
      assertAuthHeaders(init, apiStyle, rawVendor.authType);
      return new Response(JSON.stringify({ error: { message: 'mock discovery denial' } }), {
        status: 401, headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;
    try {
      for (const authType of authTypes) {
        rawVendor.authType = authType;
        getUpdatedVendor(activeState).authType = authType;
        const signature = buildVendorDiscoverySignature(configStore.getVendors()[0], 'configured');
        assert.equal(signature.includes('configured'), false, '发现签名不能含明文密钥');
        signatures.add(signature);
        const previousCount = discoveryCount;
        await refreshWithDiscovery(provider);
        assert.equal(discoveryCount, previousCount + 1, 'authType 改变必须解除旧发现失败的重试抑制');
        await refreshWithDiscovery(provider);
        assert.equal(discoveryCount, previousCount + 1, '相同签名的 401 发现失败仍抑制重试');
        assert.deepEqual(provider.getAvailableModels().map((model) => model.id), ['Vendor/configured-model']);
        assert.equal(activeState.updates.length, 0, '发现失败应回退静态配置而非清空或写回');
      }
      assert.equal(signatures.size, 3, '缺省与两种显式 authType 都参与发现签名');
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }
  console.log('PASS 三协议发现认证头、authType 签名变化解除失败缓存、发现失败回退配置');

  const manifest = require('../../package.json');
  const [general] = manifest.contributes.configuration;
  const vendorSchema = general.properties['coding-plans.vendors'];
  assert.deepEqual(vendorSchema.items.properties.authType.enum, ['bearer', 'x-api-key']);
  assert.equal('default' in vendorSchema.items.properties.authType, false, 'Schema 不能覆盖协议默认认证');
  assert.equal(vendorSchema.items.required.includes('authType'), false);
  const volcengine = (vendorSchema.default as VendorRecord[]).find((vendor) => vendor.name === '火山引擎');
  assert.ok(volcengine);
  assert.equal(volcengine.baseUrl, baseUrls['responses']);
  assert.equal(volcengine.defaultApiStyle, 'responses');
  assert.equal(volcengine.useModelsEndpoint, false);
  const expectedNames = [
    'doubao-seed-evolving', 'doubao-seed-2.1-turbo', 'doubao-seed-2.0-lite', 'minimax-m3',
    'glm-5.3', 'glm-5.3-flash', 'deepseek-v4-flash', 'deepseek-v4-pro', 'kimi-k2.7-code', 'kimi-k3',
  ];
  assert.deepEqual(volcengine.models, expectedNames.map((name) => ({ name })), '仅声明已确认 ID，不预设模型能力');
  activeState = createState([structuredClone(volcengine)]);
  const secretContext = createExtensionContextWithSecrets();
  secretContext.secrets.set('coding-plans.vendor.apiKey.火山引擎', 'configured');
  const configStore = new configStoreCtor(secretContext.context as never);
  await configStore.ready();
  activeState.updates.length = 0;
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);
  const adapter = new LMChatProviderAdapter(provider, configStore);
  let fetchCount = 0;
  globalThis.fetch = (async () => {
    fetchCount += 1;
    throw new Error('静态火山模板不允许发起发现请求');
  }) as typeof globalThis.fetch;
  try {
    await provider.initialize();
    await provider.refreshModels({ discoverFromEndpoint: true, forceDiscoveryRetry: true });
    const expectedIds = expectedNames.map((name) => `火山引擎/${name}`);
    assert.deepEqual(provider.getAvailableModels().map((model) => model.id), expectedIds);
    assert.ok(provider.getAvailableModels().every((model) => model.apiStyle === 'responses'));
    for (const options of [
      { silent: true, group: '火山引擎' },
      { silent: false, group: 'Custom group', configuration: { vendorName: '火山引擎' } },
    ]) {
      const models = await adapter.provideLanguageModelChatInformation(options as never, {} as never);
      assert.deepEqual(models.map((model) => model.id), expectedIds);
    }
    for (const options of [{ silent: true }, { silent: true, group: 'Coding Plans' }]) {
      assert.deepEqual(await adapter.provideLanguageModelChatInformation(options as never, {} as never), []);
    }
    assert.equal(fetchCount, 0, '初始化、强制发现刷新及显式 group 查询均不请求 /models 或 models.dev');
    assert.equal(activeState.updates.length, 0);
    assert.equal(secretContext.secrets.get('coding-plans.vendor.apiKey.火山引擎'), 'configured');
  } finally {
    globalThis.fetch = originalFetch;
    adapter.dispose();
    provider.dispose();
    configStore.dispose();
  }
  console.log('PASS 火山默认模板静态 ID、显式 group 可见、根隐藏、强制刷新零网络请求');
}

async function runGenericProviderModelEnabledTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        { name: 'visible-model', enabled: true },
        { name: 'hidden-model', enabled: false },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  try {
    await refreshWithDiscovery(provider);
    assert.deepEqual(
      provider.getAvailableModels().map((model) => model.id),
      ['Vendor/visible-model'],
      'enabled=false 的模型不应进入最终 Language Model 暴露列表',
    );
    console.log('PASS GenericAIProvider 会按模型 enabled 字段隐藏模型');
  } finally {
    provider.dispose();
    configStore.dispose();
  }
}

async function runDiscoveryApiStyleTests(ConfigStore: ConfigStoreCtor, { GenericAIProvider }: GenericProviderModule): Promise<void> {
  const originalFetch = globalThis.fetch;
  const vendor = { baseUrl: 'https://example.test/v1', useModelsEndpoint: true, models: [{ name: 'gpt-custom', apiStyle: 'responses' }] };
  activeState = createState([
    { ...vendor, name: 'explicit', defaultApiStyle: 'messages' },
    { ...vendor, name: 'chat', defaultApiStyle: 'chat-completions' },
    { ...vendor, name: 'auto' },
  ]);
  const store = new ConfigStore(createExtensionContext() as never);
  store.getApiKey = async () => 'configured';
  const provider = new GenericAIProvider(createExtensionContext() as never, store);
  const ids = ['gpt-custom', 'gpt-new', 'proxy/claude-new', 'alias', 'unknown'];
  globalThis.fetch = async (url) => String(url).endsWith('/models')
    ? Response.json({ data: ids.map((id) => ({ id })) })
    : Response.json({ models: { 'openai/alias': { id: 'openai/alias' } } });
  try {
    await refreshWithDiscovery(provider);
    const styles = (name: string) => ids.map((id) => provider.getModel(`${name}/${id}`)?.apiStyle);
    assert.deepEqual(styles('explicit'), ['responses', 'messages', 'messages', 'messages', 'messages']);
    assert.deepEqual(styles('chat'), ['responses', 'chat-completions', 'chat-completions', 'chat-completions', 'chat-completions']);
    assert.deepEqual(styles('auto'), ['responses', 'responses', 'messages', 'responses', 'chat-completions']);
    const saved = getUpdatedVendor(activeState);
    assert.equal(saved.models.find((model) => model.name === 'gpt-custom')?.apiStyle, 'responses');
    assert.equal(saved.models.find((model) => model.name === 'gpt-new')?.apiStyle, undefined);
    saved.defaultApiStyle = 'chat-completions';
    await provider.refreshModels();
    assert.deepEqual(styles('explicit'), styles('chat'), '继承协议应跟随厂商变更，已有模型级覆盖保持不变');
    console.log('PASS 新模型优先继承显式厂商协议，省略时按前缀、models.dev、默认协议推断');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose(); store.dispose();
  }
}

async function runGenericProviderDiscoveryDefaultVisionTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  activeState = createState([
    {
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    models: Array<{
      id: string;
      capabilities?: {
        imageInput?: boolean;
        toolCalling?: boolean | number;
      };
    }>;
    refreshModels(): Promise<void>;
    dispose(): void;
  };

  globalThis.fetch = (async (_url: string | URL | Request): Promise<Response> => {
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'fresh-vision-model',
            context_length: 64000,
            capabilities: {
              tool_calling: true,
              image_input: true,
            },
          },
        ],
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    const updatedVendor = getUpdatedVendor(activeState);
    const refreshedModel = updatedVendor.models.find((model) => model.name === 'fresh-vision-model');
    assert.equal(refreshedModel?.apiStyle, undefined, '继承的协议不应固化为模型级覆盖');
    assert.equal(configStore.getVendors()[0].models[0].apiStyle, 'chat-completions');
    assert.equal(refreshedModel?.capabilities?.tools, true);
    assert.equal(refreshedModel?.capabilities?.vision, true);
    assert.equal(provider.models[0]?.capabilities?.imageInput, true);
    console.log('PASS /models 显式 vision 能力优先于厂商默认值');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderModelsDevEnrichmentTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  modelsDevCatalogModule: ModelsDevCatalogModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { MODELS_DEV_API_URL } = modelsDevCatalogModule;
  const originalFetch = globalThis.fetch;

  activeState = createState([
    {
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api',
      defaultApiStyle: 'messages',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (url: string | URL | Request): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    if (href === MODELS_DEV_API_URL) {
      return new Response(
        JSON.stringify({
          openrouter: {
            id: 'openrouter',
            name: 'OpenRouter',
            api: 'https://openrouter.ai/api/v1',
            models: {
              'z-ai/glm-4.6': {
                id: 'z-ai/glm-4.6',
                family: 'glm',
                open_weights: false,
                release_date: '2026-01-02',
                last_updated: '2026-01-03',
                knowledge: '2025-12',
                reasoning: true,
                tool_call: true,
                modalities: {
                  input: ['text', 'image'],
                  output: ['text'],
                },
                limit: {
                  context: 202752,
                  output: 131072,
                },
                cost: {
                  input: 0.43,
                  output: 1.74,
                  cache_read: 0.08,
                },
              },
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'z-ai/glm-4.6',
            context_length: 64000,
            capabilities: {
              tool_calling: false,
              image_input: false,
            },
          },
        ],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'OpenRouter' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    const updatedVendor = getUpdatedVendor(activeState);
    const enrichedModel = updatedVendor.models.find((model) => model.name === 'z-ai/glm-4.6');
    assert.equal(enrichedModel?.contextWindow, 64000);
    assert.equal(enrichedModel?.maxInputTokens, undefined);
    assert.equal(enrichedModel?.maxOutputTokens, 131072);
    assert.deepEqual(enrichedModel?.capabilities, { tools: true, vision: true, thinking: true });
    assert.equal('thinking' in ((enrichedModel ?? {}) as unknown as Record<string, unknown>), false);
    assert.equal(
      enrichedModel?.description,
      'z-ai/glm-4.6 | z-ai | glm | Closed | 2026-01-02',
    );
    assert.deepEqual(enrichedModel?.price, {
      inputCost: 0.43,
      cacheCost: 0.08,
      outputCost: 1.74,
    });
    console.log('PASS /models 刷新会使用 models.dev 补全新发现模型元数据');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderModelsDevContextWindowTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  modelsDevCatalogModule: ModelsDevCatalogModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { MODELS_DEV_API_URL, MODELS_DEV_CATALOG_URL } = modelsDevCatalogModule;
  const originalFetch = globalThis.fetch;
  let discoveryCalls = 0;

  const discoveryState = createState(
    [
      {
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        useModelsEndpoint: true,
        models: [],
      },
    ],
  );
  activeState = discoveryState;
  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (url: string | URL | Request): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    discoveryCalls += 1;
    if (href === MODELS_DEV_API_URL || href === MODELS_DEV_CATALOG_URL) {
      return new Response(
        JSON.stringify({
          provider: {
            id: 'provider',
            models: {
              'large-context-model': {
                id: 'provider/large-context-model',
                limit: { context: 1048576 },
              },
              'small-context-model': {
                id: 'provider/small-context-model',
                limit: { context: 128000 },
              },
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    return new Response(
      JSON.stringify({
        data: [
          { id: 'large-context-model', context_length: 400000 },
          { id: 'small-context-model', context_length: 400000 },
          { id: 'upstream-only-model', context_length: 400000 },
        ],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    const modelsByName = new Map(provider.getAvailableModels().map((model) => [model.name, model]));
    const largeContextModel = modelsByName.get('large-context-model');
    assert.equal(largeContextModel?.maxTokens, 400000);
    assert.equal(largeContextModel?.maxInputTokens, 350000);
    assert.equal(largeContextModel?.maxOutputTokens, 50000);

    const smallContextModel = modelsByName.get('small-context-model');
    assert.equal(smallContextModel?.maxTokens, 400000);
    assert.equal(smallContextModel?.maxInputTokens, 350000);
    assert.equal(smallContextModel?.maxOutputTokens, 50000);

    const upstreamOnlyModel = modelsByName.get('upstream-only-model');
    assert.equal(upstreamOnlyModel?.maxTokens, 400000);
    assert.equal(upstreamOnlyModel?.maxInputTokens, 350000);
    assert.equal(upstreamOnlyModel?.maxOutputTokens, 50000);

    const updatedModels = getUpdatedVendor(activeState).models;
    assert.equal(
      updatedModels.find((model) => model.name === 'large-context-model')?.contextWindow,
      400000,
      '发现保存端点能力，导出覆盖独立应用',
    );

    const discoveryCallsBeforeSettingsRefresh = discoveryCalls;
    await provider.refreshModels();
    assert.equal(discoveryCalls, discoveryCallsBeforeSettingsRefresh, '常规刷新不应重复请求模型发现端点');
    const persistedLargeContextModel = provider.getAvailableModels().find((model) => model.name === 'large-context-model');
    assert.equal(persistedLargeContextModel?.maxTokens, 400000);
    assert.equal(persistedLargeContextModel?.maxInputTokens, 350000);
    assert.equal(persistedLargeContextModel?.maxOutputTokens, 50000);
    console.log('PASS 发现端点能力与运行时预算契约');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runFastModelDiscoveryPriceTest(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  modelsDevCatalogModule: ModelsDevCatalogModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { MODELS_DEV_API_URL, MODELS_DEV_CATALOG_URL } = modelsDevCatalogModule;
  const originalFetch = globalThis.fetch;

  activeState = createState([
    {
      name: 'xAI',
      baseUrl: 'https://api.x.ai/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (url: string | URL | Request): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    if (href === MODELS_DEV_API_URL || href === MODELS_DEV_CATALOG_URL) {
      return new Response(
        JSON.stringify({
          xai: {
            id: 'xai',
            name: 'xAI',
            models: {
              'grok-4.7': {
                id: 'xai/grok-4.7',
                family: 'grok',
                open_weights: false,
                release_date: '2026-09-01',
                reasoning: true,
                tool_call: true,
                modalities: {
                  input: ['text', 'image'],
                  output: ['text'],
                },
                limit: {
                  context: 500000,
                  output: 64000,
                },
                cost: {
                  input: 0.2,
                  output: 0.6,
                  cache_read: 0.05,
                  context_over_200k: {
                    input: 0.4,
                    output: 1.2,
                    cache_read: 0.1,
                  },
                },
              },
              'grok-4.6-fast': {
                id: 'xai/grok-4.6-fast',
                family: 'grok',
                open_weights: false,
                release_date: '2026-09-01',
                reasoning: true,
                tool_call: true,
                modalities: {
                  input: ['text'],
                  output: ['text'],
                },
                limit: {
                  context: 250000,
                  output: 32000,
                },
                cost: {
                  input: 0.5,
                  output: 1.5,
                  cache_read: 0.08,
                },
              },
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    return new Response(
      JSON.stringify({
        data: [{ id: 'grok-4.7' }, { id: 'grok-4.7-fast' }, { id: 'grok-4.6-fast' }],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'xAI' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    const updatedVendor = getUpdatedVendor(activeState);
    const listedFastModel = updatedVendor.models.find((model) => model.name === 'grok-4.6-fast');
    assert.equal(listedFastModel?.contextWindow, 250000);
    assert.deepEqual(listedFastModel?.price, {
      inputCost: 0.5,
      cacheCost: 0.08,
      outputCost: 1.5,
    });

    const derivedFastModel = updatedVendor.models.find((model) => model.name === 'grok-4.7-fast');
    assert.equal(derivedFastModel?.contextWindow, 500000);
    assert.deepEqual(derivedFastModel?.price, {
      inputCost: 0.4,
      cacheCost: 0.05,
      outputCost: 1.2,
      longContextInputCost: 0.8,
      longContextCacheCost: 0.1,
      longContextOutputCost: 2.4,
    });
    console.log('PASS /models 刷新会为未收录的 -fast 模型按基础模型价格的两倍补齐输入输出价格');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderModelsDevProxyFallbackTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  modelsDevCatalogModule: ModelsDevCatalogModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { MODELS_DEV_API_URL } = modelsDevCatalogModule;
  const originalFetch = globalThis.fetch;

  activeState = createState([
    {
      name: 'Proxy Vendor',
      baseUrl: 'https://proxy.example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [
        {
          name: 'gemini-3-flash-preview',
          enabled: true,
          limitSource: 'endpoint',
          description: 'test model: gemini-3-flash-preview',
          contextWindow: 400000,
          maxInputTokens: 320000,
          maxOutputTokens: 80000,
          contextBudget: { inputTokens: 320000, outputTokens: 50000 },

          capabilities: {
            tools: true,
            vision: false,
          },
        },
        {
          name: 'gemini-3.1-flash-lite-preview',
          enabled: true,
          limitSource: 'endpoint',
          description: 'test model: gemini-3.1-flash-lite-preview',
          contextWindow: 400000,
          maxInputTokens: 320000,
          maxOutputTokens: 80000,
          contextBudget: { inputTokens: 320000, outputTokens: 50000 },

          capabilities: {
            tools: true,
            vision: false,
          },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (url: string | URL | Request): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    if (href === MODELS_DEV_API_URL) {
      return new Response(
        JSON.stringify({
          google: {
            id: 'google',
            name: 'Google',
            models: {
              'gemini-3-flash-preview': {
                id: 'gemini-3-flash-preview',
                name: 'Gemini 3 Flash Preview',
                family: 'gemini-flash',
                open_weights: false,
                release_date: '2025-12-17',
                last_updated: '2025-12-18',
                knowledge: '2025-01',
                reasoning: true,
                tool_call: true,
                modalities: {
                  input: ['text', 'image', 'video', 'audio', 'pdf'],
                  output: ['text'],
                },
                limit: {
                  context: 1048576,
                  output: 65536,
                },
                cost: {
                  input: 0.5,
                  output: 3,
                  cache_read: 0.05,
                },
              },
              'gemini-3.1-flash-lite-preview': {
                id: 'gemini-3.1-flash-lite-preview',
                name: 'Gemini 3.1 Flash Lite Preview',
                family: 'gemini-flash-lite',
                open_weights: false,
                release_date: '2026-03-03',
                last_updated: '2026-03-04',
                knowledge: '2025-01',
                reasoning: true,
                tool_call: true,
                modalities: {
                  input: ['text', 'image', 'video', 'audio', 'pdf'],
                  output: ['text'],
                },
                limit: {
                  context: 1048576,
                  output: 65536,
                },
                cost: {
                  input: 0.25,
                  output: 1.5,
                  cache_read: 0.025,
                },
              },
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'gemini-3-flash-preview',
            context_length: 400000,
            capabilities: {
              tool_calling: true,
              image_input: false,
            },
          },
          {
            id: 'gemini-3.1-flash-lite-preview',
            context_length: 400000,
            capabilities: {
              tool_calling: true,
              image_input: false,
            },
          },
        ],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Proxy Vendor' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    const updatedVendor = getUpdatedVendor(activeState);
    const geminiFlash = updatedVendor.models.find((model) => model.name === 'gemini-3-flash-preview');
    assert.equal(geminiFlash?.description, 'test model: gemini-3-flash-preview');
    assert.equal(geminiFlash?.contextWindow, 400000);
    assert.equal(geminiFlash?.maxInputTokens, 320000);
    assert.equal(geminiFlash?.maxOutputTokens, 65536);
    assert.deepEqual(geminiFlash?.contextBudget, { inputTokens: 320000, outputTokens: 50000 });
    assert.deepEqual(geminiFlash?.capabilities, { tools: true, vision: true, thinking: true });
    assert.equal('thinking' in ((geminiFlash ?? {}) as unknown as Record<string, unknown>), false);
    assert.deepEqual(geminiFlash?.price, { inputCost: 0.5, cacheCost: 0.05, outputCost: 3 });

    const geminiLite = updatedVendor.models.find((model) => model.name === 'gemini-3.1-flash-lite-preview');
    assert.equal(geminiLite?.description, 'test model: gemini-3.1-flash-lite-preview');
    assert.equal(geminiLite?.contextWindow, 400000);
    assert.equal(geminiLite?.maxInputTokens, 320000);
    assert.equal(geminiLite?.maxOutputTokens, 65536);
    assert.deepEqual(geminiLite?.contextBudget, { inputTokens: 320000, outputTokens: 50000 });
    assert.deepEqual(geminiLite?.capabilities, { tools: true, vision: true, thinking: true });
    assert.equal('thinking' in ((geminiLite ?? {}) as unknown as Record<string, unknown>), false);
    assert.deepEqual(geminiLite?.price, { inputCost: 0.25, cacheCost: 0.025, outputCost: 1.5 });
    console.log('PASS /models 刷新按模型名匹配 models.dev 但不覆盖已有模型配置');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderStaleDiscoveryWriteTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  modelsDevCatalogModule: ModelsDevCatalogModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { MODELS_DEV_CATALOG_URL } = modelsDevCatalogModule;
  const originalFetch = globalThis.fetch;
  let modelsFetchCount = 0;
  let userDeletionApplied = false;

  activeState = createState([
    {
      name: 'cliproxyapi',
      baseUrl: 'https://proxy.example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [
        {
          name: 'gemini-3-flash-preview',
          enabled: true,
          description: 'cliproxyapi model: gemini-3-flash-preview',
          contextWindow: 400000,
          maxInputTokens: 320000,
          maxOutputTokens: 80000,
          contextBudget: { inputTokens: 320000, outputTokens: 50000 },

          capabilities: {
            tools: true,
            vision: false,
          },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  await configStore.ready();
  activeState.updates.length = 0;
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (url: string | URL | Request): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    if (href === MODELS_DEV_CATALOG_URL) {
      return new Response(
        JSON.stringify({
          models: {
            'google/gemini-3-flash-preview': {
              id: 'google/gemini-3-flash-preview',
              name: 'Gemini 3 Flash Preview',
              family: 'gemini-flash',
              open_weights: false,
              release_date: '2025-12-17',
              last_updated: '2025-12-17',
              knowledge: '2025-01',
              reasoning: true,
              tool_call: true,
              modalities: {
                input: ['text', 'image'],
                output: ['text'],
              },
              limit: {
                context: 1048576,
                output: 65536,
              },
            },
          },
          providers: {
            google: {
              id: 'google',
              name: 'Google',
              models: {
                'gemini-3-flash-preview': {
                  id: 'gemini-3-flash-preview',
                  name: 'Gemini 3 Flash Preview',
                  family: 'gemini-flash',
                  reasoning: true,
                  tool_call: true,
                  modalities: {
                    input: ['text', 'image'],
                    output: ['text'],
                  },
                  limit: {
                    context: 1048576,
                    output: 65536,
                  },
                  cost: {
                    input: 0.5,
                    output: 3,
                    cache_read: 0.05,
                  },
                },
              },
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    if (href === 'https://proxy.example.test/v1/models') {
      modelsFetchCount += 1;
      if (!userDeletionApplied) {
        userDeletionApplied = true;
        activeState.vendors = [
          {
            name: 'cliproxyapi',
            baseUrl: 'https://proxy.example.test/v1',
            defaultApiStyle: 'chat-completions',
            defaultVision: false,
            useModelsEndpoint: true,
            models: [],
          },
        ];
        for (const listener of [...activeState.listeners]) {
          listener({
            affectsConfiguration(changedSection: string): boolean {
              return changedSection === 'coding-plans.vendors';
            },
          });
        }
      }

      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'gemini-3-flash-preview',
              context_length: 400000,
              capabilities: {
                tool_calling: true,
                image_input: false,
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    return new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'cliproxyapi' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    assert.ok(modelsFetchCount >= 2, '配置变更期间应排队重新发现模型');
    assert.equal(activeState.updates.length, 1, '旧快照不应先写回一次旧模型结构');

    const updatedVendor = getUpdatedVendor(activeState);
    const model = updatedVendor.models.find((entry) => entry.name === 'gemini-3-flash-preview');
    assert.ok(model, '重新发现的模型应被写回');
    assert.equal(model?.description, 'google/gemini-3-flash-preview | google | gemini-flash | Closed | 2025-12-17');
    assert.equal(model?.contextWindow, 400000);
    assert.equal(model?.maxInputTokens, undefined);
    assert.equal(model?.maxOutputTokens, 65536);
    assert.deepEqual(model?.capabilities, { tools: true, vision: true, thinking: true });
    assert.deepEqual(model?.price, {
      inputCost: 0.5,
      cacheCost: 0.05,
      outputCost: 3,
    });
    console.log('PASS /models 刷新期间配置变化时不会用旧快照写回旧模型结构');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderGeneratedFallbackUpgradeTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  modelsDevCatalogModule: ModelsDevCatalogModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { MODELS_DEV_CATALOG_URL } = modelsDevCatalogModule;
  const originalFetch = globalThis.fetch;

  activeState = createState([
    {
      name: 'cliproxyapi',
      baseUrl: 'https://proxy.example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [
        {
          name: 'gemini-3-flash-preview',
          enabled: true,
          limitSource: 'endpoint',
          apiStyle: 'chat-completions',
          contextWindow: 400000,
          maxInputTokens: 320000,
          maxOutputTokens: 80000,
          contextBudget: { inputTokens: 320000, outputTokens: 50000 },
          capabilities: {
            tools: true,
            vision: false,
          },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  await configStore.ready();
  activeState.updates.length = 0;
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (url: string | URL | Request): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
    if (href === MODELS_DEV_CATALOG_URL) {
      return new Response(
        JSON.stringify({
          models: {
            'google/gemini-3-flash-preview': {
              id: 'google/gemini-3-flash-preview',
              name: 'Gemini 3 Flash Preview',
              family: 'gemini-flash',
              open_weights: false,
              release_date: '2025-12-17',
              reasoning: true,
              tool_call: true,
              modalities: {
                input: ['text', 'image'],
                output: ['text'],
              },
              limit: {
                context: 1048576,
                output: 65536,
              },
            },
          },
          providers: {
            google: {
              id: 'google',
              name: 'Google',
              models: {
                'gemini-3-flash-preview': {
                  id: 'gemini-3-flash-preview',
                  name: 'Gemini 3 Flash Preview',
                  family: 'gemini-flash',
                  reasoning: true,
                  tool_call: true,
                  modalities: {
                    input: ['text', 'image'],
                    output: ['text'],
                  },
                  limit: {
                    context: 1048576,
                    output: 65536,
                  },
                  cost: {
                    input: 0.5,
                    output: 3,
                    cache_read: 0.05,
                  },
                },
              },
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'gemini-3-flash-preview',
            context_length: 400000,
            capabilities: {
              tool_calling: true,
              image_input: false,
            },
          },
        ],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'cliproxyapi' ? 'configured' : '');

    await refreshWithDiscovery(provider);

    assert.equal(activeState.updates.length, 1, '带 apiStyle 的自动 fallback 结构应被升级写回一次');
    const updatedVendor = getUpdatedVendor(activeState);
    const model = updatedVendor.models.find((entry) => entry.name === 'gemini-3-flash-preview');
    assert.ok(model?.description?.includes('gemini-3-flash-preview |'));
    assert.equal(model?.contextWindow, 400000);
    assert.equal(model?.maxInputTokens, 320000);
    assert.equal(model?.maxOutputTokens, 65536);
    assert.equal(model?.limitSource, 'endpoint');
    assert.deepEqual(model?.contextBudget, { inputTokens: 320000, outputTokens: 50000 });
    assert.equal(model?.capabilities?.tools, true);
    assert.equal(model?.capabilities?.vision, true);
    assert.equal(model?.price?.inputCost, 0.5);
    assert.equal(model?.price?.outputCost, 3);
    console.log('PASS 自动 fallback 补齐目录元数据并保留原预算');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderNoAutomaticDeletedModelRestoreTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;

  activeState = createState([
    {
      name: 'cliproxyapi',
      baseUrl: 'https://proxy.example.test/v1',

      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      useModelsEndpoint: true,
      models: [
        {
          name: 'gemini-3-flash-preview',
          enabled: true,
          description: 'cliproxyapi model: gemini-3-flash-preview',
          contextWindow: 400000,
          maxInputTokens: 320000,
          maxOutputTokens: 80000,
          contextBudget: { inputTokens: 320000, outputTokens: 50000 },
          capabilities: {
            tools: true,
            vision: false,
          },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  await configStore.setApiKey('cliproxyapi', 'configured');
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);

  globalThis.fetch = (async (): Promise<Response> => {
    fetchCount += 1;
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 'gemini-3-flash-preview',
            context_length: 400000,
            capabilities: {
              tool_calling: true,
              image_input: false,
            },
          },
        ],
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    await provider.refreshModels();
    activeState.updates.length = 0;

    activeState.vendors = [
      {
        name: 'cliproxyapi',
        baseUrl: 'https://proxy.example.test/v1',

        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        useModelsEndpoint: true,
        models: [],
      },
    ];
    for (const listener of [...activeState.listeners]) {
      listener({
        affectsConfiguration(changedSection: string): boolean {
          return changedSection === 'coding-plans.vendors';
        },
      });
    }

    await waitForCondition(() => provider.getAvailableModels().length === 0);

    const updatedVendor = getUpdatedVendor(activeState);
    assert.deepEqual(updatedVendor.models, [], '删除模型后配置监听不应自动补回 models[]');
    assert.equal(activeState.updates.length, 0, '配置监听不应自动写回 settings models');
    assert.equal(fetchCount, 0, '配置监听和默认刷新不应自动请求 /models');
    console.log('PASS 删除模型后配置监听不会自动发现或写回 models[]');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderModelChangeEventStabilityTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [{ name: 'stable-model' }],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore);
  let eventCount = 0;
  const subscription = provider.onDidChangeModels(() => {
    eventCount += 1;
  });

  try {
    await provider.refreshModels();
    await provider.refreshModels();
    assert.equal(eventCount, 1, '相同模型信息重复刷新不应重复通知 VS Code');

    activeState.vendors = [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [{ name: 'stable-model' }, { name: 'new-model' }],
      },
    ];
    await provider.refreshModels();
    assert.equal(eventCount, 2, '模型信息变化时仍应通知 VS Code');
    console.log('PASS GenericAIProvider 仅在模型信息实际变化时发送模型变更事件');
  } finally {
    subscription.dispose();
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderAutoRefreshModelsSettingTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;

  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [{ name: 'initial-model' }],
    },
  ]);

  const enabledConfigStore = new configStoreCtor(createExtensionContext() as never);
  const enabledProvider = new GenericAIProvider(createExtensionContext() as never, enabledConfigStore);
  try {
    await enabledProvider.refreshModels();
    activeState.vendors = [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [{ name: 'initial-model' }, { name: 'auto-model' }],
      },
    ];
    for (const listener of [...activeState.listeners]) {
      listener({
        affectsConfiguration(changedSection: string): boolean {
          return changedSection === 'coding-plans.vendors';
        },
      });
    }
    await waitForCondition(() => enabledProvider.getAvailableModels().some((model) => model.name === 'auto-model'));
    assert.ok(
      enabledProvider.getAvailableModels().some((model) => model.name === 'auto-model'),
      '默认应允许 settings 变更自动刷新运行时模型',
    );
  } finally {
    enabledProvider.dispose();
    enabledConfigStore.dispose();
  }

  activeState = createState(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [{ name: 'initial-model' }],
      },
    ],
    { autoRefreshModels: false },
  );

  const disabledConfigStore = new configStoreCtor(createExtensionContext() as never);
  const disabledProvider = new GenericAIProvider(createExtensionContext() as never, disabledConfigStore);
  try {
    await disabledProvider.refreshModels();
    activeState.vendors = [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [{ name: 'initial-model' }, { name: 'blocked-auto-model' }],
      },
    ];
    for (const listener of [...activeState.listeners]) {
      listener({
        affectsConfiguration(changedSection: string): boolean {
          return changedSection === 'coding-plans.vendors';
        },
      });
    }

    await waitForCondition(() => disabledProvider.getAvailableModels().some((model) => model.name === 'blocked-auto-model'));
    assert.deepEqual(
      disabledProvider.getAvailableModels().map((model) => model.name),
      ['initial-model', 'blocked-auto-model'],
      '关闭 autoRefreshModels 后配置变化仍应本地重建模型',
    );

    await disabledProvider.refreshModels();
    assert.ok(
      disabledProvider.getAvailableModels().some((model) => model.name === 'blocked-auto-model'),
      '关闭 autoRefreshModels 后手动刷新仍应生效',
    );
    console.log('PASS autoRefreshModels 关闭后配置变化仍本地重建且支持手动刷新');
  } finally {
    disabledProvider.dispose();
    disabledConfigStore.dispose();
  }
}

async function runGenericProviderEmptyResponseTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const vscodeMock = require('vscode') as {
    testState: {
      shownWarningMessages: Array<{ message: string; items: unknown[] }>;
    };
  };
  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'empty-response-guard',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    ensureNonEmptyCompletion(
      protocol: 'chat-completions' | 'responses' | 'messages',
      trace: {
        traceId: string;
        vendorName?: string;
        modelId?: string;
        modelName?: string;
        protocol?: 'chat-completions' | 'responses' | 'messages';
      },
      vendor: VendorRecord,
      modelName: string,
      content: string,
      toolCalls: unknown[] | undefined,
    ): void;
    dispose(): void;
  };

  const vendor = configStore.getVendors()[0] as VendorRecord;

  try {
    vscodeMock.testState.shownWarningMessages.length = 0;
    assert.throws(
      () =>
        provider.ensureNonEmptyCompletion(
          'chat-completions',
          {
            traceId: 'trace_empty',
            vendorName: 'Vendor',
            modelId: 'Vendor/empty-response-guard',
            modelName: 'empty-response-guard',
            protocol: 'chat-completions',
          },
          vendor,
          'empty-response-guard',
          '   ',
          [],
        ),
      /requestFailed|empty response|空响应/i,
    );
    await Promise.resolve();
    assert.equal(vscodeMock.testState.shownWarningMessages.length, 1);
    assert.match(
      vscodeMock.testState.shownWarningMessages[0]?.message ?? '',
      /switchToResponsesApiPrompt|Responses API/i,
    );
    console.log('PASS GenericAIProvider 会把空 completion 视为上游错误');

    assert.doesNotThrow(() =>
      provider.ensureNonEmptyCompletion(
        'chat-completions',
        { traceId: 'trace_text' },
        vendor,
        'empty-response-guard',
        'fix: keep content',
        [],
      ),
    );

    assert.doesNotThrow(() =>
      provider.ensureNonEmptyCompletion('chat-completions', { traceId: 'trace_tool' }, vendor, 'empty-response-guard', '', [
        {},
      ]),
    );
    console.log('PASS GenericAIProvider 在存在文本或工具调用时保留 completion');
  } finally {
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderOutputLimitToggleTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  tokenUsageModule: TokenUsageModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const { readAttachedTokenUsage } = tokenUsageModule;
  const originalFetch = globalThis.fetch;

  async function capturePayload(
    vendors: VendorRecord[],
    modelId: string,
    options: { modelOptions?: Record<string, unknown>; locale?: string } = {},
  ): Promise<{ payload: Record<string, unknown>; response: unknown }> {
    activeState = createStaticVendorState(vendors);
    if (options.locale !== undefined) {
      activeState.settings.locale = options.locale;
    }
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: string; content: Array<{ value: string }> }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[]; modelOptions?: Record<string, unknown> };
      }): Promise<unknown>;
      dispose(): void;
    };

    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_test',
          created: 0,
          model: 'coder',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'ok',
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 1,
            completion_tokens: 1,
            total_tokens: 2,
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      const response = await provider.sendRequest({
        modelId,
        messages: [
          {
            role: 'user',
            content: [{ value: 'reply with ok' }],
          },
        ],
        capabilities: { toolCalling: false, imageInput: false },
        options: { tools: [], ...options },
      });
      assert.ok(payload);
      return {
        payload,
        response,
      };
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }

  async function captureOpenAIResponsesPayload(
    vendors: VendorRecord[],
    modelId: string,
    messages: Array<{ role: string | number; content: Array<{ value: string }> }> = [
      {
        role: 'user',
        content: [{ value: 'reply with ok' }],
      },
    ],
    options: { modelOptions?: Record<string, unknown> } = {},
  ): Promise<Record<string, unknown>> {
    activeState = createStaticVendorState(vendors);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: string | number; content: Array<{ value: string }> }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[]; modelOptions?: Record<string, unknown> };
      }): Promise<unknown>;
      dispose(): void;
    };

    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 'resp_test',
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text: 'ok',
                },
              ],
            },
          ],
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            total_tokens: 2,
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      await provider.sendRequest({
        modelId,
        messages,
        capabilities: { toolCalling: false, imageInput: false },
        options: { tools: [], ...options },
      });
      assert.ok(payload);
      return payload;
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }

  async function capturePayloadWithRequiredMaxTokensRetry(
    vendors: VendorRecord[],
    modelId: string,
    options: { expectError?: boolean } = {},
  ): Promise<{ payloads: Record<string, unknown>[]; response?: unknown; error?: unknown }> {
    activeState = createStaticVendorState(vendors);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: string; content: Array<{ value: string }> }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[] };
      }): Promise<unknown>;
      dispose(): void;
    };

    const payloads: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      payloads.push(payload);

      if (!('max_tokens' in payload)) {
        return new Response(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              message: 'missing field max_tokens at line 1 column 42',
            },
          }),
          {
            status: 400,
            headers: {
              'content-type': 'application/json',
            },
          },
        );
      }

      return new Response(
        JSON.stringify({
          id: 'chatcmpl_test',
          created: 0,
          model: 'coder',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'ok',
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 1,
            completion_tokens: 1,
            total_tokens: 2,
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      let response: unknown;
      let error: unknown;
      try {
        response = await provider.sendRequest({
          modelId,
          messages: [
            {
              role: 'user',
              content: [{ value: 'reply with ok' }],
            },
          ],
          capabilities: { toolCalling: false, imageInput: false },
          options: { tools: [] },
        });
      } catch (caughtError) {
        error = caughtError;
        if (!options.expectError) {
          throw caughtError;
        }
      }
      return {
        payloads,
        response,
        error,
      };
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }

  const zeroOutputDisabledResult = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
  );
  assert.equal(zeroOutputDisabledResult.payload.max_tokens, 12800);
  assert.equal('top_p' in zeroOutputDisabledResult.payload, false);
  assert.equal(readAttachedTokenUsage(zeroOutputDisabledResult.response)?.outputBuffer, 12800);
  console.log('PASS chat-completions 会按模型输出窗口下发 max_tokens，并省略 top_p');

  const requiredMaxTokensRetryResult = await capturePayloadWithRequiredMaxTokensRetry(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'coder',
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
  );
  assert.equal(requiredMaxTokensRetryResult.payloads.length, 1);
  assert.equal(requiredMaxTokensRetryResult.payloads[0]?.max_tokens, 50000);
  assert.equal(
    readAttachedTokenUsage(requiredMaxTokensRetryResult.response)?.outputBuffer,
    50000,
  );
  console.log('PASS chat-completions 首次请求已带 max_tokens');

  const implicitReserveRetryResult = await capturePayloadWithRequiredMaxTokensRetry(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'dynamic-coder',
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/dynamic-coder',
  );
  assert.equal(implicitReserveRetryResult.payloads.length, 1);
  assert.equal(implicitReserveRetryResult.payloads[0]?.max_tokens, 50000);
  assert.equal(
    readAttachedTokenUsage(implicitReserveRetryResult.response)?.outputBuffer,
    50000,
  );
  console.log('PASS 默认输出上限会写入首次请求的 max_tokens 与 outputBuffer');

  const positiveOutputResult = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
    {
      modelOptions: {
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal(positiveOutputResult.payload.max_tokens, 12800);
  assert.equal('top_p' in positiveOutputResult.payload, false);
  assert.equal('temperature' in positiveOutputResult.payload, false);
  assert.equal(readAttachedTokenUsage(positiveOutputResult.response)?.outputBuffer, 12800);
  console.log('PASS chat-completions 在未配置 temperature/topP 时默认未发送 temperature/top_p，但会发送 max_tokens');

  const positiveTopPResult = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
    {
      modelOptions: {
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal('top_p' in positiveTopPResult.payload, false);
  console.log('PASS chat-completions 当前配置路径省略 top_p');

  const modelZeroTopPResult = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
  );
  assert.equal('top_p' in modelZeroTopPResult.payload, false);
  console.log('PASS chat-completions 模型显式 topP=0 时会覆盖供应商默认值并省略 top_p');

  const responsesDefaultTopPResult = await captureOpenAIResponsesPayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
  );
  assert.equal('temperature' in responsesDefaultTopPResult, false);
  assert.equal('instructions' in responsesDefaultTopPResult, false);
  assert.equal('top_p' in responsesDefaultTopPResult, false);
  console.log('PASS responses 默认未发送 temperature/instructions，且在未配置 topP 时未发送 top_p');

  const responsesPositiveTopPResult = await captureOpenAIResponsesPayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,

        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
  );
  assert.equal('temperature' in responsesPositiveTopPResult, false);
  assert.equal('top_p' in responsesPositiveTopPResult, false);
  console.log('PASS responses 当前配置路径省略 top_p');

  const responsesSystemPromptResult = await captureOpenAIResponsesPayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
    [
      {
        role: 3,
        content: [{ value: 'system policy' }],
      },
      {
        role: 'user',
        content: [{ value: 'reply with ok' }],
      },
    ],
  );
  assert.equal('instructions' in responsesSystemPromptResult, false);
  assert.deepEqual(
    (responsesSystemPromptResult.input as Array<{ role?: string }>).map((item) => item.role),
    ['system', 'user'],
  );
  console.log('PASS responses 会把 system 消息保留在 input 中，未发送 instructions');

  const responsesFriendlyPersonalityResult = await captureOpenAIResponsesPayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
    [
      {
        role: 'user',
        content: [{ value: 'reply with ok' }],
      },
    ],
    {
      modelOptions: {
        temperature: 1,
        personality: 'friendly',
      },
    },
  );
  assert.equal('temperature' in responsesFriendlyPersonalityResult, false);
  assert.equal('instructions' in responsesFriendlyPersonalityResult, false);
  console.log('PASS responses 忽略 Personality 与 temperature，未发送 instructions');

  const unwrappedOpenAIChatResult = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: true, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
    {
      modelOptions: {
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal('temperature' in unwrappedOpenAIChatResult.payload, false);
  assert.equal('top_p' in unwrappedOpenAIChatResult.payload, false);
  assert.equal('thinking' in unwrappedOpenAIChatResult.payload, false);
  assert.equal('reasoning_effort' in unwrappedOpenAIChatResult.payload, true);
  assert.equal(unwrappedOpenAIChatResult.payload.max_tokens, 12800);
  console.log('PASS chat-completions 仍保留 reasoning_effort 与 max_tokens，但未发送 thinking 与其它增强字段');

  for (const locale of ['zh-CN', 'en-US']) {
    const localeResult = await capturePayload(
      [
        {
          useModelsEndpoint: false,
          name: 'Vendor',
          baseUrl: 'https://example.test/v1',
          defaultApiStyle: 'chat-completions',
          defaultVision: false,
          models: [{ name: 'coder', contextWindow: 64000, maxInputTokens: 51200, maxOutputTokens: 12800, contextBudget: { inputTokens: 51200, outputTokens: 12800 } }],
        },
      ],
      'Vendor/coder',
      { locale },
    );
    const messages = localeResult.payload.messages as Array<{ role: string; content: string }>;
    assert.ok(messages.some((message) => message.role === 'system' && message.content.includes(`Use ${locale}`)));
  }
  console.log('PASS coding-plans.locale 的中文和英文 enum 值会加入自然语言 system 指令');

  const unwrappedResponsesPayload = await captureOpenAIResponsesPayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,

        models: [
          {
            name: 'coder',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/coder',
    [
      {
        role: 3,
        content: [{ value: 'system policy' }],
      },
      {
        role: 'user',
        content: [{ value: 'reply with ok' }],
      },
    ],
    {
      modelOptions: {
        thinkingEffort: 'high',
        personality: 'friendly',
      },
    },
  );
  assert.equal('instructions' in unwrappedResponsesPayload, false);
  assert.equal('top_p' in unwrappedResponsesPayload, false);
  assert.equal(unwrappedResponsesPayload.max_output_tokens, 12800);
  assert.deepEqual(unwrappedResponsesPayload.reasoning, { effort: 'high', summary: 'auto' });
  assert.deepEqual(
    (unwrappedResponsesPayload.input as Array<{ role?: string }>).map((item) => item.role),
    ['system', 'user'],
  );
  console.log('PASS responses 保留 system、reasoning 与 max_output_tokens，并省略其它增强字段');
}

async function runGenericProviderMultimodalPayloadTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const vscode = require('vscode') as {
    LanguageModelTextPart: new (value: string) => { value: string };
    LanguageModelDataPart: new (data: Uint8Array, mimeType: string) => { data: Uint8Array; mimeType: string };
  };
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  async function capturePayload(
    apiStyle: 'chat-completions' | 'responses' | 'messages',
  ): Promise<Record<string, unknown>> {
    activeState = createStaticVendorState([
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: apiStyle,
        defaultVision: true,
        models: [
          {
            name: 'vision-coder',
            apiStyle,
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: true },
          },
        ],
      },
    ]);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: number; content: unknown[] }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[] };
      }): Promise<unknown>;
      dispose(): void;
    };

    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const body =
        apiStyle === 'responses'
          ? {
              id: 'resp_test',
              output: [
                {
                  type: 'message',
                  role: 'assistant',
                  content: [{ type: 'output_text', text: 'ok' }],
                },
              ],
            }
          : apiStyle === 'messages'
            ? {
                id: 'msg_test',
                role: 'assistant',
                content: [{ type: 'text', text: 'ok' }],
              }
            : {
                id: 'chatcmpl_test',
                created: 0,
                model: 'vision-coder',
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: 'ok' },
                    finish_reason: 'stop',
                  },
                ],
              };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      });
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      await provider.sendRequest({
        modelId: 'Vendor/vision-coder',
        messages: [
          {
            role: 1,
            content: [
              new vscode.LanguageModelTextPart('describe this image'),
              new vscode.LanguageModelDataPart(new Uint8Array([1, 2, 3]), 'image/png'),
            ],
          },
        ],
        capabilities: { toolCalling: false, imageInput: true },
        options: { tools: [] },
      });
      assert.ok(payload);
      return payload;
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }

  const openAIChatPayload = await capturePayload('chat-completions');
  const openAIChatMessages = openAIChatPayload.messages as Array<{ content: Array<Record<string, unknown>> }>;
  assert.equal(openAIChatMessages[0]?.content[0]?.type, 'text');
  assert.equal(openAIChatMessages[0]?.content[1]?.type, 'image_url');
  assert.deepEqual(openAIChatMessages[0]?.content[1]?.image_url, { url: 'data:image/png;base64,AQID' });
  console.log('PASS chat-completions 会把 LanguageModelDataPart 图片转成 image_url');

  const openAIResponsesPayload = await capturePayload('responses');
  const responsesInput = openAIResponsesPayload.input as Array<{ content: Array<Record<string, unknown>> }>;
  assert.equal(responsesInput[0]?.content[0]?.type, 'input_text');
  assert.equal(responsesInput[0]?.content[1]?.type, 'input_image');
  assert.equal(responsesInput[0]?.content[1]?.image_url, 'data:image/png;base64,AQID');
  console.log('PASS responses 会把 LanguageModelDataPart 图片转成 input_image');

  const anthropicPayload = await capturePayload('messages');
  const anthropicMessages = anthropicPayload.messages as Array<{ content: Array<Record<string, unknown>> }>;
  assert.equal(anthropicMessages[0]?.content[0]?.type, 'text');
  assert.deepEqual(anthropicMessages[0]?.content[1], {
    type: 'image',
    source: {
      type: 'base64',
      media_type: 'image/png',
      data: 'AQID',
    },
  });
  console.log('PASS anthropic 会把 LanguageModelDataPart 图片转成 base64 image block');

  // Test: PNG data with wrong image/jpeg mimeType gets corrected
  {
    // PNG magic bytes followed by some data
    const pngData = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    activeState = createStaticVendorState([
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://api.example.test/v1',
        defaultApiStyle: 'messages',
        defaultVision: true,
        models: [
          {
            name: 'vision-coder',
            apiStyle: 'messages',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: true },
          },
        ],
      },
    ]);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: number; content: unknown[] }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[] };
      }): Promise<unknown>;
      dispose(): void;
    };

    let mismatchPayload: Record<string, unknown> | undefined;
    const savedFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      mismatchPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const body = {
        id: 'msg_test',
        role: 'assistant',
        content: [{ type: 'text', text: 'ok' }],
      };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      await provider.sendRequest({
        modelId: 'Vendor/vision-coder',
        messages: [
          {
            role: 1,
            content: [
              new vscode.LanguageModelTextPart('describe this image'),
              // Deliberately wrong mimeType: image/jpeg for PNG data
              new vscode.LanguageModelDataPart(pngData, 'image/jpeg'),
            ],
          },
        ],
        capabilities: { toolCalling: false, imageInput: true },
        options: { tools: [] },
      });
      assert.ok(mismatchPayload);
      const msgs = mismatchPayload.messages as Array<{ content: Array<Record<string, unknown>> }>;
      const imageBlock = msgs[0]?.content[1] as { source: { media_type: string } };
      assert.equal(
        imageBlock.source.media_type,
        'image/png',
        'PNG data with wrong image/jpeg mimeType should be corrected to image/png',
      );
      console.log('PASS anthropic mimeType 不匹配时根据 magic bytes 修正为实际图片格式');
    } finally {
      globalThis.fetch = savedFetch;
      provider.dispose();
      configStore.dispose();
    }
  }
}

async function runGenericProviderThinkingEffortTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  assert.equal(resolveAnthropicThinkingBudgetTokens('low', 16000), 1024);
  assert.equal(resolveAnthropicThinkingBudgetTokens('medium', 16000), 4096);
  assert.equal(resolveAnthropicThinkingBudgetTokens('high', 16000), 8192);
  assert.equal(resolveAnthropicThinkingBudgetTokens('xhigh', 16000), 12288);
  assert.equal(resolveAnthropicThinkingBudgetTokens('max', 16000), 15999);
  assert.equal(resolveAnthropicThinkingBudgetTokens('max', 12800), 12799);
  assert.equal(resolveAnthropicThinkingBudgetTokens(undefined, 16000), 15999);
  console.log('PASS anthropic thinking budget 会按 effort 映射，并始终小于 max_tokens');

  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  function readInitHeaders(init?: RequestInit): Record<string, string> {
    const raw = init?.headers;
    if (!raw) {
      return {};
    }
    if (Array.isArray(raw)) {
      return Object.fromEntries(raw.map(([key, value]) => [key.toLowerCase(), String(value)]));
    }
    if (typeof Headers !== 'undefined' && raw instanceof Headers) {
      const result: Record<string, string> = {};
      raw.forEach((value, key) => {
        result[key.toLowerCase()] = value;
      });
      return result;
    }
    return Object.fromEntries(
      Object.entries(raw as Record<string, string>).map(([key, value]) => [key.toLowerCase(), String(value)]),
    );
  }

  async function captureRequest(
    vendors: VendorRecord[],
    modelId: string,
    options?: { modelOptions?: Record<string, unknown> },
  ): Promise<{ payload: Record<string, unknown>; headers: Record<string, string> }> {
    activeState = createStaticVendorState(vendors);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: string; content: Array<{ value: string }> }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[]; modelOptions?: Record<string, unknown> };
      }): Promise<unknown>;
      dispose(): void;
    };

    let payload: Record<string, unknown> | undefined;
    let headers: Record<string, string> = {};
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      headers = readInitHeaders(init);
      const requestUrl = String(url);
      const isResponsesPayload = requestUrl.includes('/responses');
      const isAnthropicPayload = requestUrl.includes('/messages');

      if (isResponsesPayload) {
        return new Response(
          JSON.stringify({
            id: 'resp_reasoning',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [
                  {
                    type: 'output_text',
                    text: 'ok',
                  },
                ],
              },
            ],
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              total_tokens: 2,
            },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          },
        );
      }

      if (isAnthropicPayload) {
        return new Response(
          JSON.stringify({
            id: 'msg_reasoning',
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: 'ok',
              },
            ],
            stop_reason: 'end_turn',
            usage: {
              input_tokens: 1,
              output_tokens: 1,
            },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          },
        );
      }

      return new Response(
        JSON.stringify({
          id: 'chat_reasoning',
          created: 0,
          model: 'reasoner',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'ok',
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 1,
            completion_tokens: 1,
            total_tokens: 2,
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      await provider.sendRequest({
        modelId,
        messages: [
          {
            role: 'user',
            content: [{ value: 'reply with ok' }],
          },
        ],
        capabilities: { toolCalling: false, imageInput: false },
        options: { tools: [], ...options },
      });
      assert.ok(payload);
      return {
        payload,
        headers,
      };
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }

  async function capturePayload(
    vendors: VendorRecord[],
    modelId: string,
    options?: { modelOptions?: Record<string, unknown> },
  ): Promise<Record<string, unknown>> {
    const captured = await captureRequest(vendors, modelId, options);
    return captured.payload;
  }

  async function captureOpenAIResponsesReasoningFallbackPayloads(): Promise<Record<string, unknown>[]> {
    activeState = createStaticVendorState([
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ]);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: string; content: Array<{ value: string }> }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options?: { tools?: unknown[]; modelOptions?: Record<string, unknown> };
      }): Promise<unknown>;
      dispose(): void;
    };

    const payloads: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      payloads.push(payload);
      if (payloads.length === 1) {
        return new Response(
          JSON.stringify({
            detail: 'Unsupported parameter: reasoning',
          }),
          {
            status: 400,
            headers: {
              'content-type': 'application/json',
            },
          },
        );
      }

      return new Response(
        JSON.stringify({
          id: 'resp_reasoning',
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text: 'ok',
                },
              ],
            },
          ],
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            total_tokens: 2,
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
        vendorName: string,
      ) => (vendorName === 'Vendor' ? 'configured' : '');
      await provider.refreshModels();
      const request = {
        modelId: 'Vendor/reasoner',
        messages: [
          {
            role: 'user',
            content: [{ value: 'reply with ok' }],
          },
        ],
        capabilities: { toolCalling: false, imageInput: false },
        options: {
          tools: [],
          modelOptions: {
            thinkingEffort: 'high',
          },
        },
      };
      try {
        await provider.sendRequest(request);
      } catch {
        // Unsupported reasoning is not retried; the first request fails as-is.
      }
      return payloads;
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }

  const openAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'none',
      },
    },
  );
  assert.deepEqual(openAIChatPayload.thinking, { type: 'disabled' });
  assert.equal('reasoning_effort' in openAIChatPayload, false);
  console.log('PASS chat-completions 在请求级 none 模式下会发送 thinking.disabled 且省略 reasoning_effort');

  const defaultThinkingOpenAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingType: 'default',
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal('thinking' in defaultThinkingOpenAIChatPayload, false);
  assert.equal(defaultThinkingOpenAIChatPayload.reasoning_effort, 'high');
  assert.equal(defaultThinkingOpenAIChatPayload.max_tokens, 12800);
  console.log('PASS chat-completions 在请求级 thinkingType=default 时未发送 thinking 参数');

  const vscodeResolvedDefaultThinkingOpenAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingType: 'default',
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal('thinking' in vscodeResolvedDefaultThinkingOpenAIChatPayload, false);
  assert.equal(vscodeResolvedDefaultThinkingOpenAIChatPayload.reasoning_effort, 'high');
  console.log('PASS chat-completions 在 VS Code 注入 schema 默认 thinkingType=default 时未发送 thinking 参数');

  const enabledThinkingOpenAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingType: 'enabled',
        thinkingEffort: 'high',
      },
    },
  );
  assert.deepEqual(enabledThinkingOpenAIChatPayload.thinking, { type: 'enabled' });
  assert.equal(enabledThinkingOpenAIChatPayload.reasoning_effort, 'high');
  console.log('PASS chat-completions 在请求级 thinkingType=enabled 时发送 thinking.enabled 与 reasoning_effort');

  for (const thinkingEffort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
    const overriddenOpenAIChatPayload = await capturePayload(
      [
        {
          useModelsEndpoint: false,
          name: 'Vendor',
          baseUrl: 'https://example.test/v1',
          defaultApiStyle: 'chat-completions',
          defaultVision: false,
          models: [
            {
              name: 'reasoner',
              contextWindow: 64000,
              maxInputTokens: 51200,
              maxOutputTokens: 12800,
              contextBudget: { inputTokens: 51200, outputTokens: 12800 },

              capabilities: { tools: false, vision: false },
            },
          ],
        },
      ],
      'Vendor/reasoner',
      {
        modelOptions: {
          thinkingEffort,
        },
      },
    );
    assert.equal('thinking' in overriddenOpenAIChatPayload, false);
    assert.equal(overriddenOpenAIChatPayload.reasoning_effort, thinkingEffort);
    assert.equal(overriddenOpenAIChatPayload.max_tokens, 12800);
  }
  console.log('PASS 请求级 thinkingEffort 可驱动 chat-completions 的 reasoning_effort，默认未发送 thinking');

  const copilotAliasOpenAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        reasoningEffort: 'high',
      },
    },
  );
  assert.equal('thinking' in copilotAliasOpenAIChatPayload, false);
  assert.equal(copilotAliasOpenAIChatPayload.reasoning_effort, 'high');
  console.log('PASS chat-completions 会把 Copilot 风格 reasoningEffort 当作 thinkingEffort');

  const copilotDisableThinkingOpenAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingType: 'default',
        thinkingEffort: 'high',
        [ENABLE_THINKING_OPTION_KEY]: false,
      },
    },
  );
  assert.deepEqual(copilotDisableThinkingOpenAIChatPayload.thinking, { type: 'disabled' });
  assert.equal('reasoning_effort' in copilotDisableThinkingOpenAIChatPayload, false);
  assert.equal(ENABLE_THINKING_OPTION_KEY in copilotDisableThinkingOpenAIChatPayload, false);
  console.log('PASS chat-completions 会让 Copilot _enableThinking=false 覆盖 schema 默认 thinkingType=default');

  const explicitEnabledKeepsThinkingOpenAIChatPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingType: 'enabled',
        thinkingEffort: 'high',
        [ENABLE_THINKING_OPTION_KEY]: false,
      },
    },
  );
  assert.deepEqual(explicitEnabledKeepsThinkingOpenAIChatPayload.thinking, { type: 'enabled' });
  assert.equal(explicitEnabledKeepsThinkingOpenAIChatPayload.reasoning_effort, 'high');
  assert.equal(ENABLE_THINKING_OPTION_KEY in explicitEnabledKeepsThinkingOpenAIChatPayload, false);
  console.log('PASS chat-completions 未用 _enableThinking=false 覆盖显式 thinkingType=enabled');

  const overriddenTemperaturePayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'reasoner',

            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        temperature: '1',
      },
    },
  );
  assert.equal('temperature' in overriddenTemperaturePayload, false);
  console.log('PASS 请求级 temperature 不会写入上游 payload');

  const requestInheritedTemperaturePayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'reasoner',

            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        temperature: 'inherit',
      },
    },
  );
  assert.equal('temperature' in requestInheritedTemperaturePayload, false);
  console.log('PASS 请求级 temperature=inherit 也不会写入上游 payload');

  const inheritedModelTemperaturePayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'reasoner',

            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
  );
  assert.equal('temperature' in inheritedModelTemperaturePayload, false);
  console.log('PASS 模型级 temperature=inherit 也不会写入上游 payload');

  const omittedTemperaturePayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,

        models: [
          {
            name: 'reasoner',

            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        temperature: 'none',
      },
    },
  );
  assert.equal('temperature' in omittedTemperaturePayload, false);
  console.log('PASS 请求级 temperature=none 会省略 temperature 参数');

  const openAIResponsesPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'high',
      },
    },
  );
  assert.deepEqual(openAIResponsesPayload.reasoning, { effort: 'high', summary: 'auto' });
  assert.equal(openAIResponsesPayload.max_output_tokens, 12800);
  assert.equal('thinking' in openAIResponsesPayload, false);
  assert.equal('reasoning_effort' in openAIResponsesPayload, false);
  assert.equal('temperature' in openAIResponsesPayload, false);
  assert.equal('instructions' in openAIResponsesPayload, false);
  console.log('PASS responses 会按请求级 thinkingEffort 发送 reasoning.effort+summary，且未发送 instructions');

  for (const reasoningSummary of ['concise', 'detailed'] as const) {
    const summaryPayload = await capturePayload(
      [
        {
          useModelsEndpoint: false,
          name: 'Vendor',
          baseUrl: 'https://example.test/v1',
          defaultApiStyle: 'responses',
          defaultVision: false,
          models: [
            {
              name: 'reasoner',
              contextWindow: 64000,
              maxInputTokens: 51200,
              maxOutputTokens: 12800,
              contextBudget: { inputTokens: 51200, outputTokens: 12800 },
              capabilities: { tools: false, vision: false },
            },
          ],
        },
      ],
      'Vendor/reasoner',
      {
        modelOptions: {
          thinkingEffort: 'high',
          reasoningSummary,
        },
      },
    );
    assert.deepEqual(summaryPayload.reasoning, { effort: 'high', summary: reasoningSummary });
  }
  console.log('PASS responses 会按请求级 reasoningSummary 发送 reasoning.summary');

  const omittedSummaryPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'high',
        reasoningSummary: 'none',
      },
    },
  );
  assert.deepEqual(omittedSummaryPayload.reasoning, { effort: 'high' });
  console.log('PASS responses 在 reasoningSummary=none 时省略 reasoning.summary');

  const copilotAliasOpenAIResponsesPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        reasoningEffort: 'max',
      },
    },
  );
  assert.deepEqual(copilotAliasOpenAIResponsesPayload.reasoning, { effort: 'max', summary: 'auto' });
  console.log('PASS responses 会把 Copilot 风格 reasoningEffort 当作 thinkingEffort');

  const copilotDisableOpenAIResponsesPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'max',
        [ENABLE_THINKING_OPTION_KEY]: false,
      },
    },
  );
  assert.equal('reasoning' in copilotDisableOpenAIResponsesPayload, false);
  assert.equal(ENABLE_THINKING_OPTION_KEY in copilotDisableOpenAIResponsesPayload, false);
  console.log('PASS responses 会让 Copilot _enableThinking=false 省略 reasoning');

  const unsupportedOpenAIResponsesEffortPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            apiStyle: 'responses',
            maxInputTokens: 32000,
            maxOutputTokens: 16000,
            supportsReasoningEffort: ['xhigh'],
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal('reasoning' in unsupportedOpenAIResponsesEffortPayload, false);
  console.log('PASS supportsReasoningEffort 会阻止未声明支持的 responses effort 下发');

  const nonStreamingOpenAIResponsesPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            maxInputTokens: 32000,
            maxOutputTokens: 16000,
            streaming: false,
            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'xhigh',
      },
    },
  );
  assert.equal(nonStreamingOpenAIResponsesPayload.stream, false);
  console.log('PASS streaming=false 会让 responses 走非流式请求');

  const responsesReasoningFallbackPayloads = await captureOpenAIResponsesReasoningFallbackPayloads();
  assert.equal(responsesReasoningFallbackPayloads.length, 1);
  assert.deepEqual(responsesReasoningFallbackPayloads[0].reasoning, { effort: 'high', summary: 'auto' });
  console.log('PASS responses 遇到 reasoning 参数兼容受限时未去掉 reasoning 重试');

  const openAIResponsesXhighPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'xhigh',
      },
    },
  );
  assert.deepEqual(openAIResponsesXhighPayload.reasoning, { effort: 'xhigh', summary: 'auto' });
  assert.equal('thinking' in openAIResponsesXhighPayload, false);
  assert.equal('reasoning_effort' in openAIResponsesXhighPayload, false);
  console.log('PASS responses 会按请求级 thinkingEffort=xhigh 发送 reasoning.effort=xhigh + summary');

  const openAIResponsesMaxPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'max',
      },
    },
  );
  assert.deepEqual(openAIResponsesMaxPayload.reasoning, { effort: 'max', summary: 'auto' });
  console.log('PASS responses 会按请求级 thinkingEffort=max 发送 reasoning.effort=max + summary');

  const unwrappedOpenAIResponsesPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'responses',
        defaultVision: false,

        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'xhigh',
        personality: 'friendly',
      },
    },
  );
  assert.deepEqual(unwrappedOpenAIResponsesPayload.reasoning, { effort: 'xhigh', summary: 'auto' });
  assert.equal(unwrappedOpenAIResponsesPayload.max_output_tokens, 12800);
  assert.equal('top_p' in unwrappedOpenAIResponsesPayload, false);
  assert.equal('instructions' in unwrappedOpenAIResponsesPayload, false);
  console.log('PASS responses 仍保留 reasoning 与 max_output_tokens，但未发送 top_p/instructions');

  const anthropicPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'xhigh',
        thinkingType: true,
      },
    },
  );
  assert.deepEqual(anthropicPayload.thinking, {
    type: 'enabled',
    budget_tokens: resolveAnthropicThinkingBudgetTokens('xhigh', 12800),
    display: 'summarized',
  });
  assert.deepEqual(anthropicPayload.output_config, { effort: 'xhigh' });
  console.log('PASS anthropic 会按请求级 thinking 开关与 effort 发送 enabled thinking budget 和 output_config.effort');

  const copilotAliasAnthropicPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        reasoningEffort: 'high',
        thinkingType: 'think',
      },
    },
  );
  assert.deepEqual(copilotAliasAnthropicPayload.thinking, {
    type: 'enabled',
    budget_tokens: resolveAnthropicThinkingBudgetTokens('high', 12800),
    display: 'summarized',
  });
  assert.deepEqual(copilotAliasAnthropicPayload.output_config, { effort: 'high' });
  console.log('PASS anthropic 会把 Copilot 风格 reasoningEffort 当作 effort 并映射 thinking budget');

  const anthropicMaxEffortPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'max',
        thinkingType: 'think',
      },
    },
  );
  assert.deepEqual(anthropicMaxEffortPayload.thinking, {
    type: 'enabled',
    budget_tokens: resolveAnthropicThinkingBudgetTokens('max', 12800),
    display: 'summarized',
  });
  assert.deepEqual(anthropicMaxEffortPayload.output_config, { effort: 'max' });
  console.log('PASS anthropic effort=max 会发送 enabled thinking，并把 budget_tokens 限制在 max_tokens 以内');

  const copilotDisableAnthropicPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'high',
        thinkingType: 'think',
        [ENABLE_THINKING_OPTION_KEY]: false,
      },
    },
  );
  assert.deepEqual(copilotDisableAnthropicPayload.thinking, { type: 'disabled' });
  assert.deepEqual(copilotDisableAnthropicPayload.output_config, { effort: 'high' });
  assert.equal(ENABLE_THINKING_OPTION_KEY in copilotDisableAnthropicPayload, false);
  console.log('PASS anthropic 会让 Copilot _enableThinking=false 覆盖 schema 默认 thinkingType=think');

  const copilotEnableThinkingNoopAnthropicPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'high',
        [ENABLE_THINKING_OPTION_KEY]: true,
      },
    },
  );
  assert.equal('thinking' in copilotEnableThinkingNoopAnthropicPayload, false);
  assert.deepEqual(copilotEnableThinkingNoopAnthropicPayload.output_config, { effort: 'high' });
  assert.equal(ENABLE_THINKING_OPTION_KEY in copilotEnableThinkingNoopAnthropicPayload, false);
  console.log('PASS anthropic 不会用 _enableThinking=true 强开 thinking');

  const anthropicThinkingDisabledPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'low',
        thinkingType: false,
      },
    },
  );
  assert.deepEqual(anthropicThinkingDisabledPayload.thinking, { type: 'disabled' });
  assert.deepEqual(anthropicThinkingDisabledPayload.output_config, { effort: 'low' });
  console.log('PASS anthropic thinking=false 会发送 disabled thinking 且保留独立 effort');

  const unwrappedAnthropicPayload = await capturePayload(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',

        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'low',
        thinkingType: false,
      },
    },
  );
  assert.equal(unwrappedAnthropicPayload.max_tokens, 12800);
  assert.equal('temperature' in unwrappedAnthropicPayload, false);
  assert.deepEqual(unwrappedAnthropicPayload.thinking, { type: 'disabled' });
  assert.deepEqual(unwrappedAnthropicPayload.output_config, { effort: 'low' });
  console.log('PASS anthropic 仍保留 thinking/effort，但省略其它增强字段');

  const anthropicAuthRequest = await captureRequest(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/anthropic/v1',
        defaultApiStyle: 'messages',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        effort: 'high',
      },
    },
  );
  assert.equal(anthropicAuthRequest.headers['x-api-key'], 'configured');
  assert.equal(anthropicAuthRequest.headers['anthropic-version'], '2023-06-01');
  assert.equal('authorization' in anthropicAuthRequest.headers, false);
  console.log('PASS anthropic 请求头只发送 x-api-key 与 anthropic-version，不发送 Authorization');

  const openAIChatAuthRequest = await captureRequest(
    [
      {
        useModelsEndpoint: false,
        name: 'Vendor',
        baseUrl: 'https://example.test/v1',
        defaultApiStyle: 'chat-completions',
        defaultVision: false,
        models: [
          {
            name: 'reasoner',
            contextWindow: 64000,
            maxInputTokens: 51200,
            maxOutputTokens: 12800,
            contextBudget: { inputTokens: 51200, outputTokens: 12800 },

            capabilities: { tools: false, vision: false },
          },
        ],
      },
    ],
    'Vendor/reasoner',
    {
      modelOptions: {
        thinkingEffort: 'high',
      },
    },
  );
  assert.equal(openAIChatAuthRequest.headers.authorization, 'Bearer configured');
  assert.equal('x-api-key' in openAIChatAuthRequest.headers, false);
  console.log('PASS chat-completions 请求头只发送 Authorization Bearer，未发送 x-api-key');
}

async function runGenericProviderAnthropicSamplingCompatibilityTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/anthropic/v1',
      defaultApiStyle: 'messages',

      defaultVision: false,
      models: [
        {
          name: 'coder',

          capabilities: { tools: false, vision: false },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: Array<{ value: string }> }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<unknown>;
    dispose(): void;
  };

  let payload: Record<string, unknown> | undefined;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        id: 'msg_test',
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'ok',
          },
        ],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 4,
          output_tokens: 2,
        },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');
    await provider.refreshModels();
    await provider.sendRequest({
      modelId: 'Vendor/coder',
      messages: [
        {
          role: 'user',
          content: [{ value: 'reply with ok' }],
        },
      ],
      capabilities: { toolCalling: false, imageInput: false },
      options: { tools: [] },
    });

    assert.ok(payload);
  assert.equal('temperature' in payload, false);
  assert.equal(payload.max_tokens, 50000);
  assert.equal('top_p' in payload, false);
  console.log('PASS anthropic 请求发送必需 max_tokens，但不发送 temperature 与 top_p');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderAnthropicStreamFallbackTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/anthropic/v1',
      defaultApiStyle: 'messages',
      defaultVision: false,
      models: [
        {
          name: 'coder',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

          capabilities: { tools: true, vision: false },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: Array<{ value: string }> }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<{ text: AsyncIterable<string> }>;
    dispose(): void;
  };

  const payloads: Record<string, unknown>[] = [];
  let callCount = 0;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    payloads.push(payload);
    callCount += 1;

    if (callCount === 1) {
      const sseBody = [
        'event: message_start',
        `data: ${JSON.stringify({
          type: 'message_start',
          message: {
            id: 'msg_stream',
            type: 'message',
            role: 'assistant',
            model: 'coder',
            content: [],
            usage: {
              input_tokens: 11,
              output_tokens: 2,
            },
          },
        })}`,
        '',
        'event: content_block_start',
        `data: ${JSON.stringify({
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: 'toolu_stream',
            name: 'read_file',
          },
        })}`,
        '',
        'event: content_block_delta',
        `data: ${JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'input_json_delta',
            partial_json: '{1}',
          },
        })}`,
        '',
        'event: message_delta',
        `data: ${JSON.stringify({
          type: 'message_delta',
          delta: {
            stop_reason: 'tool_use',
          },
          usage: {
            input_tokens: 11,
            output_tokens: 2,
          },
        })}`,
        '',
        'data: [DONE]',
        '',
      ].join('\n');

      return new Response(sseBody, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
        },
      });
    }

    return new Response(
      JSON.stringify({
        id: 'msg_fallback',
        type: 'message',
        role: 'assistant',
        model: 'coder',
        content: [
          {
            type: 'text',
            text: 'fallback answer',
          },
        ],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 13,
          output_tokens: 4,
        },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');
    await provider.refreshModels();
    const firstResponse = await provider.sendRequest({
      modelId: 'Vendor/coder',
      messages: [
        {
          role: 'user',
          content: [{ value: 'read the file' }],
        },
      ],
      capabilities: { toolCalling: true, imageInput: false },
      options: { tools: [] },
    });
    const textChunks: string[] = [];
    for await (const chunk of firstResponse.text) {
      textChunks.push(chunk);
    }

    const secondResponse = await provider.sendRequest({
      modelId: 'Vendor/coder',
      messages: [
        {
          role: 'user',
          content: [{ value: 'read the file again' }],
        },
      ],
      capabilities: { toolCalling: true, imageInput: false },
      options: { tools: [] },
    });
    const secondTextChunks: string[] = [];
    for await (const chunk of secondResponse.text) {
      secondTextChunks.push(chunk);
    }

    assert.equal(payloads.length, 2);
    assert.equal(payloads[0]?.stream, true);
    assert.equal(payloads[1]?.stream, true);
    assert.deepEqual(textChunks, []);
    assert.deepEqual(secondTextChunks, ['fallback answer']);
    console.log('PASS anthropic 流式 malformed tool 参数不会触发非流式回退');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderAnthropicStreamErrorEventTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/anthropic/v1',
      defaultApiStyle: 'messages',
      defaultVision: false,
      models: [
        {
          name: 'coder',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

          capabilities: { tools: true, vision: false },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: Array<{ value: string }> }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<{ text: AsyncIterable<string> }>;
    dispose(): void;
  };
  const payloads: Record<string, unknown>[] = [];

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    payloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    const sseBody = [
      'event: error',
      `data: ${JSON.stringify({
        type: 'error',
        error: {
          type: 'overloaded_error',
          message: 'model overloaded',
        },
        request_id: 'req_stream_error',
      })}`,
      '',
      'data: [DONE]',
      '',
    ].join('\n');

    return new Response(sseBody, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
      },
    });
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');
    await provider.refreshModels();
    const response = await provider.sendRequest({
      modelId: 'Vendor/coder',
      messages: [
        {
          role: 'user',
          content: [{ value: 'hello' }],
        },
      ],
      capabilities: { toolCalling: true, imageInput: false },
      options: { tools: [] },
    });

    await assert.rejects(
      async () => {
        for await (const chunk of response.text) {
          void chunk;
          // consume stream
        }
      },
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /requestFailed/);
        assert.doesNotMatch(message, /emptyModelResponse/);
        return true;
      },
    );

    const secondResponse = await provider.sendRequest({
      modelId: 'Vendor/coder',
      messages: [
        {
          role: 'user',
          content: [{ value: 'hello again' }],
        },
      ],
      capabilities: { toolCalling: true, imageInput: false },
      options: { tools: [] },
    });
    await assert.rejects(
      async () => {
        for await (const chunk of secondResponse.text) {
          void chunk;
        }
      },
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /requestFailed/);
        return true;
      },
    );
    assert.deepEqual(payloads.map((payload) => payload.stream), [true, true]);
    console.log('PASS anthropic 流式 error 事件后下一次请求仍默认使用流式');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderOpenAIReasoningContinuationTests(
  configStoreCtor: ConfigStoreCtor,
  baseProviderModule: BaseProviderModule,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const reasoningContentMimeType = (baseProviderModule as Record<string, unknown>)[
    'INTERNAL_REASONING_CONTENT_MIME_TYPE'
  ];
  if (typeof reasoningContentMimeType !== 'string') {
    throw new Error('INTERNAL_REASONING_CONTENT_MIME_TYPE is unavailable in baseProviderModule');
  }
  const vscode = require('vscode') as typeof import('vscode');
  const originalFetch = globalThis.fetch;

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/openai/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'deepseek-v4-flash',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

          capabilities: { tools: true, vision: false },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: unknown[] }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<{ stream: AsyncIterable<unknown>; text: AsyncIterable<string> }>;
    dispose(): void;
  };
  const payloads: Record<string, unknown>[] = [];

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    payloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    if (payloads.length === 1) {
      const sseBody = [
        `data: ${JSON.stringify({
          id: 'chat_reasoning_1',
          choices: [
            {
              index: 0,
              delta: {
                reasoning_content: [{ type: 'reasoning', text: 'Need the get_date tool first.' }],
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_reasoning_1',
                    type: 'function',
                    function: {
                      name: 'get_date',
                      arguments: '{}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}`,
        '',
        'data: [DONE]',
        '',
      ].join('\n');
      return new Response(sseBody, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
        },
      });
    }

    return new Response(
      JSON.stringify({
        id: 'chat_reasoning_2',
        created: 1,
        model: 'deepseek-v4-flash',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: 'done',
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 2,
          total_tokens: 22,
        },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');
    await provider.refreshModels();

    const firstResponse = await provider.sendRequest({
      modelId: 'Vendor/deepseek-v4-flash',
      messages: [
        {
          role: 'user',
          content: [{ value: 'Please call get_date first.' }],
        },
      ],
      capabilities: { toolCalling: true, imageInput: false },
      options: { tools: [] },
    });

    const firstResponseParts: unknown[] = [];
    for await (const part of firstResponse.stream) {
      firstResponseParts.push(part);
    }
    const firstResponseText: string[] = [];
    for await (const chunk of firstResponse.text) {
      firstResponseText.push(chunk);
    }

    assert.deepEqual(firstResponseText, []);
    assert.equal(firstResponseParts.length, 2);

    const reasoningPart = firstResponseParts.find(
      (part) =>
        part instanceof vscode.LanguageModelDataPart ||
        ((part as { constructor?: { name?: string } } | undefined)?.constructor?.name ?? '').includes('ThinkingPart'),
    );
    assert.ok(reasoningPart);
    if (reasoningPart instanceof vscode.LanguageModelDataPart) {
      const typedReasoningPart = reasoningPart as import('vscode').LanguageModelDataPart;
      assert.equal(typedReasoningPart.mimeType, reasoningContentMimeType);
      assert.deepEqual(JSON.parse(new TextDecoder().decode(typedReasoningPart.data)), {
        reasoning_content: 'Need the get_date tool first.',
      });
    } else {
      assert.equal((reasoningPart as { value?: unknown }).value, 'Need the get_date tool first.');
    }

    const toolCallPart = firstResponseParts.find((part) => part instanceof vscode.LanguageModelToolCallPart);
    assert.ok(toolCallPart instanceof vscode.LanguageModelToolCallPart);
    const typedToolCallPart = toolCallPart as import('vscode').LanguageModelToolCallPart;
    assert.equal(typedToolCallPart.callId, 'call_reasoning_1');
    assert.equal(typedToolCallPart.name, 'get_date');
    assert.deepEqual(typedToolCallPart.input, {});

    const roundTrippedAssistantParts = firstResponseParts.filter(
      (part) => part instanceof vscode.LanguageModelToolCallPart,
    );
    assert.equal(roundTrippedAssistantParts.length, 1);

    const secondResponse = await provider.sendRequest({
      modelId: 'Vendor/deepseek-v4-flash',
      messages: [
        {
          role: 'user',
          content: [{ value: 'Please call get_date first.' }],
        },
        {
          role: 'assistant',
          content: roundTrippedAssistantParts,
        },
        {
          role: 'user',
          content: [
            new vscode.LanguageModelToolResultPart('call_reasoning_1', [
              new vscode.LanguageModelTextPart('2026-04-27'),
            ]),
          ],
        },
      ],
      capabilities: { toolCalling: true, imageInput: false },
      options: { tools: [] },
    });

    const secondResponseText: string[] = [];
    for await (const chunk of secondResponse.text) {
      secondResponseText.push(chunk);
    }

  assert.deepEqual(secondResponseText, ['done']);
  assert.equal(payloads.length, 2);
  assert.deepEqual(payloads[1]?.messages, [
      {
        role: 'user',
        content: 'Please call get_date first.',
      },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_reasoning_1',
            type: 'function',
            function: {
              name: 'get_date',
              arguments: '{}',
            },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_reasoning_1',
        content: '2026-04-27',
      },
  ]);
  console.log('PASS chat-completions tool continuation 未回传 reasoning_content');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

function classifyLanguageModelResponsePart(part: unknown): string {
  const vscode = require('vscode') as typeof import('vscode');
  if (part instanceof vscode.LanguageModelTextPart) {
    return 'text';
  }
  if (part instanceof vscode.LanguageModelToolCallPart) {
    return 'tool';
  }
  if (part instanceof vscode.LanguageModelDataPart) {
    return 'data';
  }
  if (((part as { constructor?: { name?: string } } | undefined)?.constructor?.name ?? '').includes('ThinkingPart')) {
    return 'thinking';
  }
  return 'unknown';
}

function assertThinkingPartsBeforeText(parts: unknown[], label: string): void {
  const kinds = parts.map(classifyLanguageModelResponsePart).filter((kind) => kind === 'thinking' || kind === 'text');
  const firstText = kinds.indexOf('text');
  const lastThinking = kinds.lastIndexOf('thinking');
  assert.ok(firstText >= 0, `${label}: missing text part (${kinds.join(',')})`);
  assert.ok(lastThinking >= 0, `${label}: missing thinking part (${kinds.join(',')})`);
  assert.ok(
    lastThinking < firstText,
    `${label}: expected thinking before text, got ${kinds.join(',')}`,
  );
}

async function runGenericProviderStreamingReasoningWhitespaceTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const vscode = require('vscode') as typeof import('vscode');
  const originalFetch = globalThis.fetch;

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/openai/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'reasoner',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

          capabilities: { tools: false, vision: false },
        },
      ],
    },
  ]);

  const configStore = new configStoreCtor(createExtensionContext() as never);
  const provider = new GenericAIProvider(createExtensionContext() as never, configStore) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: Array<{ value: string }> }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<{ stream: AsyncIterable<unknown>; text: AsyncIterable<string> }>;
    dispose(): void;
  };

  globalThis.fetch = (async (): Promise<Response> => {
    const sseBody = [
      `data: ${JSON.stringify({
        id: 'chat_ws_1',
        choices: [{ index: 0, delta: { reasoning_content: 'The ' } }],
      })}`,
      '',
      `data: ${JSON.stringify({
        id: 'chat_ws_1',
        choices: [{ index: 0, delta: { reasoning_content: 'user ' } }],
      })}`,
      '',
      `data: ${JSON.stringify({
        id: 'chat_ws_1',
        choices: [{ index: 0, delta: { reasoning_content: ' asks:' } }],
      })}`,
      '',
      `data: ${JSON.stringify({
        id: 'chat_ws_1',
        choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: 'stop' }],
      })}`,
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    return new Response(sseBody, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
      },
    });
  }) as typeof globalThis.fetch;

  try {
    (configStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async () => 'configured';
    await provider.refreshModels();
    const response = await provider.sendRequest({
      modelId: 'Vendor/reasoner',
      messages: [
        {
          role: 'user',
          content: [{ value: 'hello' }],
        },
      ],
      capabilities: { toolCalling: false, imageInput: false },
      options: { tools: [] },
    });

    const reasoningChunks: string[] = [];
    const textChunks: string[] = [];
    for await (const part of response.stream) {
      if (
        part instanceof vscode.LanguageModelDataPart ||
        ((part as { constructor?: { name?: string } } | undefined)?.constructor?.name ?? '').includes('ThinkingPart')
      ) {
        if (part instanceof vscode.LanguageModelDataPart) {
          const typed = part as import('vscode').LanguageModelDataPart;
          const parsed = JSON.parse(new TextDecoder().decode(typed.data)) as { reasoning_content?: string };
          reasoningChunks.push(parsed.reasoning_content ?? '');
        } else {
          reasoningChunks.push((part as { value?: unknown }).value as string);
        }
      } else if (part instanceof vscode.LanguageModelTextPart) {
        textChunks.push(part.value);
      }
    }

    assert.equal(reasoningChunks.join(''), 'The user  asks:');
    assert.equal(textChunks.join(''), 'answer');
    console.log('PASS 流式 reasoning 增量保留词间空格（不逐块 trim）');
  } finally {
    globalThis.fetch = originalFetch;
    provider.dispose();
    configStore.dispose();
  }
}

async function runGenericProviderThinkingBeforeOutputTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const { GenericAIProvider } = genericProviderModule;
  const originalFetch = globalThis.fetch;

  async function collectStreamParts(response: { stream: AsyncIterable<unknown> }): Promise<unknown[]> {
    const parts: unknown[] = [];
    for await (const part of response.stream) {
      parts.push(part);
    }
    return parts;
  }

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/openai/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'reasoner',
          streaming: false,
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

          capabilities: { tools: false, vision: false },
        },
      ],
    },
  ]);

  const nonStreamConfigStore = new configStoreCtor(createExtensionContext() as never);
  const nonStreamProvider = new GenericAIProvider(
    createExtensionContext() as never,
    nonStreamConfigStore,
  ) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: Array<{ value: string }> }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<{ stream: AsyncIterable<unknown> }>;
    dispose(): void;
  };

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    void init;
    return new Response(
      JSON.stringify({
        id: 'chat_think_then_text',
        created: 1,
        model: 'reasoner',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              reasoning_content: 'plan first',
              content: 'hello',
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 4,
          completion_tokens: 2,
          total_tokens: 6,
        },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    );
  }) as typeof globalThis.fetch;

  try {
    (nonStreamConfigStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');
    await nonStreamProvider.refreshModels();
    const nonStreamResponse = await nonStreamProvider.sendRequest({
      modelId: 'Vendor/reasoner',
      messages: [
        {
          role: 'user',
          content: [{ value: 'hi' }],
        },
      ],
      capabilities: { toolCalling: false, imageInput: false },
      options: { tools: [] },
    });
    assertThinkingPartsBeforeText(await collectStreamParts(nonStreamResponse), 'chat-completions non-stream');
    console.log('PASS chat-completions 非流式响应先思考再输出');
  } finally {
    globalThis.fetch = originalFetch;
    nonStreamProvider.dispose();
    nonStreamConfigStore.dispose();
  }

  activeState = createStaticVendorState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/openai/v1',
      defaultApiStyle: 'chat-completions',
      defaultVision: false,
      models: [
        {
          name: 'reasoner',
          contextWindow: 64000,
          maxInputTokens: 51200,
          maxOutputTokens: 12800,
          contextBudget: { inputTokens: 51200, outputTokens: 12800 },

          capabilities: { tools: false, vision: false },
        },
      ],
    },
  ]);

  const streamConfigStore = new configStoreCtor(createExtensionContext() as never);
  const streamProvider = new GenericAIProvider(createExtensionContext() as never, streamConfigStore) as unknown as {
    refreshModels(): Promise<void>;
    sendRequest(request: {
      modelId: string;
      messages: Array<{ role: string; content: Array<{ value: string }> }>;
      capabilities: { toolCalling: boolean; imageInput: boolean };
      options?: { tools?: unknown[] };
    }): Promise<{ stream: AsyncIterable<unknown> }>;
    dispose(): void;
  };

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    void init;
    const sseBody = [
      `data: ${JSON.stringify({
        id: 'chat_think_stream',
        choices: [
          {
            index: 0,
            delta: {
              reasoning_content: 'plan first',
            },
          },
        ],
      })}`,
      '',
      `data: ${JSON.stringify({
        id: 'chat_think_stream',
        choices: [
          {
            index: 0,
            delta: {
              content: 'hello',
            },
          },
        ],
      })}`,
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    return new Response(sseBody, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
      },
    });
  }) as typeof globalThis.fetch;

  try {
    (streamConfigStore as unknown as { getApiKey(vendorName: string): Promise<string> }).getApiKey = async (
      vendorName: string,
    ) => (vendorName === 'Vendor' ? 'configured' : '');
    await streamProvider.refreshModels();
    const streamResponse = await streamProvider.sendRequest({
      modelId: 'Vendor/reasoner',
      messages: [
        {
          role: 'user',
          content: [{ value: 'hi' }],
        },
      ],
      capabilities: { toolCalling: false, imageInput: false },
      options: { tools: [] },
    });
    assertThinkingPartsBeforeText(await collectStreamParts(streamResponse), 'chat-completions stream');
    console.log('PASS chat-completions 流式响应先思考再输出，结束后停止追加思考');
  } finally {
    globalThis.fetch = originalFetch;
    streamProvider.dispose();
    streamConfigStore.dispose();
  }
}

async function runThinkingDisplayIntegrationTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
): Promise<void> {
  const vscode = require('vscode') as typeof import('vscode');
  const originalFetch = globalThis.fetch;
  const summary = '先检查 tool，再汇总';
  const responseOutput = [
    { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: summary }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] },
  ];
  const metadataBlocks = [
    { type: 'redacted_thinking', data: 'opaque_thinking' },
    { type: 'thinking', thinking: '', signature: 'opaque_signature' },
  ];
  const scenarios = [
    { apiStyle: 'responses' as const, streaming: true, deltas: true },
    { apiStyle: 'responses' as const, streaming: true, deltas: false },
    { apiStyle: 'messages' as const, streaming: true, deltas: false },
    { apiStyle: 'messages' as const, streaming: false, deltas: false },
  ];

  for (const scenario of scenarios) {
    activeState = createStaticVendorState([{
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: scenario.apiStyle,
      models: [{
        name: 'reasoner',
        streaming: scenario.streaming,
        contextWindow: 64000,
        maxInputTokens: 51200,
        maxOutputTokens: 12800,
        capabilities: { tools: true, vision: false },
      }],
    }]);
    const configStore = new configStoreCtor(createExtensionContext() as never);
    const provider = new genericProviderModule.GenericAIProvider(
      createExtensionContext() as never, configStore,
    ) as unknown as {
      refreshModels(): Promise<void>;
      sendRequest(request: {
        modelId: string;
        messages: Array<{ role: string; content: unknown[] }>;
        capabilities: { toolCalling: boolean; imageInput: boolean };
        options: { tools: unknown[] };
      }): Promise<{ stream: AsyncIterable<unknown> }>;
      dispose(): void;
    };
    const payloads: Array<{ messages: Array<{ role: string; content: unknown[] }> }> = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit): Promise<Response> => {
      payloads.push(JSON.parse(String(init?.body)));
      if (payloads.length > 1 || !scenario.streaming) {
        return new Response(JSON.stringify({
          id: 'msg_1', role: 'assistant',
          content: [...(payloads.length === 1 ? metadataBlocks : []), { type: 'text', text: '完成' }],
        }), { headers: { 'content-type': 'application/json' } });
      }
      const events: Array<Record<string, unknown>> = scenario.apiStyle === 'responses'
        ? [
          ...(scenario.deltas ? [
            { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 0, delta: '先检查 ' },
            { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 0, delta: 'tool，再汇总' },
            { type: 'response.reasoning_summary_text.done', item_id: 'rs_1', summary_index: 0, text: summary },
            { type: 'response.output_item.done', item: responseOutput[0] },
            { type: 'response.output_text.delta', delta: '完成' },
          ] : []),
          { type: 'response.completed', response: { id: 'resp_1', output: responseOutput } },
        ]
        : [
          ...metadataBlocks.flatMap((block, index) => [
            { type: 'content_block_start', index, content_block: block },
            { type: 'content_block_stop', index },
          ]),
          { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '完成' } },
          { type: 'content_block_stop', index: 2 },
          { type: 'message_stop' },
        ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;

    try {
      (configStore as unknown as { getApiKey(name: string): Promise<string> }).getApiKey = async () => 'configured';
      await provider.refreshModels();
      const request = {
        modelId: 'Vendor/reasoner',
        messages: [{ role: 'user', content: [new vscode.LanguageModelTextPart('请完成检查')] }],
        capabilities: { toolCalling: true, imageInput: false },
        options: { tools: [] },
      };
      const response = await provider.sendRequest(request);
      const parts: unknown[] = [];
      for await (const part of response.stream) {
        parts.push(part);
      }
      const text = parts.filter((part) => part instanceof vscode.LanguageModelTextPart)
        .map((part) => (part as import('vscode').LanguageModelTextPart).value).join('');
      assert.equal(text, '完成');
      const thinking = parts.filter((part) => classifyLanguageModelResponsePart(part) === 'thinking');
      if (scenario.apiStyle === 'responses') {
        assert.deepEqual(thinking.map((part) => (part as { value: string }).value),
          scenario.deltas ? ['先检查 ', 'tool，再汇总'] : [summary]);
        assertThinkingPartsBeforeText(parts, 'Responses summary');
      } else {
        assert.deepEqual(thinking, []);
        const metadata = parts.filter((part) => part instanceof vscode.LanguageModelDataPart);
        assert.equal(metadata.length, 2);
        assert.ok(metadata.every((part) =>
          (part as import('vscode').LanguageModelDataPart).mimeType ===
          'application/vnd.coding-plans.thinking-metadata+json'));

        // 模拟宿主将内部数据部件带回下一轮，验证元数据保持独立于正文。
        const continuation = await provider.sendRequest({
          ...request,
          messages: [
            ...request.messages,
            { role: 'assistant', content: parts },
            { role: 'user', content: [new vscode.LanguageModelTextPart('继续')] },
          ],
        });
        const continuationParts: unknown[] = [];
        for await (const part of continuation.stream) {
          continuationParts.push(part);
        }
        assert.ok(continuationParts.some((part) => part instanceof vscode.LanguageModelTextPart));
        assert.deepEqual(payloads[1].messages.find((message) => message.role === 'assistant')?.content, [
          ...metadataBlocks,
          { type: 'text', text: '完成' },
        ]);
      }
      console.log(`PASS 思考显示集成：${scenario.apiStyle} streaming=${scenario.streaming} deltas=${scenario.deltas}`);
    } finally {
      globalThis.fetch = originalFetch;
      provider.dispose();
      configStore.dispose();
    }
  }
}

function runStrictToolSchemaTests({ buildOpenAIResponsesToolDefinitions, restoreResponsesToolArguments }: ProtocolsModule): void {
  const leaf = { type: 'object', properties: { label: { type: 'string' }, value: { type: ['string', 'null'] } } };
  const parameters = {
    type: 'object',
    properties: {
      input: { type: ['object', 'null'], additionalProperties: true, propertyNames: { type: 'string' } },
      rows: { type: 'array', items: { anyOf: [{ $ref: '#/$defs/row' }, { type: 'null' }] } },
      choice: { oneOf: [leaf, { type: 'string' }] },
      tagged: { anyOf: [
        { type: 'object', properties: { kind: { const: 'a' }, text: { type: 'string' } } },
        { type: 'object', properties: { kind: { const: 'b' }, text: { type: ['string', 'null'] } } },
      ] },
    },
    required: ['input', 'rows'],
    propertyNames: { pattern: '^[a-z]' },
    $defs: { row: { allOf: [leaf] } },
    definitions: { named: { type: 'object', properties: { propertyNames: { type: 'string' } } } },
    examples: [{ type: 'object' }],
  };
  const definitions = [{ type: 'function' as const, function: { name: 'open_canvas', parameters } }];
  const schema = buildOpenAIResponsesToolDefinitions(definitions)![0].parameters as any;
  assert.equal('propertyNames' in schema, false);
  assert.deepEqual(schema.definitions.named.required, ['propertyNames']);
  assert.deepEqual(parameters.propertyNames, { pattern: '^[a-z]' });
  assert.deepEqual(parameters.properties.input.propertyNames, { type: 'string' });
  assert.deepEqual(schema.properties.input, {
    type: ['object', 'null'], additionalProperties: false, required: [], properties: {},
  });
  assert.equal(schema.$defs.row.allOf[0].additionalProperties, false);
  assert.deepEqual(schema.$defs.row.allOf[0].required, ['label', 'value']);
  assert.equal(schema.properties.choice.anyOf[0].oneOf[0].additionalProperties, false);
  assert.deepEqual(schema.examples, [{ type: 'object' }]);
  assert.equal(parameters.properties.input.additionalProperties, true);
  assert.deepEqual(buildOpenAIResponsesToolDefinitions(definitions, false)![0].parameters, parameters);
  const tagged = { kind: 'b', text: null };
  const args = { input: null, rows: [{ label: null, value: null }, null], choice: null, tagged };
  const calls = [{ type: 'function' as const, id: 'canvas', function: { name: 'open_canvas', arguments: JSON.stringify(args) } }];
  restoreResponsesToolArguments(calls, definitions);
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { input: null, rows: [{ value: null }, null], tagged });
  console.log('PASS Strict Schema 关闭可空对象与嵌套定义，恢复占位参数并保留原生 null');
}

function runProtocolStreamTests(protocolsModule: ProtocolsModule): void {
  const {
    readOpenAIChatMessageText,
    createOpenAIChatStreamState,
    applyOpenAIChatStreamChunk,
    finalizeOpenAIChatStreamState,
    createOpenAIResponsesStreamState,
    applyOpenAIResponsesStreamEvent,
    finalizeOpenAIResponsesStreamState,
    createAnthropicStreamState,
    applyAnthropicStreamEvent,
    finalizeAnthropicStreamState,
    toAnthropicMessages,
  } = protocolsModule;

  const openAIChatState = createOpenAIChatStreamState();
  const chatDelta = applyOpenAIChatStreamChunk(
    openAIChatState,
    {
      id: 'chat_1',
      choices: [
        {
          index: 0,
          delta: {
            content: 'hello ',
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                function: {
                  name: 'search',
                  arguments: '{',
                },
              },
            ],
          },
        },
      ],
    },
    () => 'generated_call',
  );
  applyOpenAIChatStreamChunk(
    openAIChatState,
    {
      choices: [
        {
          index: 0,
          delta: {
            content: 'world',
            tool_calls: [
              {
                index: 0,
                function: {
                  arguments: '"q":"repo"}',
                },
              },
            ],
          },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 4,
        total_tokens: 14,
      },
    },
    () => 'generated_call',
  );
  const finalizedChat = finalizeOpenAIChatStreamState(openAIChatState, () => 'generated_call');
  assert.equal(chatDelta.textDelta, 'hello ');
  assert.equal(chatDelta.toolArgumentDeltas, 1);
  assert.equal(finalizedChat.content, 'hello world');
  assert.deepEqual(finalizedChat.toolCalls, [
    {
      id: 'call_1',
      type: 'function',
      function: {
        name: 'search',
        arguments: '{"q":"repo"}',
      },
    },
  ]);
  assert.deepEqual(finalizedChat.usage, {
    prompt_tokens: 10,
    completion_tokens: 4,
    total_tokens: 14,
  });
  console.log('PASS chat-completions 流式文本与工具调用可正确累积');

  const reasoningOnlyChatState = createOpenAIChatStreamState();
  const reasoningOnlyChatDelta = applyOpenAIChatStreamChunk(
    reasoningOnlyChatState,
    {
      id: 'chatcmpl_reasoning',
      choices: [
        {
          index: 0,
          delta: {
            reasoning_content: [{ type: 'reasoning', text: 'fallback ' }],
          },
        },
      ],
    },
    () => 'generated_call',
  );
  applyOpenAIChatStreamChunk(
    reasoningOnlyChatState,
    {
      choices: [
        {
          index: 0,
          message: {
            reasoning: [{ type: 'reasoning', text: 'text' }],
          },
        },
      ],
    },
    () => 'generated_call',
  );
  const finalizedReasoningOnlyChat = finalizeOpenAIChatStreamState(reasoningOnlyChatState, () => 'generated_call');
  assert.equal(reasoningOnlyChatDelta.textDelta, '');
  assert.equal(reasoningOnlyChatDelta.reasoningDelta, 'fallback ');
  assert.equal(reasoningOnlyChatDelta.thinkingId, 'reasoning_chatcmpl_reasoning');
  assert.equal(finalizedReasoningOnlyChat.content, 'fallback text');
  assert.equal(finalizedReasoningOnlyChat.reasoningContent, 'fallback text');

  const reasoningToolCallState = createOpenAIChatStreamState();
  applyOpenAIChatStreamChunk(
    reasoningToolCallState,
    {
      choices: [
        {
          index: 0,
          delta: {
            reasoning_content: [{ type: 'reasoning', text: 'Need the tool first.' }],
            tool_calls: [
              {
                index: 0,
                id: 'call_reasoning_1',
                function: {
                  name: 'lookup',
                  arguments: '{}',
                },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
    },
    () => 'generated_call',
  );
  const finalizedReasoningToolCall = finalizeOpenAIChatStreamState(reasoningToolCallState, () => 'generated_call');
  assert.equal(finalizedReasoningToolCall.content, '');
  assert.equal(finalizedReasoningToolCall.reasoningContent, 'Need the tool first.');
  assert.deepEqual(finalizedReasoningToolCall.toolCalls, [
    {
      id: 'call_reasoning_1',
      type: 'function',
      function: {
        name: 'lookup',
        arguments: '{}',
      },
    },
  ]);

  const mixedProxyChatState = createOpenAIChatStreamState();
  applyOpenAIChatStreamChunk(
    mixedProxyChatState,
    {
      choices: [
        {
          index: 0,
          delta: {
            reasoning_content: [{ type: 'reasoning', text: 'proxy ' }],
          },
        },
      ],
    },
    () => 'generated_call',
  );
  const mixedProxyChatDelta = applyOpenAIChatStreamChunk(
    mixedProxyChatState,
    {
      choices: [
        {
          index: 0,
          message: {
            content: [{ type: 'text', text: 'reply' }],
          },
        },
      ],
    },
    () => 'generated_call',
  );
  const finalizedMixedProxyChat = finalizeOpenAIChatStreamState(mixedProxyChatState, () => 'generated_call');
  assert.equal(mixedProxyChatDelta.textDelta, 'reply');
  assert.equal(finalizedMixedProxyChat.content, 'reply');
  console.log('PASS chat-completions 可兼容代理常见的非标准 chunk 字段');

  const cacheControlChatState = createOpenAIChatStreamState();
  const cacheControlChatDelta = applyOpenAIChatStreamChunk(
    cacheControlChatState,
    {
      choices: [
        {
          index: 0,
          delta: {
            content: [
              { type: 'text', text: 'hello ' },
              { type: 'cache_control', value: '[cache_control 9 bytes]' },
            ],
          },
        },
      ],
    },
    () => 'generated_call',
  );
  const finalizedCacheControlChat = finalizeOpenAIChatStreamState(cacheControlChatState, () => 'generated_call');
  assert.equal(cacheControlChatDelta.textDelta, 'hello ');
  assert.equal(finalizedCacheControlChat.content, 'hello ');
  assert.equal(
    readOpenAIChatMessageText({
      content: [
        { type: 'text', text: 'hello ' },
        { type: 'cache_control', value: '[cache_control 9 bytes]' },
      ],
    }),
    'hello ',
  );
  console.log('PASS chat-completions 响应中的 cache_control 非文本块未泄漏到最终文本');

  const responsesState = createOpenAIResponsesStreamState();
  let generatedResponsesToolCallIds = 0;
  const generateResponsesToolCallId = () => {
    generatedResponsesToolCallIds += 1;
    return `generated_response_call_${generatedResponsesToolCallIds}`;
  };
  const responsesDelta = applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.output_text.delta',
    {
      delta: 'partial ',
    },
    generateResponsesToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.output_item.added',
    {
      output_index: 0,
      item: {
        id: 'item_1',
        type: 'function_call',
        call_id: 'resp_call',
        name: 'lookup',
        arguments: '',
      },
    },
    generateResponsesToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.function_call_arguments.delta',
    {
      item_id: 'item_1',
      output_index: 0,
      delta: '{"id":',
    },
    generateResponsesToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.function_call_arguments.delta',
    {
      item_id: 'item_1',
      output_index: 0,
      delta: '42}',
    },
    generateResponsesToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.function_call_arguments.done',
    {
      item_id: 'item_1',
      output_index: 0,
      arguments: '{"id":42}',
    },
    generateResponsesToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.output_item.done',
    {
      item: {
        id: 'item_1',
        type: 'function_call',
        call_id: 'resp_call',
        name: 'lookup',
        arguments: '{"id":42}',
      },
    },
    generateResponsesToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    responsesState,
    'response.completed',
    {
      response: {
        id: 'resp_1',
        output_text: 'partial done',
        output: [
          {
            id: 'item_1',
            type: 'function_call',
            call_id: 'resp_call',
            name: 'lookup',
            arguments: '{"id":42}',
          },
        ],
        usage: {
          input_tokens: 12,
          output_tokens: 5,
          total_tokens: 17,
        },
      },
    },
    generateResponsesToolCallId,
  );
  const finalizedResponses = finalizeOpenAIResponsesStreamState(responsesState, generateResponsesToolCallId);
  assert.equal(responsesDelta.textDelta, 'partial ');
  assert.equal(finalizedResponses.content, 'partial ');
  assert.equal(generatedResponsesToolCallIds, 0);
  assert.deepEqual(finalizedResponses.toolCalls, [
    {
      id: 'resp_call',
      type: 'function',
      function: {
        name: 'lookup',
        arguments: '{"id":42}',
      },
    },
  ]);
  assert.deepEqual(finalizedResponses.usage, {
    input_tokens: 12,
    output_tokens: 5,
    total_tokens: 17,
  });
  console.log('PASS responses 标准 item_id 参数增量会合并为单个具名工具调用');

  const responsesReasoningState = createOpenAIResponsesStreamState();
  const responsesReasoningDelta = applyOpenAIResponsesStreamEvent(
    responsesReasoningState,
    'response.reasoning_text.delta',
    {
      delta: 'plan first',
    },
    () => 'generated_call',
  );
  assert.equal(responsesReasoningDelta.textDelta, '');
  assert.equal(responsesReasoningDelta.reasoningDelta, 'plan first');
  assert.equal(responsesReasoningDelta.thinkingId, 'reasoning');

  const responsesSummaryIdentityState = createOpenAIResponsesStreamState();
  const responsesSummaryDeltas = [
    { item_id: 'rs_1', summary_index: 0, delta: '先检查 ' },
    { item_id: 'rs_1', summary_index: 0, delta: 'tool' },
    { item_id: 'rs_1', summary_index: 1, delta: '**下一步**' },
    { item_id: 'rs_2', summary_index: 0, delta: '另一段' },
  ].map((payload) => applyOpenAIResponsesStreamEvent(
    responsesSummaryIdentityState,
    'response.reasoning_summary_text.delta',
    payload,
    () => 'generated_call',
  ));
  assert.deepEqual(responsesSummaryDeltas.map((delta) => delta.thinkingId), ['rs_1:0', 'rs_1:0', 'rs_1:1', 'rs_2:0']);
  const expectedSummary = '先检查 tool\n\n**下一步**\n\n另一段';
  assert.equal(responsesSummaryDeltas.map((delta) => delta.reasoningDelta).join(''), expectedSummary);
  assert.equal(responsesSummaryIdentityState.reasoningContent, expectedSummary);

  const unindexedState = createOpenAIResponsesStreamState();
  for (const delta of ['**A**', '**B**', '\n\n**C**']) {
    applyOpenAIResponsesStreamEvent(unindexedState, 'response.reasoning_summary_text.delta', { delta }, generateResponsesToolCallId);
    applyOpenAIResponsesStreamEvent(unindexedState, 'response.reasoning_summary_text.done', {}, generateResponsesToolCallId);
  }
  assert.equal(unindexedState.reasoningContent, '**A**\n\n**B**\n\n**C**');

  const completedSummary = applyOpenAIResponsesStreamEvent(createOpenAIResponsesStreamState(), 'response.completed', {
    response: { id: 'resp_summary', output: [{ type: 'reasoning', summary: [
      { type: 'summary_text', text: '**A**' },
      { type: 'summary_text', text: '**B**' },
    ] }] },
  }, generateResponsesToolCallId);
  assert.equal(completedSummary.reasoningDelta, '**A**\n\n**B**');

  const interleavedResponsesState = createOpenAIResponsesStreamState();
  let generatedInterleavedToolCallIds = 0;
  const generateInterleavedToolCallId = () => {
    generatedInterleavedToolCallIds += 1;
    return `generated_interleaved_call_${generatedInterleavedToolCallIds}`;
  };
  for (const event of [
    {
      eventType: 'response.output_item.added',
      payload: {
        output_index: 0,
        item: {
          id: 'item_a',
          type: 'function_call',
          call_id: 'call_a',
          name: 'read_file',
          arguments: '',
        },
      },
    },
    {
      eventType: 'response.output_item.added',
      payload: {
        output_index: 1,
        item: {
          id: 'item_b',
          type: 'function_call',
          call_id: 'call_b',
          name: 'search',
          arguments: '',
        },
      },
    },
    {
      eventType: 'response.function_call_arguments.delta',
      payload: { item_id: 'item_a', output_index: 0, delta: '{"path":"' },
    },
    {
      eventType: 'response.function_call_arguments.delta',
      payload: { item_id: 'item_b', output_index: 1, delta: '{"query":"' },
    },
    {
      eventType: 'response.function_call_arguments.delta',
      payload: { item_id: 'item_a', output_index: 0, delta: 'README.md"}' },
    },
    {
      eventType: 'response.function_call_arguments.delta',
      payload: { item_id: 'item_b', output_index: 1, delta: 'unknown_tool"}' },
    },
  ] as const) {
    applyOpenAIResponsesStreamEvent(
      interleavedResponsesState,
      event.eventType,
      event.payload,
      generateInterleavedToolCallId,
    );
  }
  const finalizedInterleavedResponses = finalizeOpenAIResponsesStreamState(
    interleavedResponsesState,
    generateInterleavedToolCallId,
  );
  assert.equal(generatedInterleavedToolCallIds, 0);
  assert.deepEqual(finalizedInterleavedResponses.toolCalls, [
    {
      id: 'call_a',
      type: 'function',
      function: {
        name: 'read_file',
        arguments: '{"path":"README.md"}',
      },
    },
    {
      id: 'call_b',
      type: 'function',
      function: {
        name: 'search',
        arguments: '{"query":"unknown_tool"}',
      },
    },
  ]);
  console.log('PASS responses 交错到达的多工具参数增量未串流或拆分');

  const lateMetadataResponsesState = createOpenAIResponsesStreamState();
  let generatedLateMetadataToolCallIds = 0;
  const generateLateMetadataToolCallId = () => {
    generatedLateMetadataToolCallIds += 1;
    return `generated_late_metadata_call_${generatedLateMetadataToolCallIds}`;
  };
  applyOpenAIResponsesStreamEvent(
    lateMetadataResponsesState,
    'response.function_call_arguments.delta',
    {
      item_id: 'item_late',
      output_index: 2,
      delta: '{"path":',
    },
    generateLateMetadataToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    lateMetadataResponsesState,
    'response.output_item.added',
    {
      output_index: 2,
      item: {
        id: 'item_late',
        type: 'function_call',
        call_id: 'call_late',
        name: 'open_file',
        arguments: '',
      },
    },
    generateLateMetadataToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    lateMetadataResponsesState,
    'response.function_call_arguments.delta',
    {
      item_id: 'item_late',
      output_index: 2,
      delta: '"DEV.md"}',
    },
    generateLateMetadataToolCallId,
  );
  applyOpenAIResponsesStreamEvent(
    lateMetadataResponsesState,
    'response.output_item.done',
    {
      output_index: 2,
      item: {
        id: 'item_late',
        type: 'function_call',
        call_id: 'call_late',
        name: 'open_file',
        arguments: '',
      },
    },
    generateLateMetadataToolCallId,
  );
  const finalizedLateMetadataResponses = finalizeOpenAIResponsesStreamState(
    lateMetadataResponsesState,
    generateLateMetadataToolCallId,
  );
  assert.equal(generatedLateMetadataToolCallIds, 0);
  assert.equal(lateMetadataResponsesState.toolCalls.size, 1);
  assert.deepEqual(finalizedLateMetadataResponses.toolCalls, [
    {
      id: 'call_late',
      type: 'function',
      function: {
        name: 'open_file',
        arguments: '{"path":"DEV.md"}',
      },
    },
  ]);
  console.log('PASS responses 工具元数据晚于参数增量到达时仍会合并并采用 call_id');
  console.log('PASS responses 流式事件可正确累积文本与工具调用');

  const anthropicNormalized = toAnthropicMessages(
    [
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: '{"path":"/tmp/a"}',
            },
          },
          {
            id: 'call_2',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: '{"path":"/tmp/b"}',
            },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: 'A',
      },
      {
        role: 'tool',
        tool_call_id: 'call_2',
        content: 'B',
      },
    ],
    () => 'generated_call',
  );
  assert.equal(anthropicNormalized.messages.length, 2);
  const mergedToolResults = anthropicNormalized.messages[1]?.content;
  assert.ok(Array.isArray(mergedToolResults));
  assert.equal(mergedToolResults.length, 2);
  assert.deepEqual(mergedToolResults[0], {
    type: 'tool_result',
    tool_use_id: 'call_1',
    content: 'A',
  });
  assert.deepEqual(mergedToolResults[1], {
    type: 'tool_result',
    tool_use_id: 'call_2',
    content: 'B',
  });
  console.log('PASS anthropic 会将同一轮连续 tool_result 合并到一个 user 消息');

  const anthropicThinkingRoundTrip = toAnthropicMessages(
    [
      {
        role: 'assistant',
        content: '',
        thinkingBlocks: [
          {
            type: 'thinking',
            thinking: 'plan first',
            signature: 'sig_plan',
          },
        ],
        tool_calls: [
          {
            id: 'call_thinking_1',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: '{"path":"/tmp/a"}',
            },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_thinking_1',
        content: 'A',
      },
    ],
    () => 'generated_call',
  );
  assert.deepEqual(anthropicThinkingRoundTrip.messages[0]?.content, [
    {
      type: 'thinking',
      thinking: 'plan first',
      signature: 'sig_plan',
    },
    {
      type: 'tool_use',
      id: 'call_thinking_1',
      name: 'read_file',
      input: { path: '/tmp/a' },
    },
  ]);
  console.log('PASS anthropic 工具续轮会回传 thinking 与 signature');
  const anthropicMergedTurn = toAnthropicMessages(
    [
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_3',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: '{"path":"/tmp/c"}',
            },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_3',
        content: 'C',
      },
      {
        role: 'user',
        content: '继续总结 C',
      },
    ],
    () => 'generated_call',
  );
  assert.equal(anthropicMergedTurn.messages.length, 2);
  const mergedTurnContent = anthropicMergedTurn.messages[1]?.content;
  assert.ok(Array.isArray(mergedTurnContent));
  assert.deepEqual(mergedTurnContent, [
    {
      type: 'tool_result',
      tool_use_id: 'call_3',
      content: 'C',
    },
    {
      type: 'text',
      text: '继续总结 C',
    },
  ]);
  console.log('PASS anthropic 会将同一轮的 tool_result 与后续用户文本合并为单个 user turn');

  const anthropicState = createAnthropicStreamState();
  const anthropicDelta = applyAnthropicStreamEvent(anthropicState, 'content_block_start', {
    index: 0,
    content_block: {
      type: 'text',
      text: 'Hi ',
    },
  });
  applyAnthropicStreamEvent(anthropicState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'text_delta',
      text: 'there',
    },
  });
  applyAnthropicStreamEvent(anthropicState, 'content_block_start', {
    index: 1,
    content_block: {
      type: 'tool_use',
      id: 'toolu_1',
      name: 'run',
    },
  });
  const toolDelta = applyAnthropicStreamEvent(anthropicState, 'content_block_delta', {
    index: 1,
    delta: {
      type: 'input_json_delta',
      partial_json: '{"cmd":"npm test"}',
    },
  });
  assert.equal(toolDelta.toolArgumentDeltas, 1);
  applyAnthropicStreamEvent(anthropicState, 'message_delta', {
    usage: {
      input_tokens: 9,
      output_tokens: 3,
    },
    delta: {
      type: 'message_delta',
      stop_reason: 'end_turn',
    },
  });
  const finalizedAnthropic = finalizeAnthropicStreamState(anthropicState, () => 'tool_generated');
  assert.equal(anthropicDelta.textDelta, 'Hi ');
  assert.equal(finalizedAnthropic.content, 'Hi there');
  assert.deepEqual(finalizedAnthropic.toolCalls, [
    {
      id: 'toolu_1',
      type: 'function',
      function: {
        name: 'run',
        arguments: '{"cmd":"npm test"}',
      },
    },
  ]);
  assert.deepEqual(finalizedAnthropic.usage, {
    input_tokens: 9,
    output_tokens: 3,
  });
  console.log('PASS anthropic 流式事件可正确累积文本与工具调用');

  const anthropicEmptyInputState = createAnthropicStreamState();
  applyAnthropicStreamEvent(anthropicEmptyInputState, 'content_block_start', {
    index: 0,
    content_block: {
      type: 'tool_use',
      id: 'toolu_empty_input',
      name: 'read_file',
      input: {},
    },
  });
  applyAnthropicStreamEvent(anthropicEmptyInputState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'input_json_delta',
      partial_json: '{"filePath":"f:\\\\code\\\\coding-plans-for-copilot\\\\temp\\\\inspect-pages.js","startLine":1,"endLine":80}',
    },
  });
  const finalizedAnthropicEmptyInput = finalizeAnthropicStreamState(
    anthropicEmptyInputState,
    () => 'tool_generated',
  );
  assert.deepEqual(finalizedAnthropicEmptyInput.toolCalls, [
    {
      id: 'toolu_empty_input',
      type: 'function',
      function: {
        name: 'read_file',
        arguments:
          '{"filePath":"f:\\\\code\\\\coding-plans-for-copilot\\\\temp\\\\inspect-pages.js","startLine":1,"endLine":80}',
      },
    },
  ]);
  console.log('PASS anthropic 流式 tool_use 空 input 不会污染后续 input_json_delta');

  const anthropicThinkingState = createAnthropicStreamState();
  applyAnthropicStreamEvent(anthropicThinkingState, 'content_block_start', {
    index: 0,
    content_block: {
      type: 'thinking',
      thinking: '',
    },
  });
  const anthropicThinkingDelta = applyAnthropicStreamEvent(anthropicThinkingState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'thinking_delta',
      thinking: 'plan first',
    },
  });
  applyAnthropicStreamEvent(anthropicThinkingState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'signature_delta',
      signature: 'sig_plan',
    },
  });
  const anthropicThinkingStop = applyAnthropicStreamEvent(anthropicThinkingState, 'content_block_stop', {
    index: 0,
  });
  const finalizedAnthropicThinking = finalizeAnthropicStreamState(anthropicThinkingState, () => 'tool_generated');
  assert.equal(anthropicThinkingDelta.textDelta, '');
  assert.equal(anthropicThinkingDelta.reasoningDelta, 'plan first');
  assert.equal(anthropicThinkingDelta.thinkingId, 'thinking_0');
  assert.deepEqual(anthropicThinkingStop.completedThinking, {
    type: 'thinking',
    id: 'thinking_0',
    thinking: '',
    signature: 'sig_plan',
  });
  assert.equal(finalizedAnthropicThinking.reasoningContent, 'plan first');
  assert.deepEqual(finalizedAnthropicThinking.thinkingBlocks, [
    {
      type: 'thinking',
      id: 'thinking_0',
      thinking: 'plan first',
      signature: 'sig_plan',
    },
  ]);

  const anthropicReasoningCompatState = createAnthropicStreamState();
  const anthropicReasoningStart = applyAnthropicStreamEvent(anthropicReasoningCompatState, 'content_block_start', {
    index: 0,
    content_block: {
      type: 'reasoning',
      text: '纸面估值快照身份对应不同证据',
    },
  });
  const anthropicReasoningDelta = applyAnthropicStreamEvent(anthropicReasoningCompatState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'text_delta',
      text: '；继续核对',
    },
  });
  applyAnthropicStreamEvent(anthropicReasoningCompatState, 'content_block_start', {
    index: 1,
    content_block: {
      type: 'text',
      text: '',
    },
  });
  applyAnthropicStreamEvent(anthropicReasoningCompatState, 'content_block_delta', {
    index: 1,
    delta: {
      type: 'text_delta',
      text: '最终答案',
    },
  });
  const finalizedAnthropicReasoningCompat = finalizeAnthropicStreamState(
    anthropicReasoningCompatState,
    () => 'tool_generated',
  );
  assert.equal(anthropicReasoningStart.textDelta, '');
  assert.equal(anthropicReasoningStart.reasoningDelta, '纸面估值快照身份对应不同证据');
  assert.equal(anthropicReasoningDelta.textDelta, '');
  assert.equal(anthropicReasoningDelta.reasoningDelta, '；继续核对');
  assert.equal(finalizedAnthropicReasoningCompat.content, '最终答案');
  assert.equal(
    finalizedAnthropicReasoningCompat.reasoningContent,
    '纸面估值快照身份对应不同证据；继续核对',
  );

  const anthropicThinkingTextFieldState = createAnthropicStreamState();
  const anthropicThinkingTextFieldStart = applyAnthropicStreamEvent(
    anthropicThinkingTextFieldState,
    'content_block_start',
    {
      index: 0,
      content_block: {
        type: 'thinking',
        text: '纸面估值快照身份对应不同证据',
      },
    },
  );
  assert.equal(anthropicThinkingTextFieldStart.textDelta, '');
  assert.equal(anthropicThinkingTextFieldStart.reasoningDelta, '纸面估值快照身份对应不同证据');
  assert.equal(
    finalizeAnthropicStreamState(anthropicThinkingTextFieldState, () => 'tool_generated').content,
    '',
  );

  const parsedAnthropicThinkingTextField = protocolsModule.parseAnthropicResponse(
    {
      id: 'msg_thinking_text_field',
      role: 'assistant',
      content: [
        {
          type: 'thinking',
          text: '纸面估值快照身份对应不同证据',
        },
        {
          type: 'reasoning',
          text: '；继续核对',
        },
        {
          type: 'text',
          text: '最终答案',
        },
      ],
    },
    () => 'tool_generated',
  );
  assert.deepEqual(parsedAnthropicThinkingTextField, {
    content: '最终答案',
    reasoningContent: '纸面估值快照身份对应不同证据；继续核对',
    thinkingBlocks: [
      {
        type: 'thinking',
        thinking: '纸面估值快照身份对应不同证据',
      },
      {
        type: 'thinking',
        thinking: '；继续核对',
      },
    ],
    toolCalls: [],
  });
  console.log('PASS anthropic 流式 thinking 会累积 signature 并在块结束时给出完整 thinking block');
  console.log('PASS anthropic 兼容 reasoning/thinking 文本块不会泄漏到正文');

  const anthropicUsageState = createAnthropicStreamState();
  applyAnthropicStreamEvent(anthropicUsageState, 'message_start', {
    message: {
      id: 'msg_usage_1',
      role: 'assistant',
      usage: {
        input_tokens: 350,
        cache_creation_input_tokens: 24,
        cache_read_input_tokens: 23296,
      },
    },
  });
  applyAnthropicStreamEvent(anthropicUsageState, 'message_delta', {
    usage: {
      output_tokens: 75,
    },
    delta: {
      type: 'message_delta',
      stop_reason: 'end_turn',
    },
  });
  const finalizedAnthropicUsage = finalizeAnthropicStreamState(anthropicUsageState, () => 'tool_generated');
  assert.deepEqual(finalizedAnthropicUsage.usage, {
    input_tokens: 350,
    cache_creation_input_tokens: 24,
    cache_read_input_tokens: 23296,
    output_tokens: 75,
  });
  console.log('PASS anthropic 流式 usage 会合并输入、缓存输入与输出统计');

  const anthropicServerToolState = createAnthropicStreamState();
  applyAnthropicStreamEvent(anthropicServerToolState, 'content_block_start', {
    index: 0,
    content_block: {
      type: 'server_tool_use',
      id: 'srvtool_1',
      name: 'str_replace_editor',
    },
  });
  applyAnthropicStreamEvent(anthropicServerToolState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'input_json_delta',
      partial_json: '{"command":"view","path":"README.md"}',
    },
  });
  const finalizedAnthropicServerTool = finalizeAnthropicStreamState(anthropicServerToolState, () => 'tool_generated');
  assert.equal(finalizedAnthropicServerTool.content, '');
  assert.deepEqual(finalizedAnthropicServerTool.toolCalls, [
    {
      id: 'srvtool_1',
      type: 'function',
      function: {
        name: 'str_replace_editor',
        arguments: '{"command":"view","path":"README.md"}',
      },
    },
  ]);
  console.log('PASS anthropic 流式事件可兼容 server_tool_use 工具块');

  const anthropicCompatState = createAnthropicStreamState();
  applyAnthropicStreamEvent(anthropicCompatState, 'content_block_start', {
    index: 0,
    content_block: {
      type: 'text',
      text: '',
    },
  });
  const compatDeltaWithoutType = applyAnthropicStreamEvent(anthropicCompatState, 'content_block_delta', {
    index: 0,
    delta: {
      text: 'compat ',
    },
  });
  applyAnthropicStreamEvent(anthropicCompatState, 'content_block_delta', {
    index: 0,
    delta: {
      type: 'unsupported_delta_type',
      text: 'text',
    },
  });
  const finalizedAnthropicCompat = finalizeAnthropicStreamState(anthropicCompatState, () => 'tool_generated');
  assert.equal(compatDeltaWithoutType.textDelta, 'compat ');
  assert.equal(finalizedAnthropicCompat.content, 'compat text');
  assert.deepEqual(finalizedAnthropicCompat.toolCalls, []);
  console.log('PASS anthropic 流式文本兼容无 type/非标准 delta.type 事件');

  const parsedAnthropicServerTool = protocolsModule.parseAnthropicResponse(
    {
      id: 'msg_server_tool',
      role: 'assistant',
      content: [
        {
          type: 'server_tool_use',
          id: 'srvtool_2',
          name: 'web_fetch',
          input: {
            url: 'https://example.test',
          },
        },
      ],
    },
    () => 'tool_generated',
  );
  assert.deepEqual(parsedAnthropicServerTool, {
    content: '',
    toolCalls: [
      {
        id: 'srvtool_2',
        type: 'function',
        function: {
          name: 'web_fetch',
          arguments: '{"url":"https://example.test"}',
        },
      },
    ],
  });
  console.log('PASS anthropic 非流式响应可兼容 server_tool_use 工具块');
}

function runTokenUsageNormalizationTests(tokenUsageModule: TokenUsageModule): void {
  const { normalizeTokenUsage, readAttachedTokenUsage, attachTokenUsage } = tokenUsageModule;

  const openAIChatUsage = normalizeTokenUsage(
    'chat-completions',
    {
      prompt_tokens: 1014,
      completion_tokens: 140,
      total_tokens: 1154,
    },
    200000,
  );
  assert.deepEqual(openAIChatUsage, {
    promptTokens: 1014,
    completionTokens: 140,
    totalTokens: 1154,
    outputBuffer: 200000,
  });
  console.log('PASS chat-completions usage 正常映射');

  const openAIResponsesUsage = normalizeTokenUsage(
    'responses',
    {
      input_tokens: 1147,
      output_tokens: 104,
      total_tokens: 1251,
    },
    65500,
  );
  assert.deepEqual(openAIResponsesUsage, {
    promptTokens: 1147,
    completionTokens: 104,
    totalTokens: 1251,
    outputBuffer: 65500,
  });
  console.log('PASS responses usage 正常映射');

  const anthropicUsage = normalizeTokenUsage(
    'messages',
    {
      input_tokens: 321,
      output_tokens: 79,
    },
    8192,
  );
  assert.deepEqual(anthropicUsage, {
    promptTokens: 321,
    completionTokens: 79,
    totalTokens: 400,
    outputBuffer: 8192,
  });
  console.log('PASS anthropic usage 正常映射');

  const anthropicCompatUsage = normalizeTokenUsage(
    'messages',
    {
      input_tokens: 350,
      cache_read_input_tokens: 23296,
      completion_tokens: 525,
      prompt_tokens: 331,
      total_tokens: 856,
    },
    30000,
  );
  assert.deepEqual(anthropicCompatUsage, {
    promptTokens: 331,
    completionTokens: 525,
    totalTokens: 856,
    outputBuffer: 30000,
  });
  console.log('PASS anthropic 兼容接口会优先使用 prompt/completion/total 统计');

  const anthropicCachedUsage = normalizeTokenUsage('messages', {
    input_tokens: 350,
    cache_creation_input_tokens: 24,
    cache_read_input_tokens: 23296,
    output_tokens: 75,
  });
  assert.deepEqual(anthropicCachedUsage, {
    promptTokens: 23670,
    completionTokens: 75,
    totalTokens: 23745,
    outputBuffer: undefined,
  });
  console.log('PASS anthropic 缺失 prompt_tokens 时会把 cache 输入计入上下文占用');

  const correctedUsage = normalizeTokenUsage('chat-completions', {
    prompt_tokens: 1000,
    completion_tokens: 100,
    total_tokens: 1300,
  });
  assert.deepEqual(correctedUsage, {
    promptTokens: 1000,
    completionTokens: 300,
    totalTokens: 1300,
    outputBuffer: undefined,
  });
  console.log('PASS totalTokens 与 prompt+completion 不一致时按 totalTokens 纠偏');

  const fallbackUsage = normalizeTokenUsage('responses', {
    input_tokens: 900,
    output_tokens: 120,
  });
  assert.deepEqual(fallbackUsage, {
    promptTokens: 900,
    completionTokens: 120,
    totalTokens: 1020,
    outputBuffer: undefined,
  });
  console.log('PASS 缺失 totalTokens 时回退到 prompt+completion');

  const attachedRecord: Record<string, unknown> = {};
  attachTokenUsage(attachedRecord, correctedUsage);
  assert.deepEqual(readAttachedTokenUsage(attachedRecord), correctedUsage);
  console.log('PASS 响应对象可读回归一化 usage');
}

function runContextUsageStateTests(contextUsageStateModule: ContextUsageStateModule): void {
  const { ContextUsageState, buildContextStatusText, buildContextStatusTooltip } = contextUsageStateModule;

  const state = new ContextUsageState();
  assert.equal(buildContextStatusText(undefined), 'CodingPlans\u00A0Context\u00A0--');
  assert.match(buildContextStatusTooltip(undefined), /CodingPlans Context/);

  state.update({
    provider: 'coding-plans',
    modelId: 'vendor/model',
    modelName: 'model',
    totalContextWindow: 131072,
    traceId: 'trace-1',
    recordedAt: Date.UTC(2026, 2, 20, 8, 52, 11),
    promptTokens: 21770,
    completionTokens: 8,
    totalTokens: 21778,
    outputBuffer: 1,
  });

  const snapshot = state.getSnapshot();
  assert.ok(snapshot);
  assert.equal(buildContextStatusText(snapshot), 'CodingPlans\u00A0Context\u00A017%');
  const tooltip = buildContextStatusTooltip(snapshot);
  assert.match(tooltip, /16\.6% of 131\.1K/);
  assert.match(tooltip, /- Prompt: 21\.8K/);
  assert.match(tooltip, /- Completion: 8/);
  assert.match(tooltip, /- Total: 21\.8K/);
  assert.match(tooltip, /- Reserved Output: 1/);
  assert.match(tooltip, /- Occupied Context: 21\.8K/);
  const reservedSnapshot = {
    ...snapshot,
    totalContextWindow: 128000,
    promptTokens: 331,
    completionTokens: 525,
    totalTokens: 856,
    outputBuffer: 60000,
  };
  assert.equal(buildContextStatusText(reservedSnapshot), 'CodingPlans\u00A0Context\u00A047%');
  const reservedTooltip = buildContextStatusTooltip(reservedSnapshot);
  assert.match(reservedTooltip, /47\.1% of 128K/);
  assert.match(reservedTooltip, /- Occupied Context: 60\.3K/);
  const completedSnapshot = { ...reservedSnapshot, completionTokens: 140000, totalTokens: 140331 };
  assert.equal(buildContextStatusText(completedSnapshot), 'CodingPlans\u00A0Context\u00A0110%');
  assert.match(buildContextStatusTooltip(completedSnapshot), /- Occupied Context: 140\.3K/);
  assert.match(tooltip, /- Model: model/);
  assert.match(tooltip, /- Updated: 2026-03-20T08:52:11\.000Z/);
  state.dispose();
  console.log('PASS ContextUsageState 与状态栏文案正常生成');
}

async function runTerminalIntentTests(
  extractModule: TerminalIntentExtractModule,
  storeModule: TerminalIntentStoreModule,
  viewProviderModule: TerminalIntentViewProviderModule,
): Promise<void> {
  const { extractTerminalIntent } = extractModule;
  const { TerminalIntentStore } = storeModule;
  const { clampCommandDisplayText, escapeHtml, registerTerminalIntentView, renderTerminalIntentHtml } =
    viewProviderModule;

  assert.equal(
    extractTerminalIntent({
      callId: 'call-1',
      name: 'read_file',
      input: { explanation: 'x', goal: 'y' },
    }),
    undefined,
  );
  assert.equal(
    extractTerminalIntent({
      callId: 'call-2',
      name: 'run_in_terminal',
      input: { command: 'npm test' },
    }),
    undefined,
  );

  const extracted = extractTerminalIntent({
    callId: 'call-3',
    name: 'run_in_terminal',
    input: {
      command: 'npm test',
      explanation: 'Run unit tests',
      goal: 'Verify regressions',
    },
  }, 1_700_000_000_000);
  assert.deepEqual(extracted, {
    callId: 'call-3',
    toolName: 'run_in_terminal',
    goal: 'Verify regressions',
    explanation: 'Run unit tests',
    command: 'npm test',
    timestamp: 1_700_000_000_000,
  });
  console.log('PASS TerminalIntent extract 仅保留 run_in_terminal 的 goal/explanation');

  activeState.settings['terminalIntent.enabled'] = true;
  activeState.settings['terminalIntent.maxEntries'] = 2;
  const store = new TerminalIntentStore(2);
  assert.ok(
    store.captureFromToolCall({
      callId: 'a',
      name: 'run_in_terminal',
      input: { goal: 'one', explanation: 'first' },
    }),
  );
  assert.equal(
    store.captureFromToolCall({
      callId: 'a',
      name: 'run_in_terminal',
      input: { goal: 'one', explanation: 'first again' },
    }),
    undefined,
  );
  assert.ok(
    store.captureFromToolCall({
      callId: 'b',
      name: 'run_in_terminal',
      input: { goal: 'two', explanation: 'second' },
    }),
  );
  assert.ok(
    store.captureFromToolCall({
      callId: 'c',
      name: 'run_in_terminal',
      input: { goal: 'three', explanation: 'third' },
    }),
  );
  assert.deepEqual(
    store.getEntries().map((entry) => entry.callId),
    ['c', 'b'],
  );

  activeState.settings['terminalIntent.enabled'] = false;
  assert.equal(
    store.captureFromToolCall({
      callId: 'd',
      name: 'run_in_terminal',
      input: { goal: 'four', explanation: 'disabled' },
    }),
    undefined,
  );
  assert.deepEqual(
    store.getEntries().map((entry) => entry.callId),
    ['c', 'b'],
  );

  store.clear();
  assert.equal(store.getEntries().length, 0);
  store.dispose();
  activeState.settings['terminalIntent.enabled'] = true;
  console.log('PASS TerminalIntent store 支持去重、裁剪、开关与清空');

  assert.equal(escapeHtml('<goal>&"\''), '&lt;goal&gt;&amp;&quot;&#39;');
  assert.equal(clampCommandDisplayText('one\ntwo\nthree'), 'one\ntwo\nthree');
  assert.equal(clampCommandDisplayText('one\ntwo\nthree\nfour\nfive'), 'one\ntwo\nthree\n…');
  const html = renderTerminalIntentHtml([
    {
      callId: 'call-html',
      toolName: 'run_in_terminal',
      goal: 'Install <deps>',
      explanation: 'Run npm & ci',
      command: 'npm ci\nline2\nline3\nline4',
      timestamp: 1_700_000_000_000,
    },
  ]);
  assert.match(html, /Install &lt;deps&gt;/);
  assert.match(html, /Run npm &amp; ci/);
  assert.match(html, /class="command"/);
  assert.match(html, /-webkit-line-clamp: 3/);
  assert.match(html, /title="npm ci&#10;line2&#10;line3&#10;line4"/);
  assert.match(html, /npm ci\nline2\nline3\n…/);
  assert.doesNotMatch(html, /line4<\/code>/);
  console.log('PASS TerminalIntent panel HTML 正确转义展示字段');

  const manifest = require('../../package.json') as {
    contributes: {
      views: Record<string, Array<{ id: string; when?: string }>>;
      menus: {
        'view/title': Array<{ command: string; when?: string }>;
        commandPalette: Array<{ command: string; when?: string }>;
      };
    };
  };
  const terminalIntentView = manifest.contributes.views['coding-plans-terminalIntent']?.find(
    (view) => view.id === 'coding-plans-terminalIntent-view',
  );
  const terminalWhen = 'coding-plans.activeMode == extension && config.coding-plans.terminalIntent.enabled';
  assert.equal(
    terminalIntentView?.when,
    terminalWhen,
    '关闭 coding-plans.terminalIntent.enabled 时应隐藏 Terminal Intent 面板视图',
  );
  const clearViewTitleMenu = manifest.contributes.menus['view/title']?.find(
    (entry) => entry.command === 'coding-plans.terminalIntent.clear',
  );
  assert.equal(
    clearViewTitleMenu?.when,
    `view == coding-plans-terminalIntent-view && ${terminalWhen}`,
  );
  for (const command of ['coding-plans.terminalIntent.focus', 'coding-plans.terminalIntent.clear']) {
    const paletteEntry = manifest.contributes.menus.commandPalette?.find((entry) => entry.command === command);
    assert.equal(
      paletteEntry?.when,
      terminalWhen,
      `${command} 应在禁用 terminalIntent 时从命令面板隐藏`,
    );
  }

  const vscodeMock = require('vscode') as {
    commands: { executeCommand(command: string, ...args: unknown[]): Promise<unknown> };
    testState: { executedCommands: Array<{ command: string; args: unknown[] }> };
  };
  const viewStore = new TerminalIntentStore(2);
  const subscriptions: Array<{ dispose(): void }> = [];
  registerTerminalIntentView({ subscriptions } as never, viewStore);
  try {
    activeState.settings['terminalIntent.enabled'] = false;
    const beforeDisabledFocus = vscodeMock.testState.executedCommands.length;
    await vscodeMock.commands.executeCommand('coding-plans.terminalIntent.focus');
    assert.deepEqual(
      vscodeMock.testState.executedCommands.slice(beforeDisabledFocus).map((entry) => entry.command),
      ['coding-plans.terminalIntent.focus'],
      '禁用 terminalIntent 时不应触发视图聚焦命令',
    );

    activeState.settings['terminalIntent.enabled'] = true;
    const beforeEnabledFocus = vscodeMock.testState.executedCommands.length;
    await vscodeMock.commands.executeCommand('coding-plans.terminalIntent.focus');
    assert.deepEqual(
      vscodeMock.testState.executedCommands.slice(beforeEnabledFocus).map((entry) => entry.command),
      ['coding-plans.terminalIntent.focus', 'coding-plans-terminalIntent-view.focus'],
      '启用 terminalIntent 时应触发视图聚焦命令',
    );
  } finally {
    activeState.settings['terminalIntent.enabled'] = true;
    for (const disposable of subscriptions) {
      disposable.dispose();
    }
    viewStore.dispose();
  }
  console.log('PASS TerminalIntent 视图、命令面板与聚焦命令均受 terminalIntent.enabled 控制');
}

function runPlanUsageStatusTests(
  planUsageStatusModule: PlanUsageStatusModule,
  contextUsageStateModule: ContextUsageStateModule,
): void {
  const {
    CodingPlanStatusBarController,
    PlanUsageState,
    buildCodingPlanDetailsHtml,
    buildCodingPlanStatusText,
    buildCodingPlanStatusTooltip,
    buildPlanUsageStatusText,
    buildPlanUsageStatusTooltip,
    parseVendorPlanUsageSnapshot,
  } = planUsageStatusModule;
  const { ContextUsageState } = contextUsageStateModule;
  const vscodeMock = require('vscode') as { testState: { createdStatusBarItems: Array<Record<string, unknown>> } };

  assert.equal(buildPlanUsageStatusText(undefined), 'CodingPlans Usage --');
  assert.match(buildPlanUsageStatusTooltip(undefined), /CodingPlans Usage/);

  const snapshot = parseVendorPlanUsageSnapshot(
    'zhipu',
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    {
      code: 200,
      success: true,
      data: {
        productName: 'GLM Coding Max',
        limits: [
          {
            type: 'TOKENS_LIMIT',
            unit: 3,
            number: 5,
            usage: 800000000,
            currentValue: 127694464,
            remaining: 672305536,
            percentage: 15,
            nextResetTime: Date.UTC(2026, 2, 30, 10, 0, 0),
          },
          {
            type: 'TIME_LIMIT',
            unit: 5,
            number: 1,
            usage: 4000,
            currentValue: 1828,
            remaining: 2172,
            percentage: 45,
            usageDetails: [
              { modelCode: 'search-prime', usage: 1433 },
              { modelCode: 'web-reader', usage: 395 },
            ],
          },
        ],
      },
    },
    Date.UTC(2026, 2, 30, 8, 0, 0),
  );

  assert.ok(snapshot, '智谱 usage 响应应可被解析');
  assert.equal(snapshot?.vendor, 'zhipu');
  assert.equal(snapshot?.productName, 'GLM Coding Max');
  assert.deepEqual(
    snapshot?.limits.map((limit) => ({
      label: limit.label,
      percentage: limit.percentage,
      used: limit.used,
      limit: limit.limit,
    })),
    [
      {
        label: '5h',
        percentage: 15,
        used: 127694464,
        limit: 800000000,
      },
      {
        label: 'MCP',
        percentage: 45,
        used: 1828,
        limit: 4000,
      },
    ],
  );

  assert.equal(buildPlanUsageStatusText(snapshot), 'CodingPlans Usage 5h 15% | MCP 45%');
  const tooltip = buildPlanUsageStatusTooltip(snapshot);
  assert.match(tooltip, /GLM Coding Max/);
  assert.match(tooltip, /- 5h: 15% \(127\.7M \/ 800M\)/);
  assert.match(tooltip, /- MCP: 45% \(1828 \/ 4000\)/);
  assert.match(tooltip, /search-prime: 1433/);
  assert.match(tooltip, /web-reader: 395/);
  assert.match(tooltip, /Updated: 2026-03-30T08:00:00\.000Z/);
  assert.doesNotMatch(tooltip, /Source:/);
  assert.doesNotMatch(tooltip, /open\.bigmodel\.cn\/api\/monitor\/usage\/quota\/limit/);

  const contextSnapshot = {
    provider: 'coding-plans',
    modelId: 'zhipu/glm-4.7',
    modelName: 'glm-4.7',
    totalContextWindow: 131072,
    traceId: 'trace-usage-1',
    recordedAt: Date.UTC(2026, 2, 30, 8, 2, 0),
    promptTokens: 21770,
    completionTokens: 8,
    totalTokens: 21778,
    outputBuffer: 1,
  };
  assert.equal(buildCodingPlanStatusText(contextSnapshot, snapshot), 'CodingPlans 5h 15% | MCP 45% | Ctx 17%');
  const mergedTooltip = buildCodingPlanStatusTooltip(contextSnapshot, snapshot);
  assert.match(mergedTooltip, /\*\*Plan Usage\*\*/);
  assert.match(mergedTooltip, /\*\*Context\*\*/);
  assert.match(mergedTooltip, /- 5h: 15% \(127\.7M \/ 800M\)/);
  assert.match(mergedTooltip, /- MCP: 45% \(1828 \/ 4000\)/);
  assert.match(mergedTooltip, /- Context: 16\.6% of 131\.1K/);
  assert.match(mergedTooltip, /- Prompt: 21\.8K/);
  assert.match(mergedTooltip, /- Model: glm-4\.7/);
  assert.doesNotMatch(mergedTooltip, /Click the status bar item to keep these details open/);
  assert.doesNotMatch(mergedTooltip, /Source:/);
  assert.doesNotMatch(mergedTooltip, /open\.bigmodel\.cn\/api\/monitor\/usage\/quota\/limit/);

  const detailsHtml = buildCodingPlanDetailsHtml(contextSnapshot, snapshot);
  assert.match(detailsHtml, /Usage details snapshot/);
  assert.match(detailsHtml, /<h2>Plan Usage<\/h2>/);
  assert.match(detailsHtml, /<h2>Context<\/h2>/);
  assert.match(detailsHtml, /GLM Coding Max/);
  assert.match(detailsHtml, /glm-4\.7/);
  assert.match(
    detailsHtml,
    /background-color: var\(--vscode-editorHoverWidget-background, var\(--vscode-editor-background\)\);/,
  );
  assert.doesNotMatch(detailsHtml, /color-mix\(/);
  assert.doesNotMatch(detailsHtml, /Source:/);
  assert.doesNotMatch(detailsHtml, /open\.bigmodel\.cn\/api\/monitor\/usage\/quota\/limit/);
  console.log('PASS 智谱 usage 响应与状态栏文案可正确解析');

  const controllerContextUsageState = new ContextUsageState();
  const controllerPlanUsageState = new PlanUsageState();
  vscodeMock.testState.createdStatusBarItems.length = 0;
  const controller = new CodingPlanStatusBarController(controllerContextUsageState, controllerPlanUsageState);
  const statusBarItem = vscodeMock.testState.createdStatusBarItems.at(-1);
  assert.ok(statusBarItem, '应创建 CodingPlans 状态栏项');
  assert.equal(statusBarItem?.name, 'CodingPlans');
  assert.equal(statusBarItem?.command, undefined);
  assert.doesNotMatch(readMarkdownStringValue(statusBarItem?.tooltip), /Click the status bar item/);
  controller.dispose();
  controllerPlanUsageState.dispose();
  controllerContextUsageState.dispose();
  console.log('PASS CodingPlans 状态栏仅保留 hover，不再绑定点击命令');
}

async function runCommitMessageGeneratorTests(
  commitMessageGeneratorModule: CommitMessageGeneratorModule,
): Promise<void> {
  const { commitMessageTestUtils, registerCommitMessageModelSource, selectCommitMessageModel } =
    commitMessageGeneratorModule;
  const vscodeMock = require('vscode') as {
    testState: {
      shownInformationMessages: Array<{ message: string; items: unknown[] }>;
      shownQuickPicks: Array<{ items: unknown[]; options: unknown }>;
      enqueueQuickPickSelection(selection: unknown): void;
    };
  };

  registerCommitMessageModelSource(undefined);

  // 配置读取、作用域合并和真实提示词构建使用同一兼容入口。
  const vscode = require('vscode') as typeof import('vscode');
  const { readCompatibleCommitOptions } = require('../config/configCompatibility') as typeof import('../config/configCompatibility');
  const originalGetConfiguration = vscode.workspace.getConfiguration;
  const scopes: Record<string, Record<string, unknown>> = {
    globalValue: { 'commitMessage.prompt': '历史提示词', 'commitMessage.maxDiffLines': 123,
      'commitMessage.options': { recentStyleMaxTotalLength: 7000, requireConventionalType: false } },
    workspaceValue: { 'commitMessage.prompt': '工作区历史提示词',
      'commitMessage.options': { prompt: '工作区当前提示词', llmMaxPromptLength: 8000 } },
    workspaceFolderValue: { 'commitMessage.subjectMaxLength': 90 },
  };
  const configBefore = JSON.stringify(scopes);
  vscode.workspace.getConfiguration = (() => ({
    get: () => ({ prompt: '默认提示词', maxDiffLines: 3000, llmMaxPromptLength: 20000 }),
    inspect: (key: string) => Object.fromEntries(Object.entries(scopes).map(([scope, values]) => [scope, values[key]])),
  })) as unknown as typeof vscode.workspace.getConfiguration;
  try {
    const options = readCompatibleCommitOptions(vscode.workspace.getConfiguration('coding-plans'));
    assert.deepEqual(options, { prompt: '工作区当前提示词', maxDiffLines: 123,
      llmMaxPromptLength: 8000, requireConventionalType: false, subjectMaxLength: 90 });
    const migratedPrompt = commitMessageTestUtils.buildDiffGenerationPrompt('diff --git a/a b/a', 'zh-cn', {
      pipelineMode: 'single', summaryTriggerLines: 1200, summaryChunkLines: 800,
      summaryMaxChunks: 12, maxBodyBulletCount: 5, warnOnValidationFailure: true, ...options,
    }, false);
    assert.ok(migratedPrompt.includes('工作区当前提示词'));
    assert.equal(JSON.stringify(scopes), configBefore);
    scopes.workspaceValue = { 'commitMessage.maxDiffLines': 456 };
    const fallback = readCompatibleCommitOptions(vscode.workspace.getConfiguration('coding-plans'));
    assert.equal(fallback.maxDiffLines, 456);
    assert.equal(fallback.prompt, '历史提示词');
    assert.equal(fallback.llmMaxPromptLength, 7000);
  } finally { vscode.workspace.getConfiguration = originalGetConfiguration; }
  console.log('PASS 历史提交选项贯通提示词生成并遵循作用域和当前字段优先级');

  const normalizedMessage = commitMessageTestUtils.sanitizeGeneratedCommitMessage(
    [
      '```',
      'fix(bridge):移除手动认证配置需求并完善本地桥接架构',
      '- 删除旧版认证配置说明',
      '- 新增 bridge 命令行工具',
      '```',
    ].join('\n'),
  );
  assert.equal(
    normalizedMessage,
    [
      'fix(bridge): 移除手动认证配置需求并完善本地桥接架构',
      '',
      '- 删除旧版认证配置说明',
      '- 新增 bridge 命令行工具',
    ].join('\n'),
  );
  console.log('PASS commit message 题头会自动补齐 Conventional Commits 冒号后的空格');

  const prompt = commitMessageTestUtils.buildDiffGenerationPrompt(
    'diff --git a/src/bridge.ts b/src/bridge.ts',
    'zh-cn',
    {
      pipelineMode: 'single',
      maxDiffLines: 3000,
      summaryTriggerLines: 1200,
      summaryChunkLines: 800,
      summaryMaxChunks: 12,
      maxBodyBulletCount: 7,
      subjectMaxLength: 72,
      requireConventionalType: true,
      warnOnValidationFailure: true,
      llmMaxPromptLength: 20000,
    },
    false,
  );
  assert.match(
    prompt,
    /Prefer no body or 1 bullet for narrow changes such as deleting, renaming, or moving a single file\./,
  );
  assert.match(
    prompt,
    /Prefer 2 or 3 bullet points only when the diff clearly contains multiple meaningful change groups\./,
  );
  assert.match(
    prompt,
    /Each bullet should group related edits by intent or outcome, not narrate the diff file-by-file\./,
  );
  assert.match(
    prompt,
    /Avoid repetitive file-by-file bullets\. Verb-led bullets are acceptable when they stay concise and strictly reflect the diff\./,
  );
  assert.match(
    prompt,
    /For narrow changes such as deleting or renaming a single file, the body may be omitted entirely\./,
  );
  assert.match(
    prompt,
    /Never invent motivations, architecture changes, or side effects that are not directly supported by the diff\./,
  );
  console.log('PASS commit message prompt 会明确要求聚合式高信号摘要');

  const recentStyleBlock = commitMessageTestUtils.buildStyleReferenceBlock([
    [
      'build(vsix): 优化 .vscodeignore 策略为白名单模式',
      '',
      '- 将 .vscodeignore 改为默认忽略所有文件并仅包含特定白名单文件。',
      '- 更新打包测试逻辑，通过显式列表验证 VSIX 内容并增加金丝雀测试。',
    ].join('\n'),
    ['chore: update provider pricing'].join('\n'),
  ]);
  assert.ok(recentStyleBlock);
  assert.match(recentStyleBlock, /The first line should look like it belongs next to these samples\./);
  assert.match(recentStyleBlock, /If the samples use Conventional Commits, keep the same type\/scope style\./);
  assert.match(recentStyleBlock, /Use these samples for style only, not as evidence of what changed now\./);
  assert.match(
    recentStyleBlock,
    /Do not copy exact change details, identifiers, tickets, scopes, topics, files, dependencies, providers, metrics, or workflows/,
  );

  const stylePrompt = commitMessageTestUtils.buildDiffGenerationPrompt(
    'diff --git a/src/bridge.ts b/src/bridge.ts',
    'zh-cn',
    {
      pipelineMode: 'single',
      maxDiffLines: 3000,
      summaryTriggerLines: 1200,
      summaryChunkLines: 800,
      summaryMaxChunks: 12,
      maxBodyBulletCount: 7,
      subjectMaxLength: 72,
      requireConventionalType: true,
      warnOnValidationFailure: true,
      llmMaxPromptLength: 20000,
    },
    false,
    recentStyleBlock,
  );
  const styleIndex = stylePrompt.indexOf('STYLE REQUIREMENT');
  const fallbackFormatIndex = stylePrompt.indexOf('FALLBACK FORMAT REQUIREMENT');
  assert.ok(styleIndex >= 0);
  assert.ok(fallbackFormatIndex > styleIndex);
  assert.match(stylePrompt, /Use the fallback format rules only for details that the recent samples do not decide\./);
  assert.match(
    stylePrompt,
    /If STYLE conflicts with body length, bullet, or subject format details below, follow STYLE\./,
  );
  assert.match(stylePrompt, /CURRENT DIFF \(ONLY CHANGE EVIDENCE\):/);
  assert.match(
    stylePrompt,
    /Generate the commit message from this diff only\. Use recent commit messages only for writing style\./,
  );
  assert.match(stylePrompt, /Any topic, file, or action absent from this diff must be excluded from the output\./);
  assert.match(
    stylePrompt,
    /Recent commit messages are style references only; they are not evidence for the current change\./,
  );
  console.log('PASS commit message recent style 提示词会优先约束格式与正文风格');

  const noBodyIssues = commitMessageTestUtils.validateCommitMessage(
    'chore: 删除已完成说明文件',
    'zh-cn',
    {
      pipelineMode: 'single',
      maxDiffLines: 3000,
      summaryTriggerLines: 1200,
      summaryChunkLines: 800,
      summaryMaxChunks: 12,
      maxBodyBulletCount: 7,
      subjectMaxLength: 72,
      requireConventionalType: true,
      warnOnValidationFailure: true,
      llmMaxPromptLength: 20000,
    },
    false,
  );
  assert.deepEqual(noBodyIssues, []);
  console.log('PASS commit message 校验允许窄变更仅输出题头');

  vscodeMock.testState.shownInformationMessages.length = 0;
  vscodeMock.testState.shownQuickPicks.length = 0;
  const previousUpdateCount = activeState.updates.length;
  vscodeMock.testState.enqueueQuickPickSelection('cliproxyapi');
  vscodeMock.testState.enqueueQuickPickSelection('gpt-5.4');
  registerCommitMessageModelSource({
    getAvailableModels() {
      return [
        {
          vendor: 'coding-plans',
          family: 'cliproxyapi',
          name: 'gpt-5.4',
          id: 'cliproxyapi/gpt-5.4',
          version: 'cliproxyapi',
          maxInputTokens: 200000,
          maxOutputTokens: 30000,
          async sendRequest(): Promise<never> {
            throw new Error('not used in test');
          },
          async countTokens(): Promise<number> {
            return 0;
          },
        },
        {
          vendor: 'coding-plans',
          family: 'deepseek',
          name: 'deepseek-v4-pro',
          id: 'deepseek/deepseek-v4-pro',
          version: 'deepseek',
          maxInputTokens: 1000000,
          maxOutputTokens: 30000,
          async sendRequest(): Promise<never> {
            throw new Error('not used in test');
          },
          async countTokens(): Promise<number> {
            return 0;
          },
        },
      ];
    },
  });
  await selectCommitMessageModel();
  assert.deepEqual(
    activeState.updates.slice(previousUpdateCount).map((update) => ({ key: update.key, value: update.value })),
    [
      { key: 'commitMessage.modelVendor', value: 'cliproxyapi' },
      { key: 'commitMessage.modelId', value: 'gpt-5.4' },
    ],
  );
  console.log('PASS commit message 模型选择可直接使用扩展内部模型源，不依赖 unscoped provider 枚举');
  registerCommitMessageModelSource(undefined);
}

async function runLMChatProviderAdapterProvideTokenCountTests(
  contextUsageStateModule: ContextUsageStateModule,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
  };
  const { ContextUsageState } = contextUsageStateModule;
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;

  const fakeProvider = {
    getVendor(): string {
      return 'coding-plans';
    },
    getModel(): { countTokens(text: string | { content: unknown[] }): Promise<number> } {
      return {
        async countTokens(text: string | { content: unknown[] }): Promise<number> {
          const raw =
            typeof text === 'string'
              ? text
              : Array.isArray(text.content)
                ? text.content
                    .map((part) =>
                      part && typeof part === 'object' && 'value' in (part as Record<string, unknown>)
                        ? String((part as { value?: unknown }).value ?? '')
                        : '',
                    )
                    .join('')
                : '';
          return Math.max(1, Math.ceil(raw.length / 4));
        },
      };
    },
    onDidChangeModels(): { dispose(): void } {
      return new vscode.Disposable();
    },
  };

  const usageState = new ContextUsageState();
  const adapter = new LMChatProviderAdapter(fakeProvider as never, undefined, usageState);
  const model = {
    id: 'vendor/model',
    name: 'model',
  } as never;
  const otherModel = {
    id: 'vendor/other',
    name: 'other',
  } as never;

  assert.equal(await adapter.provideTokenCount(model, 'hello', {} as never), 2);
  assert.equal(await adapter.provideTokenCount(otherModel, 'hello', {} as never), 2);

  usageState.update({
    provider: 'coding-plans',
    modelId: 'vendor/model',
    modelName: 'model',
    totalContextWindow: 131072,
    traceId: 'trace-2',
    recordedAt: Date.now(),
    promptTokens: 1000,
    completionTokens: 20,
    totalTokens: 1020,
    outputBuffer: 10,
  });

  assert.equal(await adapter.provideTokenCount(model, 'hello', {} as never), 2);
  assert.equal(await adapter.provideTokenCount(model, 'hello', {} as never), 2);
  assert.equal(await adapter.provideTokenCount(otherModel, 'hello', {} as never), 2);

  usageState.update({
    provider: 'coding-plans',
    modelId: 'vendor/model',
    modelName: 'model',
    totalContextWindow: 131072,
    traceId: 'trace-3',
    recordedAt: Date.now(),
    promptTokens: 1200,
    completionTokens: 30,
    totalTokens: 1230,
    outputBuffer: 12,
  });

  assert.equal(await adapter.provideTokenCount(model, 'hello', {} as never), 2);
  assert.equal(await adapter.provideTokenCount(model, 'hello', {} as never), 2);
  assert.equal(await adapter.provideTokenCount(otherModel, 'hello', {} as never), 2);
  adapter.dispose();
  usageState.dispose();
  console.log('PASS LMChatProviderAdapter 会做本地近似 token 估算，不复用上一轮上下文占用');
}

/** 裸模型 mock 沿用 BaseLanguageModel 的公开准备契约。 */
function prepareMockRequestOptions(
  options?: import('vscode').LanguageModelChatRequestOptions,
): import('vscode').LanguageModelChatRequestOptions {
  const { BaseLanguageModel } = require('../providers/baseProvider') as BaseProviderModule;
  return BaseLanguageModel.prototype.prepareRequestOptions(options);
}

function runContextBudgetPositiveTests(): void {
  const limits = { contextWindow: 1000000, maxInputTokens: 900000, maxOutputTokens: 100000 };
  const budget = resolveModelBudget(limits);
  assert.equal(budget.inputTokens, 400000, '默认输入预算为 400K');
  assert.equal(budget.inputCeiling, 900000, '输入能力上限保持 900K');
  assert.equal(budget.outputTokens, 50000, '默认输出预算为 50K');
  assert.equal(budget.effectiveContextWindow, 450000);
  assert.ok(budget.presets.includes(400000), '预设包含默认预算');
  assert.ok(budget.presets.includes(900000), '预设包含能力上限');

  const configured = resolveModelBudget(limits, { outputTokens: 64000 });
  const selected = resolveRequestBudget(configured, 64000);
  assert.equal(selected.inputTokens, 64000);
  assert.equal(selected.outputTokens, 64000, '请求选择输入 64K 时输出预算保持 64K');
  assert.equal(selected.effectiveContextWindow, 128000);
  assert.equal(configured.inputTokens, 400000, '请求选择后模型默认预算保持原值');
  for (const current of [budget, configured, selected]) {
    assert.ok(Object.isFrozen(current), '解析预算已冻结');
    assert.ok(Object.isFrozen(current.presets), '预算预设已冻结');
    assert.ok(Object.isFrozen(current.adjustments), '预算调整记录已冻结');
  }
  console.log('PASS 纯预算保留默认值、能力上限、独立输出预算与冻结契约');
}

async function runStreamTimeoutTests(
  send: (options?: Record<string, unknown>, token?: import('vscode').CancellationToken) => Promise<string[]>,
  sendNonStreaming: () => Promise<string[]>,
): Promise<void> {
  const { mock } = require('node:test') as typeof import('node:test');
  const { logger } = require('../logging/outputChannelLogger') as typeof import('../logging/outputChannelLogger');
  const { readStreamTimeouts } = require('../config/configStore') as typeof import('../config/configStore');
  const original = { fetch: globalThis.fetch, settings: activeState.settings, info: logger.info, warn: logger.warn };
  const logs: Array<{ message: string; data: Record<string, unknown> }> = [];
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const encoder = new TextEncoder();
  let signal: AbortSignal;
  let source: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  let bytes = 0;
  const pushChunk = async (text: string, close = false) => {
    const chunk = encoder.encode(text);
    bytes += chunk.byteLength;
    source.enqueue(chunk);
    if (close) { source.close(); }
    await flush();
  };
  const push = (event: string | Record<string, unknown>) =>
    pushChunk(`${typeof event === 'string' ? event : `data: ${JSON.stringify(event)}`}\n\n`);
  const start = async (
    settings: Record<string, number>, token?: import('vscode').CancellationToken, contentType = 'text/event-stream',
  ) => {
    activeState.settings = settings;
    logs.length = 0;
    bytes = 0;
    cancelled = false;
    globalThis.fetch = async (_url, init) => {
      signal = init!.signal!;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { source = controller; },
        cancel() { cancelled = true; },
      }), { headers: { 'content-type': contentType } });
    };
    const result = send({}, token);
    await flush();
    return { result, signal };
  };
  const timeout = () => logs.find((log) => log.message === 'Language model streaming request timed out')?.data;
  const warnings = () => logs.filter((log) => log.message === 'Language model streaming request still running')
    .map((log) => log.data.warningSeconds);
  try {
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
    logger.info = logger.warn = (message, data) => {
      if (message.startsWith('Language model streaming')) { logs.push({ message, data: data as Record<string, unknown> }); }
    };
    activeState.settings = { streamFirstTokenTimeout: -1, streamIdleTimeout: 0.1, streamTotalTimeout: '1', streamWarningTimeout: -1 };
    assert.deepEqual(readStreamTimeouts(), {
      streamFirstTokenTimeout: 0, streamIdleTimeout: 0, streamTotalTimeout: 0, streamWarningTimeout: 180,
    });
    activeState.settings = { streamFirstTokenTimeout: 180 };
    globalThis.fetch = async (_url, init) => new Promise<Response>((_resolve, reject) => {
      signal = init!.signal!;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const headers = send();
    await flush();
    mock.timers.tick(179999);
    assert.equal(timeout(), undefined);
    mock.timers.tick(1);
    assert.match((await headers).join(''), /streamFirstTokenTimeout|first output|首个有效输出/);
    assert.deepEqual(warnings(), [], '首输出硬超时优先于同一时刻的软提醒');
    assert.equal(timeout()?.durationMs, 180000);
    assert.equal(timeout()?.firstTokenMs, null);
    assert.equal(timeout()?.receivedBytes, 0);
    assert.equal(timeout()?.lastNetworkDataAt, null);
    assert.equal(timeout()?.lastSseEventAt, null);

    const hidden = await start({});
    mock.timers.tick(1000);
    await push({ type: 'response.in_progress' });
    const inProgressAt = new Date().toISOString();
    mock.timers.tick(1000);
    await push('data: invalid-json');
    const malformedAt = new Date().toISOString();
    mock.timers.tick(178000);
    const warning = logs.find((l) => l.data.warningSeconds === 180)?.data;
    assert.equal(warning?.lastNetworkDataAt, malformedAt);
    assert.equal(warning?.lastSseEventAt, inProgressAt);
    assert.equal(warning?.lastEffectiveEventAt, null);
    assert.equal(warning?.firstTokenMs, null);
    mock.timers.tick(30000);
    await push({ type: 'response.output_text.delta', delta: 'first' });
    const firstOutputAt = new Date().toISOString();
    mock.timers.tick(90000);
    assert.deepEqual(warnings(), [180, 300]);
    mock.timers.tick(360000);
    assert.equal(hidden.signal.aborted, false, '默认允许首输出等待、长时间静默及总耗时超过 600 秒');
    assert.equal(timeout(), undefined);
    await push('data: [DONE]');
    assert.deepEqual(await hidden.result, ['first']);
    const completed = logs.find((l) => l.message.endsWith('response completed'))?.data;
    assert.equal(completed?.firstTokenMs, 210000);
    assert.equal(completed?.lastEffectiveEventAt, firstOutputAt);
    assert.equal(completed?.lastSseEventAt, new Date().toISOString());
    assert.equal(completed?.lastNetworkDataAt, completed?.lastSseEventAt);

    const upstream = await start({});
    const upstreamError = assert.rejects(upstream.result, /stream closed before response\.completed|requestFailed/);
    await push({ type: 'response.output_text.delta', delta: 'partial' });
    mock.timers.tick(900000);
    assert.equal(upstream.signal.aborted, false);
    await push({
      type: 'response.failed',
      response: { error: { type: 'server_error', code: 'request_timeout', message: 'stream closed before response.completed' } },
    });
    await upstreamError;
    assert.equal(timeout(), undefined, '上游 request_timeout 交给宿主处理，不转换成本地主动超时');

    const first = await start({ streamFirstTokenTimeout: 3, streamIdleTimeout: 1, streamTotalTimeout: 0 });
    mock.timers.tick(2000);
    await push(': heartbeat');
    await push({ type: 'response.created' });
    await push({ type: 'response.output_text.delta', delta: '' });
    mock.timers.tick(1000);
    assert.match((await first.result).join(''), /streamFirstTokenTimeout|first output|首个有效输出/);
    assert.ok(first.signal.aborted && cancelled);
    assert.equal(timeout()?.timeout, 'streamFirstTokenTimeout');
    assert.equal(timeout()?.receivedBytes, bytes);

    const idle = await start({ streamFirstTokenTimeout: 0, streamIdleTimeout: 3, streamTotalTimeout: 0 });
    mock.timers.tick(5000);
    await push({ type: 'response.reasoning_summary_text.delta', delta: 'private thinking' });
    mock.timers.tick(2000);
    await push({ type: 'response.output_text.delta', delta: '正文' });
    mock.timers.tick(2000);
    await push({ type: 'response.function_call_arguments.delta', item_id: 'it', delta: 'private argument' });
    const lastOutput = new Date().toISOString();
    mock.timers.tick(1000);
    await push({ type: 'response.in_progress' });
    const lastSse = new Date().toISOString();
    mock.timers.tick(1999);
    await push(': ping');
    const lastNetwork = new Date().toISOString();
    assert.equal(idle.signal.aborted, false);
    mock.timers.tick(1);
    const idleParts = await idle.result;
    assert.equal(idleParts[0], '正文');
    assert.match(idleParts[1], /streamIdleTimeout|without new output|未收到新的有效输出/);
    assert.equal(timeout()?.timeout, 'streamIdleTimeout');
    assert.equal(timeout()?.durationMs, 12000);
    assert.equal(timeout()?.firstTokenMs, 5000);
    assert.equal(timeout()?.lastEffectiveEventAt, lastOutput);
    assert.equal(timeout()?.lastSseEventAt, lastSse);
    assert.equal(timeout()?.lastNetworkDataAt, lastNetwork);
    assert.equal(timeout()?.receivedBytes, bytes);
    assert.equal(timeout()?.thinkingDeltaCount, 1);
    assert.equal(timeout()?.textDeltaCount, 1);
    assert.equal(timeout()?.toolArgumentDeltaCount, 1);
    assert.equal(timeout()?.responseCompleted, false);
    assert.doesNotMatch(JSON.stringify(logs), /private thinking|private argument|正文/);

    const padding = await start({ streamIdleTimeout: 3 });
    await push({ type: 'response.function_call_arguments.delta', item_id: 'call', name: 'edit', delta: '{"x":"' });
    mock.timers.tick(1500);
    await push({ type: 'response.function_call_arguments.delta', item_id: 'call', delta: '   ' });
    mock.timers.tick(1500);
    await push({ type: 'response.function_call_arguments.delta', item_id: 'call', delta: '"}' });
    const lastArgumentProgress = new Date().toISOString();
    for (let i = 0; i < 2; i++) {
      mock.timers.tick(1200);
      await push({ type: 'response.function_call_arguments.delta', item_id: 'call', delta: ' \t' });
    }
    const lastPadding = new Date().toISOString();
    mock.timers.tick(600);
    await padding.result;
    assert.equal(timeout()?.timeout, 'streamIdleTimeout');
    assert.equal(timeout()?.lastEffectiveEventAt, lastArgumentProgress);
    assert.equal(timeout()?.lastToolArgumentProgressAt, lastArgumentProgress);
    assert.equal(timeout()?.lastNetworkDataAt, lastPadding);
    assert.equal(timeout()?.toolArgumentDeltaCount, 5);

    const paddingFirst = await start({ streamFirstTokenTimeout: 1 });
    await push({ type: 'response.function_call_arguments.delta', item_id: 'call', delta: '\t  ' });
    mock.timers.tick(1000);
    await paddingFirst.result;
    assert.equal(timeout()?.timeout, 'streamFirstTokenTimeout');
    assert.equal(timeout()?.firstTokenMs, null);

    const active = await start({ streamTotalTimeout: 600 });
    for (let seconds = 60; seconds <= 1200; seconds += 60) {
      mock.timers.tick(60000);
      assert.equal(active.signal.aborted, false, `收到持续输出的请求不应在第 ${seconds} 秒中断`);
      assert.deepEqual(warnings(), [180, 300].filter((threshold) => threshold <= seconds));
      await push({ type: 'response.output_text.delta', delta: 'next' });
    }
    assert.ok(logs.some((entry) => entry.message === 'Language model streaming progress'));
    await push('data: [DONE]');
    assert.deepEqual(await active.result, Array(20).fill('next'));
    mock.timers.tick(600000);
    assert.equal(timeout(), undefined, '正常结束后应清除静默计时器');

    const silent = await start({ streamTotalTimeout: 600 });
    mock.timers.tick(590000);
    await push(': heartbeat');
    mock.timers.tick(590000);
    assert.equal(silent.signal.aborted, false, '首次有效输出前，心跳也重置网络计时');
    await push({ type: 'response.output_text.delta', delta: 'partial' });
    const outputAt = new Date().toISOString();
    mock.timers.tick(590000);
    assert.equal(silent.signal.aborted, false);
    await pushChunk('data: {"type":"response.output_text.delta","delta":"');
    const lastChunkAt = new Date().toISOString();
    mock.timers.tick(599999);
    assert.equal(silent.signal.aborted, false, '不完整的 SSE 帧也应重置静默计时');
    await pushChunk('');
    mock.timers.tick(1);
    assert.ok(silent.signal.aborted, '空块不能延长静默计时，最后一个非空块后满 600 秒应中断');
    const silentParts = await silent.result;
    assert.equal(silentParts.length, 2);
    assert.equal(silentParts[0], 'partial');
    assert.match(silentParts[1], /streamTotalTimeout|600s without receiving data|600 秒未收到数据/);
    assert.ok(cancelled);
    assert.equal(timeout()?.timeout, 'streamTotalTimeout');
    assert.equal(timeout()?.durationMs, 2370000);
    assert.equal(timeout()?.lastNetworkDataAt, lastChunkAt);
    assert.equal(timeout()?.lastEffectiveEventAt, outputAt);
    assert.equal(timeout()?.lastSseEventAt, outputAt);
    assert.equal(timeout()?.receivedBytes, bytes);
    assert.equal(timeout()?.textDeltaCount, 1);

    const noData = await start({ streamTotalTimeout: 2 });
    mock.timers.tick(1999);
    assert.equal(noData.signal.aborted, false);
    mock.timers.tick(1);
    assert.ok(noData.signal.aborted, '未收到任何数据时从请求发起时计时');
    await noData.result;
    assert.equal(timeout()?.lastNetworkDataAt, null);
    assert.equal(timeout()?.durationMs, 2000);

    const json = await start({ streamTotalTimeout: 2 }, undefined, 'application/json');
    mock.timers.tick(1500);
    await pushChunk('{"output_text":"');
    mock.timers.tick(1500);
    assert.equal(json.signal.aborted, false, '流式请求收到分块 JSON 时也按最后数据计时');
    await pushChunk('json-ok"}', true);
    assert.deepEqual(await json.result, ['json-ok']);
    assert.equal(timeout(), undefined);

    const slow = await start({ streamWarningTimeout: 2, streamFirstTokenTimeout: 0 });
    mock.timers.tick(2000);
    assert.deepEqual(warnings(), [2]);
    mock.timers.tick(120000);
    assert.deepEqual(warnings(), [2, 122]);
    await push({ type: 'response.output_text.delta', delta: 'slow-ok' });
    await push('data: [DONE]');
    assert.deepEqual(await slow.result, ['slow-ok']);
    assert.equal(slow.signal.aborted, false);

    const done = await start({ streamFirstTokenTimeout: 0, streamIdleTimeout: 0, streamTotalTimeout: 0, streamWarningTimeout: 0 });
    mock.timers.tick(601000);
    assert.deepEqual(warnings(), []);
    await push({ type: 'response.output_text.delta', delta: 'ok' });
    await push({ type: 'response.completed', response: { id: 'response-ok', output: [] } });
    assert.deepEqual(await done.result, ['ok']);
    assert.ok(cancelled, '完成事件后释放未关闭的响应流');
    assert.equal(logs.find((l) => l.message.endsWith('response completed'))?.data.responseCompleted, true);
    const count = logs.length;
    mock.timers.tick(301000);
    assert.equal(logs.length, count, '请求结束后不再记录进度');

    const cancellation = new FakeEventEmitter<void>();
    const stopped = await start({}, { isCancellationRequested: false, onCancellationRequested: cancellation.event } as never);
    const stoppedError = assert.rejects(stopped.result, /requestCancelled|cancelled|已取消/i);
    cancellation.fire();
    await stoppedError;
    mock.timers.tick(301000);
    assert.equal(timeout(), undefined);
    assert.ok(stopped.signal.aborted && cancelled);

    activeState.settings = { streamTotalTimeout: 600 };
    globalThis.fetch = async (_url, init) => {
      mock.timers.tick(601000);
      assert.equal(init?.signal?.aborted, false);
      return new Response(JSON.stringify({ output_text: 'non-stream' }));
    };
    assert.deepEqual(await sendNonStreaming(), ['non-stream']);
    console.log('PASS 流式首输出、输出间隔、持续输出 1200 秒、网络静默 600 秒、分块 JSON、取消及非流式隔离');
  } finally {
    mock.timers.reset();
    activeState.settings = original.settings;
    globalThis.fetch = original.fetch;
    logger.info = original.info;
    logger.warn = original.warn;
  }
}

/** 通过真实 provider 和协议响应验证 adapter 的请求边界。 */
async function runLMChatProviderAdapterContextEndToEndTests(
  genericProviderModule: GenericProviderModule,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
  contextUsageStateModule: ContextUsageStateModule,
): Promise<void> {
  const vscode = require('vscode') as typeof import('vscode');
  const { GenericAIProvider } = genericProviderModule;
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;
  const { ContextUsageState, buildContextStatusText, buildContextStatusTooltip } = contextUsageStateModule;
  const originalFetch = globalThis.fetch;

  async function createHarness(apiStyle: import('../config/configStore').VendorApiStyle, streaming = false) {
    const vendor: import('../config/configStore').VendorConfig = {
      name: 'adapter-context',
      baseUrl: 'https://adapter.example.test/v1',
      authType: 'bearer',
      defaultApiStyle: apiStyle,
      useModelsEndpoint: false,
      defaultVision: false,
      models: [{
        name: 'model', apiStyle, streaming,
        contextWindow: 1000000, maxInputTokens: 900000, maxOutputTokens: 100000,
        limitSource: 'configured', contextBudget: { inputTokens: 400000, outputTokens: 64000 },
        capabilities: { thinking: false },
      }],
    };
    let apiKey = 'entry-test-key';
    let keyReads = 0;
    const store = {
      onDidChange: () => new vscode.Disposable(() => {}),
      getVendors: () => [vendor],
      getApiKey: async () => { keyReads += 1; return apiKey; },
      isAutoRefreshModelsEnabled: () => false,
      getMaxContextWindowOverride: () => undefined,
    };
    const provider = new GenericAIProvider(createExtensionContext() as never, store as unknown as InstanceType<ConfigStoreCtor>);
    await provider.refreshModels();
    const usageState = new ContextUsageState();
    const adapter = new LMChatProviderAdapter(provider, undefined, usageState);
    const model = provider.getModel('adapter-context/model')!;
    const parts: string[] = [];
    const toolInputs: unknown[] = [];
    return {
      vendor, provider, usageState, model, toolInputs,
      keyReads: () => keyReads,
      rotateKey: () => { apiKey = 'refreshed-test-key'; },
      async send(options: Record<string, unknown> = {}, token?: import('vscode').CancellationToken): Promise<string[]> {
        parts.length = 0;
        toolInputs.length = 0;
        await adapter.provideLanguageModelChatResponse(
          { id: model.id, name: model.name } as never,
          [{ role: vscode.LanguageModelChatMessageRole.User, name: undefined, content: [new vscode.LanguageModelTextPart('你好')] }],
          options as never,
          { report: (part) => {
            if (part instanceof vscode.LanguageModelTextPart) { parts.push(part.value); }
            if (part instanceof vscode.LanguageModelToolCallPart) { toolInputs.push(part.input); }
          } },
          token ?? { isCancellationRequested: false, onCancellationRequested: () => new vscode.Disposable(() => {}) },
        );
        return [...parts];
      },
      dispose(): void { adapter.dispose(); usageState.dispose(); provider.dispose(); },
    };
  }

  try {
    const retry = await createHarness('chat-completions', true);
    try {
      const requests: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
      const keyReadsBefore = retry.keyReads();
      globalThis.fetch = (async (url, init) => {
        requests.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
        if (requests.length === 1) {
          // 在首个空流完成前刷新配置，后续自动重试仍属于入口逻辑请求。
          retry.vendor.baseUrl = 'https://refreshed.example.test/v1';
          retry.vendor.authType = 'x-api-key';
          retry.vendor.models[0].contextBudget = { inputTokens: 16000, outputTokens: 8000 };
          retry.rotateKey();
          await retry.provider.refreshModels();
          return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
        }
        const payload = {
          choices: [{ message: { content: '重试完成' } }],
          usage: { prompt_tokens: 12000, completion_tokens: 2000 },
        };
        return new Response(JSON.stringify(payload), {
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;
      assert.deepEqual(await retry.send({ modelOptions: { contextSize: 64000 } }), ['重试完成']);
      assert.equal(requests.length, 2, '首个空流后自动重试成功');
      for (const request of requests) {
        assert.equal(request.url, 'https://adapter.example.test/v1/chat/completions');
        assert.equal(request.headers.get('authorization'), 'Bearer entry-test-key');
        assert.equal(request.headers.get('x-api-key'), null, '重试沿用入口认证方式');
        assert.equal(request.body.max_tokens, 64000);
      }
      assert.deepEqual(requests.map((request) => request.body.stream), [true, true], '空流重试沿用入口流式配置');
      // 刷新也读取凭据；重试只复用入口读取结果。
      assert.equal(retry.keyReads() - keyReadsBefore, 2, '入口请求与配置刷新各读取一次凭据');
      const snapshot = retry.usageState.getSnapshot()!;
      assert.equal(snapshot.usageAvailable, true);
      assert.equal(snapshot.inputBudget, 64000);
      assert.equal(snapshot.outputBudget, 64000);
      assert.equal(snapshot.totalContextWindow, 128000);
      assert.equal(snapshot.promptTokens, 12000);
      assert.equal(snapshot.completionTokens, 2000);
      const refreshed = retry.provider.getModel(retry.model.id)!;
      assert.equal(refreshed.contextBudget.inputTokens, 16000, '刷新后的模型发布新输入预算');
      assert.equal(refreshed.contextBudget.outputTokens, 8000, '刷新后的模型发布新输出预算');
      console.log('PASS adapter 空流自动重试跨配置刷新沿用入口端点、认证与预算');
    } finally { retry.dispose(); }

    const responses = await createHarness('responses', true);
    try {
      const streamFlags: boolean[] = [];
      globalThis.fetch = async (_url, init) => {
        streamFlags.push(JSON.parse(String(init?.body)).stream);
        const headers = { 'content-type': 'text/event-stream' };
        if (streamFlags.length === 1) {
          return new Response(new ReadableStream({
            start(controller) { controller.error(new TypeError('connection reset')); },
          }), { headers });
        }
        return new Response('data: {"type":"response.output_text.delta","delta":"完成"}\n\ndata: [DONE]\n\n', { headers });
      };
      await assert.rejects(responses.send(), /connection reset/);
      assert.deepEqual(streamFlags, [true], '断流不自动重发');
      assert.deepEqual(await responses.send(), ['完成']);
      assert.deepEqual(streamFlags, [true, true], '同一模型断流后下一次请求仍使用流式');
      console.log('PASS responses 断流仅影响当前请求');
    } finally { responses.dispose(); }

    const timed = await createHarness('responses', true);
    const untimed = await createHarness('responses', false);
    try {
      await runStreamTimeoutTests(timed.send, untimed.send);
    } finally { timed.dispose(); untimed.dispose(); }

    const toolStreams = require('./toolArgumentStream.test') as typeof import('./toolArgumentStream.test');
    const savedToolSettings = activeState.settings;
    try {
      activeState.settings = {};
      await toolStreams.runToolArgumentStreamTests(createHarness, activeState.settings);
    } finally { activeState.settings = savedToolSettings; }

    for (const apiStyle of ['chat-completions', 'responses', 'messages'] as const) {
      const harness = await createHarness(apiStyle);
      try {
        const bodies: Array<Record<string, unknown>> = [];
        globalThis.fetch = (async (_url, init) => {
          bodies.push(JSON.parse(String(init?.body)));
          const hasUsage = bodies.length === 1;
          const text = hasUsage ? '带用量完成' : '本次完成';
          const payload = apiStyle === 'messages'
            ? { content: [{ type: 'text', text }], ...(hasUsage ? { usage: { input_tokens: 12000, output_tokens: 2000 } } : {}) }
            : apiStyle === 'responses'
              ? { output_text: text, ...(hasUsage ? { usage: { input_tokens: 12000, output_tokens: 2000 } } : {}) }
              : { choices: [{ message: { content: text } }], ...(hasUsage ? { usage: { prompt_tokens: 12000, completion_tokens: 2000 } } : {}) };
          return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
        }) as typeof fetch;
        assert.deepEqual(await harness.send({ modelConfiguration: { contextSize: 128000 } }), ['带用量完成']);
        assert.equal(bodies[0].stream, false, `${apiStyle} 尊重显式 streaming: false`);
        const previous = harness.usageState.getSnapshot()!;
        assert.equal(previous.usageAvailable, true);
        assert.equal(previous.promptTokens, 12000);
        assert.equal(previous.completionTokens, 2000);
        assert.equal(previous.inputBudget, 128000);
        assert.equal(previous.outputBudget, 64000);
        assert.ok(buildContextStatusText(previous).endsWith('40%'));

        const options = { modelConfiguration: { contextSize: 64000 }, modelOptions: { contextSize: 256000 } };
        assert.deepEqual(await harness.send(options), ['本次完成']);
        const latest = harness.usageState.getSnapshot()!;
        assert.equal(latest.usageAvailable, false, '最近完成请求标记用量未知');
        assert.equal(latest.inputBudget, 64000, '宿主选择优先于调用参数中的输入预算');
        assert.equal(latest.outputBudget, 64000, '输入选择后输出预算保持原值');
        assert.equal(latest.outputBuffer, 64000);
        assert.equal(latest.totalContextWindow, 128000);
        assert.equal(latest.modelContextWindow, 1000000);
        assert.equal(latest.modelId, harness.model.id);
        assert.deepEqual([latest.promptTokens, latest.completionTokens, latest.totalTokens], [0, 0, 0]);
        assert.ok(latest !== previous, '最新请求发布独立快照');
        assert.ok(latest.traceId !== previous.traceId, '快照关联最近完成请求');
        assert.ok(latest.recordedAt >= previous.recordedAt);
        assert.equal(buildContextStatusText(latest), 'CodingPlans\u00A0Context\u00A0--');
        const tooltip = buildContextStatusTooltip(latest);
        for (const entry of ['最近完成请求', '缺少用量，实际占用未知', 'Prompt: -- / 64K', 'Completion: -- / 64K']) {
          assert.ok(tooltip.includes(entry));
        }
        const outputField = apiStyle === 'responses' ? 'max_output_tokens' : 'max_tokens';
        assert.deepEqual(bodies.map((body) => body[outputField]), [64000, 64000]);
        assert.equal(options.modelConfiguration.contextSize, 64000);
        assert.equal(options.modelOptions.contextSize, 256000, '调用方 options 保持原值');
        console.log(`PASS adapter ${apiStyle} 连续成功请求发布最新未知用量并保留宿主预算`);
      } finally { harness.dispose(); }
    }
  } finally { globalThis.fetch = originalFetch; }
}

async function runLMChatProviderAdapterEmptyResponseRetryTests(
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
    LanguageModelError: new (message: string) => Error & { code?: string };
    LanguageModelTextPart: new (value: string) => { value: string };
  };
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;

  let sendCount = 0;
  const targetModel = {
    id: 'vendor/model',
    name: 'model',
    maxTokens: 32000,
    contextBudget: resolveModelBudget({ maxInputTokens: 32000 }),
    prepareRequestOptions: prepareMockRequestOptions,
    sendRequest: async () => {
      sendCount += 1;
      if (sendCount === 1) {
        return {
          stream: (async function* () {
            const error = new vscode.LanguageModelError('Request failed: Upstream model returned an empty response.');
            error.code = 'coding-plans.empty-model-response';
            throw error;
          })(),
          text: (async function* () {})(),
        };
      }

      return {
        stream: (async function* () {
          yield new vscode.LanguageModelTextPart('retry succeeded');
        })(),
        text: (async function* () {
          yield 'retry succeeded';
        })(),
      };
    },
  };

  const fakeProvider = {
    getVendor(): string {
      return 'coding-plans';
    },
    getModel(modelId: string): typeof targetModel | undefined {
      return modelId === targetModel.id ? targetModel : undefined;
    },
    onDidChangeModels(): { dispose(): void } {
      return new vscode.Disposable();
    },
  };

  const adapter = new LMChatProviderAdapter(fakeProvider as never);
  const reportedParts: Array<{ value?: string }> = [];
  const progress = {
    report(part: { value?: string }): void {
      reportedParts.push(part);
    },
  };
  const model = {
    id: targetModel.id,
    name: targetModel.name,
  } as never;
  const messages = [
    {
      role: 1,
      content: [new vscode.LanguageModelTextPart('hello')],
    },
  ] as never;
  const token = {
    isCancellationRequested: false,
    onCancellationRequested(): { dispose(): void } {
      return new vscode.Disposable();
    },
  } as never;

  await adapter.provideLanguageModelChatResponse(model, messages, {} as never, progress as never, token);

  assert.equal(sendCount, 2);
  assert.deepEqual(
    reportedParts.map((part) => part.value),
    ['retry succeeded'],
  );
  adapter.dispose();
  console.log('PASS LMChatProviderAdapter 会在空响应且尚未输出内容时自动重试');
}

async function runManageVendorConfigurationTests(
  configStoreCtor: ConfigStoreCtor,
  extensionModule: ExtensionModule,
): Promise<void> {
  const vscodeMock = require('vscode') as {
    testState: {
      shownInformationMessages: Array<{ message: string; items: unknown[] }>;
      shownQuickPicks: Array<{ items: unknown[]; options: unknown }>;
      executedCommands: Array<{ command: string; args: unknown[] }>;
      enqueueQuickPickSelection(selection: unknown): void;
      enqueueInputBoxValue(value: string | undefined): void;
      clearQueuedInputs(): void;
    };
  };

  activeState = createState([
    {
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      useModelsEndpoint: false,
      models: [],
    },
  ]);
  const secretContext = createExtensionContextWithSecrets();
  const configStore = new configStoreCtor(secretContext.context as never);
  let refreshCount = 0;
  const refresh = async (vendorName?: string): Promise<void> => {
    assert.equal(vendorName, 'Vendor');
    refreshCount++;
  };

  vscodeMock.testState.shownInformationMessages.length = 0;
  vscodeMock.testState.shownQuickPicks.length = 0;
  vscodeMock.testState.executedCommands.length = 0;
  vscodeMock.testState.clearQueuedInputs();
  vscodeMock.testState.enqueueQuickPickSelection('Vendor');
  vscodeMock.testState.enqueueQuickPickSelection({ label: '设置 API Key', action: 'apiKey' });
  vscodeMock.testState.enqueueInputBoxValue('secret-key');

  try {
    await extensionModule.manageVendorConfiguration(configStore, refresh);
    assert.equal(secretContext.secrets.get('coding-plans.vendor.apiKey.Vendor'), 'secret-key');
    assert.equal(refreshCount, 1);
    assert.equal(vscodeMock.testState.shownQuickPicks.length, 2);
    assert.equal(vscodeMock.testState.shownInformationMessages[0]?.message, 'apiKeySaved');
    console.log('PASS 管理向导会从 vendors 动态选择供应商并保存对应 API Key 后刷新模型');
  } finally {
    configStore.dispose();
  }
}

async function runLMChatProviderAdapterModelFilteringTests(
  configStoreCtor: ConfigStoreCtor,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
  };
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;
  activeState = createState([
    {
      useModelsEndpoint: false,
      name: 'Vendor',
      baseUrl: 'https://example.test/v1',
      defaultApiStyle: 'chat-completions',
      models: [],
    },
    {
      useModelsEndpoint: false,
      name: 'Other',
      baseUrl: 'https://other.example.test/v1',
      defaultApiStyle: 'chat-completions',
      models: [],
    },
    {
      useModelsEndpoint: false,
      name: 'Anthropic',
      baseUrl: 'https://anthropic.example.test/v1',
      defaultApiStyle: 'messages',
      models: [],
    },
  ]);
  const secretContext = createExtensionContextWithSecrets();
  secretContext.secrets.set('coding-plans.vendor.apiKey.Vendor', 'configured');
  secretContext.secrets.set('coding-plans.vendor.apiKey.Anthropic', 'configured');
  const configStore = new configStoreCtor(secretContext.context as never);
  const models = [
    {
      id: 'Vendor/coder',
      name: 'coder',
      family: 'Vendor',
      apiStyle: 'chat-completions',
      description: 'Vendor coder',
      version: 'Vendor',
      maxInputTokens: 32000,
      maxOutputTokens: 16000,
      tokenLimits: { maxInputTokens: 32000, maxOutputTokens: 16000 },
      contextBudget: resolveModelBudget({ maxInputTokens: 32000, maxOutputTokens: 16000 }, { inputTokens: 16000 }),
      capabilities: { toolCalling: true, imageInput: false },
      inputCost: 4,
      cacheCost: 1,
      outputCost: 12,
      longContextInputCost: 6,
      longContextCacheCost: 2,
      longContextOutputCost: 18,
    },
    {
      id: 'Other/coder',
      name: 'coder',
      family: 'Other',
      apiStyle: 'responses',
      description: 'Other coder',
      version: 'Other',
      maxInputTokens: 32000,
      maxOutputTokens: 16000,
      tokenLimits: { maxInputTokens: 32000, maxOutputTokens: 16000 },
      contextBudget: resolveModelBudget({ maxInputTokens: 32000, maxOutputTokens: 16000 }),
      capabilities: { toolCalling: true, imageInput: false },
    },
    {
      id: 'Anthropic/coder',
      name: 'coder',
      family: 'Anthropic',
      apiStyle: 'messages',
      description: 'Anthropic coder',
      version: 'Anthropic',
      maxInputTokens: 32000,
      maxOutputTokens: 16000,
      tokenLimits: { maxInputTokens: 32000, maxOutputTokens: 16000 },
      contextBudget: resolveModelBudget({ maxInputTokens: 32000, maxOutputTokens: 16000 }),
      capabilities: { toolCalling: true, imageInput: false },
    },
  ];
  let availableModels = models;
  let refreshCount = 0;
  const fakeProvider = {
    getVendor(): string {
      return 'coding-plans';
    },
    getApiKey(): string {
      return '';
    },
    getAvailableModels(): typeof models {
      return availableModels;
    },
    async refreshModels(): Promise<void> {
      refreshCount += 1;
    },
    isModelDiscoveryUnsupported(): boolean {
      return false;
    },
    onDidChangeModels(): { dispose(): void } {
      return new vscode.Disposable();
    },
  };

  const adapter = new LMChatProviderAdapter(fakeProvider as never, configStore);
  try {
    const unscopedModels = await adapter.provideLanguageModelChatInformation({ silent: false } as never, {} as never);
    assert.deepEqual(unscopedModels, []);

    const defaultRootModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Coding Plans',
      } as never,
      {} as never,
    );
    assert.deepEqual(defaultRootModels, []);

    const unresolvedGroupModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Group',
      } as never,
      {} as never,
    );
    assert.deepEqual(unresolvedGroupModels, []);

    const vendorGroupModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Vendor',
      } as never,
      {} as never,
    );
    assert.deepEqual(
      vendorGroupModels.map((model) => model.id),
      ['Vendor/coder'],
    );
    assert.equal((vendorGroupModels[0]?.capabilities as unknown as { agentMode?: boolean })?.agentMode, undefined);
    assert.equal('thinking' in ((vendorGroupModels[0] ?? {}) as unknown as Record<string, unknown>), false);
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                type?: string;
                default?: unknown;
                group?: string;
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema
        ? Object.prototype.hasOwnProperty.call(
            (vendorGroupModels[0] as unknown as { configurationSchema?: Record<string, unknown> }).configurationSchema,
            'type',
          )
        : false,
      false,
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                type?: string;
                default?: unknown;
                group?: string;
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.type,
      'string',
    );
    assert.deepEqual(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.enum,
      ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
                group?: string;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.default,
      'high',
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                group?: string;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.group,
      'navigation',
    );
    assert.deepEqual(
      Object.keys(
        (
          vendorGroupModels[0] as unknown as {
            configurationSchema?: {
              properties?: Record<string, unknown>;
            };
          }
        ).configurationSchema?.properties ?? {},
      ),
      ['contextSize', 'reasoningEffort', 'thinkingType'],
    );
    const contextSchema = (vendorGroupModels[0] as unknown as {
      configurationSchema: { properties: Record<string, { type: string; enum: number[]; default: number; group: string }> };
    }).configurationSchema.properties.contextSize;
    assert.equal(contextSchema.type, 'number');
    assert.deepEqual(contextSchema.enum, [...models[0].contextBudget.presets]);
    assert.equal(contextSchema.default, 16000);
    assert.equal(vendorGroupModels[0]?.maxInputTokens, 32000);
    assert.equal(vendorGroupModels[0]?.maxOutputTokens, 16000);
    assert.equal(contextSchema.group, 'tokens');
    assert.deepEqual(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.enum,
      ['enabled', 'disabled', 'default'],
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                title?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.title,
      'Thinking Type',
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.default,
      'default',
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.thinking,
      undefined,
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.temperature,
      undefined,
    );
    assert.equal((vendorGroupModels[0] as unknown as { inputCost?: number }).inputCost, 4);
    assert.equal((vendorGroupModels[0] as unknown as { cacheCost?: number }).cacheCost, 1);
    assert.equal((vendorGroupModels[0] as unknown as { outputCost?: number }).outputCost, 12);
    assert.equal((vendorGroupModels[0] as unknown as { longContextInputCost?: number }).longContextInputCost, 6);
    assert.equal((vendorGroupModels[0] as unknown as { longContextCacheCost?: number }).longContextCacheCost, 2);
    assert.equal((vendorGroupModels[0] as unknown as { longContextOutputCost?: number }).longContextOutputCost, 18);

    availableModels = [
      {
        ...models[0],
        id: 'Vendor/limited',
        name: 'limited',
        apiType: 'responses',
        editTools: ['apply-patch'],
        supportsReasoningEffort: ['high', 'xhigh'],
        reasoningEffortFormat: 'responses',
        zeroDataRetentionEnabled: false,
      } as never,
    ];
    const limitedVendorModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Vendor',
      } as never,
      {} as never,
    );
    assert.deepEqual(
      (
        limitedVendorModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
                default?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.enum,
      ['high', 'xhigh'],
    );
    assert.equal(
      (
        limitedVendorModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.default,
      'high',
    );
    assert.equal((limitedVendorModels[0] as unknown as { editTools?: readonly string[] }).editTools, undefined);
    assert.equal(
      (
        limitedVendorModels[0]?.capabilities as {
          editTools?: readonly string[];
          editToolsHint?: readonly string[];
        }
      ).editTools,
      undefined,
    );
    assert.deepEqual(
      (
        limitedVendorModels[0]?.capabilities as {
          editToolsHint?: readonly string[];
        }
      ).editToolsHint,
      ['apply-patch'],
    );
    assert.equal(
      (limitedVendorModels[0] as unknown as { zeroDataRetentionEnabled?: boolean }).zeroDataRetentionEnabled,
      false,
    );

    availableModels = [
      {
        ...models[0],
        id: 'Vendor/non-thinking',
        name: 'non-thinking',
        capabilities: {
          ...models[0].capabilities,
          thinking: false,
        },
      } as never,
    ];
    const nonThinkingVendorModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Vendor',
      } as never,
      {} as never,
    );
    assert.equal(
      (
        nonThinkingVendorModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort,
      undefined,
    );
    availableModels = models;

    const otherGroupModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Other',
      } as never,
      {} as never,
    );
    assert.deepEqual(
      otherGroupModels.map((model) => model.id),
      ['Other/coder'],
    );
    assert.equal(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.temperature,
      undefined,
    );
    assert.deepEqual(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.enum,
      ['low', 'medium', 'high', 'xhigh', 'max'],
    );
    assert.equal(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.default,
      'high',
    );
    assert.deepEqual(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
                default?: unknown;
                title?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningSummary?.enum,
      ['none', 'auto', 'concise', 'detailed'],
    );
    assert.equal(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
                title?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningSummary?.default,
      'auto',
    );
    assert.equal(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                title?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningSummary?.title,
      'Reasoning Summary',
    );
    assert.equal(
      (
        vendorGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.reasoningSummary,
      undefined,
    );
    assert.equal(
      (
        otherGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.personality,
      undefined,
    );

    const anthropicGroupModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Anthropic',
      } as never,
      {} as never,
    );
    assert.deepEqual(
      anthropicGroupModels.map((model) => model.id),
      ['Anthropic/coder'],
    );
    assert.equal(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                type?: string;
                default?: unknown;
                group?: string;
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.type,
      'string',
    );
    assert.equal(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                title?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.title,
      'Thinking Type',
    );
    assert.deepEqual(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.enum,
      ['think', 'non-think'],
    );
    assert.equal(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.thinkingType?.default,
      'think',
    );
    assert.equal(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.thinking,
      undefined,
    );
    assert.deepEqual(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                enum?: unknown[];
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.enum,
      ['low', 'medium', 'high', 'xhigh', 'max'],
    );
    assert.equal(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<
              string,
              {
                default?: unknown;
              }
            >;
          };
        }
      ).configurationSchema?.properties?.reasoningEffort?.default,
      'high',
    );
    assert.equal(
      (
        anthropicGroupModels[0] as unknown as {
          configurationSchema?: {
            properties?: Record<string, unknown>;
          };
        }
      ).configurationSchema?.properties?.thinkingEffort,
      undefined,
    );

    const vendorModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Group',
        configuration: { vendorName: 'Vendor' },
      } as never,
      {} as never,
    );
    assert.deepEqual(
      vendorModels.map((model) => model.id),
      ['Vendor/coder'],
    );

    availableModels = [];
    secretContext.secrets.clear();
    refreshCount = 0;
    const silentEmptyModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'Vendor',
      } as never,
      {} as never,
    );
    assert.equal(refreshCount, 1);
    assert.deepEqual(silentEmptyModels, []);
    console.log(
      'PASS LMChatProviderAdapter 仅在真实供应商 group 或 configuration 场景暴露模型，并按协议暴露 More Actions schema',
    );
  } finally {
    adapter.dispose();
    configStore.dispose();
  }
}

async function runPickerEndpointDiscoveryTests(
  configStoreCtor: ConfigStoreCtor,
  genericProviderModule: GenericProviderModule,
  adapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  activeState = createState([{
    name: 'unrelated', baseUrl: 'https://unrelated.test/v1', useModelsEndpoint: true,
    models: [{ name: 'preserved' }],
  }], { autoRefreshModels: false });
  const context = createExtensionContextWithSecrets();
  context.secrets.set('coding-plans.vendor.apiKey.unrelated', 'unrelated-secret');
  const store = new configStoreCtor(context.context as never);
  const provider = new genericProviderModule.GenericAIProvider(context.context as never, store);
  let adapter = new adapterModule.LMChatProviderAdapter(provider, store);
  const originalFetch = globalThis.fetch;
  const endpointCalls: string[] = [];
  let fail = false;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://models.dev/')) {
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    }
    assert.ok(url.startsWith('https://picker.test/'), '新增供应商不得触发其他供应商的远端发现');
    assert.ok(url.endsWith('/models'));
    assert.ok(new Headers(init?.headers).get('authorization'));
    endpointCalls.push(url);
    return new Response(JSON.stringify(fail ? { error: 'denied' } : { data: [{ id: 'test-model' }] }), {
      status: fail ? 401 : 200, headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  const configuration = { vendorName: '123', baseUrl: 'https://picker.test/v1', apiKey: 'picker-secret' };
  const query = () => adapter.provideLanguageModelChatInformation({
    silent: true, group: 'Coding Plans 2', configuration,
  } as never, {} as never);
  try {
    await store.ready();
    await provider.initialize();
    assert.equal(endpointCalls.length, 0);
    const first = await query();
    assert.equal(endpointCalls.length, 1, JSON.stringify({ vendor: store.getVendor('123'), models: provider.getAvailableModels().map((model) => model.id) }));
    assert.deepEqual(first.map((model) => model.id), ['123/test-model']);
    assert.equal(endpointCalls.length, 1);
    assert.equal(store.getVendor('123')?.models[0].name, 'test-model');
    assert.ok(provider.getAvailableModels().some((model) => model.id === 'unrelated/preserved'));
    await Promise.all([query(), query()]);
    assert.equal(endpointCalls.length, 1, '静默查询和模型写回事件不能重复发现');

    configuration.apiKey = 'rotated-secret';
    await Promise.all([query(), query()]);
    assert.equal(endpointCalls.length, 2, '密钥改变后只发现一次');
    configuration.baseUrl = 'https://picker.test/changed/v1';
    await query();
    assert.equal(endpointCalls.length, 3);
    assert.equal(endpointCalls[2], 'https://picker.test/changed/v1/models');

    fail = true;
    configuration.apiKey = 'rejected-secret';
    assert.deepEqual((await query()).map((model) => model.id), ['123/test-model']);
    const failedCount = endpointCalls.length;
    await query();
    assert.equal(endpointCalls.length, failedCount, '失败不能因 UI 重查造成重试循环');

    // An already persisted empty Add Models entry must recover after extension reload.
    fail = false;
    await store.updateVendorModels('123', []);
    adapter.dispose();
    adapter = new adapterModule.LMChatProviderAdapter(provider, store);
    assert.deepEqual((await query()).map((model) => model.id), ['123/test-model']);
    assert.equal(endpointCalls.length, failedCount + 1);
    assert.equal(JSON.stringify(activeState.vendors).includes('secret'), false);
    console.log('PASS 原生 Add Models 自动定向发现、写回并展示模型，配置变更与并发去重及失败回退');
  } finally {
    globalThis.fetch = originalFetch;
    adapter.dispose();
    provider.dispose();
    store.dispose();
  }
}

async function runLMChatProviderAdapterCliproxyapiPickerTests(
  configStoreCtor: ConfigStoreCtor,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
  };
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;

  activeState = createState([
    {
      name: 'cliproxyapi',
      baseUrl: 'https://cliproxyapi.jqknono.com/v1',
      defaultApiStyle: 'chat-completions',
      useModelsEndpoint: true,
      models: [],
    },
  ]);
  const secretContext = createExtensionContextWithSecrets();
  secretContext.secrets.set('coding-plans.vendor.apiKey.cliproxyapi', 'configured');
  const configStore = new configStoreCtor(secretContext.context as never);
  const models = [
    {
      id: 'cliproxyapi/o4-mini',
      name: 'o4-mini',
      family: 'cliproxyapi',
      apiStyle: 'chat-completions',
      description: 'cliproxyapi model',
      version: 'cliproxyapi',
      maxInputTokens: 32000,
      maxOutputTokens: 16000,
      tokenLimits: { maxInputTokens: 32000, maxOutputTokens: 16000 },
      contextBudget: resolveModelBudget({ maxInputTokens: 32000, maxOutputTokens: 16000 }),
      capabilities: { toolCalling: true, imageInput: false },
    },
  ];
  let refreshCount = 0;
  const fakeProvider = {
    getVendor(): string {
      return 'coding-plans';
    },
    getApiKey(): string {
      return '';
    },
    getAvailableModels(): typeof models {
      return models;
    },
    async refreshModels(): Promise<void> {
      refreshCount += 1;
      return undefined;
    },
    isModelDiscoveryUnsupported(): boolean {
      return false;
    },
    onDidChangeModels(): { dispose(): void } {
      return new vscode.Disposable();
    },
  };

  const adapter = new LMChatProviderAdapter(fakeProvider as never, configStore);
  try {
    const pickedModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'cliproxyapi',
        configuration: { vendorName: 'cliproxyapi', apiKey: ' native-secret ' },
      } as never,
      {} as never,
    );
    assert.deepEqual(
      pickedModels.map((model) => model.id),
      ['cliproxyapi/o4-mini'],
    );

    assert.equal(await configStore.getApiKey('cliproxyapi'), 'native-secret');
    assert.equal(secretContext.secrets.get('coding-plans.vendor.apiKey.cliproxyapi'), 'native-secret');
    assert.equal(activeState.updates.length, 0);

    const nonSilentModels = await adapter.provideLanguageModelChatInformation(
      {
        silent: false,
        group: 'cliproxyapi',
        configuration: { vendorName: 'cliproxyapi' },
      } as never,
      {} as never,
    );
    assert.deepEqual(
      nonSilentModels.map((model) => model.id),
      ['cliproxyapi/o4-mini'],
    );
    assert.equal(secretContext.secrets.get('coding-plans.vendor.apiKey.cliproxyapi'), 'native-secret');
    assert.equal(refreshCount, 0);

    activeState = createState([
      {
        name: 'cliproxyapi',
        baseUrl: 'https://cliproxyapi.jqknono.com/v1',
        defaultApiStyle: 'chat-completions',
        useModelsEndpoint: false,
        models: [],
      },
    ]);

    refreshCount = 0;
    const modelsAfterSettingsChange = await adapter.provideLanguageModelChatInformation(
      {
        silent: true,
        group: 'cliproxyapi',
        configuration: { vendorName: 'cliproxyapi' },
      } as never,
      {} as never,
    );
    assert.deepEqual(
      modelsAfterSettingsChange.map((model) => model.id),
      ['cliproxyapi/o4-mini'],
    );
    assert.equal(secretContext.secrets.get('coding-plans.vendor.apiKey.cliproxyapi'), 'native-secret');
    assert.equal(refreshCount, 0);

    const originalVendors = JSON.parse(JSON.stringify(activeState.vendors));
    await adapter.provideLanguageModelChatInformation(
      { silent: false, group: 'Custom endpoint', configuration: {
        vendorName: ' new-vendor ', baseUrl: ' https://new.example.test/v1 ', apiKey: ' new-secret ',
      } } as never,
      {} as never,
    );
    assert.deepEqual(activeState.vendors, [...originalVendors, {
      name: 'new-vendor', baseUrl: 'https://new.example.test/v1',
      useModelsEndpoint: true, models: [],
    }]);
    assert.equal(await configStore.getApiKey('new-vendor'), 'new-secret');
    assert.equal(activeState.updates.length, 1);
    assert.equal(activeState.updates[0].target, 3); // mock ConfigurationTarget.Global
    assert.equal(JSON.stringify(activeState.updates).includes('new-secret'), false);
    await adapter.provideLanguageModelChatInformation(
      { silent: true, configuration: { vendorName: 'new-vendor', baseUrl: 'https://new.example.test/v1' } } as never,
      {} as never,
    );
    assert.equal(activeState.updates.length, 1);
    assert.equal(await configStore.getApiKey('new-vendor'), 'new-secret');
    await assert.rejects(adapter.provideLanguageModelChatInformation(
      { silent: false, configuration: { vendorName: 'new-vendor', baseUrl: 'invalid', apiKey: 'bad-secret' } } as never,
      {} as never,
    ));
    assert.equal(activeState.updates.length, 1);
    assert.equal(await configStore.getApiKey('new-vendor'), 'new-secret');
    for (const configuration of [undefined, { baseUrl: 'https://example.test' }, { vendorName: 'incomplete' }]) {
      await adapter.provideLanguageModelChatInformation({ silent: true, configuration } as never, {} as never);
    }
    await adapter.provideLanguageModelChatInformation(
      { silent: false, configuration: { vendorName: 'cancelled', baseUrl: 'https://example.test' } } as never,
      { isCancellationRequested: true } as never,
    );
    assert.equal(activeState.updates.length, 1);
    assert.equal(configStore.getVendor('cancelled'), undefined);

    console.log('PASS LMChatProviderAdapter 原生选择器保存 Base URL 到全局配置并安全保存密钥');
  } finally {
    adapter.dispose();
    configStore.dispose();
  }
}

async function runLMChatProviderAdapterModelOptionsForwardingTests(
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
    LanguageModelTextPart: new (value: string) => { value: string };
  };
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;
  const requestSourceModelOptionKey = '__codingPlansRequestSource';

  let capturedOptions: Record<string, unknown> | undefined;
  const targetModel = {
    id: 'Vendor/reasoner',
    name: 'reasoner',
    maxTokens: 32000,
    contextBudget: resolveModelBudget({ maxInputTokens: 32000 }),
    prepareRequestOptions: prepareMockRequestOptions,
    async sendRequest(
      _messages: unknown[],
      options?: Record<string, unknown>,
    ): Promise<{
      stream: AsyncIterable<{ value: string }>;
      text: AsyncIterable<string>;
    }> {
      capturedOptions = options;
      return {
        stream: (async function* () {
          yield new vscode.LanguageModelTextPart('ok');
        })(),
        text: (async function* () {
          yield 'ok';
        })(),
      };
    },
  };

  const fakeProvider = {
    getVendor(): string {
      return 'coding-plans';
    },
    getModel(modelId: string): typeof targetModel | undefined {
      return modelId === targetModel.id ? targetModel : undefined;
    },
    onDidChangeModels(): { dispose(): void } {
      return new vscode.Disposable();
    },
  };

  const adapter = new LMChatProviderAdapter(fakeProvider as never);
  const reportedParts: Array<{ value?: string }> = [];
  try {
    await adapter.provideLanguageModelChatResponse(
      {
        id: targetModel.id,
        name: targetModel.name,
      } as never,
      [
        {
          role: 1,
          content: [new vscode.LanguageModelTextPart('hello')],
        },
      ] as never,
      {
        modelOptions: {
          thinkingEffort: 'high',
          [requestSourceModelOptionKey]: 'commit-message',
        },
      } as never,
      {
        report(part: { value?: string }): void {
          reportedParts.push(part);
        },
      } as never,
      {
        isCancellationRequested: false,
        onCancellationRequested(): { dispose(): void } {
          return new vscode.Disposable();
        },
      } as never,
    );

    assert.deepEqual(capturedOptions?.modelOptions, { reasoningEffort: 'high' });
    assert.deepEqual(
      reportedParts.map((part) => part.value),
      ['ok'],
    );
    console.log('PASS LMChatProviderAdapter 会归一推理强度并剥离内部 source 标记');
  } finally {
    adapter.dispose();
  }
}

async function runLMChatProviderAdapterModelConfigurationForwardingTest(
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
    LanguageModelTextPart: new (value: string) => { value: string };
  };
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;
  const targetModel = {
    id: 'Vendor/coder',
    name: 'coder',
    maxTokens: 64000,
    contextBudget: resolveModelBudget({ maxInputTokens: 64000 }),
    prepareRequestOptions: prepareMockRequestOptions,
    async sendRequest(_messages: unknown[], options?: { modelOptions?: Record<string, unknown> }): Promise<unknown> {
      capturedOptions = options;
      return {
        stream: (async function* stream(): AsyncIterable<{ value: string }> {
          yield { value: 'ok' };
        })(),
      };
    },
  };
  let capturedOptions: { modelOptions?: Record<string, unknown> } | undefined;

  const fakeProvider = {
    getVendor(): string {
      return 'coding-plans';
    },
    getModel(modelId: string): typeof targetModel | undefined {
      return modelId === targetModel.id ? targetModel : undefined;
    },
    onDidChangeModels(): { dispose(): void } {
      return new vscode.Disposable();
    },
  };

  const adapter = new LMChatProviderAdapter(fakeProvider as never);
  const reportedParts: Array<{ value?: string }> = [];
  try {
    await adapter.provideLanguageModelChatResponse(
      {
        id: targetModel.id,
        name: targetModel.name,
      } as never,
      [
        {
          role: 1,
          content: [new vscode.LanguageModelTextPart('hello')],
        },
      ] as never,
      {
        modelConfiguration: {
          thinkingEffort: 'xhigh',
        },
        modelOptions: {
          thinkingEffort: 'high',
        },
      } as never,
      {
        report(part: { value?: string }): void {
          reportedParts.push(part);
        },
      } as never,
      {
        isCancellationRequested: false,
        onCancellationRequested(): { dispose(): void } {
          return new vscode.Disposable();
        },
      } as never,
    );

    assert.deepEqual(capturedOptions?.modelOptions, {
      reasoningEffort: 'high',
    });
    assert.deepEqual(
      reportedParts.map((part) => part.value),
      ['ok'],
    );
    console.log('PASS LMChatProviderAdapter 会转发 VS Code More Actions 保存的 modelConfiguration');
  } finally {
    adapter.dispose();
  }
}

async function runLMChatProviderAdapterReasoningEffortAliasTests(
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as {
    Disposable: new (callback?: () => void) => { dispose(): void };
    LanguageModelTextPart: new (value: string) => { value: string };
  };
  const { LMChatProviderAdapter } = lmChatProviderAdapterModule;

  async function captureForwardedModelOptions(options: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    let capturedOptions: { modelOptions?: Record<string, unknown> } | undefined;
    const targetModel = {
      id: 'Vendor/coder',
      name: 'coder',
      maxTokens: 64000,
      contextBudget: resolveModelBudget({ maxInputTokens: 64000 }),
      prepareRequestOptions: prepareMockRequestOptions,
      async sendRequest(_messages: unknown[], requestOptions?: { modelOptions?: Record<string, unknown> }): Promise<unknown> {
        capturedOptions = requestOptions;
        return {
          stream: (async function* stream(): AsyncIterable<{ value: string }> {
            yield { value: 'ok' };
          })(),
        };
      },
    };
    const adapter = new LMChatProviderAdapter({
      getVendor(): string {
        return 'coding-plans';
      },
      getModel(modelId: string): typeof targetModel | undefined {
        return modelId === targetModel.id ? targetModel : undefined;
      },
      onDidChangeModels(): { dispose(): void } {
        return new vscode.Disposable();
      },
    } as never);

    try {
      await adapter.provideLanguageModelChatResponse(
        {
          id: targetModel.id,
          name: targetModel.name,
        } as never,
        [
          {
            role: 1,
            content: [new vscode.LanguageModelTextPart('hello')],
          },
        ] as never,
        options as never,
        {
          report(): void {},
        } as never,
        {
          isCancellationRequested: false,
          onCancellationRequested(): { dispose(): void } {
            return new vscode.Disposable();
          },
        } as never,
      );
      return capturedOptions?.modelOptions;
    } finally {
      adapter.dispose();
    }
  }

  assert.deepEqual(
    await captureForwardedModelOptions({
      modelConfiguration: {
        reasoningEffort: 'xhigh',
      },
    }),
    {
      reasoningEffort: 'xhigh',
    },
  );
  console.log('PASS LMChatProviderAdapter 保留原生 reasoningEffort 字段');

  assert.deepEqual(
    await captureForwardedModelOptions({
      modelConfiguration: {
        thinkingEffort: 'high',
      },
      modelOptions: {
        reasoningEffort: 'xhigh',
      },
    }),
    {
      reasoningEffort: 'xhigh',
    },
  );
  console.log('PASS LMChatProviderAdapter 的原生 reasoningEffort 优先于别名默认值');

  assert.deepEqual(
    await captureForwardedModelOptions({
      modelOptions: {
        [ENABLE_THINKING_OPTION_KEY]: true,
      },
    }),
    {
      [ENABLE_THINKING_OPTION_KEY]: true,
    },
  );
  console.log('PASS LMChatProviderAdapter 不会用 _enableThinking=true 改写 thinkingType');

  assert.deepEqual(
    await captureForwardedModelOptions({
      modelConfiguration: {
        thinkingEffort: 'high',
        thinkingType: 'default',
      },
      modelOptions: {
        [ENABLE_THINKING_OPTION_KEY]: false,
      },
    }),
    {
      reasoningEffort: 'high',
      thinkingType: 'disabled',
      [ENABLE_THINKING_OPTION_KEY]: false,
    },
  );
  console.log('PASS LMChatProviderAdapter 会让 Copilot _enableThinking=false 覆盖 schema 默认 thinkingType=default');

  assert.deepEqual(
    await captureForwardedModelOptions({
      modelConfiguration: {
        thinkingEffort: 'high',
        thinkingType: 'enabled',
      },
      modelOptions: {
        [ENABLE_THINKING_OPTION_KEY]: false,
      },
    }),
    {
      reasoningEffort: 'high',
      thinkingType: 'enabled',
      [ENABLE_THINKING_OPTION_KEY]: false,
    },
  );
  console.log('PASS LMChatProviderAdapter 不会用 _enableThinking=false 覆盖显式 thinkingType=enabled');
}

async function runResponsesToolCompatibilityTests(
  ConfigStore: ConfigStoreCtor,
  { GenericAIProvider }: GenericProviderModule,
  { LMChatProviderAdapter }: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as typeof import('vscode') & {
    testState: { shownErrorMessages: Array<{ message: string }> };
  };
  const originalFetch = globalThis.fetch;
  const token = { isCancellationRequested: false, onCancellationRequested: () => new vscode.Disposable(() => {}) };
  const models = [{ name: 'a', streaming: false }, { name: 'b', streaming: true }];
  const vendor = { baseUrl: 'https://tools.example.test/v1', defaultApiStyle: 'responses', useModelsEndpoint: false, models };
  activeState = createState([{ ...vendor, name: 'default' }, { ...vendor, name: 'compat', strictMode: false }]);
  const store = new ConfigStore(createExtensionContext() as never);
  store.getApiKey = async () => 'test-key';
  const provider = new GenericAIProvider(createExtensionContext() as never, store);
  const adapter = new LMChatProviderAdapter(provider);
  const properties = { skill: { type: 'string' }, server: { type: 'string' }, uri: { type: 'string' } };
  const tools = ['skill', 'other'].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties } }));
  const user = vscode.LanguageModelChatMessage.User('hello');
  const send = async (id: string, messages = [user]) => {
    const parts: import('vscode').LanguageModelResponsePart[] = [];
    await adapter.provideLanguageModelChatResponse({ id, name: id } as never, messages, { tools } as never,
      { report: (part) => parts.push(part) }, token);
    return parts;
  };
  let requests = 0;
  const errors = vscode.testState.shownErrorMessages;
  const before = errors.length;
  try {
    await provider.refreshModels();
    for (const [id, strict] of [['default/a', true], ['default/b', true], ['compat/a', false], ['compat/b', false]] as const) {
      const placeholder = id.endsWith('/b') ? '' : null;
      const input = { skill: 'example', server: placeholder, uri: placeholder };
      const remote = { server: 'host', uri: 'skill://example' };
      const conflict = { skill: 'example', ...remote };
      const other = { skill: 'example', server: '', uri: '' };
      const inputs = [input, { skill: placeholder, ...remote }, conflict, other];
      globalThis.fetch = async (_url, init) => {
        requests++;
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.tools.map((tool: { strict: boolean }) => tool.strict), [strict, strict]);
        const schema = body.tools[0].parameters;
        if (strict) {
          assert.equal(schema.additionalProperties, false);
          assert.deepEqual(schema.required, Object.keys(properties));
          assert.deepEqual(schema.properties.server.anyOf, [{ type: 'string' }, { type: 'null' }]);
        } else {
          assert.deepEqual(schema, tools[0].inputSchema);
        }
        const output = inputs.map((args, index) => ({
          type: 'function_call', name: args === other ? 'other' : 'skill', call_id: `call_${index}`, arguments: JSON.stringify(args),
        }));
        return id.endsWith('/b')
          ? new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { output } })}\n\n`,
            { headers: { 'content-type': 'text/event-stream' } })
          : Response.json({ output });
      };
      const calls = (await send(id)).filter((part) => part instanceof vscode.LanguageModelToolCallPart);
      assert.deepEqual(calls.map((call) => call.input), strict ? [{ skill: 'example' }, remote, conflict, other] : inputs);
    }
    const call = new vscode.LanguageModelToolCallPart('bad', 'skill', { skill: 'example', server: '', uri: '' });
    const failure = new vscode.LanguageModelToolResultPart('bad', [new vscode.LanguageModelTextPart('Failed to load skill: private details')]);
    const history = [user, vscode.LanguageModelChatMessage.Assistant([call]), vscode.LanguageModelChatMessage.User([failure])];
    const result = await send('default/a', history);
    assert.equal(requests, 4, '加载失败后不再发起模型请求');
    assert.equal(errors.length, before + 1);
    assert.match(errors[before].message, /strictMode/);
    assert.doesNotMatch(errors[before].message, /private details/);
    assert.deepEqual(result, [new vscode.LanguageModelTextPart(errors[before].message)]);
    await send('compat/b', [...history, user]);
    await send('compat/b', [user, vscode.LanguageModelChatMessage.Assistant([
      new vscode.LanguageModelToolCallPart('bad', 'other', {}), new vscode.LanguageModelToolCallPart('ok', 'skill', {}),
    ]), vscode.LanguageModelChatMessage.User([failure])]);
    assert.equal(requests, 6, '历史错误和其他工具的错误不拦截新请求');
    assert.equal(errors.length, before + 1);
    console.log('PASS Responses 按供应商切换 strict，流式和 JSON 还原可选参数，skill 加载失败终止本轮');

    const schemaError = {
      type: 'invalid_request_error', code: 'invalid_function_parameters',
      message: "Invalid schema for function 'open_canvas': private details",
    };
    const failed = { type: 'response.failed', response: { error: schemaError } };
    for (const response of [
      Response.json({ error: schemaError }, { status: 400 }),
      Response.json({ error: schemaError }, { status: 502 }),
      Response.json({ detail: [{ msg: 'private details' }] }, { status: 422 }),
      Response.json({ error: schemaError }),
      new Response(`data: ${JSON.stringify(failed)}\n\n`, { headers: { 'content-type': 'text/event-stream' } }),
    ]) {
      const count = errors.length;
      let attempts = 0;
      globalThis.fetch = async () => { attempts++; return response.clone(); };
      const parts = await send('default/b');
      assert.equal(attempts, 1);
      assert.equal(errors.length, count + 1);
      const message = errors[count].message;
      assert.equal(message.includes('strictMode'), response.status !== 422);
      assert.doesNotMatch(message, /private details/);
      assert.deepEqual(parts, [new vscode.LanguageModelTextPart(message)]);
    }
    let attempts = 0;
    const count = errors.length;
    globalThis.fetch = async (_url, init) => {
      assert.equal(JSON.parse(String(init?.body)).stream, true, '参数校验失败不应禁用流式传输');
      return ++attempts === 1 ? new Response('gateway unavailable', { status: 502 }) : Response.json({ output_text: 'ok' });
    };
    await send('default/b');
    assert.equal(attempts, 2, '普通网关错误保持重试');
    assert.equal(errors.length, count);
    console.log('PASS 参数错误弹窗一次并返回终止文本，保留临时错误重试');
  } finally {
    globalThis.fetch = originalFetch;
    adapter.dispose(); provider.dispose(); store.dispose();
  }
}

/** 历史设置从真实 ConfigStore 贯通模型注册、请求、密钥更新和显式模型写回。 */
async function runCompatibleConfigurationIntegrationTests(
  configStoreCtor: ConfigStoreModule['ConfigStore'],
  genericProviderModule: GenericProviderModule,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
): Promise<void> {
  const vscode = require('vscode') as typeof import('vscode');
  const i18n = require('../i18n/i18n') as I18nModule;
  const originalLanguage = vscode.env.language;
  const warnings = (vscode as unknown as {
    testState: { shownWarningMessages: Array<{ message: string }> };
  }).testState.shownWarningMessages;
  const originalFetch = globalThis.fetch;
  const token = { isCancellationRequested: false, onCancellationRequested: () => new vscode.Disposable(() => {}) };
  try {
    for (const [previous, current, endpoint, language, enableExtraRequestWrapping] of [
      ['openai-chat', 'chat-completions', '/chat/completions', 'en', true],
      ['openai-responses', 'responses', '/responses', 'zh-cn', false],
      ['anthropic', 'messages', '/messages', 'en', true],
    ] as const) {
      Reflect.set(vscode.env, 'language', language);
      await i18n.initI18n();
      const expectedNotice = (language === 'en'
        ? require('../i18n/messages.en.json') : require('../i18n/messages.zh-cn.json')).configurationCompatibilityNotice;
      const warningCount = warnings.length;
      activeState = createState([{
        name: 'compat', baseUrl: 'https://compat.example.test/v1', apiType: previous,
        apiKey: 'legacy-test-key', useModelsEndpoint: false, defaultTemperature: 0.2, enableExtraRequestWrapping,
        models: [{ name: 'model', apiType: previous, contextSize: 160000, streaming: false,
          toolCalling: 1, vision: true, thinking: true, capabilities: { thinking: false }, limitSource: 'legacy' }],
      }], { autoRefreshModels: false });
      const before = JSON.stringify(activeState.vendors);
      const store = new configStoreCtor(createExtensionContext() as never);
      const provider = new genericProviderModule.GenericAIProvider(createExtensionContext() as never, store);
      const adapter = new lmChatProviderAdapterModule.LMChatProviderAdapter(provider);
      try {
        await store.ready();
        assert.equal(warnings[warningCount]?.message, expectedNotice);
        assert.deepEqual(store.validateVendorConfigs(), []);
        const vendor = store.getVendors()[0];
        assert.equal(vendor.defaultApiStyle, current);
        assert.equal(Reflect.has(vendor, 'apiKey'), false);
        assert.equal(Reflect.has(vendor, 'enableExtraRequestWrapping'), false);
        assert.equal(vendor.models[0].capabilities?.thinking, false);
        assert.equal(vendor.models[0].capabilities?.tools, true);
        await provider.refreshModels();
        const [info] = await adapter.provideLanguageModelChatInformation(
          { silent: true, configuration: { vendorName: 'compat' } } as never, token,
        );
        assert.ok(info);
        assert.equal(info.maxInputTokens, 128000);
        assert.equal(info.maxOutputTokens, 32000);
        for (const key of ['legacy-test-key', 'secret-test-key']) {
          if (key === 'secret-test-key') { await store.setApiKey('compat', key); }
          globalThis.fetch = (async (url, init) => {
            assert.equal(String(url), `https://compat.example.test/v1${endpoint}`);
            const headers = new Headers(init?.headers);
            assert.equal(current === 'messages' ? headers.get('x-api-key') : headers.get('authorization'),
              current === 'messages' ? key : `Bearer ${key}`);
            const body = JSON.parse(String(init?.body));
            assert.equal(body[current === 'responses' ? 'max_output_tokens' : 'max_tokens'], 32000);
            assert.equal(body.temperature, undefined);
            const result = current === 'chat-completions' ? { choices: [{ message: { content: '兼容成功' } }] }
              : current === 'responses' ? { output: [{ type: 'message', content: [{ type: 'output_text', text: '兼容成功' }] }] }
                : { content: [{ type: 'text', text: '兼容成功' }] };
            return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
          }) as typeof fetch;
          const parts: string[] = [];
          await adapter.provideLanguageModelChatResponse(info,
            [{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('你好')], name: undefined }],
            {} as never, { report: (part) => {
              if (part instanceof vscode.LanguageModelTextPart) { parts.push(part.value); }
            } }, token);
          assert.deepEqual(parts, ['兼容成功']);
        }
        assert.equal(JSON.stringify(activeState.vendors), before);
        assert.equal(activeState.updates.length, 0);
        await vscode.workspace.getConfiguration('coding-plans')
          .update('maxContextWindowOverride', 64000, vscode.ConfigurationTarget.Global);
        await waitForCondition(() => provider.getAvailableModels()[0]?.maxInputTokens === 32000);
        const savedOptions = { modelConfiguration: { contextSize: 128000 } };
        const continued: string[] = [];
        await adapter.provideLanguageModelChatResponse(info,
          [{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('继续')], name: undefined }],
          savedOptions as never, { report: (part) => {
            if (part instanceof vscode.LanguageModelTextPart) { continued.push(part.value); }
          } }, token);
        assert.deepEqual(continued, ['兼容成功']);
        assert.equal(savedOptions.modelConfiguration.contextSize, 128000);
        assert.equal(JSON.stringify(activeState.vendors), before);
        await store.setApiKey('compat', '');
        assert.equal(await store.getApiKey('compat'), '', '显式清除密钥持续生效');
        await store.updateVendorModels('compat', [...vendor.models, { name: 'new-model' }]);
        assert.equal(store.getVendors()[0].models.length, 2);
        assert.deepEqual(store.getVendors()[0].models.find((model) => model.name === 'model')?.contextBudget,
          { inputTokens: 128000, outputTokens: 32000 });
        assert.equal((activeState.vendors[0] as Record<string, unknown>).apiKey, 'legacy-test-key');
        assert.equal(warnings.length, warningCount + 1, '各语言的兼容提示在同一会话中显示一次');
      } finally { adapter.dispose(); provider.dispose(); store.dispose(); }
    }
  } finally {
    globalThis.fetch = originalFetch;
    Reflect.set(vscode.env, 'language', originalLanguage);
    await i18n.initI18n();
  }
  console.log('PASS 历史配置贯通三种协议与中英文提示，保留预算、密钥选择与原始设置');
}

/** 原生菜单选择经过真实 adapter/provider 后，生成三种通用协议的请求。 */
async function runNativeModelConfigurationIntegrationTests(
  configStoreCtor: ConfigStoreModule['ConfigStore'],
  genericProviderModule: GenericProviderModule,
  lmChatProviderAdapterModule: LMChatProviderAdapterModule,
  contextUsageStateModule: ContextUsageStateModule,
): Promise<void> {
  const vscode = require('vscode') as typeof import('vscode');
  const originalFetch = globalThis.fetch;
  const token = { isCancellationRequested: false, onCancellationRequested: () => new vscode.Disposable(() => {}) };
  try {
    for (const apiStyle of ['chat-completions', 'responses', 'messages'] as const) {
      const vendor: import('../config/configStore').VendorConfig = {
        name: 'native-menu', baseUrl: 'https://native.example.test/v1', authType: 'bearer',
        defaultApiStyle: apiStyle, useModelsEndpoint: false, defaultVision: false,
        models: [{
          name: 'model', apiStyle, streaming: false,
          contextWindow: 1000000, maxInputTokens: 900000, maxOutputTokens: 100000,
          contextBudget: { inputTokens: 128000, outputTokens: 16000, presets: [64000, 128000] },
          capabilities: { thinking: true }, supportsReasoningEffort: ['low', 'high'],
        }],
      };
      const store = {
        onDidChange: () => new vscode.Disposable(() => {}), getVendors: () => [vendor],
        getApiKey: async () => 'native-menu-test-key', isAutoRefreshModelsEnabled: () => false,
        getMaxContextWindowOverride: () => undefined,
      };
      const provider = new genericProviderModule.GenericAIProvider(
        createExtensionContext() as never, store as unknown as InstanceType<typeof configStoreCtor>,
      );
      const usageState = new contextUsageStateModule.ContextUsageState();
      const adapter = new lmChatProviderAdapterModule.LMChatProviderAdapter(provider, undefined, usageState);
      try {
        await provider.refreshModels();
        const [info] = await adapter.provideLanguageModelChatInformation(
          { silent: true, configuration: { vendorName: vendor.name } } as never, token,
        );
        assert.ok(info, '宿主获得已配置模型');
        const schema = (info as unknown as {
          configurationSchema: { properties: Record<string, { enum: Array<string | number>; default: string | number }> };
        }).configurationSchema.properties;
        assert.deepEqual(schema.reasoningEffort.enum, ['low', 'high']);
        assert.ok(schema.contextSize.enum.includes(64000));
        // 连续切换原生选项，验证下一次请求以及上下文用量展示使用新选择。
        for (const [reasoningEffort, contextSize] of [['high', 64000], ['low', 128000]] as const) {
          let body: Record<string, unknown> = {};
          globalThis.fetch = (async (_url, init) => {
            body = JSON.parse(String(init?.body));
            const result = apiStyle === 'chat-completions'
              ? { choices: [{ message: { content: '完成' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }
              : apiStyle === 'responses'
                ? { output: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }], usage: { input_tokens: 100, output_tokens: 20 } }
                : { content: [{ type: 'text', text: '完成' }], usage: { input_tokens: 100, output_tokens: 20 } };
            return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
          }) as typeof fetch;
          const options = {
            modelConfiguration: { reasoningEffort, contextSize, thinkingType: apiStyle === 'messages' ? 'think' : 'default' },
            modelOptions: { thinkingEffort: 'medium', effort: 'medium', contextSize: 32000 },
          };
          const parts: string[] = [];
          await adapter.provideLanguageModelChatResponse(info,
            [{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('你好')], name: undefined }],
            options as never,
            { report: (part) => { if (part instanceof vscode.LanguageModelTextPart) { parts.push(part.value); } } }, token,
          );
          assert.deepEqual(parts, ['完成']);
          if (apiStyle === 'chat-completions') {
            assert.equal(body.reasoning_effort, reasoningEffort);
          } else if (apiStyle === 'responses') {
            assert.equal((body.reasoning as { effort: string }).effort, reasoningEffort);
          } else {
            assert.equal((body.output_config as { effort: string }).effort, reasoningEffort);
            assert.equal((body.thinking as { budget_tokens: number }).budget_tokens, reasoningEffort === 'high' ? 8192 : 1024);
          }
          assert.equal(usageState.getSnapshot()?.totalContextWindow, contextSize + 16000);
          assert.deepEqual(options.modelOptions, { thinkingEffort: 'medium', effort: 'medium', contextSize: 32000 });
        }
      } finally {
        adapter.dispose(); usageState.dispose(); provider.dispose();
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log('PASS 原生模型配置输入贯通三个协议与请求预算');
}

function runIsolatedContextConfigStoreTests(): void {
  // 作用域测试需要重新加载 ConfigStore；独立进程从源码加载，保持模块缓存与 mock 隔离。
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const ts = require('typescript');
    const loader = require('node:module');
    const originalLoad = loader._load;
    const vscodeMock = { LogLevel: { Trace: 1, Debug: 2, Info: 3, Warning: 4, Error: 5, Off: 6 },
      window: { createOutputChannel: () => ({ logLevel: 6 }) } };
    loader._load = function(request, ...args) {
      return request === 'vscode' ? vscodeMock : originalLoad.call(this, request, ...args);
    };
    require.extensions['.ts'] = (module, filename) => {
      const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
        fileName: filename,
      });
      module._compile(outputText, filename);
    };
    require(process.argv[1]).runContextConfigStoreTests().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  `, path.resolve(__dirname, '../../src/test/contextConfig.test.ts')], {
    cwd: path.resolve(__dirname, '../..'),
    stdio: 'inherit',
  });
  console.log('PASS 独立配置作用域与 SecretStorage 契约');
}

async function main(): Promise<void> {
  runIsolatedContextConfigStoreTests();
  const restore = installVscodeMock();
  try {
    const { ConfigStore } = require('../config/configStore') as ConfigStoreModule;
    const baseProviderModule = require('../providers/baseProvider') as BaseProviderModule;
    const genericProviderModule = require('../providers/genericProvider') as GenericProviderModule;
    const modelsDevCatalogModule = require('../providers/modelsDevCatalog') as ModelsDevCatalogModule;
    const tokenUsageModule = require('../providers/tokenUsage') as TokenUsageModule;
    const protocolsModule = require('../providers/genericProviderProtocols') as ProtocolsModule;
    const contextUsageStateModule = require('../contextUsageState') as ContextUsageStateModule;
    const lmChatProviderAdapterModule = require('../providers/lmChatProviderAdapter') as LMChatProviderAdapterModule;
    await runNativeModelConfigurationIntegrationTests(ConfigStore, genericProviderModule, lmChatProviderAdapterModule, contextUsageStateModule);
    const planUsageStatusModule = require('../planUsageStatus') as PlanUsageStatusModule;
    const commitMessageGeneratorModule = require('../commitMessageGenerator') as CommitMessageGeneratorModule;
    const extensionModule = require('../extension') as ExtensionModule;
    const i18nModule = require('../i18n/i18n') as I18nModule;
    const terminalIntentExtractModule = require('../terminalIntent/extract') as TerminalIntentExtractModule;
    const terminalIntentStoreModule = require('../terminalIntent/store') as TerminalIntentStoreModule;
    const terminalIntentViewProviderModule =
      require('../terminalIntent/viewProvider') as TerminalIntentViewProviderModule;
    const { runContextConfigTests } = require('./contextConfig.test') as typeof import('./contextConfig.test');
    const { runContextRuntimeTests } = require('./contextRuntime.test') as typeof import('./contextRuntime.test');
    const { runContextPresentationTests } = require('./contextPresentation.test') as typeof import('./contextPresentation.test');
    runContextPresentationTests();
    console.log('PASS 独立上下文展示契约');
    runContextBudgetPositiveTests();
    runContextConfigTests();
    console.log('PASS 独立配置预算契约');
    await runContextRuntimeTests();
    console.log('PASS 独立运行时预算契约');
    await runNativeLogLevelConfigurationTests();
    for (const testCase of testCases) {
      await runTestCase(ConfigStore, testCase);
    }
    await runVendorAuthAndVolcengineTests(ConfigStore, genericProviderModule, lmChatProviderAdapterModule);
    await runConfigStoreVendorApiKeySecretStorageTests(ConfigStore);
    runChatLanguageModelsConfigTests();
    runBaseProviderToolsAndMessagesTests(baseProviderModule);
    runDetectImageMimeTypeTests(baseProviderModule);
    await runGenericProviderContextWindowTests(ConfigStore, genericProviderModule);
    runGenericProviderRequestContentLoggingTests(genericProviderModule);
    await runModelsDevCatalogTests(modelsDevCatalogModule);
    await runFastModelDiscoveryPriceTest(ConfigStore, genericProviderModule, modelsDevCatalogModule);
    runGenericProviderDiscoveryMergeTests();
    await runGenericProviderModelEnabledTests(ConfigStore, genericProviderModule);
    await runDiscoveryApiStyleTests(ConfigStore, genericProviderModule);
    await runGenericProviderDiscoveryDefaultVisionTests(ConfigStore, genericProviderModule);
    await runGenericProviderModelsDevEnrichmentTests(ConfigStore, genericProviderModule, modelsDevCatalogModule);
    await runGenericProviderModelsDevContextWindowTests(
      ConfigStore,
      genericProviderModule,
      modelsDevCatalogModule,
    );
    await runGenericProviderModelsDevProxyFallbackTests(ConfigStore, genericProviderModule, modelsDevCatalogModule);
    await runGenericProviderStaleDiscoveryWriteTests(ConfigStore, genericProviderModule, modelsDevCatalogModule);
    await runGenericProviderGeneratedFallbackUpgradeTests(ConfigStore, genericProviderModule, modelsDevCatalogModule);
    await runGenericProviderNoAutomaticDeletedModelRestoreTests(ConfigStore, genericProviderModule);
    await runGenericProviderModelChangeEventStabilityTests(ConfigStore, genericProviderModule);
    await runGenericProviderAutoRefreshModelsSettingTests(ConfigStore, genericProviderModule);
    await runGenericProviderEmptyResponseTests(ConfigStore, genericProviderModule);
    await runGenericProviderOutputLimitToggleTests(ConfigStore, genericProviderModule, tokenUsageModule);
    await runGenericProviderMultimodalPayloadTests(ConfigStore, genericProviderModule);
    await runGenericProviderThinkingEffortTests(ConfigStore, genericProviderModule);
    await runGenericProviderAnthropicSamplingCompatibilityTests(ConfigStore, genericProviderModule);
    await runGenericProviderAnthropicStreamFallbackTests(ConfigStore, genericProviderModule);
    await runGenericProviderAnthropicStreamErrorEventTests(ConfigStore, genericProviderModule);
    await runGenericProviderOpenAIReasoningContinuationTests(ConfigStore, baseProviderModule, genericProviderModule);
    await runGenericProviderStreamingReasoningWhitespaceTests(ConfigStore, genericProviderModule);
    await runGenericProviderThinkingBeforeOutputTests(ConfigStore, genericProviderModule);
    await runThinkingDisplayIntegrationTests(ConfigStore, genericProviderModule);
    runStrictToolSchemaTests(protocolsModule);
    runProtocolStreamTests(protocolsModule);
    runTokenUsageNormalizationTests(tokenUsageModule);
    runContextUsageStateTests(contextUsageStateModule);
    runPlanUsageStatusTests(planUsageStatusModule, contextUsageStateModule);
    await runTerminalIntentTests(
      terminalIntentExtractModule,
      terminalIntentStoreModule,
      terminalIntentViewProviderModule,
    );
    await runCommitMessageGeneratorTests(commitMessageGeneratorModule);
    await runManageVendorConfigurationTests(ConfigStore, extensionModule);
    await i18nModule.initI18n();
    await runResponsesToolCompatibilityTests(ConfigStore, genericProviderModule, lmChatProviderAdapterModule);
    await runCompatibleConfigurationIntegrationTests(ConfigStore, genericProviderModule, lmChatProviderAdapterModule);
    await runLMChatProviderAdapterModelFilteringTests(ConfigStore, lmChatProviderAdapterModule);
    await runLMChatProviderAdapterCliproxyapiPickerTests(ConfigStore, lmChatProviderAdapterModule);
    await runPickerEndpointDiscoveryTests(ConfigStore, genericProviderModule, lmChatProviderAdapterModule);
    await runLMChatProviderAdapterModelOptionsForwardingTests(lmChatProviderAdapterModule);
    await runLMChatProviderAdapterModelConfigurationForwardingTest(lmChatProviderAdapterModule);
    await runLMChatProviderAdapterReasoningEffortAliasTests(lmChatProviderAdapterModule);
    await runLMChatProviderAdapterProvideTokenCountTests(contextUsageStateModule, lmChatProviderAdapterModule);
    await runLMChatProviderAdapterEmptyResponseRetryTests(lmChatProviderAdapterModule);
    await runLMChatProviderAdapterContextEndToEndTests(
      genericProviderModule,
      lmChatProviderAdapterModule,
      contextUsageStateModule,
    );
    activeState = createState([]);
    const modes = require('./operatingMode.test') as typeof import('./operatingMode.test');
    await modes.runOperatingModeTests();
  } finally {
    restore();
  }

  console.log('All tests passed.');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
