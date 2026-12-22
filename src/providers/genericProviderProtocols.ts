import * as vscode from 'vscode';
import { ToolArgumentBuffer, ToolArgumentMonitor } from './toolArgumentStream';
import {
  ChatContentPart,
  ChatImageContentPart,
  ChatMessage,
  ChatMessageContent,
  ChatThinkingBlock,
  ChatToolCall,
  ChatToolDefinition,
} from './baseProvider';
import {
  AnthropicEffort,
  ChatThinkingEffort,
  ResponsesReasoningSummary,
  ResponsesThinkingEffort,
} from '../constants';

type ThinkingToggle = {
  type: 'enabled' | 'disabled';
};

type AnthropicThinkingToggle =
  | {
      type: 'enabled';
      budget_tokens: number;
      display?: 'summarized';
    }
  | {
      type: 'disabled';
    };

export interface OpenAIChatRequest {
  model: string;
  messages: OpenAIChatMessage[];
  tools?: ChatToolDefinition[];
  tool_choice?: 'auto' | 'required';
  thinking?: ThinkingToggle;
  reasoning_effort?: Exclude<ChatThinkingEffort, 'none'>;
  max_tokens?: number;
  stream?: boolean;
}

interface OpenAIChatTextContentPart {
  type: 'text';
  text: string;
}

interface OpenAIChatImageContentPart {
  type: 'image_url';
  image_url: {
    url: string;
  };
}

type OpenAIChatContentPart = OpenAIChatTextContentPart | OpenAIChatImageContentPart;

export interface OpenAIChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | OpenAIChatContentPart[];
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  reasoning_content?: string;
}

export interface OpenAIChatResponse {
  id: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: string;
      content?: unknown;
      reasoning_content?: unknown;
      reasoning?: unknown;
      tool_calls?: ChatToolCall[];
    };
    finish_reason: string;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface OpenAIResponsesToolDefinition {
  type: 'function';
  strict: boolean;
  name: string;
  description?: string;
  parameters?: object;
}

interface OpenAIResponsesInputTextContent {
  type: 'input_text';
  text: string;
}

interface OpenAIResponsesInputImageContent {
  type: 'input_image';
  image_url: string;
}

interface OpenAIResponsesInputToolCallContent {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

interface OpenAIResponsesInputToolResultContent {
  type: 'function_call_output';
  call_id: string;
  output: string;
}

type OpenAIResponsesInputContent = OpenAIResponsesInputTextContent | OpenAIResponsesInputImageContent;

interface OpenAIResponsesInputMessage {
  type?: 'message';
  role: 'system' | 'user' | 'assistant';
  content: string | OpenAIResponsesInputContent[];
}

export type OpenAIResponsesInputItem =
  | OpenAIResponsesInputMessage
  | OpenAIResponsesInputToolCallContent
  | OpenAIResponsesInputToolResultContent;

export interface OpenAIResponsesRequest {
  model: string;
  instructions?: string;
  input: OpenAIResponsesInputItem[];
  tools?: OpenAIResponsesToolDefinition[];
  tool_choice?: 'auto' | 'required';
  reasoning?: {
    effort: ResponsesThinkingEffort;
    summary?: ResponsesReasoningSummary;
  };
  max_output_tokens?: number;
  stream?: boolean;
}

interface OpenAIResponsesFunctionCallItem {
  id?: string;
  type: 'function_call';
  call_id?: string;
  name?: string;
  arguments?: string;
}

interface OpenAIResponsesMessageItem {
  type: 'message';
  role?: string;
  content?: Array<{
    type?: string;
    text?: string;
  }>;
}

interface OpenAIResponsesReasoningItem {
  type: 'reasoning';
  summary?: Array<{
    type?: string;
    text?: string;
  }>;
}

type OpenAIResponsesOutputItem = OpenAIResponsesFunctionCallItem | OpenAIResponsesMessageItem | OpenAIResponsesReasoningItem;

export interface OpenAIResponsesResponse {
  id: string;
  output?: OpenAIResponsesOutputItem[];
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
}

export interface AnthropicToolDefinition {
  name: string;
  description?: string;
  input_schema?: object;
}

interface AnthropicTextContentBlock {
  type: 'text';
  text: string;
}

interface AnthropicImageContentBlock {
  type: 'image';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

interface AnthropicThinkingContentBlock {
  type: 'thinking';
  thinking: string;
  signature?: string;
}

interface AnthropicRedactedThinkingContentBlock {
  type: 'redacted_thinking';
  data: string;
}

interface AnthropicToolUseContentBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input?: unknown;
}

interface AnthropicToolResultContentBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
}

type AnthropicRequestContentBlock =
  | AnthropicTextContentBlock
  | AnthropicImageContentBlock
  | AnthropicThinkingContentBlock
  | AnthropicRedactedThinkingContentBlock
  | AnthropicToolUseContentBlock
  | AnthropicToolResultContentBlock;

export interface AnthropicChatMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicRequestContentBlock[];
}

export interface AnthropicChatRequest {
  model: string;
  max_tokens?: number;
  system?: string;
  messages: AnthropicChatMessage[];
  tools?: AnthropicToolDefinition[];
  tool_choice?: AnthropicToolChoice;
  thinking?: AnthropicThinkingToggle;
  output_config?: {
    effort: AnthropicEffort;
  };
  stream?: boolean;
}

export interface AnthropicToolChoice {
  type: 'auto' | 'any' | 'tool' | 'none';
  name?: string;
}

interface AnthropicResponseTextContentBlock {
  type: string;
  text?: string;
}

interface AnthropicResponseThinkingContentBlock {
  type: string;
  thinking?: string;
  text?: string;
  summary?: string;
  signature?: string;
  data?: string;
  id?: string;
}

interface AnthropicResponseToolUseContentBlock {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
}

type AnthropicResponseContentBlock =
  | AnthropicResponseTextContentBlock
  | AnthropicResponseThinkingContentBlock
  | AnthropicResponseToolUseContentBlock;

export interface AnthropicChatResponse {
  id: string;
  role: 'assistant';
  content?: AnthropicResponseContentBlock[];
  stop_reason?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

export interface OpenAIChatStreamChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    index?: number;
    delta?: {
      role?: string;
      content?: unknown;
      reasoning_content?: unknown;
      reasoning?: unknown;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: 'function';
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    message?: {
      role?: string;
      content?: unknown;
      reasoning_content?: unknown;
      reasoning?: unknown;
      tool_calls?: ChatToolCall[];
    };
    text?: unknown;
    output_text?: unknown;
    finish_reason?: string | null;
  }>;
  usage?: OpenAIChatResponse['usage'];
}

export interface OpenAIResponsesStreamEvent {
  type?: string;
  response?: OpenAIResponsesResponse;
  item_id?: string;
  output_index?: number;
  summary_index?: number;
  call_id?: string;
  name?: string;
  arguments?: string;
  item?: {
    id?: string;
    type?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  };
  delta?: string;
  text?: string;
  output_text?: string;
  usage?: OpenAIResponsesResponse['usage'];
}

export interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  usage?: AnthropicChatResponse['usage'];
  message?: AnthropicChatResponse;
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  content_block?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    data?: string;
    id?: string;
    name?: string;
    input?: unknown;
  };
}

export interface OpenAIChatStreamState {
  argumentMonitor: ToolArgumentMonitor;
  content: string;
  fallbackContent: string;
  responseId?: string;
  usage?: OpenAIChatResponse['usage'];
  finishReason?: string;
  /** 本次请求内所有 Chat Completions 思考增量共享的序列标识。 */
  reasoningSequenceId?: string;
  toolCallIndexes: Map<string, number>;
  toolCalls: Map<
    number,
    {
      id?: string;
      name?: string;
      arguments: ToolArgumentBuffer;
    }
  >;
}

interface OpenAIResponsesStreamToolCall {
  id: string;
  callId?: string;
  itemId?: string;
  name?: string;
  arguments: ToolArgumentBuffer;
  order: number;
}

