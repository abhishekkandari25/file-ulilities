import { spawn } from 'node:child_process';
import { AbortError } from './errors';

export interface ExecOptions {
  /** Written to the child's standard input, which is then closed. */
  stdin?: string | Buffer;
  signal?: AbortSignal;
  /** Told the child's process id when it starts and again (with `running: false`) when it ends. */
  onChild?(pid: number, running: boolean): void;
  /** Standard output and error are each kept up to this many bytes. */
  maxOutputBytes?: number;
  /** The folder the child runs in. Defaults to this process's own. */
  cwd?: string;
  /** Given every piece of standard output as it arrives, including what is not kept. */
  onStdout?(chunk: Buffer): void;
}

export interface ExecResult {
  /** Exit code; null if the process was ended by a signal. */
  code: number | null;
  stdout: string;
  stderr: string;
}

const DEFAULT_MAX_OUTPUT = 256 * 1024;

/**
 * How long a child asked to stop (SIGTERM) is given before it is killed
 * outright. Some engines catch the polite request and take their time, or
 * never act on it; Windows has no such request, so there it is immediate.
 */
export const KILL_GRACE_MS = 3000;

/**
 * Runs a bundled command-line engine and waits for it.
 *
 * - No shell is involved and arguments are passed as an array, so file names
 *   are never interpreted.
 * - Anything secret must go through `stdin`, never `args`: command lines are
 *   visible to every other process on the machine.
 * - The child is killed if the task is aborted, in which case this rejects
 *   with an AbortError.
 * - A non-zero exit code is NOT an error here; callers decide what each code
 *   means for their tool.
 */
export function exec(
  file: string,
  args: readonly string[],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const { signal, onChild } = options;
  const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;

  return new Promise<ExecResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortError());
      return;
    }

    const child = spawn(file, [...args], {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;

    const collect = (into: Buffer[], bytes: number, chunk: Buffer): number => {
      if (bytes < limit) into.push(chunk.subarray(0, limit - bytes));
      return bytes + chunk.length;
    };
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes = collect(out, outBytes, chunk);
      options.onStdout?.(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errBytes = collect(err, errBytes, chunk);
    });

    let force: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      child.kill();
      force = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      force.unref();
    };
    const finish = (done: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(force);
      signal?.removeEventListener('abort', onAbort);
      if (child.pid !== undefined) onChild?.(child.pid, false);
      done();
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('spawn', () => {
      if (child.pid !== undefined) onChild?.(child.pid, true);
    });
    child.once('error', (error) => finish(() => reject(error)));
    child.once('close', (code) =>
      finish(() => {
        if (signal?.aborted) {
          reject(new AbortError());
          return;
        }
        resolve({
          code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        });
      }),
    );

    // A child that exits before reading its input closes the pipe; that is
    // reported through its exit code, not as a crash here.
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.stdin ?? '');
  });
}
