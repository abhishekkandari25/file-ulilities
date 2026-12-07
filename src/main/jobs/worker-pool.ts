import { utilityProcess, type UtilityProcess } from 'electron';
import {
  CANCELLED,
  type EngineTask,
  type FromWorker,
  type Outcome,
  type ToWorker,
} from '@shared/engine-protocol';
import type { ToolId } from '@shared/tools';
import type { TaskEvents, TaskHandle, TaskRunner } from './task-runner';

interface ActiveTask {
  task: EngineTask;
  events: TaskEvents;
  sent: boolean;
  aborted: boolean;
  killTimer?: NodeJS.Timeout;
  /** Process ids of command-line engines the worker is running for this task. */
  children: Set<number>;
  /** Their file names, where the worker said, for the resource monitor. */
  programs: Map<number, string>;
}

/** A worker as the resource monitor sees it. */
export interface WorkerProcessInfo {
  /** Its process id; undefined while it is starting. */
  pid: number | undefined;
  /** The tool whose task it is running, or null when idle. */
  toolId: ToolId | null;
  /** Command-line programs it is running for that task. */
  helpers: Array<{ pid: number; program: string | undefined }>;
}

interface Slot {
  proc: UtilityProcess;
  ready: boolean;
  /** Being shut down for idleness: must not be handed new work. */
  closing: boolean;
  active?: ActiveTask;
  idleTimer?: NodeJS.Timeout;
}

export interface WorkerPoolOptions {
  /** Bundled engine entry (see `engine/host.ts`). */
  modulePath: string;
  size: number;
  /** libvips threads each worker may use. */
  threadsPerWorker: number;
  /** Folder holding the bundled command-line engines, if any. */
  binDir?: string | null;
  /** How long an aborted task gets to stop before its worker is killed. */
  abortGraceMs?: number;
  /** Idle workers are shut down after this long to give memory back. */
  idleMs?: number;
}

const CRASHED: Outcome = {
  status: 'failed',
  code: 'engine-crashed',
  detail: 'The processing engine stopped unexpectedly on this file.',
};

/** Ends a process by id, ignoring one that has already gone. */
function endProcess(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // Already exited.
  }
}

/**
 * Runs each task in its own Electron utility process. A file that crashes a
 * native library takes down one worker and fails one job; the app and the
 * rest of the batch carry on. Killing the process is also what makes Cancel
 * reliable for engines that cannot be interrupted.
 */
export class WorkerPool implements TaskRunner {
  private readonly slots = new Set<Slot>();
  private readonly abortGraceMs: number;
  private readonly idleMs: number;
  /** On shutdown, how long running tasks get to stop by themselves. */
  private readonly shutdownGraceMs = 500;

  constructor(private readonly options: WorkerPoolOptions) {
    this.abortGraceMs = options.abortGraceMs ?? 1500;
    this.idleMs = options.idleMs ?? 30_000;
  }

  get size(): number {
    return this.options.size;
  }

  get busy(): number {
    let count = 0;
    for (const slot of this.slots) if (slot.active) count += 1;
    return count;
  }

  /**
   * Every worker and the programs it runs, for the resource monitor. Copies:
   * nothing here changes what the pool does.
   */
  processes(): WorkerProcessInfo[] {
    return [...this.slots].map((slot) => ({
      pid: slot.proc.pid,
      toolId: slot.active?.task.toolId ?? null,
      helpers: [...(slot.active?.children ?? [])].map((pid) => ({
        pid,
        program: slot.active?.programs.get(pid),
      })),
    }));
  }

  run(task: EngineTask, events: TaskEvents): TaskHandle {
    const slot = this.idleSlot() ?? this.spawn();
    clearTimeout(slot.idleTimer);
    const active: ActiveTask = {
      task,
      events,
      sent: false,
      aborted: false,
      children: new Set(),
      programs: new Map(),
    };
    slot.active = active;
    if (slot.ready) this.send(slot, active);
    return { abort: () => this.abort(slot, active) };
  }