export interface OpenAIResponsesStreamState {
  argumentMonitor: ToolArgumentMonitor;
  content: string;
  reasoningContent: string;
  responseId?: string;
  usage?: OpenAIResponsesResponse['usage'];
  finalResponse?: OpenAIResponsesResponse;
  /** 已见到的 Responses reasoning item，用于在缺少 item_id 时仍保持同一段思考的稳定标识。 */
  reasoningItemIds: string[];
  lastSummaryId?: string;
  summaryEnded?: boolean;
  toolCalls: Map<string, OpenAIResponsesStreamToolCall>;
  toolCallAliases: Map<string, string>;
  nextToolCallOrder: number;
  lastToolCallKey?: string;
}

export interface AnthropicStreamState {
  argumentMonitor: ToolArgumentMonitor;
  content: string;
  reasoningContent: string;
  responseId?: string;
  usage?: AnthropicChatResponse['usage'];
  stopReason?: string;
  finalMessage?: AnthropicChatResponse;
  blocks: Map<
    number,
    {
      type: 'text' | 'thinking' | 'tool_use';
      signature?: string;
      data?: string;
      thinkingType?: 'thinking' | 'redacted_thinking';
      text: string;
      id?: string;
      name?: string;
      inputJson?: ToolArgumentBuffer;
    }
  >;
}

type GenerateToolCallId = () => string;

export function createOpenAIChatStreamState(argumentMonitor = new ToolArgumentMonitor()): OpenAIChatStreamState {
  return {
    argumentMonitor,
    content: '',
    fallbackContent: '',
    toolCallIndexes: new Map(),
    toolCalls: new Map(),
  };
}

function readOpenAICompatibleText(value: unknown): string {
  if (typeof value === 'string') {
    return stripOpenAICompatibleNonTextPlaceholders(value);
  }

  if (Array.isArray(value)) {
    return value.map((part) => readOpenAICompatibleText(part)).join('');
  }

  if (!value || typeof value !== 'object') {
    return '';
  }

  const record = value as Record<string, unknown>;
  const partType = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
  if (partType.length > 0 && partType !== 'text' && partType !== 'output_text' && partType !== 'reasoning') {
    return '';
  }
  if (typeof record.text === 'string') {
    return stripOpenAICompatibleNonTextPlaceholders(record.text);
  }
  if (typeof record.value === 'string') {
    return stripOpenAICompatibleNonTextPlaceholders(record.value);
  }
  if (typeof record.content === 'string') {
    return stripOpenAICompatibleNonTextPlaceholders(record.content);
  }
  if (Array.isArray(record.content)) {
    return record.content.map((part) => readOpenAICompatibleText(part)).join('');
  }

  return '';
}

function stripOpenAICompatibleNonTextPlaceholders(text: string): string {
  return text.replace(/\[[a-z0-9_./+-]+\s+\d+\s+bytes\]/gi, '');
}

export function readOpenAIChatMessageText(
  message:
    | {
        content?: unknown;
        reasoning_content?: unknown;
        reasoning?: unknown;
      }
    | undefined,
): string {
  if (!message) {
    return '';
  }

  return readOpenAIChatMessageContentText(message) || readOpenAIChatMessageReasoningText(message);
}

export function readOpenAIChatMessageContentText(
  message:
    | {
        content?: unknown;
      }
    | undefined,
): string {
  if (!message) {
    return '';
  }

  return readOpenAICompatibleText(message.content);
}

export function readOpenAIChatMessageReasoningText(
  message:
    | {
        reasoning_content?: unknown;
        reasoning?: unknown;
      }
    | undefined,
): string {
  if (!message) {
    return '';
  }

  return readOpenAICompatibleText(message.reasoning_content) || readOpenAICompatibleText(message.reasoning);
}

export function applyOpenAIChatStreamChunk(
  state: OpenAIChatStreamState,
  chunk: OpenAIChatStreamChunk,
  _generateToolCallId: GenerateToolCallId,
): StreamDelta & { reasoningDelta: string } {
  let textDelta = '';
  let reasoningDelta = '';
  let toolArgumentDeltas = 0;
  if (typeof chunk.id === 'string' && chunk.id.trim().length > 0) {
    state.responseId = chunk.id;
  }
  if (chunk.usage) {
    state.usage = chunk.usage;
  }

  for (const choice of chunk.choices ?? []) {
    const nextText =
      readOpenAICompatibleText(choice.delta?.content) ||
      readOpenAICompatibleText(choice.message?.content) ||
      readOpenAICompatibleText(choice.text) ||
      readOpenAICompatibleText(choice.output_text);
    if (nextText.length > 0) {
      state.content += nextText;
      textDelta += nextText;
    }

    const fallbackText =
      readOpenAICompatibleText(choice.delta?.reasoning_content) ||
      readOpenAICompatibleText(choice.message?.reasoning_content) ||
      readOpenAICompatibleText(choice.delta?.reasoning) ||
      readOpenAICompatibleText(choice.message?.reasoning);
    if (fallbackText.length > 0) {
      state.fallbackContent += fallbackText;
      reasoningDelta += fallbackText;
    }

    for (const calls of [choice.delta?.tool_calls, choice.message?.tool_calls]) {
      if (!calls) { continue; }
      for (const [position, toolCall] of calls.entries()) {
        const id = readNonEmptyStreamIdentifier(toolCall.id);
        // Some proxies omit index even for interleaved calls. Prefer a known ID to array position.
        const known = id ? state.toolCallIndexes.get(id) : undefined;
        let toolIndex = known ?? ('index' in toolCall && typeof toolCall.index === 'number' ? toolCall.index : position);
        const occupied = state.toolCalls.get(toolIndex)?.id;
        if (id && occupied && occupied !== id) {
          toolIndex = state.toolCalls.size;
          while (state.toolCalls.has(toolIndex)) { toolIndex++; }
        }
        if (id) { state.toolCallIndexes.set(id, toolIndex); }
        const existing = state.toolCalls.get(toolIndex) ?? { arguments: state.argumentMonitor.create() };
        if (id) { existing.id = id; }
        const functionName = toolCall.function?.name;
        if (typeof functionName === 'string' && functionName.trim().length > 0) {
          existing.name = functionName;
          existing.arguments.setName(functionName);
        }
        const functionArguments = toolCall.function?.arguments;
        if (typeof functionArguments === 'string') {
          if (calls === choice.message?.tool_calls) {
            existing.arguments.complete(functionArguments, 'message');
          } else if (functionArguments) {
            existing.arguments.append(functionArguments);
          }
          if (functionArguments) { toolArgumentDeltas++; }
        }
        state.toolCalls.set(toolIndex, existing);
      }
    }

    if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
      state.finishReason = choice.finish_reason;
    }
  }

  return {
    textDelta,
    reasoningDelta,
    ...(toolArgumentDeltas ? { toolArgumentDeltas } : {}),
    ...(reasoningDelta.length > 0 ? { thinkingId: ensureOpenAIChatReasoningSequenceId(state) } : {}),
  };
}

export function finalizeOpenAIChatStreamState(
  state: OpenAIChatStreamState,
  generateToolCallId: GenerateToolCallId,
): { content: string; reasoningContent?: string; toolCalls: ChatToolCall[]; usage?: OpenAIChatResponse['usage'] } {
  const reasoningContent = state.fallbackContent || undefined;
  const hasToolCalls = state.toolCalls.size > 0;
  return {
    content: state.content || (hasToolCalls ? '' : (reasoningContent ?? '')),
    ...(reasoningContent ? { reasoningContent } : {}),
    toolCalls: [...state.toolCalls.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, toolCall]) => ({
        id: toolCall.id || generateToolCallId(),
        type: 'function',
        function: {
          name: toolCall.name || 'unknown_tool',
          arguments: toolCall.arguments.finish(),
        },
      })),
    usage: state.usage,
  };
}

export function createOpenAIResponsesStreamState(argumentMonitor = new ToolArgumentMonitor()): OpenAIResponsesStreamState {
  return {
    argumentMonitor,
    content: '',
    reasoningContent: '',
    reasoningItemIds: [],
    toolCalls: new Map(),
    toolCallAliases: new Map(),
    nextToolCallOrder: 0,
  };
}

export interface StreamDelta {
  textDelta: string;
  reasoningDelta?: string;
  /** 同一段思考的增量共享标识，供宿主合并呈现。 */
  thinkingId?: string;
  /** 一个 Chat Completions 分片可能同时携带多个工具的参数。 */
  toolArgumentDeltas?: number;
}

