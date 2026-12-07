import { basename } from 'node:path';
import sharp from 'sharp';
import type { EngineTask, FromWorker, ToWorker } from '@shared/engine-protocol';
import { binaryResolver } from './binaries';
import type { JobContext } from './context';
import { exec } from './lib/exec';
import { runTask } from './run-task';

// Entry point of a worker: an Electron utility process that runs one task at
// a time and reports back over its parent port. Everything that can block or
// crash lives on this side.

const port = process.parentPort;
const PROGRESS_INTERVAL_MS = 100;

const argument = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
};

const threads = Number(argument('threads'));
if (Number.isInteger(threads) && threads > 0) sharp.concurrency(threads);
const binary = binaryResolver(argument('bin-dir') ?? null);

const controllers = new Map<string, AbortController>();

function send(message: FromWorker): void {
  port.postMessage(message);
}

async function run(task: EngineTask): Promise<void> {
  const controller = new AbortController();
  controllers.set(task.taskId, controller);

  const lastSent = new Map<string, number>();
  const ctx: JobContext = {
    signal: controller.signal,
    progress(jobId, value) {
      const now = Date.now();
      if (value < 1 && now - (lastSent.get(jobId) ?? 0) < PROGRESS_INTERVAL_MS) return;
      lastSent.set(jobId, now);
      send({ type: 'progress', taskId: task.taskId, jobId, value });
    },
    secrets: task.secrets ?? [],
    binary,
    addon: (id) => task.addons?.[id] ?? null,
    data: (pack) => task.data?.[pack] ?? null,
    exec: (file, args, options) =>
      exec(file, args, {
        ...options,
        signal: options?.signal
          ? AbortSignal.any([controller.signal, options.signal])
          : controller.signal,
        // The main process is told about every child so that it can stop them
        // if this worker has to be killed.
        onChild: (pid, running) =>
          send({ type: 'child', taskId: task.taskId, pid, running, program: basename(file) }),
      }),
  };

  const outcome = await runTask(task, ctx);
  controllers.delete(task.taskId);
  send({ type: 'result', taskId: task.taskId, outcome });
}

port.on('message', (event) => {
  const message = event.data as ToWorker;
  if (message.type === 'run') void run(message.task);
  else controllers.get(message.taskId)?.abort();
});

send({ type: 'ready' });