  /**
   * Stops every worker. Running tasks are asked to stop first and given a
   * moment to do so: a worker that is told to abort ends its own
   * command-line engine cleanly, which killing it outright would not.
   */
  async shutdown(): Promise<void> {
    for (const slot of this.slots) {
      if (slot.active) this.abort(slot, slot.active);
    }
    const deadline = Date.now() + this.shutdownGraceMs;
    while (this.busy > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    for (const slot of this.slots) {
      clearTimeout(slot.idleTimer);
      clearTimeout(slot.active?.killTimer);
      if (slot.active) slot.active.aborted = true;
      this.kill(slot);
    }
  }

  private idleSlot(): Slot | undefined {
    for (const slot of this.slots) if (!slot.active && !slot.closing) return slot;
    return undefined;
  }

  private spawn(): Slot {
    const args = [`--threads=${this.options.threadsPerWorker}`];
    if (this.options.binDir) args.push(`--bin-dir=${this.options.binDir}`);
    const proc = utilityProcess.fork(this.options.modulePath, args, {
      serviceName: 'File Utilities engine',
    });
    const slot: Slot = { proc, ready: false, closing: false };
    this.slots.add(slot);
    proc.on('message', (message: FromWorker) => this.onMessage(slot, message));
    proc.on('exit', () => this.onExit(slot));
    return slot;
  }

  /**
   * Stops a worker, and first any command-line engine it started: killing a
   * process does not end its children on Windows, and a survivor would keep
   * its output file open and half-written.
   */
  private kill(slot: Slot): void {
    for (const pid of slot.active?.children ?? []) endProcess(pid);
    slot.proc.kill();
  }

  private send(slot: Slot, active: ActiveTask): void {
    const message: ToWorker = { type: 'run', task: active.task };
    slot.proc.postMessage(message);
    active.sent = true;
  }

  private onMessage(slot: Slot, message: FromWorker): void {
    const active = slot.active;
    switch (message.type) {
      case 'ready':
        slot.ready = true;
        if (active && !active.sent) {
          if (active.aborted) this.kill(slot);
          else this.send(slot, active);
        }
        break;
      case 'progress':
        if (active && active.task.taskId === message.taskId && !active.aborted) {
          active.events.onProgress(message.jobId, message.value);
        }
        break;
      case 'child':
        if (active && active.task.taskId === message.taskId) {
          if (message.running) {
            active.children.add(message.pid);
            if (message.program) active.programs.set(message.pid, message.program);
          } else {
            active.children.delete(message.pid);
            active.programs.delete(message.pid);
          }
        }
        break;
      case 'result':
        if (active && active.task.taskId === message.taskId) {
          clearTimeout(active.killTimer);
          slot.active = undefined;
          slot.idleTimer = setTimeout(() => {
            if (slot.active) return;
            slot.closing = true;
            slot.proc.kill();
          }, this.idleMs);
          // A task that finished despite the abort keeps its real result.
          const outcome =
            active.aborted && message.outcome.status !== 'done' ? CANCELLED : message.outcome;
          active.events.onResult(outcome);
        }
        break;
    }
  }

  private onExit(slot: Slot): void {
    this.slots.delete(slot);
    clearTimeout(slot.idleTimer);
    const active = slot.active;
    if (!active) return;
    clearTimeout(active.killTimer);
    slot.active = undefined;
    // The worker is gone (killed or crashed); nothing else will stop these.
    for (const pid of active.children) endProcess(pid);
    active.events.onResult(active.aborted ? CANCELLED : CRASHED);
  }

  private abort(slot: Slot, active: ActiveTask): void {
    if (slot.active !== active || active.aborted) return;
    active.aborted = true;
    if (!active.sent) {
      // Worker still starting: nothing to interrupt, just stop it.
      this.kill(slot);
      return;
    }
    const message: ToWorker = { type: 'abort', taskId: active.task.taskId };
    slot.proc.postMessage(message);
    active.killTimer = setTimeout(() => this.kill(slot), this.abortGraceMs);
  }
}
