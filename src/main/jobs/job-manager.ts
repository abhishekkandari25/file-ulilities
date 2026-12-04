import type { AddonId, AddonPrograms } from '@shared/addons';
import type { Outcome } from '@shared/engine-protocol';
import type {
  AddResult,
  BatchPhase,
  BatchState,
  Job,
  JobStatus,
  JobsUpdate,
  Snapshot,
  SortMode,
  StartResult,
} from '@shared/jobs';
import { DEFAULT_OUTPUT_RULES, partialPathFor, type OutputRules } from '@shared/output-rules';
import { getTool, TOOL_IDS, type AnyToolManifest, type ToolId } from '@shared/tools';
import type { ExpandResult } from '../files/expand-inputs';
import { pathApi, pathKey, planOutputPath } from '../files/output-path';
import type { TaskHandle, TaskRunner } from './task-runner';

export interface JobManagerDeps {
  runner: TaskRunner;
  expand(
    paths: readonly string[],
    accepts: readonly string[],
    skipDirNames: readonly string[],
  ): Promise<ExpandResult>;
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  /** Removes a half-written output: a file, or a folder for tools that work in one. */
  removeFile(path: string): Promise<void>;
  onJobs(update: JobsUpdate): void;
  onBatch(state: BatchState): void;
  newId(): string;
  platform: NodeJS.Platform;
  /** Milliseconds between job-update flushes; 0 flushes synchronously (tests). */
  flushMs?: number;
  /**
   * Session passwords for a tool that takes them. Read at the moment each
   * task starts, so a password added mid-batch applies to what follows.
   */
  secretsFor?(toolId: ToolId): readonly string[];
  /**
   * Where the programs of an installed add-on are, or null. Read at the moment
   * each task starts, so an add-on installed mid-batch serves what follows.
   */
  programsOf?(id: AddonId): Record<string, string> | null;
  /** Told whenever the overall picture changes; drives the taskbar progress bar. */
  onActivity?(activity: Activity): void;
}

/** Everything currently being worked on, across all tools. */
export interface Activity {
  /** True while any batch is running, pausing or paused. */
  active: boolean;
  /** Files in the active batches, and how many of them have finished. */
  total: number;
  finished: number;
}

/** Names sort the way a file manager shows them: page2 before page10. */
const NATURAL = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

interface RunningTask {
  handle: TaskHandle;
  jobIds: string[];
  outputPath: string;
  /** Aborted by Cancel/Remove; its jobs were already dealt with. */
  cancelled: boolean;
}

interface ToolState {
  toolId: ToolId;
  jobs: Map<string, Job>;
  order: string[];
  /** Ids waiting for dispatch, consumed from `pendingHead`. May hold stale ids. */
  pending: string[];
  pendingHead: number;
  queued: number;
  /** Normalised input path → job id, for de-duplication and the overwrite guard. */
  inputKeys: Map<string, string>;
  phase: BatchPhase;
  options: unknown;
  rules: OutputRules;
  /** Recorded on each file the current run touches (see `Job.ranWith`). */
  runTag?: string;
  running: Map<string, RunningTask>;
  /** Normalised output paths promised to jobs in the current batch. */
  reserved: Set<string>;
  result?: BatchState['result'];
  error?: string;
  dirty: Set<string>;
  removed: string[];
  orderDirty: boolean;
}

/**
 * Owns every queue and the batch state machine. The renderer only mirrors
 * what this class emits. It knows nothing about any particular tool beyond
 * its manifest, and nothing about how tasks are executed beyond `TaskRunner`.
 */
export class JobManager {
  private readonly tools: Record<ToolId, ToolState>;
  private readonly flushMs: number;
  private flushTimer: NodeJS.Timeout | undefined;
  private dispatching = false;
  private rotation = 0;
  /** Starts as the idle state, so that nothing is reported until something runs. */
  private lastActivity = 'false:0/0';

  constructor(private readonly deps: JobManagerDeps) {
    this.flushMs = deps.flushMs ?? 100;
    this.tools = Object.fromEntries(
      TOOL_IDS.map((toolId) => [toolId, this.emptyState(toolId)]),
    ) as Record<ToolId, ToolState>;
  }

  // ── Queries ────────────────────────────────────────────────────────────

  snapshot(): Snapshot {
    return Object.fromEntries(
      TOOL_IDS.map((toolId) => {
        const st = this.tools[toolId];
        return [
          toolId,
          { jobs: st.order.map((id) => ({ ...st.jobs.get(id)! })), batch: this.batchState(st) },
        ];
      }),
    ) as Snapshot;
  }

