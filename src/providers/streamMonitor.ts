import type { readStreamTimeouts } from '../config/configStore';
import type { StreamDelta } from './genericProviderProtocols';
import { ToolArgumentMonitor } from './toolArgumentStream';

type StreamTimeouts = ReturnType<typeof readStreamTimeouts>;
type TimeoutKey = Exclude<keyof StreamTimeouts, 'streamWarningTimeout'>;
const PROGRESS_INTERVAL_MS = 30_000;
const SECOND_WARNING_DELAY_SECONDS = 120;

/** One clock per streamed request, including the wait for HTTP headers. */
export class StreamMonitor {
  private readonly startedAt = Date.now();
  private nextProgressAt = this.startedAt + PROGRESS_INTERVAL_MS;
  private readonly warningSeconds: number[];
  private timer?: ReturnType<typeof setTimeout>;
  private firstAt?: number;
  private lastAt?: number;
  private lastNetworkDataAt?: number;
  private lastSseEventAt?: number;
  private thinkingDeltaCount = 0;
  private textDeltaCount = 0;
  private receivedBytes = 0;
  responseCompleted = false;

  constructor(
    private readonly limits: StreamTimeouts,
    private readonly onTimeout: (key: TimeoutKey, seconds: number) => void,
    private readonly onProgress: () => void,
    private readonly onWarning: (seconds: number) => void,
    readonly toolArguments = new ToolArgumentMonitor(),
  ) {
    const first = limits.streamWarningTimeout;
    this.warningSeconds = first ? [first, first + SECOND_WARNING_DELAY_SECONDS] : [];
    this.schedule();
  }

  // Any nonempty read extends the network deadline, even before a complete SSE event.
  // The existing timer rechecks this timestamp on wakeup; no per-chunk timer churn.
  recordNetworkData(byteLength: number): void {
    if (byteLength > 0) {
      this.receivedBytes += byteLength;
      this.lastNetworkDataAt = Date.now();
    }
  }

  recordSseEvent(): void {
    this.lastSseEventAt = Date.now();
  }

  record(update: StreamDelta): void {
    const toolProgress = this.toolArguments.takeProgress();
    if (!update.textDelta && !update.reasoningDelta && !toolProgress) {
      return;
    }
    if (update.textDelta) { this.textDeltaCount++; }
    if (update.reasoningDelta) { this.thinkingDeltaCount++; }
    this.lastAt = Date.now();
    if (this.firstAt === undefined) {
      this.firstAt = this.lastAt;
      // Idle can be shorter than the first-token limit. Later deltas only extend it.
      this.dispose();
      this.schedule();
    }
  }

  snapshot() {
    const timestamp = (at?: number) => at === undefined ? null : new Date(at).toISOString();
    return {
      durationMs: Date.now() - this.startedAt,
      firstTokenMs: this.firstAt === undefined ? null : this.firstAt - this.startedAt,
      lastNetworkDataAt: timestamp(this.lastNetworkDataAt),
      lastSseEventAt: timestamp(this.lastSseEventAt),
      lastEffectiveEventAt: timestamp(this.lastAt),
      lastToolArgumentProgressAt: timestamp(this.toolArguments.lastProgressAt),
      receivedBytes: this.receivedBytes,
      thinkingDeltaCount: this.thinkingDeltaCount,
      textDeltaCount: this.textDeltaCount,
      toolArgumentDeltaCount: this.toolArguments.deltaCount,
      toolArguments: this.toolArguments.snapshot(),
      responseCompleted: this.responseCompleted,
    };
  }

  private schedule(): void {
    const now = Date.now();
    const stage = this.firstAt === undefined ? 'streamFirstTokenTimeout' : 'streamIdleTimeout';
    const stageAt = this.limits[stage] ? (this.lastAt ?? this.startedAt) + this.limits[stage] * 1000 : Infinity;
    // Keep the existing setting key, but never impose a fixed lifetime on an active stream.
    const networkAt = this.limits.streamTotalTimeout
      ? (this.lastNetworkDataAt ?? this.startedAt) + this.limits.streamTotalTimeout * 1000
      : Infinity;
    const deadline = Math.min(stageAt, networkAt);
    if (now >= deadline) {
      const key = networkAt <= stageAt ? 'streamTotalTimeout' : stage;
      this.onTimeout(key, this.limits[key]);
      return;
    }
    // A hard deadline takes precedence. A warning replaces a coincident progress log.
    const elapsed = now - this.startedAt;
    const warn = this.warningSeconds.length > 0 && elapsed >= this.warningSeconds[0] * 1000;
    if (warn) {
      this.onWarning(this.warningSeconds.shift()!);
    }
    if (now >= this.nextProgressAt) {
      if (!warn) { this.onProgress(); }
      this.nextProgressAt = now + PROGRESS_INTERVAL_MS;
    }
    const nextWarningAt = this.startedAt + (this.warningSeconds[0] ?? Infinity) * 1000;
    this.timer = setTimeout(() => this.schedule(), Math.min(this.nextProgressAt, nextWarningAt, deadline) - now);
  }

  dispose(): void {
    clearTimeout(this.timer);
  }
}