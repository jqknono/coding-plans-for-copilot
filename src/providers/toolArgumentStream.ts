// Limits are in JS string units, not tokens or SSE frames. A large argument alone
// is normal for file edits and must never stop a request.
export const defaultToolArgumentLimits = {
  whitespace: 4096, repetition: 32 * 1024, repetitionDeltas: 64, largeWarning: 64 * 1024,
};
const SAMPLE_SIZE = 4096;
const MAX_PERIOD = 256;

type FinalSource = 'arguments.done' | 'output_item.done' | 'response.completed' | 'message';
type Comparison = 'exact' | 'format-only' | 'different' | 'invalid-final' | 'empty-final' | 'final-only';
type LoopReason = 'whitespace' | 'invalid-repetition' | 'stalled-repetition';
type Notice = LoopReason | 'large' | 'repetition' | 'mismatch';
type OnNotice = (issue: Notice, stats: ReturnType<ToolArgumentBuffer['snapshot']>) => void;

export class ToolArgumentLoopError extends Error {
  constructor(readonly reason: LoopReason) {
    super(`Tool argument stream stopped: ${reason}`);
  }
}

/** One registry per request. Never expose the buffers themselves to logging. */
export class ToolArgumentMonitor {
  private readonly calls = new Set<ToolArgumentBuffer>();
  private nextIndex = 0;
  private pendingProgress = false;
  lastProgressAt?: number;
  deltaCount = 0;

  constructor(private readonly onNotice?: OnNotice, readonly limits = defaultToolArgumentLimits) {}

  progress(now: number): void {
    this.pendingProgress = true;
    this.lastProgressAt = now;
  }

  takeProgress(): boolean {
    const value = this.pendingProgress;
    this.pendingProgress = false;
    return value;
  }

  create(): ToolArgumentBuffer {
    const call = new ToolArgumentBuffer(this.nextIndex++, this, this.onNotice);
    this.calls.add(call);
    return call;
  }

  merge(primary: ToolArgumentBuffer, secondary: ToolArgumentBuffer): void {
    if (primary === secondary) { return; }
    this.calls.delete(secondary);
    primary.merge(secondary);
  }

  snapshot() {
    return Array.from(this.calls, (call) => call.snapshot());
  }
}

// Find an exact period in a bounded window, including a partial last repetition.
// The first match must also reproduce the tail, not just the search prefix.
function repeatedPeriod(sample: string): number {
  const offset = sample.indexOf(sample.slice(0, SAMPLE_SIZE - MAX_PERIOD), 1);
  return offset > 0 && sample.startsWith(sample.slice(offset)) ? offset : 0;
}