function ensureOpenAIChatReasoningSequenceId(state: OpenAIChatStreamState): string {
  if (!state.reasoningSequenceId) {
    const responseId = readNonEmptyStreamIdentifier(state.responseId);
    state.reasoningSequenceId = responseId ? `reasoning_${responseId}` : 'reasoning';
  }
  return state.reasoningSequenceId;
}

function summarySeparator(previous: string, next: string): string {
  return previous.endsWith('\n') || next.startsWith('\n') || next.startsWith('\r\n') ? '' : '\n\n';
}

function resolveOpenAIResponsesReasoningSequenceId(
  state: OpenAIResponsesStreamState,
  payload: OpenAIResponsesStreamEvent,
): string {
  const itemId =
    readNonEmptyStreamIdentifier(payload.item_id) ??
    readNonEmptyStreamIdentifier(payload.item?.id);
  if (itemId) {
    if (!state.reasoningItemIds.includes(itemId)) {
      state.reasoningItemIds.push(itemId);
    }
  } else if (state.reasoningItemIds.length === 0) {
    state.reasoningItemIds.push('reasoning');
  }

  const resolvedItemId = itemId ?? state.reasoningItemIds[state.reasoningItemIds.length - 1] ?? 'reasoning';
  const summaryIndex = typeof payload.summary_index === 'number' ? payload.summary_index : undefined;
  return summaryIndex === undefined ? resolvedItemId : `${resolvedItemId}:${summaryIndex}`;
}

function readNonEmptyStreamIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function buildOpenAIResponsesToolCallAliases(
  callId: string | undefined,
  itemId: string | undefined,
  outputIndex: number | undefined,
): string[] {
  return [
    callId ? `call:${callId}` : undefined,
    itemId ? `item:${itemId}` : undefined,
    outputIndex !== undefined ? `output:${outputIndex}` : undefined,
  ].filter((alias): alias is string => alias !== undefined);
}

function mergeOpenAIResponsesToolCalls(
  state: OpenAIResponsesStreamState,
  primaryKey: string,
  secondaryKey: string,
): void {
  if (primaryKey === secondaryKey) {
    return;
  }

  const primary = state.toolCalls.get(primaryKey);
  const secondary = state.toolCalls.get(secondaryKey);
  if (!primary || !secondary) {
    return;
  }

  primary.callId ??= secondary.callId;
  primary.itemId ??= secondary.itemId;
  primary.name ??= secondary.name;
  state.argumentMonitor.merge(primary.arguments, secondary.arguments);
  primary.order = Math.min(primary.order, secondary.order);

  state.toolCalls.delete(secondaryKey);
  for (const [alias, key] of state.toolCallAliases) {
    if (key === secondaryKey) {
      state.toolCallAliases.set(alias, primaryKey);
    }
  }
  if (state.lastToolCallKey === secondaryKey) {
    state.lastToolCallKey = primaryKey;
  }
}

function resolveOpenAIResponsesToolCall(
  state: OpenAIResponsesStreamState,
  payload: OpenAIResponsesStreamEvent,
  generateToolCallId: GenerateToolCallId,
  fallbackOutputIndex?: number,
): OpenAIResponsesStreamToolCall {
  const callId = readNonEmptyStreamIdentifier(payload.call_id) ?? readNonEmptyStreamIdentifier(payload.item?.call_id);
  const itemId = readNonEmptyStreamIdentifier(payload.item_id) ?? readNonEmptyStreamIdentifier(payload.item?.id);
  const outputIndex =
    typeof payload.output_index === 'number' && Number.isInteger(payload.output_index)
      ? payload.output_index
      : fallbackOutputIndex;
  const aliases = buildOpenAIResponsesToolCallAliases(callId, itemId, outputIndex);
  const matchingKeys = [...new Set(aliases.map((alias) => state.toolCallAliases.get(alias)).filter(Boolean))] as string[];
  matchingKeys.sort(
    (left, right) =>
      (state.toolCalls.get(left)?.order ?? Number.MAX_SAFE_INTEGER) -
      (state.toolCalls.get(right)?.order ?? Number.MAX_SAFE_INTEGER),
  );

  let toolCallKey = matchingKeys[0];
  if (!toolCallKey && aliases.length === 0 && state.lastToolCallKey && state.toolCalls.has(state.lastToolCallKey)) {
    toolCallKey = state.lastToolCallKey;
  }

  if (!toolCallKey) {
    const toolCallId = callId ?? itemId ?? generateToolCallId();
    toolCallKey = aliases[0] ?? `generated:${toolCallId}`;
    state.toolCalls.set(toolCallKey, {
      id: toolCallId,
      callId,
      itemId,
      arguments: state.argumentMonitor.create(),
      order: state.nextToolCallOrder,
    });
    state.nextToolCallOrder += 1;
  }

  for (const secondaryKey of matchingKeys.slice(1)) {
    mergeOpenAIResponsesToolCalls(state, toolCallKey, secondaryKey);
  }

  const toolCall = state.toolCalls.get(toolCallKey);
  if (!toolCall) {
    throw new Error('Failed to resolve responses tool call stream state.');
  }

  toolCall.callId = callId ?? toolCall.callId;
  toolCall.itemId = itemId ?? toolCall.itemId;
  for (const alias of aliases) {
    state.toolCallAliases.set(alias, toolCallKey);
  }
  state.lastToolCallKey = toolCallKey;
  return toolCall;
}

function applyCompletedOpenAIResponsesToolCall(
  toolCall: OpenAIResponsesStreamToolCall,
  name: unknown,
  rawArguments: unknown,
  source: 'arguments.done' | 'output_item.done' | 'response.completed',
): void {
  const resolvedName = readNonEmptyStreamIdentifier(name);
  if (resolvedName) {
    toolCall.name = resolvedName;
    toolCall.arguments.setName(resolvedName);
  }
  if (typeof rawArguments === 'string') {
    toolCall.arguments.complete(rawArguments, source);
  }
}

