import assert from 'node:assert/strict';
import { readStreamToolSettings, VendorApiStyle } from '../config/configStore';
import { logger } from '../logging/outputChannelLogger';
import { defaultToolArgumentLimits, ToolArgumentLoopError, ToolArgumentMonitor } from '../providers/toolArgumentStream';
import {
  applyOpenAIChatStreamChunk, applyOpenAIResponsesStreamEvent, createOpenAIChatStreamState,
  createOpenAIResponsesStreamState, finalizeOpenAIChatStreamState, finalizeOpenAIResponsesStreamState,
} from '../providers/genericProviderProtocols';

function testBuffers(): void {
  const issues: string[] = [];
  const monitor = new ToolArgumentMonitor((issue) => issues.push(issue));
  const whitespace = monitor.create();
  whitespace.append('{');
  whitespace.append(' \t\n'.repeat(1365));
  assert.equal(whitespace.snapshot().maxWhitespaceRun, 4095);
  assert.throws(() => whitespace.append('\r'), ToolArgumentLoopError);
  assert.deepEqual(issues, ['whitespace']);
  assert.equal(whitespace.snapshot().effectiveLength, 1);
  assert.equal(whitespace.snapshot().finalLength, null);
  assert.equal(whitespace.snapshot().jsonState, 'incomplete');
  assert.ok(whitespace.snapshot().firstAbnormalWhitespaceAt);
  assert.equal(monitor.deltaCount, 3, 'include the triggering delta');
  for (const [input, state] of [['', 'empty'], ['{"x":1}', 'complete'], ['{"x":}', 'invalid'], ['{"x":"', 'incomplete']]) {
    const buffer = new ToolArgumentMonitor().create();
    buffer.append(input);
    assert.equal(buffer.snapshot().jsonState, state);
  }

  const valid = monitor.create();
  const code = JSON.stringify({ code: 'quoted "' + ' '.repeat(9000) + 'const a = 1;\n'.repeat(6000) });
  const split = code.indexOf('\\') + 1;
  valid.append(code.slice(0, split));
  valid.append(code.slice(split));
  assert.equal(valid.finish(), code);
  assert.equal(valid.snapshot().accumulatedLength, code.length);
  assert.equal(valid.snapshot().effectiveLength, code.replace(/\s/g, '').length);
  assert.equal(valid.snapshot().finalLength, code.length);
  assert.equal(issues.filter((issue) => issue === 'large').length, 1);
  assert.equal(issues.filter((issue) => issue === 'repetition').length, 1);

  const growing = monitor.create();
  growing.append('{"lines":[');
  for (let i = 0; i < 10000; i++) { growing.append(`"line-${i}",`); }
  growing.append('"end"]}');
  assert.equal(JSON.parse(growing.finish()).lines.length, 10001);
  assert.equal(growing.snapshot().repeatLength, 0);
  assert.equal(issues.filter((issue) => issue === 'large').length, 2, 'one growth alert per large call');

  const repeated = monitor.create();
  repeated.append('{"key":');
  assert.throws(() => {
    for (let n = 0; n < 80; n++) { repeated.append('oops'.repeat(31)); }
  }, ToolArgumentLoopError);
  assert.ok(issues.includes('invalid-repetition'));
  assert.equal(repeated.snapshot().repeatPeriod, 4);

  const stalled = monitor.create();
  stalled.append('{"code":"');
  assert.throws(() => {
    for (let n = 0; n < 150; n++) { stalled.append('echo'.repeat(71)); }
  }, ToolArgumentLoopError);
  assert.ok(issues.includes('stalled-repetition'));
  const resumed = monitor.create();
  resumed.append('{"code":"');
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 30; j++) { resumed.append('echo'.repeat(71)); }
    resumed.append(`line${i}`);
  }
  resumed.append('"}');
  assert.ok(JSON.parse(resumed.finish()).code.endsWith('line9'));
  console.log('PASS 工具参数跨帧空白、无效重复、未闭合循环、转义引号、长代码与间歇进展');
}

