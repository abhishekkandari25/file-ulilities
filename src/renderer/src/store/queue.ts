import { create } from 'zustand';
import type { BatchState, Job, JobsUpdate, Snapshot } from '@shared/jobs';
import { TOOL_IDS, type ToolId } from '@shared/tools';

export interface ToolQueue {
  order: string[];
  jobs: Record<string, Job>;
  batch: BatchState;
}

interface QueueStore {
  tools: Record<ToolId, ToolQueue>;
  applySnapshot(snapshot: Snapshot): void;
  applyUpdate(update: JobsUpdate): void;
  applyBatch(state: BatchState): void;
}

const emptyQueue = (toolId: ToolId): ToolQueue => ({
  order: [],
  jobs: {},
  batch: { toolId, phase: 'idle' },
});

/**
 * A mirror of the queues owned by the main process. Nothing here is a source
 * of truth: it is rebuilt from a snapshot and kept current by pushed updates.
 */
export const useQueueStore = create<QueueStore>((set) => ({
  tools: Object.fromEntries(TOOL_IDS.map((id) => [id, emptyQueue(id)])) as Record<
    ToolId,
    ToolQueue
  >,

  applySnapshot: (snapshot) =>
    set(() => ({
      tools: Object.fromEntries(
        TOOL_IDS.map((id) => {
          const { jobs, batch } = snapshot[id];
          return [
            id,
            {
              order: jobs.map((job) => job.id),
              jobs: Object.fromEntries(jobs.map((job) => [job.id, job])),
              batch,
            },
          ];
        }),
      ) as Record<ToolId, ToolQueue>,
    })),

  applyUpdate: (update) =>
    set((state) => {
      const queue = state.tools[update.toolId];
      const jobs = { ...queue.jobs };
      for (const job of update.upserts) jobs[job.id] = job;
      for (const id of update.removed) delete jobs[id];
      let order = queue.order;
      if (update.order) {
        order = update.order;
      } else if (update.removed.length > 0) {
        const gone = new Set(update.removed);
        order = order.filter((id) => !gone.has(id));
      }
      return { tools: { ...state.tools, [update.toolId]: { ...queue, jobs, order } } };
    }),

  applyBatch: (batch) =>
    set((state) => ({
      tools: { ...state.tools, [batch.toolId]: { ...state.tools[batch.toolId], batch } },
    })),
}));

/** Subscribes to main-process pushes and loads the current state. Call once. */
export async function connectQueueStore(): Promise<void> {
  const store = useQueueStore.getState();
  window.api.on.jobsUpdate(store.applyUpdate);
  window.api.on.batchState(store.applyBatch);
  store.applySnapshot(await window.api.queue.snapshot());
}

export interface QueueStats {
  total: number;
  queued: number;
  processing: number;
  done: number;
  skipped: number;
  failed: number;
  /** Bytes before/after across finished jobs that produced an output of their own. */
  bytesBefore: number;
  bytesAfter: number;
}

export function computeStats(queue: ToolQueue): QueueStats {
  const stats: QueueStats = {
    total: queue.order.length,
    queued: 0,
    processing: 0,
    done: 0,
    skipped: 0,
    failed: 0,
    bytesBefore: 0,
    bytesAfter: 0,
  };
  for (const id of queue.order) {
    const job = queue.jobs[id];
    if (!job) continue;
    stats[job.status] += 1;
    if (job.status === 'done' && job.outputBytes !== undefined) {
      stats.bytesBefore += job.inputBytes;
      stats.bytesAfter += job.outputBytes;
    }
  }
  return stats;
}