export function applyOpenAIResponsesStreamEvent(
  state: OpenAIResponsesStreamState,
  eventType: string | undefined,
  payload: OpenAIResponsesStreamEvent,
  generateToolCallId: GenerateToolCallId,
): StreamDelta {
  const resolvedEventType = eventType || payload.type;
  let textDelta = '';

  if (payload.response) {
    state.finalResponse = payload.response;
    if (typeof payload.response.id === 'string' && payload.response.id.trim().length > 0) {
      state.responseId = payload.response.id;
    }
    if (payload.response.usage) {
      state.usage = payload.response.usage;
    }
    for (const [outputIndex, item] of (payload.response.output ?? []).entries()) {
      if (item.type !== 'function_call') {
        continue;
      }
      const toolCall = resolveOpenAIResponsesToolCall(
        state,
        {
          item_id: item.id,
          call_id: item.call_id,
          output_index: outputIndex,
        },
        generateToolCallId,
      );
      const name = readNonEmptyStreamIdentifier(item.name);
      if (name) {
        toolCall.name = name;
        toolCall.arguments.setName(name);
      }
      if (resolvedEventType === 'response.completed') {
        applyCompletedOpenAIResponsesToolCall(toolCall, item.name, item.arguments, 'response.completed');
      } else if (typeof item.arguments === 'string' && item.arguments.length > 0) {
        toolCall.arguments.seed(item.arguments);
      }
    }
  }
  if (payload.usage) {
    state.usage = payload.usage;
  }

  if (resolvedEventType === 'response.output_text.delta') {
    const deltaText =
      typeof payload.delta === 'string'
        ? payload.delta
        : typeof payload.output_text === 'string'
          ? payload.output_text
          : '';
    if (deltaText.length > 0) {
      state.content += deltaText;
      textDelta = deltaText;
    }
    return { textDelta };
  }

  if (resolvedEventType === 'response.reasoning_summary_text.done' ||
      resolvedEventType === 'response.reasoning_summary_part.done') {
    state.summaryEnded = true;
    return { textDelta };
  }

  if (
    resolvedEventType === 'response.reasoning_text.delta' ||
    resolvedEventType === 'response.reasoning_summary_text.delta'
  ) {
    let reasoningDelta = typeof payload.delta === 'string' ? payload.delta : '';
    if (!reasoningDelta) { return { textDelta, reasoningDelta }; }
    const thinkingId = resolveOpenAIResponsesReasoningSequenceId(state, payload);
    if (resolvedEventType === 'response.reasoning_summary_text.delta') {
      // VS Code may concatenate adjacent thinking parts even when their IDs differ.
      if (state.lastSummaryId !== undefined && (state.summaryEnded || state.lastSummaryId !== thinkingId)) {
        reasoningDelta = summarySeparator(state.reasoningContent, reasoningDelta) + reasoningDelta;
      }
      state.lastSummaryId = thinkingId;
      state.summaryEnded = false;
    }
    state.reasoningContent += reasoningDelta;
    return { textDelta, reasoningDelta, thinkingId };
  }

  if (resolvedEventType === 'response.function_call_arguments.delta') {
    const toolCall = resolveOpenAIResponsesToolCall(state, payload, generateToolCallId);
    const name = readNonEmptyStreamIdentifier(payload.name) ?? readNonEmptyStreamIdentifier(payload.item?.name);
    if (name) {
      toolCall.name = name;
      toolCall.arguments.setName(name);
    }
    if (typeof payload.delta === 'string' && payload.delta.length > 0) {
      toolCall.arguments.append(payload.delta);
      return { textDelta, toolArgumentDeltas: 1 };
    }
    return { textDelta };
  }

  if (resolvedEventType === 'response.function_call_arguments.done') {
    const toolCall = resolveOpenAIResponsesToolCall(state, payload, generateToolCallId);
    applyCompletedOpenAIResponsesToolCall(
      toolCall,
      payload.name ?? payload.item?.name,
      payload.arguments ?? payload.item?.arguments,
      'arguments.done',
    );
    return { textDelta };
  }

  if (resolvedEventType === 'response.output_item.done' || resolvedEventType === 'response.output_item.added') {
    if (payload.item?.type === 'function_call') {
      const toolCall = resolveOpenAIResponsesToolCall(state, payload, generateToolCallId);
      const name = readNonEmptyStreamIdentifier(payload.item.name);
      if (name) {
        toolCall.name = name;
        toolCall.arguments.setName(name);
      }
      if (resolvedEventType === 'response.output_item.done') {
        applyCompletedOpenAIResponsesToolCall(toolCall, payload.item.name, payload.item.arguments, 'output_item.done');
      } else if (typeof payload.item.arguments === 'string' && payload.item.arguments.length > 0) {
        toolCall.arguments.seed(payload.item.arguments);
      }
      return { textDelta };
    }

    if (payload.item?.type === 'message' && state.content.length === 0) {
      const fallbackText = (payload.item.content ?? [])
        .map((content) => (typeof content.text === 'string' ? content.text : ''))
        .join('');
      if (fallbackText.length > 0) {
        state.content = fallbackText;
        textDelta = fallbackText;
      }
    }
    return { textDelta };
  }

  if (resolvedEventType === 'response.completed' && payload.response) {
    const parsed = parseOpenAIResponsesResponse(payload.response, generateToolCallId);
    let reasoningDelta = '';
    if (!state.reasoningContent && parsed.reasoningContent) {
      state.reasoningContent = parsed.reasoningContent;
      reasoningDelta = parsed.reasoningContent;
    }
    if (state.content.length === 0 && parsed.content.length > 0) {
      state.content = parsed.content;
      textDelta = parsed.content;
    }
    const thinkingId = reasoningDelta.length > 0
      ? state.reasoningItemIds[0] ?? resolveOpenAIResponsesReasoningSequenceId(state, payload)
      : undefined;
    return { textDelta, reasoningDelta, ...(thinkingId ? { thinkingId } : {}) };
  }

  return { textDelta };
}

export function finalizeOpenAIResponsesStreamState(
  state: OpenAIResponsesStreamState,
  generateToolCallId: GenerateToolCallId,
): { content: string; reasoningContent?: string; toolCalls: ChatToolCall[]; usage?: OpenAIResponsesResponse['usage'] } {
  const mergedToolCalls = new Map<string, ChatToolCall>();
  for (const toolCall of [...state.toolCalls.values()].sort((left, right) => left.order - right.order)) {
    const toolCallId = toolCall.callId ?? toolCall.itemId ?? toolCall.id;
    mergedToolCalls.set(toolCallId, {
      id: toolCallId,
      type: 'function',
      function: {
        name: toolCall.name || 'unknown_tool',
        arguments: toolCall.arguments.finish(),
      },
    });
  }

  if (state.finalResponse) {
    const parsed = parseOpenAIResponsesResponse(state.finalResponse, generateToolCallId);
    if (state.content.length === 0 && parsed.content.length > 0) {
      state.content = parsed.content;
    }
    for (const toolCall of parsed.toolCalls) {
      if (!mergedToolCalls.has(toolCall.id)) {
        mergedToolCalls.set(toolCall.id, toolCall);
      }
    }
    if (!state.reasoningContent && parsed.reasoningContent) {
      state.reasoningContent = parsed.reasoningContent;
    }
  }

  const reasoningContent = state.reasoningContent || undefined;

  return {
    content: state.content,
    ...(reasoningContent ? { reasoningContent } : {}),
    toolCalls: [...mergedToolCalls.values()],
    usage: state.usage,
  };
}

export function createAnthropicStreamState(argumentMonitor = new ToolArgumentMonitor()): AnthropicStreamState {
  return {
    argumentMonitor,
    content: '',
    reasoningContent: '',
    blocks: new Map(),
  };
}