  /** Path of a finished job's output, or undefined. The only paths `shell` may open. */
  outputPathOf(toolId: ToolId, jobId: string): string | undefined {
    const job = this.tools[toolId].jobs.get(jobId);
    return job?.status === 'done' ? job.outputPath : undefined;
  }

  resultPathOf(toolId: ToolId): string | undefined {
    return this.tools[toolId].result?.outputPath;
  }

  // ── Queue editing ──────────────────────────────────────────────────────

  async addInputs(
    toolId: ToolId,
    paths: readonly string[],
    skipDirNames: readonly string[],
  ): Promise<AddResult> {
    const st = this.tools[toolId];
    const tool = getTool(toolId);
    const found = await this.deps.expand(paths, tool.accepts, skipDirNames);
    const p = pathApi(this.deps.platform);
    let added = 0;
    let duplicates = 0;

    for (const file of found.files) {
      const key = this.key(file.path);
      if (st.inputKeys.has(key)) {
        duplicates += 1;
        continue;
      }
      const job: Job = {
        id: this.deps.newId(),
        toolId,
        inputPath: file.path,
        name: p.basename(file.path),
        relDir: file.relDir,
        inputBytes: file.size,
        status: 'queued',
        progress: 0,
      };
      st.jobs.set(job.id, job);
      st.order.push(job.id);
      st.pending.push(job.id);
      st.queued += 1;
      st.inputKeys.set(key, job.id);
      st.dirty.add(job.id);
      added += 1;
    }

    if (added > 0) {
      st.orderDirty = true;
      if (st.phase === 'running') this.dispatch();
      else this.scheduleFlush();
    }
    return {
      added,
      duplicates,
      unsupported: found.unsupported,
      truncated: found.truncated,
      skippedFolders: found.skippedFolders,
    };
  }

  remove(toolId: ToolId, ids: readonly string[]): void {
    const st = this.tools[toolId];
    const aggregate = getTool(toolId).mode === 'aggregate';
    const gone = new Set<string>();

    for (const id of ids) {
      const job = st.jobs.get(id);
      if (!job) continue;
      if (job.status === 'processing') {
        // An input cannot be pulled out of a combined output mid-flight.
        if (aggregate) continue;
        for (const task of st.running.values()) {
          if (task.jobIds.includes(id) && !task.cancelled) {
            task.cancelled = true;
            task.handle.abort();
          }
        }
      }
      if (job.status === 'queued') st.queued -= 1;
      st.jobs.delete(id);
      st.inputKeys.delete(this.key(job.inputPath));
      st.dirty.delete(id);
      st.removed.push(id);
      gone.add(id);
    }

    if (gone.size === 0) return;
    st.order = st.order.filter((id) => !gone.has(id));
    this.settle(st);
    this.scheduleFlush();
  }

  retry(toolId: ToolId, ids: readonly string[]): void {
    const st = this.tools[toolId];
    let changed = false;
    for (const id of ids) {
      const job = st.jobs.get(id);
      if (!job || (job.status !== 'failed' && job.status !== 'skipped')) continue;
      this.resetToQueued(st, job);
      st.pending.push(id);
      changed = true;
    }
    if (!changed) return;
    if (st.phase === 'running') this.dispatch();
    else this.scheduleFlush();
  }

  /** Puts every failed item back in the queue, e.g. after another password was added. */
  retryFailed(toolId: ToolId): void {
    const st = this.tools[toolId];
    this.retry(
      toolId,
      st.order.filter((id) => st.jobs.get(id)!.status === 'failed'),
    );
  }

  clearCompleted(toolId: ToolId): void {
    const st = this.tools[toolId];
    const ids = st.order.filter((id) => {
      const status = st.jobs.get(id)!.status;
      return status === 'done' || status === 'skipped';
    });
    this.remove(toolId, ids);
  }

  clearAll(toolId: ToolId): void {
    const st = this.tools[toolId];
    this.cancel(toolId);
    for (const id of st.order) st.removed.push(id);
    st.jobs.clear();
    st.order = [];
    st.pending = [];
    st.pendingHead = 0;
    st.queued = 0;
    st.inputKeys.clear();
    st.dirty.clear();
    st.result = undefined;
    st.error = undefined;
    this.flush();
    this.deps.onBatch(this.batchState(st));
  }