function normalizeJson(text: string): string {
  return JSON.stringify(JSON.parse(text), (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value);
}

function compareArguments(assembled: string, final: string): Comparison {
  if (!final) { return 'empty-final'; }
  let normalized: string;
  try {
    // Even an exact echo can be invalid. Do not let a late malformed snapshot
    // replace a valid earlier correction to an incomplete delta stream.
    if (assembled === final) {
      JSON.parse(final);
      return 'exact';
    }
    normalized = normalizeJson(final);
  } catch { return 'invalid-final'; }
  if (!assembled) { return 'final-only'; }
  try {
    return normalized === normalizeJson(assembled) ? 'format-only' : 'different';
  } catch { return 'different'; } // A proxy may correct a truncated delta sequence.
}

/** One buffer per logical tool call, independent of transport chunk boundaries. */
export class ToolArgumentBuffer {
  private assembled = '';
  private final?: string;
  private doneLength?: number;
  private source?: FinalSource;
  private comparison?: Comparison;
  private finished = false;
  private effectiveLength = 0;
  private deltaCount = 0;
  private sample = '';
  private period = 0;
  private repeatLength = 0;
  private repeatStartDelta = 0;
  private maxRepeatLength = 0;
  private maxRepeatPeriod = 0;
  private whitespaceRun = 0;
  private maxWhitespaceRun = 0;
  private whitespaceStart?: number;
  private firstAbnormalWhitespaceAt?: number;
  private lastProgressAt?: number;
  private progressLength = 0;
  private toolName?: string;
  private inString = false;
  private escaped = false;
  private depth = 0;
  private started = false;
  private broken = false;
  private readonly reported = new Set<Notice>();

  constructor(
    private readonly index: number,
    private readonly monitor: ToolArgumentMonitor,
    private readonly onNotice?: OnNotice,
  ) {}

  setName(name: unknown): void {
    if (typeof name === 'string' && /^[\w.:-]{1,128}$/.test(name)) { this.toolName = name; }
  }

  private jsonState(): 'empty' | 'incomplete' | 'complete' | 'invalid' {
    if (this.broken) { return 'invalid'; }
    if (!this.started) { return 'empty'; }
    if (this.inString || this.depth > 0) { return 'incomplete'; }
    try { JSON.parse(this.assembled); return 'complete'; } catch { return 'invalid'; }
  }

  snapshot() {
    return {
      toolName: this.toolName ?? null, jsonState: this.jsonState(),
      firstAbnormalWhitespaceAt: this.firstAbnormalWhitespaceAt === undefined ? null : new Date(this.firstAbnormalWhitespaceAt).toISOString(),
      lastProgressAt: this.lastProgressAt === undefined ? null : new Date(this.lastProgressAt).toISOString(),
      progressLength: this.progressLength, whitespaceRun: this.whitespaceRun,
      index: this.index, deltaCount: this.deltaCount, accumulatedLength: this.assembled.length,
      effectiveLength: this.effectiveLength, maxWhitespaceRun: this.maxWhitespaceRun,
      repeatPeriod: this.maxRepeatPeriod || null, repeatLength: this.maxRepeatLength,
      doneLength: this.doneLength ?? null,
      finalLength: this.finished || this.final !== undefined ? this.value().length : null,
      finalSource: this.source ?? null, comparison: this.comparison ?? null,
    };
  }

  private report(issue: Notice): void {
    if (this.reported.has(issue)) { return; }
    this.reported.add(issue);
    this.onNotice?.(issue, this.snapshot());
  }

  private stop(reason: LoopReason): never {
    this.report(reason);
    throw new ToolArgumentLoopError(reason);
  }

  // Conservative prefix checks, not a JSON parser. Quoted padding is data.
  private scan(char: string, now: number): void {
    const whitespace = /\s/.test(char);
    if (!whitespace) { this.effectiveLength++; }
    if (this.inString || !whitespace) { this.progressLength++; }
    if (this.inString) {
      if (char < ' ') { this.broken = true; }
      if (this.escaped) { this.escaped = false; }
      else if (char === '\\') { this.escaped = true; }
      else if (char === '"') { this.inString = false; }
      return;
    }
    if (whitespace) {
      if (!this.whitespaceRun) { this.whitespaceStart = now; }
      this.whitespaceRun++;
      this.maxWhitespaceRun = Math.max(this.maxWhitespaceRun, this.whitespaceRun);
      if (this.whitespaceRun === this.monitor.limits.whitespace) {
        this.firstAbnormalWhitespaceAt ??= this.whitespaceStart;
      }
      return;
    }
    this.whitespaceRun = 0;
    if (this.depth === 0 && (this.started || (char !== '{' && char !== '['))) { this.broken = true; }
    this.started = true;
    if (char === '"') { this.inString = true; }
    else if (char === '{' || char === '[') { this.depth++; }
    else if (char === '}' || char === ']') { this.depth--; }
    else if (!/[,:0-9.eE+\-trufalsn]/.test(char)) { this.broken = true; }
  }

  private checkSample(): void {
    const period = repeatedPeriod(this.sample);
    this.sample = this.sample.slice(SAMPLE_SIZE / 2);
    if (!period) { this.period = 0; return; }
    if (this.period === period) {
      this.repeatLength += SAMPLE_SIZE / 2;
    } else {
      this.period = period;
      this.repeatLength = SAMPLE_SIZE;
      this.repeatStartDelta = this.deltaCount;
    }
    if (this.repeatLength > this.maxRepeatLength) {
      this.maxRepeatLength = this.repeatLength;
      this.maxRepeatPeriod = period;
    }
    if (this.broken) { this.stop('invalid-repetition'); }
    this.report('repetition');
  }

  append(fragment: string, count = 1, merging = false): void {
    if (!fragment) { return; }
    const now = Date.now();
    const previousProgress = this.progressLength;
    const limits = this.monitor.limits;
    this.deltaCount += count;
    if (!merging) { this.monitor.deltaCount += count; }
    // Only scan new characters. Overlap samples by half so changing SSE frame
    // boundaries or a non-repeating prefix cannot hide an ongoing loop.
    for (let start = 0; start < fragment.length;) {
      const end = Math.min(fragment.length, start + SAMPLE_SIZE - this.sample.length);
      const part = fragment.slice(start, end);
      this.assembled += part;
      for (let i = 0; i < part.length; i++) { this.scan(part[i], now); }
      if (this.maxWhitespaceRun >= limits.whitespace) { this.stop('whitespace'); }
      this.sample += part;
      if (this.sample.length === SAMPLE_SIZE) { this.checkSample(); }
      start = end;
    }
    // A large pasted string in one or a few frames isn't evidence of a live loop.
    if (this.period && this.repeatLength >= limits.repetition &&
      this.deltaCount - this.repeatStartDelta >= limits.repetitionDeltas &&
      (this.inString || this.depth > 0) && !this.final && this.sample.startsWith(this.sample.slice(this.period))) {
      this.stop('stalled-repetition');
    }
    if (!merging && this.progressLength > previousProgress) {
      this.lastProgressAt = now;
      this.monitor.progress(now);
    }
    if (limits.largeWarning && this.assembled.length >= limits.largeWarning) { this.report('large'); }
  }

  seed(initial: string): void {
    if (!this.assembled && !this.final) { this.append(initial, 0); }
  }

  complete(raw: string, source: FinalSource): void {
    // Keep the assembled string intact across all three Responses final events.
    this.source = source;
    this.doneLength = raw.length;
    this.comparison = compareArguments(this.assembled, raw);
    if (raw && (this.comparison !== 'invalid-final' || (!this.final && !this.assembled))) {
      // With no alternative, preserve the provider's original input for the normal parser.
      this.final = raw;
    }
    if (this.comparison === 'different' || this.comparison === 'invalid-final') { this.report('mismatch'); }
    if (this.monitor.limits.largeWarning && raw.length >= this.monitor.limits.largeWarning) { this.report('large'); }
  }

  merge(other: ToolArgumentBuffer): void {
    this.toolName ??= other.toolName;
    if (other.lastProgressAt !== undefined) { this.lastProgressAt = Math.max(this.lastProgressAt ?? 0, other.lastProgressAt); }
    this.append(other.assembled, other.deltaCount, true);
    if (other.final && other.source && (!this.final || other.final.length >= this.final.length)) {
      this.complete(other.final, other.source);
    } else if (this.final && this.source) {
      this.complete(this.final, this.source);
    }
  }

  private value(): string { return this.final || this.assembled || '{}'; }

  canSubmit(): boolean {
    if (!this.final) { return false; }
    try {
      const parsed = JSON.parse(this.final);
      return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
    } catch { return false; }
  }

  finish(): string {
    this.finished = true;
    return this.value();
  }
}