export function applyAnthropicStreamEvent(
  state: AnthropicStreamState,
  eventType: string | undefined,
  payload: AnthropicStreamEvent,
): StreamDelta & { completedThinking?: ChatThinkingBlock } {
  const resolvedEventType = eventType || payload.type;
  let textDelta = '';

  if (resolvedEventType === 'message_start' && payload.message) {
    state.finalMessage = payload.message;
    if (typeof payload.message.id === 'string' && payload.message.id.trim().length > 0) {
      state.responseId = payload.message.id;
    }
    if (payload.message.usage) {
      state.usage = mergeAnthropicUsage(state.usage, payload.message.usage);
    }
    return { textDelta };
  }

  if (resolvedEventType === 'content_block_start' && typeof payload.index === 'number' && payload.content_block) {
    if (isAnthropicToolUseBlock(payload.content_block)) {
      const initialInput = payload.content_block.input;
      const hasInitialInput =
        initialInput !== undefined &&
        !(
          typeof initialInput === 'object' &&
          initialInput !== null &&
          !Array.isArray(initialInput) &&
          Object.keys(initialInput as object).length === 0
        );
      const inputJson = state.argumentMonitor.create();
      inputJson.setName(payload.content_block.name);
      if (hasInitialInput) { inputJson.seed(JSON.stringify(initialInput)); }
      state.blocks.set(payload.index, {
        type: 'tool_use',
        text: '',
        id: payload.content_block.id,
        name: payload.content_block.name,
        inputJson,
      });
      return { textDelta };
    }

    const isThinkingBlock = isAnthropicThinkingType(payload.content_block.type);
    const initialText = isThinkingBlock
      ? readAnthropicThinkingText(payload.content_block)
      : typeof (payload.content_block as { text?: unknown }).text === 'string'
        ? (payload.content_block as { text: string }).text
        : '';
    const initialSignature =
      typeof payload.content_block.signature === 'string' ? payload.content_block.signature : undefined;
    const initialData = typeof payload.content_block.data === 'string' ? payload.content_block.data : undefined;

    state.blocks.set(payload.index, {
      type: isThinkingBlock ? 'thinking' : 'text',
      text: initialText,
      id: typeof payload.content_block.id === 'string' ? payload.content_block.id : undefined,
      signature: initialSignature,
      data: initialData,
      thinkingType: isThinkingBlock
        ? isAnthropicRedactedThinkingType(payload.content_block.type)
          ? 'redacted_thinking'
          : 'thinking'
        : undefined,
    });

    if (initialText.length > 0) {
      if (isThinkingBlock) {
        state.reasoningContent += initialText;
        return { textDelta, reasoningDelta: initialText, thinkingId: anthropicThinkingPartId(payload.index) };
      }
      state.content += initialText;
      textDelta = initialText;
    }
    return { textDelta, ...(isThinkingBlock ? { thinkingId: anthropicThinkingPartId(payload.index) } : {}) };
  }

  if (resolvedEventType === 'content_block_delta' && typeof payload.index === 'number') {
    const block = state.blocks.get(payload.index);
    if (!block) {
      return { textDelta };
    }

    const deltaText = typeof payload.delta?.text === 'string' ? payload.delta.text : '';
    if (block.type === 'text' && deltaText.length > 0) {
      block.text += deltaText;
      state.content += deltaText;
      textDelta = deltaText;
      return { textDelta };
    }

    const deltaThinking =
      typeof payload.delta?.thinking === 'string'
        ? payload.delta.thinking
        : payload.delta?.type === 'thinking_delta' && typeof payload.delta?.text === 'string'
          ? payload.delta.text
          : block.type === 'thinking' && deltaText.length > 0
            ? deltaText
            : '';
    if (block.type === 'thinking' && deltaThinking.length > 0) {
      block.text += deltaThinking;
      state.reasoningContent += deltaThinking;
      return { textDelta, reasoningDelta: deltaThinking, thinkingId: anthropicThinkingPartId(payload.index) };
    }

    if (
      block.type === 'thinking' &&
      (payload.delta?.type === 'signature_delta' || typeof payload.delta?.signature === 'string') &&
      typeof payload.delta?.signature === 'string' &&
      payload.delta.signature.length > 0
    ) {
      block.signature = `${block.signature ?? ''}${payload.delta.signature}`;
    }

    if (block.inputJson && payload.delta?.type === 'input_json_delta' && typeof payload.delta.partial_json === 'string' && payload.delta.partial_json) {
      block.inputJson.append(payload.delta.partial_json);
      return { textDelta, toolArgumentDeltas: 1 };
    }
    return { textDelta };
  }

  if (resolvedEventType === 'content_block_stop' && typeof payload.index === 'number') {
    const block = state.blocks.get(payload.index);
    if (block?.type === 'thinking') {
      const completedThinking = toChatThinkingBlock({
        type: block.thinkingType ?? 'thinking',
        id: anthropicThinkingPartId(payload.index),
        thinking: block.text,
        signature: block.signature,
        data: block.data,
      });
      if (completedThinking) {
        // 已流式发出的正文不再随结束事件重发；这里只补签名等续轮元数据。
        const metadataOnly = completedThinking.type === 'thinking' && (block.text?.length ?? 0) > 0
          ? { ...completedThinking, thinking: '' }
          : completedThinking;
        return { textDelta, thinkingId: metadataOnly.id, completedThinking: metadataOnly };
      }
    }
    return { textDelta };
  }

  if (resolvedEventType === 'message_delta') {
    if (payload.usage) {
      state.usage = mergeAnthropicUsage(state.usage, payload.usage);
    }
    if (typeof payload.delta?.stop_reason === 'string' && payload.delta.stop_reason.length > 0) {
      state.stopReason = payload.delta.stop_reason;
    }
  }

  return { textDelta };
}

function mergeAnthropicUsage(
  current: AnthropicChatResponse['usage'],
  next: AnthropicChatResponse['usage'],
): AnthropicChatResponse['usage'] {
  if (!current) {
    return next ? { ...next } : undefined;
  }
  if (!next) {
    return { ...current };
  }

  return {
    ...current,
    ...next,
  };
}

export function finalizeAnthropicStreamState(
  state: AnthropicStreamState,
  generateToolCallId: GenerateToolCallId,
): {
  content: string;
  reasoningContent?: string;
  thinkingBlocks?: ChatThinkingBlock[];
  toolCalls: ChatToolCall[];
  usage?: AnthropicChatResponse['usage'];
} {
  const toolCalls: ChatToolCall[] = [];
  const thinkingBlocks: ChatThinkingBlock[] = [];
  for (const [index, block] of [...state.blocks.entries()].sort((left, right) => left[0] - right[0])) {
    if (block.type === 'thinking') {
      const thinkingBlock = toChatThinkingBlock({
        type: block.thinkingType ?? 'thinking',
        id: anthropicThinkingPartId(index),
        thinking: block.text,
        signature: block.signature,
        data: block.data,
      });
      if (thinkingBlock) {
        thinkingBlocks.push(thinkingBlock);
      }
      continue;
    }
    if (block.type !== 'tool_use' || !block.name) {
      continue;
    }
    const parsedArguments = parseToolArgumentsSafe(block.inputJson?.finish() ?? '{}');
    toolCalls.push({
      id: block.id || generateToolCallId(),
      type: 'function',
      function: {
        name: block.name,
        arguments: JSON.stringify(parsedArguments),
      },
    });
  }

  if (state.finalMessage) {
    const parsed = parseAnthropicResponse(state.finalMessage, generateToolCallId);
    if (state.content.length === 0 && parsed.content.length > 0) {
      state.content = parsed.content;
    }
    if (toolCalls.length === 0 && parsed.toolCalls.length > 0) {
      toolCalls.push(...parsed.toolCalls);
    }
    if (!state.reasoningContent && parsed.reasoningContent) {
      state.reasoningContent = parsed.reasoningContent;
    }
    if (thinkingBlocks.length === 0 && parsed.thinkingBlocks && parsed.thinkingBlocks.length > 0) {
      thinkingBlocks.push(...parsed.thinkingBlocks);
    }
  }

  const reasoningContent = state.reasoningContent || undefined;

  return {
    content: state.content,
    ...(reasoningContent ? { reasoningContent } : {}),
    ...(thinkingBlocks.length > 0 ? { thinkingBlocks } : {}),
    toolCalls,
    usage: state.usage,
  };
}

export function buildAnthropicToolDefinitions(tools?: ChatToolDefinition[]): AnthropicToolDefinition[] | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }

  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  }));
}

export function buildAnthropicToolChoice(
  options?: vscode.LanguageModelChatRequestOptions,
): AnthropicToolChoice | undefined {
  if (!options?.tools || options.tools.length === 0) {
    return undefined;
  }

  if (options.toolMode === vscode.LanguageModelChatToolMode.Required) {
    return { type: 'any' };
  }

  return { type: 'auto' };
}

type ToolSchema = Record<string, unknown>;

function isToolSchema(value: unknown): value is ToolSchema {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function localToolReference(root: ToolSchema, ref: unknown): ToolSchema | undefined {
  if (ref === '#') {
    return root;
  }
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    return undefined;
  }
  let target: unknown = root;
  for (const segment of ref.slice(2).split('/')) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isToolSchema(target) || !Object.prototype.hasOwnProperty.call(target, key)) {
      return undefined;
    }
    target = target[key];
  }
  return isToolSchema(target) ? target : undefined;
}

function excludesNull(field: unknown, root: ToolSchema, ancestors: ToolSchema[] = []): boolean {
  if (!isToolSchema(field) || ancestors.includes(field)) {
    return false;
  }
  if (Array.isArray(field.enum)) {
    return !field.enum.includes(null);
  }
  if (field.type !== undefined) {
    return Array.isArray(field.type) ? !field.type.includes('null') : field.type !== 'null';
  }
  const check = (child: unknown) => excludesNull(child, root, [...ancestors, field]);
  const alternatives = field.anyOf ?? field.oneOf;
  if (Array.isArray(alternatives)) {
    return alternatives.every(check);
  }
  if (Array.isArray(field.allOf)) {
    return field.allOf.some(check);
  }
  return field.$ref !== undefined && check(localToolReference(root, field.$ref));
}

function needsNullPlaceholder(schema: ToolSchema, key: string, field: unknown, root = schema): boolean {
  return !(Array.isArray(schema.required) && schema.required.includes(key)) && excludesNull(field, root);
}