  /**
   * Moves a job to a position in the display order (0 = first). Only while
   * idle: order decides page order for aggregate tools and must not change
   * under a running batch.
   */
  moveTo(toolId: ToolId, id: string, index: number): void {
    const st = this.tools[toolId];
    if (st.phase !== 'idle') return;
    const from = st.order.indexOf(id);
    if (from < 0) return;
    const to = Math.min(Math.max(0, index), st.order.length - 1);
    if (to === from) return;
    st.order.splice(from, 1);
    st.order.splice(to, 0, id);
    st.orderDirty = true;
    this.scheduleFlush();
  }

  /** Re-orders the whole queue. Only while idle. */
  sort(toolId: ToolId, mode: SortMode): void {
    const st = this.tools[toolId];
    if (st.phase !== 'idle' || st.order.length < 2) return;
    if (mode === 'reverse') {
      st.order.reverse();
    } else {
      const direction = mode === 'name-asc' ? 1 : -1;
      const job = (id: string): Job => st.jobs.get(id)!;
      st.order.sort((a, b) => {
        const byName = NATURAL.compare(job(a).name, job(b).name);
        // Same file name in two folders: fall back to the full path, so the result is stable.
        return direction * (byName || NATURAL.compare(job(a).inputPath, job(b).inputPath));
      });
    }
    st.orderDirty = true;
    this.scheduleFlush();
  }

  // ── Batch control ──────────────────────────────────────────────────────

  start(toolId: ToolId, rawOptions: unknown, rules: OutputRules, runTag?: string): StartResult {
    const st = this.tools[toolId];
    const tool = getTool(toolId);
    if (st.phase === 'running' || st.phase === 'pausing') {
      return { ok: false, error: 'This batch is already running.' };
    }
    const parsed = tool.optionsSchema.safeParse(rawOptions);
    if (!parsed.success) {
      const where = parsed.error.issues[0]?.path.join('.') ?? '';
      return { ok: false, error: `Some options are not valid${where ? ` (${where})` : ''}.` };
    }
    const problem = tool.validate?.(parsed.data);
    if (problem) return { ok: false, error: problem };
    if (rules.mode === 'folder') {
      const folder = rules.folder;
      const p = pathApi(this.deps.platform);
      if (!folder || !p.isAbsolute(folder) || !this.deps.isDirectory(folder)) {
        return { ok: false, error: 'Choose an output folder that exists.' };
      }
    }
    if (tool.mode === 'aggregate') {
      // One output from the whole list: starting again combines everything
      // listed, so a finished list can be re-ordered or added to and re-made.
      for (const job of st.jobs.values()) {
        if (job.status === 'done') this.resetToQueued(st, job);
      }
    }
    if (st.queued === 0) return { ok: false, error: 'Nothing is queued.' };

    st.options = parsed.data;
    st.rules = rules;
    st.runTag = runTag;
    st.error = undefined;
    if (tool.mode === 'aggregate') st.result = undefined;
    // Rebuild from display order so moves made while idle are honoured, and
    // keep outputs of still-stopping tasks reserved.
    st.pending = st.order.filter((id) => st.jobs.get(id)!.status === 'queued');
    st.pendingHead = 0;
    st.reserved = new Set(Array.from(st.running.values(), (t) => this.key(t.outputPath)));
    this.setPhase(st, 'running');
    this.dispatch();
    return { ok: true };
  }

  /** Stop starting new items; items already in flight finish. */
  pause(toolId: ToolId): void {
    const st = this.tools[toolId];
    if (st.phase !== 'running') return;
    this.setPhase(st, this.activeCount(st) > 0 ? 'pausing' : 'paused');
    this.settle(st);
  }

  resume(toolId: ToolId): void {
    const st = this.tools[toolId];
    if (st.phase !== 'paused' && st.phase !== 'pausing') return;
    this.setPhase(st, 'running');
    this.dispatch();
  }

  /** Abort items in flight and return them to the queue. Partial outputs are deleted. */
  cancel(toolId: ToolId): void {
    const st = this.tools[toolId];
    if (st.phase === 'idle') return;
    for (const task of st.running.values()) {
      if (task.cancelled) continue;
      task.cancelled = true;
      task.handle.abort();
      for (const id of task.jobIds) {
        const job = st.jobs.get(id);
        if (job?.status === 'processing') this.resetToQueued(st, job);
      }
    }
    this.setPhase(st, 'idle');
  }

