import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { VendorConfig, VendorModelConfig } from '../config/configStore';
import { resolveModelBudget } from '../providers/contextBudget';
import { mergeConfiguredModelOverrides, toVendorModelConfigs } from '../providers/genericProviderDiscovery';
import { normalizeModelsDevCatalog, resolveModelsDevModelConfig } from '../providers/modelsDevCatalog';
import type { AIModelConfig } from '../providers/baseProvider';
import { isSafeEndpointUrl, toChatLanguageModelsModelConfig, toNativeEndpointModels } from '../config/chatLanguageModelsConfig';

/** 由现有单元测试 runner 在安装 vscode mock 后调用，无需桌面宿主或网络。 */
export function runContextConfigTests(): void {
  testNativeEndpointExport();
  runManifestValidationTests();
  const budget = { inputTokens: 180000, outputTokens: 12000, presets: [64000, 128000] };
  const catalog = normalizeModelsDevCatalog({
    models: {
      'lab/model': { id: 'lab/model', limit: { context: 400000, input: 300000, output: 60000 } },
    },
  });
  const resolved = resolveModelsDevModelConfig(catalog, 'lab/model');
  assert.equal(resolved?.contextWindow, 400000);
  assert.equal(resolved?.maxInputTokens, 300000);
  assert.equal(resolved?.maxOutputTokens, 60000);
  assert.equal(resolved?.limitSource, 'models.dev');

  const discovered: VendorModelConfig = { name: 'model', ...resolved };
  const automatic: VendorModelConfig = {
    name: 'MODEL',
    enabled: false,
    limitSource: 'endpoint',
    contextWindow: 200000,
    maxInputTokens: 160000,
    maxOutputTokens: 40000,
    contextBudget: budget,
    description: '手动描述',
    price: { inputCost: 2 },
  };
  const refreshed = mergeConfiguredModelOverrides([automatic], [discovered], false)[0];
  assert.equal(refreshed.contextWindow, 400000);
  assert.equal(refreshed.maxInputTokens, 300000);
  assert.equal(refreshed.maxOutputTokens, 60000);
  assert.equal(refreshed.limitSource, 'models.dev');
  assert.deepEqual(refreshed.contextBudget, budget);
  assert.equal(refreshed.enabled, false);
  assert.equal(refreshed.description, '手动描述');
  assert.deepEqual(refreshed.price, { inputCost: 2 });
  assert.equal(refreshed.name, 'MODEL');
  assert.equal(automatic.contextWindow, 200000);

  const placeholder: VendorModelConfig = {
    name: 'model',
    enabled: false,
    description: 'vendor model: model',
    apiStyle: 'chat-completions',
    limitSource: 'endpoint',
    contextWindow: 200000,
    contextBudget: budget,
    capabilities: { tools: true, vision: false },
  };
  const enriched: VendorModelConfig = {
    ...discovered,
    description: 'model | lab | family | Open | 2026-01-01',
    apiStyle: 'chat-completions',
    capabilities: { tools: true, vision: true, thinking: true },
    price: { inputCost: 1, outputCost: 3 },
  };
  const upgraded = mergeConfiguredModelOverrides([placeholder], [enriched], false, 'vendor')[0];
  assert.equal(upgraded.description, placeholder.description);
  assert.deepEqual(upgraded.capabilities, enriched.capabilities);
  assert.deepEqual(upgraded.price, enriched.price);
  assert.equal(upgraded.contextWindow, 400000);
  assert.equal(upgraded.maxInputTokens, 300000);
  assert.equal(upgraded.maxOutputTokens, 60000);
  assert.equal(upgraded.limitSource, 'models.dev');
  assert.deepEqual(upgraded.contextBudget, budget);
  assert.equal(upgraded.enabled, false);
  assert.equal(placeholder.description, 'vendor model: model');

  const described = { ...placeholder, description: '手工模型描述' };
  const preserved = mergeConfiguredModelOverrides([described], [enriched], false, 'vendor')[0];
  assert.equal(preserved.description, '手工模型描述');
  assert.deepEqual(preserved.capabilities, enriched.capabilities);
  assert.deepEqual(preserved.contextBudget, budget);
  assert.equal(preserved.contextWindow, 400000);
  assert.equal(preserved.limitSource, 'models.dev');
  assert.equal(preserved.enabled, false);

  for (const limitSource of ['configured', undefined] as const) {
    const manual = { ...automatic, limitSource, description: 'model | lab | family | Open | 2026-01-01' };
    assert.deepEqual(mergeConfiguredModelOverrides([manual], [discovered], true)[0], manual);
  }
  const partial = mergeConfiguredModelOverrides(
    [automatic],
    [{ name: 'model', limitSource: 'endpoint', contextWindow: 250000 }],
    false,
  )[0];
  assert.equal(partial.maxInputTokens, 160000);
  assert.equal(partial.maxOutputTokens, 40000);

  const runtime = {
    id: 'vendor/model',
    vendor: 'vendor',
    family: 'model',
    name: 'model',
    description: '',
    maxTokens: 180000,
    contextWindow: 400000,
    maxInputTokens: 300000,
    maxOutputTokens: 60000,
    limitSource: 'endpoint',
  } as AIModelConfig;
  const stored = toVendorModelConfigs([runtime])[0];
  assert.equal(stored.contextWindow, 400000);
  assert.equal(stored.maxInputTokens, 300000);
  assert.equal(stored.maxOutputTokens, 60000);
  assert.equal(stored.limitSource, 'endpoint');

  const exportModel = { ...discovered, contextBudget: budget };
  const resolvedBudget = resolveModelBudget(exportModel, budget);
  const exported = toChatLanguageModelsModelConfig(contextConfigTestVendor, exportModel);
  assert.equal(exported.contextWindow, resolvedBudget.inputTokens + resolvedBudget.outputTokens);
  assert.equal(exported.maxOutputTokens, resolvedBudget.outputTokens);
  assert.deepEqual(exported.editTools, ['apply-patch', 'find-replace', 'multi-find-replace']);
}