// Walk only schema positions: property names, enum values and examples are user data.
function strictToolSchema(schema: ToolSchema, root = schema): ToolSchema {
  const result = { ...schema };
  // Responses strict schemas reject this keyword, not fields named propertyNames.
  delete result.propertyNames;
  const convert = (child: unknown): unknown => isToolSchema(child) ? strictToolSchema(child, root) : child;
  const objectType = schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'));
  if (objectType || isToolSchema(schema.properties)) {
    const properties = isToolSchema(schema.properties) ? schema.properties : {};
    result.additionalProperties = false;
    result.required = Object.keys(properties);
    result.properties = Object.fromEntries(Object.entries(properties).map(([key, field]) => {
      const child = convert(field);
      return [key, needsNullPlaceholder(schema, key, field, root) ? { anyOf: [child, { type: 'null' }] } : child];
    }));
  }
  for (const key of ['items', 'anyOf', 'oneOf', 'allOf', 'prefixItems']) {
    const child = schema[key];
    if (Array.isArray(child)) {
      result[key] = child.map(convert);
    } else if (isToolSchema(child)) {
      result[key] = convert(child);
    }
  }
  for (const key of ['$defs', 'definitions']) {
    const definitions = schema[key];
    if (isToolSchema(definitions)) {
      result[key] = Object.fromEntries(Object.entries(definitions).map(([name, field]) => [name, convert(field)]));
    }
  }
  return result;
}

function matchesToolBranch(value: unknown[] | ToolSchema, branch: ToolSchema, root: ToolSchema): boolean {
  const schema = localToolReference(root, branch.$ref) ?? branch;
  const kind = Array.isArray(value) ? 'array' : 'object';
  if (schema.type !== undefined && !(Array.isArray(schema.type) ? schema.type.includes(kind) : schema.type === kind)) {
    return false;
  }
  const properties = schema.properties;
  if (Array.isArray(value) || !isToolSchema(properties)) {
    return true;
  }
  return Object.entries(value).every(([key, child]) => {
    const field = properties[key];
    return isToolSchema(field) && (field.const === undefined || field.const === child)
      && (!Array.isArray(field.enum) || field.enum.includes(child) || (child === null && needsNullPlaceholder(schema, key, field, root)));
  });
}

function removeNullPlaceholders(value: unknown, schema: ToolSchema, root = schema, visited = new Set<ToolSchema>()): void {
  if ((!Array.isArray(value) && !isToolSchema(value)) || visited.has(schema)) {
    return;
  }
  visited.add(schema);
  const target = localToolReference(root, schema.$ref);
  if (target) {
    removeNullPlaceholders(value, target, root, visited);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const branches = schema[key];
    if (!Array.isArray(branches)) {
      continue;
    }
    const candidates = branches.filter(isToolSchema).filter((branch) => key === 'allOf' || matchesToolBranch(value, branch, root));
    // An ambiguous union may allow a real null in one branch and a placeholder in another.
    if (key === 'allOf' || candidates.length === 1) {
      for (const branch of candidates) {
        removeNullPlaceholders(value, branch, root, visited);
      }
    }
  }
  if (Array.isArray(value)) {
    const tuple = Array.isArray(schema.items) ? schema.items : schema.prefixItems;
    value.forEach((item, index) => {
      const field = Array.isArray(tuple) ? tuple[index] ?? schema.items : schema.items;
      if (isToolSchema(field)) {
        removeNullPlaceholders(item, field, root);
      }
    });
  } else if (isToolSchema(schema.properties)) {
    for (const [key, field] of Object.entries(schema.properties)) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) {
        continue;
      }
      if (value[key] === null && needsNullPlaceholder(schema, key, field, root)) {
        delete value[key];
      } else if (isToolSchema(field)) {
        removeNullPlaceholders(value[key], field, root);
      }
    }
  }
}

// Some strict endpoints fill the unused skill selector with empty strings instead of null.
function removeEmptySkillSelector(input: unknown, schema: ToolSchema): void {
  if (!isToolSchema(input) || !isToolSchema(schema.properties)) {
    return;
  }
  const fields = schema.properties;
  if (!['skill', 'server', 'uri'].every((key) => needsNullPlaceholder(schema, key, fields[key]))) {
    return;
  }
  const present = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const unused = (value: unknown) => value === undefined || value === '';
  if (present(input.skill) && unused(input.server) && unused(input.uri)) {
    delete input.server;
    delete input.uri;
  } else if (present(input.server) && present(input.uri) && unused(input.skill)) {
    delete input.skill;
  }
}

export function restoreResponsesToolArguments(calls: ChatToolCall[], strictDefinitions?: ChatToolDefinition[]): void {
  if (!strictDefinitions) {
    return;
  }
  for (const { function: call } of calls) {
    const schema = strictDefinitions.find((tool) => tool.function.name === call.name)?.function.parameters;
    if (!isToolSchema(schema) || (call.name !== 'skill' && !call.arguments.includes('null'))) {
      continue;
    }
    let input: unknown;
    try {
      input = JSON.parse(call.arguments);
    } catch {
      continue; // Leave malformed input to the normal tool argument parser.
    }
    removeNullPlaceholders(input, schema);
    if (call.name === 'skill') {
      removeEmptySkillSelector(input, schema);
    }
    call.arguments = JSON.stringify(input);
  }
}

export function buildOpenAIResponsesToolDefinitions(
  tools?: ChatToolDefinition[],
  strict = true,
): OpenAIResponsesToolDefinition[] | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }

  return tools.map((tool) => ({
    type: 'function',
    strict,
    name: tool.function.name,
    description: tool.function.description,
    parameters: strict && isToolSchema(tool.function.parameters)
      ? strictToolSchema(tool.function.parameters)
      : tool.function.parameters,
  }));
}

export function toOpenAIChatMessages(messages: ChatMessage[]): OpenAIChatMessage[] {
  return messages.map((message) => {
    const { thinkingBlocks: _thinkingBlocks, ...rest } = message;
    return {
      ...rest,
      content: toOpenAIChatContent(message.content),
    };
  });
}

function toOpenAIChatContent(content: ChatMessageContent): OpenAIChatMessage['content'] {
  if (typeof content === 'string') {
    return content;
  }

  return content.map((part) => {
    if (part.type === 'image') {
      return {
        type: 'image_url',
        image_url: {
          url: toDataUrl(part),
        },
      };
    }

    return {
      type: 'text',
      text: part.text,
    };
  });
}

export function toOpenAIResponsesInput(
  messages: ChatMessage[],
  generateToolCallId: GenerateToolCallId,
): OpenAIResponsesInputItem[] {
  return toOpenAIResponsesPayloadParts(messages, generateToolCallId).input;
}

export function toOpenAIResponsesInputWithoutInstructions(
  messages: ChatMessage[],
  generateToolCallId: GenerateToolCallId,
): OpenAIResponsesInputItem[] {
  const input: OpenAIResponsesInputItem[] = [];

  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id || generateToolCallId(),
        output: getTextContent(message.content),
      });
      continue;
    }

    if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
      const textContent = getTextContent(message.content);
      if (textContent.trim().length > 0) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: textContent,
        });
      }

      for (const toolCall of message.tool_calls) {
        input.push({
          type: 'function_call',
          call_id: toolCall.id || generateToolCallId(),
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        });
      }
      continue;
    }

    input.push({
      type: 'message',
      role: message.role,
      content: toOpenAIResponsesContent(message.content),
    });
  }

  return input;
}

export function toOpenAIResponsesPayloadParts(
  messages: ChatMessage[],
  generateToolCallId: GenerateToolCallId,
): { instructions?: string; input: OpenAIResponsesInputItem[] } {
  const instructionParts: string[] = [];
  const input: OpenAIResponsesInputItem[] = [];

  for (const message of messages) {
    if (message.role === 'system') {
      const textContent = getTextContent(message.content);
      if (textContent.trim().length > 0) {
        instructionParts.push(textContent);
      }
      continue;
    }

    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id || generateToolCallId(),
        output: getTextContent(message.content),
      });
      continue;
    }

    if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
      const textContent = getTextContent(message.content);
      if (textContent.trim().length > 0) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: textContent,
        });
      }

      for (const toolCall of message.tool_calls) {
        input.push({
          type: 'function_call',
          call_id: toolCall.id || generateToolCallId(),
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        });
      }
      continue;
    }

    input.push({
      type: 'message',
      role: message.role,
      content: toOpenAIResponsesContent(message.content),
    });
  }

  const instructions = instructionParts.join('\n\n');
  return {
    ...(instructions.length > 0 ? { instructions } : {}),
    input,
  };
}

