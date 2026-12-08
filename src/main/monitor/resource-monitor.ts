import type { MonitorLevel, MonitorPoint, MonitorSnapshot } from '@shared/monitor';
import type { ToolId } from '@shared/tools';
import { CpuTracker, totalCpu, type CpuReading } from './cpu';
import { classifyAppProcess, groupParts, helperLabel, type MeasuredProcess } from './parts';
import type { ProcessProbe } from './probe';

/** One of Electron's own processes, as the monitor needs it. */
export interface AppProcess {
  pid: number;
  /** As `app.getAppMetrics()` names it: Browser, Tab, GPU, Utility… */
  type: string;
  /** Tells a reused pid apart. */
  creationTime: number;
  /** CPU time since it started, in seconds; null when the system does not say. */
  cpuSeconds: number | null;
  /** A ready share of the whole computer, used only when `cpuSeconds` is null. */
  cpuPercent?: number;
  memoryBytes: number;
}

/** A worker of the pool (see `WorkerPool.processes`). */
export interface WorkerInfo {
  pid: number | undefined;
  toolId: ToolId | null;
  helpers: ReadonlyArray<{ pid: number; program: string | undefined }>;
}

interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface ResourceMonitorOptions {
  appProcesses(): AppProcess[];
  /** The renderer process of the app's window, if there is one. */
  windowPid(): number | null;
  workers(): WorkerInfo[];
  probe: ProcessProbe;
  /** Logical processors: the percentages are shares of all of them. */
  cores: number;
  emit(snapshot: MonitorSnapshot): void;
  /** Wall clock, for the time on each reading. */
  now?(): number;
  /** Monotonic clock, for the time between readings. */
  monotonic?(): number;
  timers?: Timers;
  /** Milliseconds between readings, by level; `settle` follows a first reading. */
  intervals?: { summary: number; detail: number; settle: number };
  /** How far back the history reaches. */
  historyMs?: number;
}

const DEFAULT_INTERVALS = { summary: 2_000, detail: 1_000, settle: 500 };

const DEFAULT_TIMERS: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/**
 * Samples the app's processor and memory use while, and only while, the
 * window is visible and asks for it. Readings stay in memory for about a
 * minute; nothing is written, logged or sent anywhere.
 */
export class ResourceMonitor {
  private level: MonitorLevel = 'off';
  private visible = false;
  /** Bumped on every start and stop, so that a reading begun before is dropped. */
  private generation = 0;
  private running = false;
  private ticking = false;
  private timer: unknown;
  private lastTickAt = 0;
  private readonly cpu = new CpuTracker();
  private history: MonitorPoint[] = [];
  private readonly now: () => number;
  private readonly monotonic: () => number;
  private readonly timers: Timers;
  private readonly intervals: { summary: number; detail: number; settle: number };
  private readonly historyMs: number;

  constructor(private readonly options: ResourceMonitorOptions) {
    this.now = options.now ?? Date.now;
    this.monotonic = options.monotonic ?? (() => performance.now());
    this.timers = options.timers ?? DEFAULT_TIMERS;
    this.intervals = options.intervals ?? DEFAULT_INTERVALS;
    this.historyMs = options.historyMs ?? 60_000;
  }

  /** How closely the window is watching (asked for over IPC). */
  setLevel(level: MonitorLevel): void {
    this.level = level;
    this.reconcile();
  }