/** 使用真实 get('') 形状验证只读初始化、SecretStorage 与显式作用域写回。 */
export async function runContextConfigStoreTests(): Promise<void> {
  type Scope = { defaultValue?: unknown[]; globalValue?: unknown[]; workspaceValue?: unknown[]; workspaceFolderValue?: unknown[] };
  const configurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
  let scope: Scope = {};
  const updates: Array<{ target: number; value: unknown[] }> = [];
  const warnings: string[] = [];
  const secrets = new Map<string, string>();
  const vscodeMock = {
    ConfigurationTarget: configurationTarget,
    EventEmitter: class {
      event = () => ({ dispose() {} });
      fire() {}
      dispose() {}
    },
    window: { showWarningMessage: async (message: string) => { warnings.push(message); } },
    workspace: {
      workspaceFolders: [{ uri: 'folder' }],
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => {
        const effective = () => scope.workspaceFolderValue ?? scope.workspaceValue ?? scope.globalValue ?? scope.defaultValue ?? [];
        return {
          get: (key: string, fallback?: unknown) => key === '' ? { vendors: effective() }
            : key === 'vendors' ? effective() : fallback,
          inspect: (key: string) => key === 'vendors' ? scope : key === ''
            ? Object.fromEntries(Object.entries(scope).map(([key, vendors]) => [key, { vendors }])) : undefined,
          update: async (_key: string, value: unknown[], target: number) => {
            updates.push({ target, value });
            const key = target === 1 ? 'globalValue' : target === 2 ? 'workspaceValue' : 'workspaceFolderValue';
            scope[key] = value;
          },
        };
      },
    },
  };
  const loader = require('node:module') as Record<string, (request: string, ...args: unknown[]) => unknown>;
  const originalLoad = loader['_load'];
  const modulePath = createRequire(__filename).resolve('../config/configStore');
  const previousModule = require.cache[modulePath];
  let ConfigStore: typeof import('../config/configStore').ConfigStore;
  try {
    delete require.cache[modulePath];
    loader['_load'] = (request, ...args) => request === 'vscode' ? vscodeMock : originalLoad(request, ...args);
    ConfigStore = (require('../config/configStore') as typeof import('../config/configStore')).ConfigStore;
  } finally {
    loader['_load'] = originalLoad;
    if (previousModule) { require.cache[modulePath] = previousModule; } else { delete require.cache[modulePath]; }
  }
  const context = { secrets: {
    get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); },
    delete: async (key: string) => { secrets.delete(key); },
  } } as unknown as import('vscode').ExtensionContext;
  for (const [scopeKey, target] of Object.entries({ globalValue: 1, workspaceValue: 2, workspaceFolderValue: 3 })) {
    const vendors = [{
      ...contextConfigTestVendor, name: ' vendor ', baseUrl: ' https://example.test/v1 ',
      usageUrl: ' https://example.test/usage ', defaultApiStyle: 'messages', defaultVision: true,
      models: [{ name: ' model ', limitSource: 'endpoint', contextWindow: 200000,
        maxInputTokens: 160000, maxOutputTokens: 40000,
        contextBudget: { inputTokens: 120000, outputTokens: 12000 } }],
    }];
    scope = { [scopeKey]: vendors };
    updates.length = 0;
    const before = JSON.stringify(vendors);
    const store = new ConfigStore(context);
    try {
      await store.ready();
      await store.ready();
      assert.equal(updates.length, 0);
      assert.equal(JSON.stringify(vendors), before);
      assert.deepEqual(store.validateVendorConfigs(), []);
      const vendor = store.getVendors()[0];
      assert.equal(vendor.name, 'vendor');
      assert.equal(vendor.baseUrl, 'https://example.test/v1');
      assert.equal(vendor.usageUrl, 'https://example.test/usage');
      assert.equal(vendor.models[0].name, 'model');
      assert.equal(vendor.models[0].apiStyle, 'messages');
      assert.equal(vendor.models[0].enabled, true);
      assert.deepEqual(vendor.models[0].capabilities, { tools: true, vision: true });
      await store.setApiKey('vendor', ' mock-secret ');
      assert.equal(await store.getApiKey('vendor'), 'mock-secret');
      assert.equal(secrets.get('coding-plans.vendor.apiKey.vendor'), 'mock-secret');
      assert.equal(updates.length, 0);
      await store.updateVendorModels('vendor', [
        { name: 'model', contextWindow: 400000, maxInputTokens: 300000, maxOutputTokens: 60000, limitSource: 'models.dev' },
        { name: 'inherited' },
        { name: 'explicit', apiStyle: 'chat-completions', capabilities: { vision: false } },
      ]);
      assert.deepEqual(updates.map((update) => update.target), [target]);
      const saved = store.getVendors()[0].models;
      const refreshed = saved.find((model) => model.name === 'model')!;
      assert.equal(refreshed.contextWindow, 400000);
      assert.equal(refreshed.maxInputTokens, 300000);
      assert.equal(refreshed.maxOutputTokens, 60000);
      assert.deepEqual(refreshed.contextBudget, { inputTokens: 120000, outputTokens: 12000 });
      assert.equal(saved.find((model) => model.name === 'inherited')?.apiStyle, 'messages');
      assert.equal(saved.find((model) => model.name === 'explicit')?.apiStyle, 'chat-completions');
      assert.equal(saved.find((model) => model.name === 'explicit')?.capabilities?.vision, false);
    } finally { store.dispose(); }
  }
  const globalVendor = { ...contextConfigTestVendor, defaultApiStyle: 'messages',
    models: [{ name: 'preserved' }], authType: 'bearer' };
  const workspaceVendors = [{ ...contextConfigTestVendor, name: 'workspace-only' }];
  const untouched = { name: 'invalid-but-preserved', unknown: true };
  scope = { globalValue: [globalVendor, untouched], workspaceValue: workspaceVendors };
  updates.length = 0;
  const pickerStore = new ConfigStore(context);
  try {
    await pickerStore.ready();
    await pickerStore.savePickerVendor(' new-vendor ', ' https://new.example.test/v1 ');
    const added = { name: 'new-vendor', baseUrl: 'https://new.example.test/v1',
      useModelsEndpoint: true, models: [] };
    assert.deepEqual(scope.globalValue, [globalVendor, untouched, added]);
    assert.equal(scope.workspaceValue, workspaceVendors);
    assert.deepEqual(updates.map((update) => update.target), [configurationTarget.Global]);
    await pickerStore.savePickerVendor('new-vendor', added.baseUrl);
    assert.equal(updates.length, 1, '重复模型查询不应改写设置');
    await pickerStore.savePickerVendor('vendor', 'http://localhost:8080/v1');
    assert.deepEqual(scope.globalValue, [{ ...globalVendor, baseUrl: 'http://localhost:8080/v1' }, untouched, added]);
    const beforeInvalid = JSON.stringify(scope);
    for (const url of ['invalid', 'file:///tmp/models', 'https://user:password@example.test',
      'https://example.test?api_key=secret', 'https://example.test/#fragment', 'https://example.test/white space']) {
      await assert.rejects(pickerStore.savePickerVendor('new-vendor', url));
    }
    await assert.rejects(pickerStore.savePickerVendor(' ', 'https://example.test'));
    assert.equal(JSON.stringify(scope), beforeInvalid);

    scope = { defaultValue: [globalVendor], workspaceFolderValue: workspaceVendors };
    await pickerStore.savePickerVendor('vendor', globalVendor.baseUrl);
    assert.deepEqual(scope.globalValue, [globalVendor], '内置供应商必须显式保存到用户配置');
    assert.equal(scope.workspaceFolderValue, workspaceVendors);
    scope = { defaultValue: [globalVendor] };
    await pickerStore.savePickerVendor('new-vendor', added.baseUrl);
    assert.deepEqual(scope.globalValue, [globalVendor, added], '首次写入保留内置供应商');
    assert.equal(JSON.stringify(scope.globalValue).includes('apiKey'), false);
  } finally { pickerStore.dispose(); }
  assert.deepEqual(warnings, []);
}