function toOpenAIResponsesContent(content: ChatMessageContent): string | OpenAIResponsesInputContent[] {
  if (typeof content === 'string') {
    return content;
  }

  return content.map((part) => {
    if (part.type === 'image') {
      return {
        type: 'input_image',
        image_url: toDataUrl(part),
      };
    }

    return {
      type: 'input_text',
      text: part.text,
    };
  });
}

export function parseOpenAIResponsesResponse(
  response: OpenAIResponsesResponse,
  generateToolCallId: GenerateToolCallId,
): { content: string; reasoningContent?: string; toolCalls: ChatToolCall[] } {
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  const toolCalls: ChatToolCall[] = [];

  for (const item of response.output ?? []) {
    if (item.type === 'function_call' && typeof item.name === 'string' && item.name.trim().length > 0) {
      toolCalls.push({
        id:
          typeof item.call_id === 'string' && item.call_id.trim().length > 0
            ? item.call_id
            : typeof item.id === 'string' && item.id.trim().length > 0
              ? item.id
              : generateToolCallId(),
        type: 'function',
        function: {
          name: item.name,
          arguments: typeof item.arguments === 'string' ? item.arguments : '{}',
        },
      });
      continue;
    }

    if (item.type === 'reasoning') {
      const reasoningItem = item as { type: 'reasoning'; summary?: Array<{ type?: string; text?: string }> };
      for (const summaryPart of reasoningItem.summary ?? []) {
        if (summaryPart.type === 'summary_text' && typeof summaryPart.text === 'string' && summaryPart.text) {
          if (reasoningParts.length) {
            reasoningParts.push(summarySeparator(reasoningParts[reasoningParts.length - 1], summaryPart.text));
          }
          reasoningParts.push(summaryPart.text);
        }
      }
      continue;
    }

    if (item.type === 'message') {
      for (const contentPart of item.content ?? []) {
        if (
          (contentPart.type === 'output_text' || contentPart.type === 'text') &&
          typeof contentPart.text === 'string' &&
          contentPart.text.trim().length > 0
        ) {
          textParts.push(contentPart.text);
        }
      }
    }
  }

  if (textParts.length === 0 && typeof response.output_text === 'string' && response.output_text.trim().length > 0) {
    textParts.push(response.output_text);
  }

  const reasoningContent = reasoningParts.join('') || undefined;

  return {
    content: textParts.join(''),
    ...(reasoningContent ? { reasoningContent } : {}),
    toolCalls,
  };
}

function appendAnthropicTextBlock(message: AnthropicChatMessage, text: string): void {
  if (text.trim().length === 0) {
    return;
  }

  if (Array.isArray(message.content)) {
    message.content.push({ type: 'text', text });
    return;
  }

  message.content = `${message.content}${text}`;
}

function appendAnthropicContentBlocks(message: AnthropicChatMessage, content: ChatMessageContent): void {
  const blocks = toAnthropicContentBlocks(content);
  if (blocks.length === 0) {
    return;
  }

  if (Array.isArray(message.content)) {
    message.content.push(...blocks);
    return;
  }

  const existingText = message.content;
  message.content = [
    ...(existingText.trim().length > 0 ? [{ type: 'text' as const, text: existingText }] : []),
    ...blocks,
  ];
}

export function toAnthropicMessages(
  messages: ChatMessage[],
  generateToolCallId: GenerateToolCallId,
): { system: string; messages: AnthropicChatMessage[] } {
  const systemParts: string[] = [];
  const normalizedMessages: AnthropicChatMessage[] = [];

  for (const message of messages) {
    if (message.role === 'system') {
      const textContent = getTextContent(message.content);
      if (textContent.trim().length > 0) {
        systemParts.push(textContent);
      }
      continue;
    }

    if (message.role === 'tool') {
      const toolResultBlock: AnthropicToolResultContentBlock = {
        type: 'tool_result',
        tool_use_id: message.tool_call_id || generateToolCallId(),
        content: getTextContent(message.content),
      };
      const lastMessage = normalizedMessages[normalizedMessages.length - 1];
      if (lastMessage?.role === 'user') {
        if (Array.isArray(lastMessage.content)) {
          lastMessage.content.push(toolResultBlock);
        } else if (typeof lastMessage.content === 'string') {
          const blocks: AnthropicRequestContentBlock[] = [];
          if (lastMessage.content.trim().length > 0) {
            blocks.push({ type: 'text', text: lastMessage.content });
          }
          blocks.push(toolResultBlock);
          lastMessage.content = blocks;
        }
      } else {
        normalizedMessages.push({
          role: 'user',
          content: [toolResultBlock],
        });
      }
      continue;
    }

    if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
      const contentBlocks: AnthropicRequestContentBlock[] = [];
      contentBlocks.push(...toAnthropicThinkingRequestBlocks(message.thinkingBlocks));
      const textContent = getTextContent(message.content);
      if (textContent.trim().length > 0) {
        contentBlocks.push({ type: 'text', text: textContent });
      }
      for (const toolCall of message.tool_calls) {
        contentBlocks.push({
          type: 'tool_use',
          id: toolCall.id || generateToolCallId(),
          name: toolCall.function.name,
          input: parseToolArgumentsSafe(toolCall.function.arguments),
        });
      }
      normalizedMessages.push({ role: 'assistant', content: contentBlocks });
      continue;
    }

    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const lastMessage = normalizedMessages[normalizedMessages.length - 1];
    if (role === 'user' && lastMessage?.role === 'user') {
      appendAnthropicContentBlocks(lastMessage, message.content);
      continue;
    }

    const thinkingBlocks = role === 'assistant' ? toAnthropicThinkingRequestBlocks(message.thinkingBlocks) : [];
    const contentBlocks = [...thinkingBlocks, ...toAnthropicContentBlocks(message.content)];
    normalizedMessages.push({
      role,
      content: contentBlocks.length > 0 ? contentBlocks : getTextContent(message.content),
    });
  }

  return {
    system: systemParts.join('\n\n').trim(),
    messages: normalizedMessages,
  };
}

export function parseAnthropicResponse(
  response: AnthropicChatResponse,
  generateToolCallId: GenerateToolCallId,
): { content: string; reasoningContent?: string; thinkingBlocks?: ChatThinkingBlock[]; toolCalls: ChatToolCall[] } {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const thinkingBlocks: ChatThinkingBlock[] = [];
  const toolCalls: ChatToolCall[] = [];

  for (const block of response.content ?? []) {
    if (isAnthropicThinkingType(block.type)) {
      const thinkingText = readAnthropicThinkingText(block);
      if (thinkingText.trim().length > 0) {
        thinkingParts.push(thinkingText);
      }
      const thinkingBlock = toChatThinkingBlock(block);
      if (thinkingBlock) {
        thinkingBlocks.push(thinkingBlock);
      }
      continue;
    }

    if (isAnthropicTextBlock(block)) {
      if (typeof block.text === 'string' && block.text.trim().length > 0) {
        textParts.push(block.text);
      }
      continue;
    }

    if (isAnthropicToolUseBlock(block)) {
      const toolUseBlock = block as AnthropicResponseToolUseContentBlock;
      if (typeof toolUseBlock.name === 'string' && toolUseBlock.name.trim().length > 0) {
        toolCalls.push({
          id:
            typeof toolUseBlock.id === 'string' && toolUseBlock.id.trim().length > 0
              ? toolUseBlock.id
              : generateToolCallId(),
          type: 'function',
          function: {
            name: toolUseBlock.name,
            arguments: JSON.stringify(toolUseBlock.input ?? {}),
          },
        });
      }
    }
  }

  const reasoningContent = thinkingParts.join('') || undefined;

  return {
    content: textParts.join(''),
    ...(reasoningContent ? { reasoningContent } : {}),
    ...(thinkingBlocks.length > 0 ? { thinkingBlocks } : {}),
    toolCalls,
  };
}

