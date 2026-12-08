import { CANCELLED, type EngineTask, type Outcome } from '@shared/engine-protocol';
import type { JobContext } from './context';
import { toFailure } from './lib/errors';
import { processors } from './processors';

/**
 * Runs one task to an outcome. Never throws: anything a processor throws
 * becomes a failure (or a cancellation, if the task was aborted).
 */
export async function runTask(task: EngineTask, ctx: JobContext): Promise<Outcome> {
  try {
    return await processors[task.toolId](task, ctx);
  } catch (error) {
    return ctx.signal.aborted ? CANCELLED : toFailure(error);
  }
}