function testNativeEndpointExport(): void {
  const vendor = { ...contextConfigTestVendor, defaultApiStyle: 'responses' as const,
    usageUrl: 'https://example.test/usage', apiKey: 'never-export', strictMode: true };
  const models: VendorConfig['models'] = [
    { name: 'org/Chat', apiStyle: 'chat-completions', streaming: false, capabilities: { tools: false, vision: true } },
    { name: 'Hidden', enabled: false },
    { name: 'Responses', editTools: ['apply-patch'], supportsReasoningEffort: ['low'], reasoningEffortFormat: 'responses',
      contextWindow: 60000, contextBudget: { inputTokens: 40000, outputTokens: 8000 }, zeroDataRetentionEnabled: false },
    { name: 'Messages', apiStyle: 'messages', capabilities: { thinking: false }, price: { inputCost: 1 } },
  ];
  const before = structuredClone(models);
  const json = JSON.stringify(toNativeEndpointModels(vendor, models));
  const output = JSON.parse(json);
  assert.deepEqual(output.map((model: { id: string }) => model.id), ['org/Chat', 'Responses', 'Messages']);
  assert.deepEqual(output.map((model: { apiType: string }) => model.apiType), ['chat-completions', 'responses', 'messages']);
  assert.equal(output[0].url, vendor.baseUrl);
  assert.equal(output[0].toolCalling, false);
  assert.equal(output[0].vision, true);
  assert.equal(output[0].streaming, false);
  assert.equal(output[0].zeroDataRetentionEnabled, undefined);
  assert.equal(output[0].editTools, undefined);
  assert.equal(output[0].supportsReasoningEffort, undefined);
  assert.equal(output[1].contextWindow, 48000);
  assert.equal(output[1].maxOutputTokens, 8000);
  assert.equal(output[1].zeroDataRetentionEnabled, false);
  assert.deepEqual(output[1].editTools, ['apply-patch']);
  assert.deepEqual(output[1].supportsReasoningEffort, ['low']);
  assert.equal(output[2].thinking, false);
  assert.doesNotMatch(json, /never-export|apiKey|usageUrl|requestHeaders|price|strictMode|contextBudget/);
  assert.deepEqual(models, before);
  assert.deepEqual(toNativeEndpointModels(vendor, [models[1]]), []);
  assert.throws(() => toNativeEndpointModels(vendor, [models[0], { name: ' org/chat ' }]));
  for (const baseUrl of ['file:///tmp/models', 'https://user:secret@host/v1', 'https://host?key=secret',
    'https://host/v1#secret', 'https://host/secret/token', 'https://host/${apiKey}', 'https://host/%3ftoken', 'invalid']) {
    assert.equal(isSafeEndpointUrl(baseUrl), false);
    assert.throws(() => toNativeEndpointModels({ ...vendor, baseUrl }, models));
    assert.throws(() => toChatLanguageModelsModelConfig({ ...vendor, baseUrl }, models[0]));
  }
}