function getTextContent(content: ChatMessageContent): string {
  if (typeof content === 'string') {
    return content;
  }

  return content
    .filter((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

function toDataUrl(part: ChatImageContentPart): string {
  return `data:${part.mimeType};base64,${part.data}`;
}

function toAnthropicContentBlocks(content: ChatMessageContent): AnthropicRequestContentBlock[] {
  if (typeof content === 'string') {
    return content.trim().length > 0 ? [{ type: 'text', text: content }] : [];
  }

  const blocks: AnthropicRequestContentBlock[] = content.map((part) => {
    if (part.type === 'image') {
      return {
        type: 'image',
        source: {
          type: 'base64',
          media_type: part.mimeType,
          data: part.data,
        },
      };
    }

    return {
      type: 'text',
      text: part.text,
    };
  });

  return blocks.filter((block) => block.type !== 'text' || block.text.trim().length > 0);
}

function isAnthropicTextBlock(block: AnthropicResponseContentBlock): block is AnthropicResponseTextContentBlock {
  if (isAnthropicThinkingType(block.type) || isAnthropicToolUseType(block.type)) {
    return false;
  }

  return block.type === 'text' || typeof (block as { text?: unknown }).text === 'string';
}

function isAnthropicToolUseBlock(block: { type?: string; name?: string; input?: unknown }): boolean {
  return (
    isAnthropicToolUseType(block.type) ||
    (typeof block.name === 'string' && block.name.trim().length > 0 && block.input !== undefined)
  );
}

function isAnthropicToolUseType(type: string | undefined): boolean {
  if (typeof type !== 'string') {
    return false;
  }

  const normalized = type.trim().toLowerCase();
  return normalized === 'tool_use' || normalized.endsWith('_tool_use');
}

function isAnthropicThinkingType(type: string | undefined): boolean {
  if (typeof type !== 'string') {
    return false;
  }

  const normalized = type.trim().toLowerCase();
  return (
    normalized === 'thinking' ||
    normalized === 'reasoning' ||
    normalized === 'redacted_thinking' ||
    normalized.endsWith('_thinking')
  );
}

function isAnthropicRedactedThinkingType(type: string | undefined): boolean {
  return typeof type === 'string' && type.trim().toLowerCase() === 'redacted_thinking';
}

function readAnthropicThinkingText(block: unknown): string {
  if (!block || typeof block !== 'object') {
    return '';
  }

  const record = block as { thinking?: unknown; text?: unknown; summary?: unknown };
  if (typeof record.thinking === 'string') {
    return record.thinking;
  }
  if (typeof record.text === 'string') {
    return record.text;
  }
  if (typeof record.summary === 'string') {
    return record.summary;
  }
  return '';
}

function anthropicThinkingPartId(index: number): string {
  return `thinking_${index}`;
}

function toChatThinkingBlock(block: unknown): ChatThinkingBlock | undefined {
  if (!block || typeof block !== 'object') {
    return undefined;
  }

  const record = block as {
    type?: unknown;
    id?: unknown;
    thinking?: unknown;
    text?: unknown;
    summary?: unknown;
    signature?: unknown;
    data?: unknown;
  };
  const type = typeof record.type === 'string' ? record.type : 'thinking';
  const id = typeof record.id === 'string' && record.id.trim().length > 0 ? record.id : undefined;
  const signature =
    typeof record.signature === 'string' && record.signature.length > 0 ? record.signature : undefined;
  const data = typeof record.data === 'string' && record.data.length > 0 ? record.data : undefined;
  const thinkingText = readAnthropicThinkingText(record);

  if (isAnthropicRedactedThinkingType(type)) {
    if (!data) {
      return undefined;
    }
    return {
      type: 'redacted_thinking',
      ...(id ? { id } : {}),
      data,
    };
  }

  if (!thinkingText && !signature) {
    return undefined;
  }

  return {
    type: 'thinking',
    ...(id ? { id } : {}),
    thinking: thinkingText,
    ...(signature ? { signature } : {}),
  };
}

function toAnthropicThinkingRequestBlocks(
  thinkingBlocks: ChatThinkingBlock[] | undefined,
): Array<AnthropicThinkingContentBlock | AnthropicRedactedThinkingContentBlock> {
  if (!thinkingBlocks || thinkingBlocks.length === 0) {
    return [];
  }

  const blocks: Array<AnthropicThinkingContentBlock | AnthropicRedactedThinkingContentBlock> = [];
  for (const block of thinkingBlocks) {
    if (block.type === 'redacted_thinking') {
      if (typeof block.data === 'string' && block.data.length > 0) {
        blocks.push({
          type: 'redacted_thinking',
          data: block.data,
        });
      }
      continue;
    }

    if (typeof block.thinking !== 'string' && typeof block.signature !== 'string') {
      continue;
    }

    blocks.push({
      type: 'thinking',
      thinking: typeof block.thinking === 'string' ? block.thinking : '',
      ...(typeof block.signature === 'string' && block.signature.length > 0 ? { signature: block.signature } : {}),
    });
  }

  return blocks;
}

export function summarizeOpenAIChatResponse(response: OpenAIChatResponse): Record<string, unknown> {
  return {
    id: response.id,
    created: response.created,
    model: response.model,
    choiceCount: response.choices.length,
    choices: response.choices.map((choice) => ({
      index: choice.index,
      finishReason: choice.finish_reason,
      role: choice.message?.role,
      contentLength: readOpenAIChatMessageText(choice.message).length,
      toolCallCount: choice.message?.tool_calls?.length ?? 0,
      toolCalls: (choice.message?.tool_calls ?? []).map((toolCall) => ({
        id: toolCall.id,
        type: toolCall.type,
        functionName: toolCall.function?.name,
        argumentsLength: typeof toolCall.function?.arguments === 'string' ? toolCall.function.arguments.length : 0,
      })),
    })),
    usage: response.usage,
  };
}

export function summarizeOpenAIResponsesResponse(response: OpenAIResponsesResponse): Record<string, unknown> {
  return {
    id: response.id,
    outputCount: response.output?.length ?? 0,
    outputTextLength: typeof response.output_text === 'string' ? response.output_text.length : 0,
    output: (response.output ?? []).map((item) => ({
      type: item.type,
      role: 'role' in item ? item.role : undefined,
      name: 'name' in item ? item.name : undefined,
      callId: 'call_id' in item ? item.call_id : undefined,
      argumentsLength: 'arguments' in item && typeof item.arguments === 'string' ? item.arguments.length : 0,
      contentPartCount: 'content' in item && Array.isArray(item.content) ? item.content.length : 0,
      contentTextLengths:
        'content' in item && Array.isArray(item.content)
          ? item.content.map((contentPart) => (typeof contentPart.text === 'string' ? contentPart.text.length : 0))
          : undefined,
    })),
    usage: response.usage,
  };
}

export function summarizeAnthropicResponseForLogging(
  response: AnthropicChatResponse | string,
): Record<string, unknown> {
  if (typeof response === 'string') {
    return {
      responseType: 'string',
      contentBlockCount: 0,
      contentBlocks: [],
      contentTextPreview: buildPreview(response, 100),
    };
  }

  const content = Array.isArray(response.content) ? response.content : [];
  return {
    id: response.id,
    role: response.role,
    stopReason: response.stop_reason,
    contentBlockCount: content.length,
    contentBlocks: content.map((block) => ({
      type: block.type,
      id: 'id' in block ? block.id : undefined,
      name: 'name' in block ? block.name : undefined,
      textLength: 'text' in block && typeof block.text === 'string' ? block.text.length : 0,
      thinkingLength: 'thinking' in block && typeof block.thinking === 'string' ? block.thinking.length : 0,
      hasSignature: 'signature' in block && typeof block.signature === 'string' && block.signature.length > 0,
      hasInput: 'input' in block && block.input !== undefined,
    })),
    contentTextPreview: buildPreview(
      content
        .filter((block): block is AnthropicResponseTextContentBlock => isAnthropicTextBlock(block))
        .map((block) => block.text ?? '')
        .join(''),
      100,
    ),
    usage: response.usage,
  };
}

function parseToolArgumentsSafe(rawArgs: string): object {
  if (!rawArgs) {
    return {};
  }

  try {
    const parsed = JSON.parse(rawArgs);
    if (parsed && typeof parsed === 'object') {
      return parsed as object;
    }
    return { value: parsed };
  } catch {
    return { raw: rawArgs };
  }
}

function buildPreview(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength)}...`;
}
