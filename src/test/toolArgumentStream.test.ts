import assert from 'node:assert/strict';
import type { VendorApiStyle } from '../config/configStore';
import { logger } from '../logging/outputChannelLogger';
import { ToolArgumentLoopError, ToolArgumentMonitor } from '../providers/toolArgumentStream';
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
  send(): Promise<string[]>;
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

export async function runToolArgumentStreamTests(createHarness: (style: VendorApiStyle, streaming: boolean) => Promise<Harness>): Promise<void> {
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
        assert.equal(signals.length, 1, 'no automatic replay');
        assert.equal(signals[0].aborted, true, `${style}: abort the request before EOF`);
        assert.equal(cancelled, 1);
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
    console.log('PASS 三协议异常工具流立即取消、不提交工具、不重试、下次流式正常、参数诊断脱敏');
  } finally {
    globalThis.fetch = original.fetch;
    logger.info = original.info;
    logger.warn = original.warn;
    logger.error = original.error;
  }
}