/** manifest 的全部合法字段与 validator 使用同一当前契约。 */
export function runManifestValidationTests(): void {
  const { validateRootConfiguration, validateVendorConfiguration, isValidModelConfig, isVendorApiStyle,
    getRootConfigurationKeys } = require('../config/configValidation') as typeof import('../config/configValidation');
  type Schema = { type?: string; enum?: unknown[]; default?: unknown; minimum?: number;
    properties?: Record<string, Schema>; items?: Schema };
  const manifest = require('../../package.json');
  const groups = manifest.contributes.configuration;
  assert.equal(groups.length, 3);
  const [general, streaming, commitMessage] = groups;
  assert.equal(general.title, '%configuration.general%');
  assert.equal(streaming.title, '%configuration.streaming%');
  assert.equal(commitMessage.title, '%configuration.commitMessage%');
  assert.ok(general.order < streaming.order && streaming.order < commitMessage.order);
  assert.ok(Object.keys(general.properties).every((key) =>
    !key.startsWith('coding-plans.stream') && !key.startsWith('coding-plans.commitMessage.')));
  assert.deepEqual(Object.keys(streaming.properties).sort(), [
    'streamFirstTokenTimeout', 'streamIdleTimeout', 'streamTotalTimeout', 'streamWarningTimeout',
    'streamToolWhitespaceLimit', 'streamToolRepetitionLimit', 'streamToolRepetitionDeltas',
    'streamToolLargeArgumentWarning', 'streamToolRecovery',
  ].map((name) => `coding-plans.${name}`).sort());
  assert.deepEqual(Object.keys(commitMessage.properties).sort(), [
    'showGenerateCommand', 'language', 'useRecentCommitStyle', 'modelVendor', 'modelId', 'options',
  ].map((name) => `coding-plans.commitMessage.${name}`).sort());
  const properties: Record<string, Schema> = { ...general.properties, ...streaming.properties, ...commitMessage.properties };
  const mode = general.properties['coding-plans.useNativeCustomEndpoint'];
  assert.equal(mode.default, false);
  assert.notEqual(mode.included, false, 'Expose the native mode switch in VS Code Settings');
  assert.ok(mode.tags.includes('experimental'));
  assert.equal(mode.scope, 'application');
  assert.equal(mode.type, 'boolean');
  assert.equal(validateRootConfiguration({ useNativeCustomEndpoint: 'true' }).length, 1);
  assert.deepEqual(validateRootConfiguration({ useNativeCustomEndpoint: true }), []);
  const extensionOnly = 'coding-plans.activeMode == extension';
  assert.equal(manifest.contributes.languageModelChatProviders[0].when, extensionOnly);
  assert.ok(manifest.contributes.menus['scm/title'][0].when.includes(extensionOnly));
  for (const id of ['generateCommitMessage', 'selectCommitMessageModel', 'terminalIntent.focus', 'terminalIntent.clear', 'setupNativeCustomEndpoint']) {
    const matches = (entry: { command: string }) => entry.command === `coding-plans.${id}`;
    const when = id === 'setupNativeCustomEndpoint' ? 'coding-plans.activeMode == native' : extensionOnly;
    assert.equal(manifest.contributes.commands.find(matches).enablement, when);
    assert.ok(manifest.contributes.menus.commandPalette.find(matches).when.includes(when));
  }
  for (const locale of ['../../package.nls.json', '../../package.nls.zh-cn.json']) {
    const messages = require(locale);
    assert.ok(messages[general.title.slice(1, -1)]);
    assert.ok(messages[streaming.title.slice(1, -1)]);
    assert.ok(messages[commitMessage.title.slice(1, -1)]);
    assert.ok(messages[mode.description.slice(1, -1)]);
    assert.ok(messages['commands.coding-plans.setupNativeCustomEndpoint.title']);
  }
  const sample = (schema: Schema): unknown => {
    if (schema.enum) { return schema.enum[0]; }
    if (schema.type === 'object') { return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, child]) => [key, sample(child)])); }
    if (schema.type === 'array') { return [sample(schema.items!)]; }
    if (schema.type === 'boolean') { return true; }
    if (schema.type === 'number' || schema.type === 'integer') { return Math.max(schema.minimum ?? 0, 2); }
    return 'fixture';
  };
  const root = Object.fromEntries(Object.entries(properties).map(([key, schema]) => [key.replace('coding-plans.', ''), sample(schema)]));
  assert.deepEqual(validateRootConfiguration(root), []);
  const vendorSchema = properties['coding-plans.vendors'].items!;
  const modelSchema = vendorSchema.properties!.models.items!;
  const vendor = sample(vendorSchema) as VendorConfig;
  assert.deepEqual(validateVendorConfiguration([vendor]).errors, []);
  assert.equal(isValidModelConfig(sample(modelSchema)), true);
  const styles = ['chat-completions', 'responses', 'messages'];
  assert.deepEqual(vendorSchema.properties!.defaultApiStyle.enum, styles);
  assert.deepEqual(modelSchema.properties!.apiStyle.enum, styles);
  for (const style of styles) {
    assert.equal(isVendorApiStyle(style), true);
    assert.deepEqual(validateVendorConfiguration([{ ...vendor, defaultApiStyle: style,
      models: [{ ...vendor.models[0], apiStyle: style }] }]).errors, []);
  }
  const knownKeys = getRootConfigurationKeys();
  const manifestKeys = new Set<string>();
  const collectKeys = (key: string, schema: Schema): void => {
    const parts = key.split('.');
    for (let length = 1; length <= parts.length; length += 1) {
      manifestKeys.add(parts.slice(0, length).join('.'));
    }
    for (const [childKey, child] of Object.entries(schema.properties ?? {})) {
      collectKeys(`${key}.${childKey}`, child);
    }
  };
  for (const [key, schema] of Object.entries(properties)) {
    collectKeys(key.replace('coding-plans.', ''), schema);
  }
  assert.deepEqual([...knownKeys].sort(), [...manifestKeys].sort());
  for (const [key, schema] of Object.entries(properties)) {
    if (schema.default !== undefined) {
      const name = key.replace('coding-plans.', '');
      assert.deepEqual(validateRootConfiguration({ [name]: schema.default }), [], key);
    }
  }
  const picker = manifest.contributes.languageModelChatProviders[0].configuration;
  assert.deepEqual(picker.required, ['vendorName', 'baseUrl']);
  assert.deepEqual(Object.keys(picker.properties), ['vendorName', 'baseUrl', 'apiKey']);
  assert.equal(picker.properties.baseUrl.type, 'string');
  assert.equal(new RegExp(picker.properties.baseUrl.pattern).test('https://example.test/v1'), true);
  assert.equal(new RegExp(picker.properties.baseUrl.pattern).test('file:///tmp/models'), false);
  for (const locale of ['../../package.nls.json', '../../package.nls.zh-cn.json']) {
    const messages = require(locale);
    for (const field of Object.values(picker.properties) as Array<{ title: string; description: string }>) {
      assert.ok(messages[field.title.slice(1, -1)]);
      assert.ok(messages[field.description.slice(1, -1)]);
    }
  }
  const native = picker.properties.apiKey;
  assert.equal(native.type, 'string');
  assert.equal(native.secret, true);
}

/** 可供配置导出测试复用的最小供应商，使用独立测试配置。 */
export const contextConfigTestVendor: VendorConfig = {
  name: 'vendor',
  baseUrl: 'https://example.test/v1',
  defaultApiStyle: 'chat-completions',
  useModelsEndpoint: true,
  defaultVision: false,
  models: [],
};