function testFinalArguments(): void {
  const issues: string[] = [];
  const monitor = new ToolArgumentMonitor((issue) => issues.push(issue));
  const state = createOpenAIResponsesStreamState(monitor);
  const id = () => 'generated';
  const original = '{"value":"a b","n":1}';
  for (const payload of [{ item_id: 'i', delta: '{"value":' }, { call_id: 'c', delta: '"a b","n":1}' }]) {
    applyOpenAIResponsesStreamEvent(state, 'response.function_call_arguments.delta', payload, id);
  }
  const item = { id: 'i', call_id: 'c', name: 'example', type: 'function_call' as const };
  applyOpenAIResponsesStreamEvent(state, 'response.output_item.added', { item }, id);
  assert.equal(monitor.snapshot().length, 1, 'late metadata must merge trackers too');
  const done = (args: string) => applyOpenAIResponsesStreamEvent(state, 'response.function_call_arguments.done', {
    item_id: 'i', arguments: args,
  }, id);
  done('{ "n":1, "value":"a b" }');
  assert.equal(monitor.snapshot()[0].comparison, 'format-only');
  assert.deepEqual(issues, []);
  done('');
  assert.equal(monitor.snapshot()[0].comparison, 'empty-final');
  done('{bad');
  assert.equal(monitor.snapshot()[0].comparison, 'invalid-final');
  assert.deepEqual(JSON.parse(finalizeOpenAIResponsesStreamState(state, id).toolCalls[0].function.arguments), JSON.parse(original));
  const changed = '{"value":"ab","n":1}';
  applyOpenAIResponsesStreamEvent(state, 'response.output_item.done', { item: { ...item, arguments: changed } }, id);
  assert.equal(monitor.snapshot()[0].comparison, 'different');
  applyOpenAIResponsesStreamEvent(state, 'response.completed', {
    response: { id: 'r', output: [{ ...item, arguments: original }] },
  }, id);
  const stats = monitor.snapshot()[0];
  assert.equal(stats.comparison, 'exact', 'compare with original deltas, not the previous done');
  assert.equal(stats.deltaCount, 2);
  assert.equal(stats.toolName, 'example');
  assert.equal(stats.accumulatedLength, original.length);
  assert.equal(stats.doneLength, original.length);
  assert.equal(stats.finalLength, original.length);
  assert.deepEqual(issues, ['mismatch']);
  assert.equal(finalizeOpenAIResponsesStreamState(state, id).toolCalls[0].function.arguments, original);

  const partial = new ToolArgumentMonitor().create();
  partial.append('{"x":');
  partial.complete('{"x":1}', 'arguments.done');
  partial.complete('{"x":', 'output_item.done');
  assert.equal(partial.snapshot().comparison, 'invalid-final');
  assert.equal(partial.finish(), '{"x":1}', 'later malformed echo must not undo an earlier valid correction');

  const chat = createOpenAIChatStreamState();
  for (const [call, part] of [['a', '{"a":'], ['b', '{"b":'], ['a', '1}'], ['b', '2}']]) {
    applyOpenAIChatStreamChunk(chat, { choices: [{ delta: { tool_calls: [{ id: call, function: { arguments: part } }] } }] }, id);
  }
  applyOpenAIChatStreamChunk(chat, { choices: [{ message: { tool_calls: [
    { id: 'b', type: 'function', function: { name: 'second', arguments: '{"b":3}' } },
  ] } }] }, id);
  assert.deepEqual(finalizeOpenAIChatStreamState(chat, id).toolCalls.map((tool) => tool.function.arguments), ['{"a":1}', '{"b":3}']);
  assert.deepEqual(chat.argumentMonitor.snapshot().map((call) => call.deltaCount), [2, 2]);
  console.log('PASS 工具参数按调用归并、空与损坏的最终快照、格式差异、done 多次修正与 Chat 无索引交错');
}

interface Harness {
  send(options?: Record<string, unknown>, token?: import('vscode').CancellationToken): Promise<string[]>;
  keyReads(): number;
  toolInputs: unknown[];
  dispose(): void;
}

function loopEvents(style: VendorApiStyle): unknown[] {
  const call = { id: 'i', name: 'example' };
  if (style === 'chat-completions') {
    return ['{"x":', 'oops'.repeat(100), 'oops'.repeat(1600)].map((args) => ({
      choices: [{ delta: { tool_calls: [{ index: 0, id: 'i', function: { name: call.name, arguments: args } }] } }],
    }));
  }
  if (style === 'messages') {
    return [
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', ...call, input: {} } },
      ...['{', ' '.repeat(3000), '\n'.repeat(1096)].map((partial) => ({
        type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: partial },
      })),
    ];
  }
  return [
    { type: 'response.output_text.delta', delta: 'before' },
    { type: 'response.output_item.done', item: { ...call, type: 'function_call', arguments: '{"safe":true}' } },
    ...['{"private-value":', ' '.repeat(4095), ' '].map((delta) => ({
      type: 'response.function_call_arguments.delta', item_id: 'bad', delta,
    })),
  ];
}