  /** Stops everything and removes partial outputs. Call before quitting. */
  async shutdown(): Promise<void> {
    clearTimeout(this.flushTimer);
    const partials: string[] = [];
    for (const st of Object.values(this.tools)) {
      for (const task of st.running.values()) {
        task.cancelled = true;
        partials.push(partialPathFor(task.outputPath));
      }
      st.phase = 'idle';
    }
    await this.deps.runner.shutdown();
    if (partials.length === 0) return;
    // Give killed workers a moment to release their file handles (Windows).
    await new Promise((resolve) => setTimeout(resolve, 200));
    await Promise.allSettled(partials.map((path) => this.deps.removeFile(path)));
  }

  // ── Dispatch ───────────────────────────────────────────────────────────

  private dispatch(): void {
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      const { runner } = this.deps;
      let progressed = true;
      while (progressed && runner.busy < runner.size) {
        progressed = false;
        // Rotate the starting tool so concurrent batches share the workers.
        for (let i = 0; i < TOOL_IDS.length && runner.busy < runner.size; i += 1) {
          const toolId = TOOL_IDS[(this.rotation + i) % TOOL_IDS.length]!;
          if (this.launchNext(this.tools[toolId])) progressed = true;
        }
        this.rotation = (this.rotation + 1) % TOOL_IDS.length;
      }
    } finally {
      this.dispatching = false;
    }
    for (const st of Object.values(this.tools)) this.settle(st);
    this.scheduleFlush();
  }

  /** Starts (or resolves without starting) one item. False when there was nothing to do. */
  private launchNext(st: ToolState): boolean {
    if (st.phase !== 'running') return false;
    // Tasks cancelled a moment ago may still hold their output files.
    for (const task of st.running.values()) if (task.cancelled) return false;
    const tool = getTool(st.toolId);
    if (tool.maxConcurrent !== undefined && st.running.size >= tool.maxConcurrent) return false;
    return tool.mode === 'aggregate' ? this.launchAggregate(st, tool) : this.launchSingle(st, tool);
  }

  private launchSingle(st: ToolState, tool: AnyToolManifest): boolean {
    const job = this.nextQueued(st);
    if (!job) return false;
    const p = pathApi(this.deps.platform);
    const plan = planOutputPath({
      inputPath: job.inputPath,
      relDir: job.relDir,
      ext: tool.outputExt(p.extname(job.inputPath), st.options),
      folder: tool.outputKind?.(st.options) === 'folder',
      rules: st.rules,
      platform: this.deps.platform,
      exists: this.deps.exists,
      isInput: (key) => this.isInput(key),
      isReserved: (key) => st.reserved.has(key),
    });
    if (!plan.ok) {
      const status = plan.code === 'output-exists' ? 'skipped' : 'failed';
      job.ranWith = st.runTag;
      this.applyOutcome(st, job, { status, code: plan.code, detail: plan.detail }, '');
      return true;
    }

    st.reserved.add(this.key(plan.path));
    this.setStatus(st, job, 'processing');
    job.progress = 0;
    job.ranWith = st.runTag;
    const taskId = this.deps.newId();
    const task: RunningTask = {
      handle: { abort: () => undefined },
      jobIds: [job.id],
      outputPath: plan.path,
      cancelled: false,
    };
    st.running.set(taskId, task);
    task.handle = this.deps.runner.run(
      {
        kind: 'single',
        taskId,
        toolId: st.toolId,
        jobId: job.id,
        inputPath: job.inputPath,
        outputPath: plan.path,
        options: st.options,
        ...this.secretsOf(tool),
        ...this.addonsOf(tool),
      },
      {
        onProgress: (jobId, value) => this.onProgress(st, jobId, value),
        onResult: (outcome) => this.onResult(st, taskId, outcome),
      },
    );
    return true;
  }

  private launchAggregate(st: ToolState, tool: AnyToolManifest): boolean {
    if (st.running.size > 0) return false;
    const inputs = st.order.map((id) => st.jobs.get(id)!).filter((job) => job.status === 'queued');
    const first = inputs[0];
    if (!first) return false;

    const plan = planOutputPath({
      inputPath: first.inputPath,
      relDir: '',
      ext: tool.outputExt('', st.options),
      baseName: tool.outputBaseName?.(st.options),
      rules: st.rules,
      platform: this.deps.platform,
      exists: this.deps.exists,
      isInput: (key) => this.isInput(key),
      isReserved: (key) => st.reserved.has(key),
    });
    if (!plan.ok) {
      st.error = plan.detail;
      this.setPhase(st, 'idle');
      return false;
    }

    st.reserved.add(this.key(plan.path));
    for (const job of inputs) {
      this.setStatus(st, job, 'processing');
      job.progress = 0;
      job.ranWith = st.runTag;
    }
    const taskId = this.deps.newId();
    const task: RunningTask = {
      handle: { abort: () => undefined },
      jobIds: inputs.map((job) => job.id),
      outputPath: plan.path,
      cancelled: false,
    };
    st.running.set(taskId, task);
    task.handle = this.deps.runner.run(
      {
        kind: 'aggregate',
        taskId,
        toolId: st.toolId,
        inputs: inputs.map((job) => ({ jobId: job.id, inputPath: job.inputPath })),
        outputPath: plan.path,
        options: st.options,
        ...this.secretsOf(tool),
        ...this.addonsOf(tool),
      },
      {
        onProgress: (jobId, value) => this.onProgress(st, jobId, value),
        onResult: (outcome) => this.onResult(st, taskId, outcome),
      },
    );
    return true;
  }

  private onProgress(st: ToolState, jobId: string, value: number): void {
    const job = st.jobs.get(jobId);
    if (!job || job.status !== 'processing') return;
    job.progress = Math.min(1, Math.max(0, value));
    st.dirty.add(jobId);
    this.scheduleFlush();
  }

  private onResult(st: ToolState, taskId: string, outcome: Outcome): void {
    const task = st.running.get(taskId);
    if (!task) return;
    st.running.delete(taskId);
    if (outcome.status !== 'done') {
      st.reserved.delete(this.key(task.outputPath));
      void this.deps.removeFile(partialPathFor(task.outputPath)).catch(() => undefined);
    }

    if (getTool(st.toolId).mode === 'aggregate') {
      this.finishAggregate(st, task, outcome);
    } else {
      const job = st.jobs.get(task.jobIds[0]!);
      if (job) {
        // A cancelled task's job is already back in the queue, unless the
        // work finished anyway, in which case the truth wins.
        if (!task.cancelled || outcome.status === 'done') {
          this.applyOutcome(st, job, outcome, task.outputPath);
        }
      } else if (outcome.status === 'done') {
        // The job was removed while its output was being written.
        void this.deps.removeFile(task.outputPath).catch(() => undefined);
      }
    }
    this.dispatch();
  }

  private finishAggregate(st: ToolState, task: RunningTask, outcome: Outcome): void {
    if (outcome.status === 'done') {
      for (const id of task.jobIds) {
        const job = st.jobs.get(id);
        if (!job) continue;
        this.setStatus(st, job, 'done');
        job.progress = 1;
        job.outputPath = task.outputPath;
        job.code = 'ok';
        job.detail = undefined;
      }
      st.result = { outputPath: task.outputPath, outputBytes: outcome.outputBytes };
      this.setPhase(st, 'idle');
      return;
    }
    if (task.cancelled) return;

    for (const id of task.jobIds) {
      const job = st.jobs.get(id);
      if (!job) continue;
      if (outcome.status === 'failed' && outcome.jobId === id) {
        this.setStatus(st, job, 'failed');
        job.progress = 1;
        job.code = outcome.code;
        job.detail = outcome.detail;
      } else {
        this.resetToQueued(st, job);
      }
    }
    st.error = outcome.detail;
    // Never relaunch automatically: the same input would fail the same way.
    this.setPhase(st, 'idle');
  }

  private applyOutcome(st: ToolState, job: Job, outcome: Outcome, outputPath: string): void {
    this.setStatus(st, job, outcome.status);
    job.progress = 1;
    job.detail = outcome.detail;
    if (outcome.status === 'done') {
      job.code = outcome.code ?? 'ok';
      job.warning = outcome.warning;
      job.outputPath = outputPath;
      job.outputBytes = outcome.outputBytes;
    } else {
      job.code = outcome.code;
      job.warning = undefined;
      job.outputPath = undefined;
      job.outputBytes = undefined;
    }
  }

  /** Leaves `running`/`pausing` once nothing is in flight. */
  private settle(st: ToolState): void {
    const active = this.activeCount(st);
    if (st.phase === 'running' && active === 0 && st.queued === 0) {
      this.setPhase(st, 'idle');
    } else if (st.phase === 'pausing' && active === 0) {
      this.setPhase(st, st.queued > 0 ? 'paused' : 'idle');
    } else if (st.phase === 'paused' && st.queued === 0) {
      this.setPhase(st, 'idle');
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  private emptyState(toolId: ToolId): ToolState {
    return {
      toolId,
      jobs: new Map(),
      order: [],
      pending: [],
      pendingHead: 0,
      queued: 0,
      inputKeys: new Map(),
      phase: 'idle',
      options: undefined,
      rules: DEFAULT_OUTPUT_RULES,
      running: new Map(),
      reserved: new Set(),
      dirty: new Set(),
      removed: [],
      orderDirty: false,
    };
  }

  private key(path: string): string {
    return pathKey(path, this.deps.platform);
  }

  /** A copy of the session passwords, only for tools that declare they take them. */
  private secretsOf(tool: AnyToolManifest): { secrets?: string[] } {
    if (!tool.usesSecrets) return {};
    return { secrets: [...(this.deps.secretsFor?.(tool.id) ?? [])] };
  }

  /** Where the add-ons a tool uses are right now; the ones not installed are left out. */
  private addonsOf(tool: AnyToolManifest): { addons?: AddonPrograms } {
    if (!tool.usesAddons) return {};
    const addons: AddonPrograms = {};
    for (const id of tool.usesAddons) {
      const programs = this.deps.programsOf?.(id);
      if (programs) addons[id] = programs;
    }
    return { addons };
  }

  private activity(): Activity {
    const activity: Activity = { active: false, total: 0, finished: 0 };
    for (const st of Object.values(this.tools)) {
      if (st.phase === 'idle') continue;
      activity.active = true;
      for (const job of st.jobs.values()) {
        activity.total += 1;
        if (job.status !== 'queued' && job.status !== 'processing') activity.finished += 1;
      }
    }
    return activity;
  }

  private reportActivity(): void {
    if (!this.deps.onActivity) return;
    const activity = this.activity();
    const signature = `${activity.active}:${activity.finished}/${activity.total}`;
    if (signature === this.lastActivity) return;
    this.lastActivity = signature;
    this.deps.onActivity(activity);
  }

  private isInput(key: string): boolean {
    for (const st of Object.values(this.tools)) if (st.inputKeys.has(key)) return true;
    return false;
  }

  private activeCount(st: ToolState): number {
    let count = 0;
    for (const task of st.running.values()) if (!task.cancelled) count += 1;
    return count;
  }

  private nextQueued(st: ToolState): Job | undefined {
    while (st.pendingHead < st.pending.length) {
      const job = st.jobs.get(st.pending[st.pendingHead]!);
      st.pendingHead += 1;
      if (job?.status === 'queued') return job;
    }
    st.pending = [];
    st.pendingHead = 0;
    return undefined;
  }

  private setStatus(st: ToolState, job: Job, status: JobStatus): void {
    if (job.status === 'queued') st.queued -= 1;
    if (status === 'queued') st.queued += 1;
    job.status = status;
    st.dirty.add(job.id);
  }

  private resetToQueued(st: ToolState, job: Job): void {
    this.setStatus(st, job, 'queued');
    job.progress = 0;
    job.outputPath = undefined;
    job.outputBytes = undefined;
    job.code = undefined;
    job.detail = undefined;
    job.warning = undefined;
  }

  private batchState(st: ToolState): BatchState {
    return { toolId: st.toolId, phase: st.phase, result: st.result, error: st.error };
  }

  private setPhase(st: ToolState, phase: BatchPhase): void {
    st.phase = phase;
    // Job changes first, so the renderer never sees "idle" with stale rows.
    this.flush();
    this.deps.onBatch(this.batchState(st));
    this.reportActivity();
  }

  private scheduleFlush(): void {
    if (this.flushMs === 0) {
      this.flush();
      return;
    }
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, this.flushMs);
  }

  /** Sends everything that changed since the last flush, one message per tool. */
  private flush(): void {
    for (const st of Object.values(this.tools)) {
      if (st.dirty.size === 0 && st.removed.length === 0 && !st.orderDirty) continue;
      const upserts: Job[] = [];
      for (const id of st.dirty) {
        const job = st.jobs.get(id);
        if (job) upserts.push({ ...job });
      }
      const update: JobsUpdate = { toolId: st.toolId, upserts, removed: st.removed };
      if (st.orderDirty) update.order = [...st.order];
      st.dirty.clear();
      st.removed = [];
      st.orderDirty = false;
      this.deps.onJobs(update);
    }
    this.reportActivity();
  }
}