  /** Whether the window can be seen at all (not minimised or hidden). */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.reconcile();
  }

  /** True while readings are being taken. */
  get sampling(): boolean {
    return this.running;
  }

  dispose(): void {
    this.level = 'off';
    this.reconcile();
  }

  private reconcile(): void {
    const wanted = this.level !== 'off' && this.visible;
    if (!wanted) {
      if (!this.running) return;
      this.running = false;
      this.generation += 1;
      this.timers.clear(this.timer);
      this.timer = undefined;
      // Nothing is kept while nobody watches; the next look starts afresh.
      this.cpu.reset();
      this.history = [];
      return;
    }
    if (!this.running) {
      this.running = true;
      this.generation += 1;
      this.schedule(0);
      return;
    }
    // Already running, perhaps at another pace now. A reading under way
    // schedules the next one itself.
    if (this.ticking) return;
    this.timers.clear(this.timer);
    this.schedule(Math.max(0, this.lastTickAt + this.pace() - this.monotonic()));
  }

  private pace(): number {
    return this.level === 'detail' ? this.intervals.detail : this.intervals.summary;
  }

  private schedule(ms: number): void {
    this.timer = this.timers.set(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    this.timer = undefined;
    const generation = this.generation;
    this.ticking = true;
    let snapshot: MonitorSnapshot | null = null;
    try {
      snapshot = await this.sample(generation);
    } catch {
      // A reading that failed is skipped; the next one is due as usual.
    } finally {
      this.ticking = false;
    }
    if (generation !== this.generation) return;
    this.lastTickAt = this.monotonic();
    if (snapshot) this.options.emit(snapshot);
    // A first reading has nothing to compare with, so the next comes soon.
    const first = snapshot !== null && this.history.length === 1;
    this.schedule(first ? this.intervals.settle : this.pace());
  }

  private async sample(generation: number): Promise<MonitorSnapshot | null> {
    const { probe, cores } = this.options;
    const appProcesses = this.options.appProcesses();
    const workers = this.options.workers();

    const workerTools = new Map<number, ToolId | null>();
    for (const worker of workers)
      if (worker.pid !== undefined) workerTools.set(worker.pid, worker.toolId);
    // Helper programs are known only through the pool's own tracking.
    const helpers = workers.flatMap((worker) =>
      worker.helpers.map((helper) => ({ ...helper, toolId: worker.toolId })),
    );
    const probed = [
      ...helpers.map((helper) => helper.pid),
      ...(probe.readsAppProcesses ? appProcesses.map((proc) => proc.pid) : []),
    ];
    const counters = probed.length > 0 ? await probe.read(probed) : new Map();
    if (generation !== this.generation) return null;

    const at = this.now();
    const windowPid = this.options.windowPid();
    const readings: CpuReading[] = [];
    const named: Array<Omit<MeasuredProcess, 'cpuPercent'> & { key: string }> = [];
    for (const proc of appProcesses) {
      const key = `app:${proc.pid}:${proc.creationTime}`;
      readings.push({ key, cpuSeconds: proc.cpuSeconds, cpuPercent: proc.cpuPercent });
      const own = probe.readsAppProcesses ? counters.get(proc.pid) : undefined;
      named.push({
        key,
        ...classifyAppProcess(proc.type, proc.pid, { windowPid, workers: workerTools }),
        memoryBytes: own?.memoryBytes ?? proc.memoryBytes,
      });
    }
    for (const helper of helpers) {
      const found = counters.get(helper.pid);
      // Ended since the pool listed it.
      if (!found) continue;
      const key = `helper:${found.key}`;
      readings.push({ key, cpuSeconds: found.cpuSeconds });
      named.push({
        key,
        kind: 'helper',
        label: helperLabel(helper.program, helper.toolId),
        memoryBytes: found.memoryBytes,
      });
    }

    const shares = this.cpu.update(readings, this.monotonic(), cores);
    const measured: MeasuredProcess[] = named.map(({ key, ...rest }) => ({
      ...rest,
      cpuPercent: shares.get(key) ?? null,
    }));
    const cpuPercent = totalCpu(measured.map((item) => item.cpuPercent));
    const memoryBytes = measured.reduce((sum, item) => sum + item.memoryBytes, 0);

    this.history.push({ at, cpuPercent, memoryBytes });
    // Bounded by count as well, should the wall clock jump.
    this.history = this.history.filter((point) => point.at > at - this.historyMs).slice(-120);

    return {
      at,
      cpuPercent,
      memoryBytes,
      parts: groupParts(measured),
      history: [...this.history],
      cores,
      memoryKind: probe.memoryKind,
    };
  }
}