type CreateHarness = (style: VendorApiStyle, streaming: boolean) => Promise<Harness>;

async function testRecovery(createHarness: CreateHarness, settings: Record<string, unknown>): Promise<void> {
  assert.deepEqual(readStreamToolSettings(), { limits: defaultToolArgumentLimits, retryOnce: true });
  Object.assign(settings, { streamToolWhitespaceLimit: 0, streamToolRepetitionLimit: 4095,
    streamToolRepetitionDeltas: -1, streamToolLargeArgumentWarning: 1.5, streamToolRecovery: 'invalid' });
  assert.deepEqual(readStreamToolSettings().limits, defaultToolArgumentLimits);
  assert.equal(readStreamToolSettings().retryOnce, false);
  Object.assign(settings, { streamToolWhitespaceLimit: 8, streamToolRepetitionLimit: 4096,
    streamToolRepetitionDeltas: 1, streamToolLargeArgumentWarning: 0, streamToolRecovery: 'retryOnce' });

  const harness = await createHarness('responses', true);
  const failed: unknown[] = [
    { type: 'response.reasoning_summary_text.delta', delta: 'thinking' },
    { type: 'response.output_item.added', item: { type: 'function_call', id: 'i', call_id: 'c', name: 'example' } },
    { type: 'response.function_call_arguments.delta', item_id: 'i', delta: '{"private-value":' },
    { type: 'response.function_call_arguments.delta', item_id: 'i', delta: ' '.repeat(8) },
  ];
  const success: unknown[] = [
    { type: 'response.output_item.done', item: { type: 'function_call', id: 'j', call_id: 'd', name: 'example', arguments: '{"ok":true}' } },
    { type: 'response.completed', response: { id: 'r', output: [] } },
  ];
  const calls: AbortSignal[] = [];
  let first = failed;
  let second = success;
  let httpFailure = false;
  let cancel = false;
  try {
    globalThis.fetch = async (_url, init) => {
      calls.push(init!.signal!);
      assert.equal(JSON.parse(String(init?.body)).stream, true);
      if (calls.length > 1 && httpFailure) {
        return new Response('{"error":{"message":"service unavailable"}}', { status: 503 });
      }
      const events = calls.length === 1 ? first : second;
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    const readsBefore = harness.keyReads();
    assert.deepEqual(await harness.send(), []);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].aborted, true);
    assert.equal(calls[1].aborted, false);
    assert.equal(harness.keyReads() - readsBefore, 1, 'both attempts share one credential snapshot');
    assert.deepEqual(harness.toolInputs, [{ ok: true }]);

    calls.length = 0;
    second = failed;
    assert.equal((await harness.send()).length, 1, 'stop after one failed recovery');
    assert.equal(calls.length, 2);

    calls.length = 0;
    second = [{ type: 'response.completed', response: { id: 'empty', output: [] } }];
    await assert.rejects(harness.send());
    assert.equal(calls.length, 2, 'empty-response retries do not stack after recovery');

    calls.length = 0;
    httpFailure = true;
    await assert.rejects(harness.send());
    assert.equal(calls.length, 2, 'HTTP retries do not stack after recovery');
    httpFailure = false;

    calls.length = 0;
    first = [
      { type: 'response.output_text.delta', delta: 'visible' },
      ...failed.slice(1),
    ];
    assert.match((await harness.send()).join(''), /visible/);
    assert.equal(calls.length, 1, 'reported text blocks recovery');

    calls.length = 0;
    first = failed;
    settings.streamToolRecovery = 'stop';
    assert.equal((await harness.send()).length, 1);
    assert.equal(calls.length, 1);

    calls.length = 0;
    settings.streamToolRecovery = 'retryOnce';
    const token = { get isCancellationRequested() { return cancel; }, onCancellationRequested: () => ({ dispose() {} }) };
    const fetch = globalThis.fetch;
    globalThis.fetch = async (...args) => {
      const response = await fetch(...args);
      args[1]?.signal?.addEventListener('abort', () => { cancel = true; });
      return response;
    };
    await assert.rejects(harness.send({}, token));
    assert.equal(calls.length, 1, 'cancellation blocks recovery');
    assert.deepEqual(harness.toolInputs, []);
  } finally { harness.dispose(); }
}

