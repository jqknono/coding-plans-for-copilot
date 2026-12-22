import type { WorkspaceConfiguration } from 'vscode';
import { DEFAULT_RESERVED_OUTPUT_TOKENS } from '../constants';

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** 历史字段在读取边界转换，业务层统一使用当前结构。 */
const protocolAliases: Readonly<Record<string, string>> = {
  chat: 'chat-completions',
  'openai-chat': 'chat-completions',
  'openai-responses': 'responses',
  anthropic: 'messages',
};

function normalizeProtocol(value: unknown): unknown {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(protocolAliases, value)
    ? protocolAliases[value] : value;
}

function legacyBoolean(value: unknown): unknown {
  if (typeof value === 'boolean') { return value; }
  if (typeof value === 'string' && ['true', 'false'].includes(value.trim().toLowerCase())) {
    return value.trim().toLowerCase() === 'true';
  }
  const numeric = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof numeric === 'number' && Number.isFinite(numeric) ? numeric > 0 : value;
}

export function normalizeCompatibleModel(raw: unknown): unknown {
  if (!isObject(raw)) { return raw; }
  const model = { ...raw };
  if (model.apiStyle !== undefined || model.apiType !== undefined) {
    model.apiStyle = normalizeProtocol(model.apiStyle === undefined ? model.apiType : model.apiStyle);
  }
  if (model.capabilities === undefined || isObject(model.capabilities)) {
    const capabilities = { ...(model.capabilities as Record<string, unknown> | undefined) };
    for (const [previous, current] of [['toolCalling', 'tools'], ['vision', 'vision'], ['thinking', 'thinking']]) {
      if (capabilities[current] === undefined && model[previous] !== undefined) {
        capabilities[current] = legacyBoolean(model[previous]);
      }
    }
    if (Object.keys(capabilities).length > 0) { model.capabilities = capabilities; }
  }
  if (model.contextWindow === undefined && model.contextSize !== undefined) {
    const size = typeof model.contextSize === 'string' ? Number(model.contextSize) : model.contextSize;
    const total = typeof size === 'number' && Number.isFinite(size) ? Math.floor(size) : size;
    model.contextWindow = total;
    if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 2) {
      const output = Math.max(1, Math.floor(total / 5));
      if (model.maxInputTokens === undefined) { model.maxInputTokens = total - output; }
      if (model.maxOutputTokens === undefined) { model.maxOutputTokens = output; }
      if (model.contextBudget === undefined || isObject(model.contextBudget)) {
        model.contextBudget = {
          inputTokens: model.maxInputTokens,
          outputTokens: Math.min(typeof model.maxOutputTokens === 'number' ? model.maxOutputTokens : output,
            DEFAULT_RESERVED_OUTPUT_TOKENS),
          ...(model.contextBudget as Record<string, unknown> | undefined),
        };
      }
    }
  }
  if (model.limitSource === 'legacy') { model.limitSource = 'configured'; }
  for (const key of ['apiType', 'contextSize', 'thinking', 'toolCalling', 'vision', 'temperature', 'topP']) {
    delete model[key];
  }
  return model;
}

export function normalizeCompatibleVendor(raw: unknown): unknown {
  if (!isObject(raw)) { return raw; }
  const vendor = { ...raw };
  if (vendor.defaultApiStyle !== undefined || vendor.apiType !== undefined) {
    vendor.defaultApiStyle = normalizeProtocol(vendor.defaultApiStyle === undefined ? vendor.apiType : vendor.defaultApiStyle);
  }
  if (vendor.useModelsEndpoint === undefined) { vendor.useModelsEndpoint = true; }
  if (Array.isArray(vendor.models)) { vendor.models = vendor.models.map(normalizeCompatibleModel); }
  for (const key of ['apiType', 'apiKey', 'defaultTemperature', 'defaultTopP', 'enableExtraRequestWrapping']) {
    delete vendor[key];
  }
  return vendor;
}

const commitOptionAliases: Readonly<Record<string, string>> = Object.fromEntries([
  'prompt', 'maxDiffLines', 'pipelineMode', 'summaryTriggerLines', 'summaryChunkLines', 'summaryMaxChunks',
  'subjectMaxLength', 'requireConventionalType', 'warnOnValidationFailure',
].map((key) => [`commitMessage.${key}`, `commitMessage.options.${key}`]).concat([
  ['commitMessage.options.recentStyleMaxTotalLength', 'commitMessage.options.llmMaxPromptLength'],
]));

export function hasLegacyRootConfiguration(raw: Record<string, unknown>): boolean {
  const hasPath = (value: Record<string, unknown>, path: string): boolean => {
    if (Object.prototype.hasOwnProperty.call(value, path)) { return true; }
    return Object.entries(value).some(([key, child]) =>
      path.startsWith(`${key}.`) && isObject(child) && hasPath(child, path.slice(key.length + 1)));
  };
  return [...Object.keys(commitOptionAliases), 'overrideContextWindow', 'overrideMaxOutputTokens']
    .some((key) => hasPath(raw, key));
}

/** 点分键和嵌套对象共用映射；显式当前键优先，包括 false、0 和空字符串。 */
export function normalizeCompatibleRoot(raw: Record<string, unknown>): Record<string, unknown> {
  const flat: Record<string, unknown> = Object.create(null);
  const flatten = (value: unknown, path: string): void => {
    if (isObject(value) && (path === 'commitMessage' || path === 'commitMessage.options')) {
      for (const [key, child] of Object.entries(value)) { flatten(child, `${path}.${key}`); }
    } else { flat[path] = value; }
  };
  for (const [key, value] of Object.entries(raw)) { flatten(value, key); }
  for (const [previous, current] of Object.entries(commitOptionAliases)) {
    if (flat[current] === undefined && flat[previous] !== undefined) { flat[current] = flat[previous]; }
    delete flat[previous];
  }
  delete flat.overrideContextWindow;
  delete flat.overrideMaxOutputTokens;
  return flat;
}

/** 各作用域先转换再合并，防止 manifest 默认值遮住用户保存的历史值。 */
export function readCompatibleCommitOptions(config: WorkspaceConfiguration): Record<string, unknown> {
  const options = config.get<unknown>('commitMessage.options');
  const result: Record<string, unknown> = isObject(options) ? { ...options } : {};
  const keys = [...Object.keys(commitOptionAliases), ...Object.values(commitOptionAliases)];
  for (const scope of ['globalValue', 'workspaceValue', 'workspaceFolderValue'] as const) {
    const raw: Record<string, unknown> = Object.create(null);
    for (const key of ['commitMessage', 'commitMessage.options', ...keys]) {
      const value = config.inspect<unknown>(key)?.[scope];
      if (value !== undefined) { raw[key] = value; }
    }
    for (const [key, value] of Object.entries(normalizeCompatibleRoot(raw))) {
      const prefix = 'commitMessage.options.';
      if (key.startsWith(prefix)) { result[key.slice(prefix.length)] = value; }
    }
  }
  delete result.recentStyleMaxTotalLength;
  return result;
}
