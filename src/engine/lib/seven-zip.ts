import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { throwIfAborted } from './errors';

// What the tools that run the 7-Zip add-on share: how to talk to it, and how
// to read what it says. Its exit code is 0 when all went well; anything else
// means the result is incomplete.

/** File names and the password are exchanged as UTF-8, whatever the system's own encoding. */
export const UTF8 = '-sccUTF-8';

// What 7-Zip says, in the only words of its own that are ever looked at.
export const WRONG_PASSWORD = /wrong password/i;
export const UNSUPPORTED = /Unsupported (?:Method|feature)/i;
export const DISK_FULL = /not enough space|no space left/i;
/** A link 7-Zip would not make: one that leads out of the folder, or one this system refused. */
export const LINK_REFUSED = /Cannot create (?:symbolic|hard) link|Dangerous link path/i;

export const wipe = (dir: string): Promise<void> =>
  rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

export const diskFull = (): Error =>
  Object.assign(new Error('The disk is full.'), { code: 'ENOSPC' });

/** Follows 7-Zip's progress output ("\r 42% 3 - name") and reports the newest figure. */
export const percentages =
  (report: (fraction: number) => void) =>
  (chunk: Buffer): void => {
    // Only a figure at the start of a line counts: a file name may hold one too.
    // eslint-disable-next-line no-control-regex -- 7-Zip redraws its progress with backspaces
    const found = [...chunk.toString('latin1').matchAll(/[\r\n\u0008] *(\d{1,3})%/g)].at(-1);
    if (found) report(Math.min(1, Number(found[1]) / 100));
  };

/** Whether anything in a folder, at any depth, is a link rather than a file or a folder. */
export async function holdsLinks(dir: string, signal: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) return true;
    if (entry.isDirectory() && (await holdsLinks(join(dir, entry.name), signal))) return true;
  }
  return false;
}