export async function runToolArgumentStreamTests(createHarness: CreateHarness, settings: Record<string, unknown>): Promise<void> {
  testBuffers();
  testFinalArguments();
  const original = { fetch: globalThis.fetch, info: logger.info, warn: logger.warn, error: logger.error };
  const logs: Array<{ message: string; data: Record<string, unknown> }> = [];
  const encoder = new TextEncoder();
  try {
    logger.warn = logger.info = logger.error = (message, data) => {
      if (message.startsWith('Language model streaming')) { logs.push({ message, data: data as Record<string, unknown> }); }
    };
    for (const style of ['chat-completions', 'messages', 'responses'] as const) {
      const harness = await createHarness(style, true);
      try {
        logs.length = 0;
        const signals: AbortSignal[] = [];
        let cancelled = 0;
        let events = loopEvents(style);
        globalThis.fetch = async (_url, init) => {
          signals.push(init!.signal!);
          assert.equal(JSON.parse(String(init?.body)).stream, true);
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              for (const event of events) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); }
              // Intentionally no [DONE] or EOF: the extension must release the reader.
            },
            cancel() { cancelled++; },
          }), { headers: { 'content-type': 'text/event-stream' } });
        };
        const result = harness.send();
        await new Promise<void>((resolve) => setImmediate(resolve));
        const attempts = style === 'messages' ? 2 : 1;
        assert.equal(signals.length, attempts, 'only safe whitespace failures retry');
        assert.equal(signals[0].aborted, true, `${style}: abort the request before EOF`);
        assert.equal(cancelled, attempts);
        const parts = await result;
        assert.equal(parts.length, style === 'responses' ? 2 : 1);
        assert.match(parts[parts.length - 1], /toolArgument(Whitespace|Repetition)Loop|Stopped this request|已停止本次请求/);
        assert.deepEqual(harness.toolInputs, [], 'do not publish tools from an aborted response');
        assert.doesNotMatch(JSON.stringify(logs), /private-value|oops/);
        assert.ok(logs.some(({ data }) => data.issue === (style === 'chat-completions' ? 'invalid-repetition' : 'whitespace')));
        assert.ok(!logs.some(({ message }) => message.includes('timed out')));
        if (style === 'responses') {
          logs.length = 0;
          const corrected = '{"x":"corrected-private"}';
          events = [
            { type: 'response.function_call_arguments.delta', item_id: 'i', name: 'example', delta: '{ "x": 1 }' },
            { type: 'response.function_call_arguments.done', item_id: 'i', arguments: corrected },
            { type: 'response.completed', response: { id: 'r', output: [] } },
          ];
          await harness.send();
          assert.equal(signals.length, 2);
          assert.equal(signals[1].aborted, false);
          assert.deepEqual(harness.toolInputs, [{ x: 'corrected-private' }]);
          assert.equal(logs.filter(({ data }) => data.issue === 'mismatch').length, 1);
          const completed = logs.find(({ message }) => message.endsWith('response completed'))?.data;
          const [stats] = completed?.toolArguments as Array<Record<string, unknown>>;
          assert.equal(stats.accumulatedLength, 10);
          assert.equal(stats.effectiveLength, 7);
          assert.equal(stats.finalLength, corrected.length);
          assert.equal(stats.comparison, 'different');
          assert.doesNotMatch(JSON.stringify(logs), /corrected-private/);
        }
      } finally { harness.dispose(); }
    }
    logs.length = 0;
    await testRecovery(createHarness, settings);
    const diagnostic = logs.find(({ data }) => data.issue === 'whitespace')!.data;
    assert.equal(diagnostic.toolName, 'example');
    assert.equal(diagnostic.jsonState, 'incomplete');
    assert.ok(diagnostic.firstAbnormalWhitespaceAt);
    assert.doesNotMatch(JSON.stringify(logs), /private-value/);
    console.log('PASS 三协议工具流保护、单次安全恢复、取消与策略、终态校验和诊断脱敏');
  } finally {
    globalThis.fetch = original.fetch;
    logger.info = original.info;
    logger.warn = original.warn;
    logger.error = original.error;
  }
}
