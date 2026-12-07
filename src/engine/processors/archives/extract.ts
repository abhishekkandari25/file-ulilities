import { mkdir, rename, statfs } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import { partialPathFor } from '@shared/output-rules';
import { candidatePasswords } from '@shared/secrets';
import { archiveEngineForExt, ArchiveExtractOptionsSchema } from '@shared/tools/archives';
import type { JobContext } from '../../context';
import { wipe } from '../../lib/seven-zip';
import { extractWithAddon } from './extract-addon';
import type { ExtractDeps, ExtractResult } from './extract-result';
import { extractZip } from './extract-zip';

const ADDON_MISSING = 'Needs the 7-Zip add-on. Install it on the Add-Ons page, then try again.';
const ZIP_NEEDS_ADDON =
  'Packed with a method that needs the 7-Zip add-on. Install it on the Add-Ons page, then try again.';

const DISK: ExtractDeps = {
  async freeBytes(dir) {
    const info = await statfs(dir);
    return info.bavail * info.bsize;
  },
};

const plural = (count: number, word: string): string =>
  `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

/**
 * Turns an engine's answer into what the list shows. All wording lives here.
 * `supplied`: how many passwords were typed. A password itself never appears.
 */
function toOutcome(result: ExtractResult, supplied: number): Outcome {
  switch (result.kind) {
    case 'extracted': {
      const notes = [
        result.files === 0 ? 'The archive was empty.' : `${plural(result.files, 'file')}.`,
      ];
      if (result.renamed)
        notes.push('Some names held characters Windows cannot use; they became “_”.');
      if (result.numbered) notes.push('Some names were taken twice and were numbered.');
      return { status: 'done', outputBytes: result.bytes, detail: notes.join(' ') };
    }
    case 'wrong-password':
      if (supplied === 0) {
        return { status: 'failed', code: 'password-needed', detail: 'Type its password above.' };
      }
      return {
        status: 'failed',
        code: 'wrong-password',
        detail:
          supplied === 1
            ? 'The password did not open this file.'
            : `None of your ${supplied} passwords opened this file.`,
      };
    case 'unsafe':
      return { status: 'failed', code: 'unsafe', detail: result.reason };
    case 'no-space':
      return {
        status: 'failed',
        code: 'write-error',
        detail: `Needs ${formatBytes(result.needed)} of free space, but the disk has ${formatBytes(result.free)}.`,
      };
    case 'unreadable':
      return { status: 'failed', code: 'read-error', detail: result.reason };
    case 'unsupported':
      return { status: 'failed', code: 'unsupported', detail: result.reason };
    case 'addon-missing':
      return { status: 'failed', code: 'addon-missing', detail: result.reason ?? ADDON_MISSING };
  }
}

/**
 * Unpacks an archive into a folder of its own, named after it. The work
 * happens in a folder named like the half-written output (`<output>.partial`),
 * which holds the files as they are unpacked and is renamed into place only
 * when everything is there. It is removed whatever happens; the main process
 * removes it too if this process is stopped first. The archive is only read.
 */
export async function extractArchiveFile(
  task: SingleTask,
  ctx: JobContext,
  deps: ExtractDeps = DISK,
): Promise<Outcome> {
  ArchiveExtractOptionsSchema.parse(task.options);
  const staging = partialPathFor(task.outputPath);
  const files = join(staging, 'files');
  const scratch = join(staging, 'scratch');
  const progress = (fraction: number): void => ctx.progress(task.jobId, fraction * 0.99);
  const sevenZip = ctx.addon('7zip')?.['7z'] ?? null;
  // Held in memory only, as the window last sent them; never written or logged.
  const passwords = candidatePasswords(ctx.secrets);

  await mkdir(dirname(task.outputPath), { recursive: true });
  try {
    await wipe(staging);
    let result: ExtractResult;
    if (archiveEngineForExt(extname(task.inputPath)) === 'zip') {
      const zip = await extractZip(task.inputPath, files, passwords, ctx, deps, progress);
      if (zip !== 'needs-addon') result = zip;
      else if (!sevenZip) result = { kind: 'addon-missing', reason: ZIP_NEEDS_ADDON };
      else {
        await wipe(files);
        result = await extractWithAddon(
          sevenZip,
          task.inputPath,
          files,
          scratch,
          passwords,
          ctx,
          deps,
          progress,
        );
      }
    } else if (!sevenZip) {
      result = { kind: 'addon-missing' };
    } else {
      result = await extractWithAddon(
        sevenZip,
        task.inputPath,
        files,
        scratch,
        passwords,
        ctx,
        deps,
        progress,
      );
    }

    if (result.kind === 'extracted') {
      // An empty archive still gets its (empty) folder.
      await mkdir(files, { recursive: true });
      await rename(files, task.outputPath);
    }
    return toOutcome(result, passwords.length);
  } finally {
    await wipe(staging).catch(() => undefined);
  }
}
