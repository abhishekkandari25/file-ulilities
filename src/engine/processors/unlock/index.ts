import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { candidatePasswords } from '@shared/secrets';
import { UnlockOptionsSchema, unlockKindForExt, type UnlockKind } from '@shared/tools/unlock';
import type { JobContext } from '../../context';
import { unlockArchive } from './archive';
import { unlockOffice } from './office';
import { unlockPdf } from './pdf';
import type { UnlockResult } from './types';
import { unlockZip } from './zip';

const RAR_AS_ZIP = 'Saved as a ZIP archive, because only WinRAR itself can write RAR.';

/** Copies a file that was never locked, so the output folder holds the whole set. */
async function copyAsIs(task: SingleTask): Promise<Outcome> {
  const partial = partialPathFor(task.outputPath);
  await mkdir(dirname(task.outputPath), { recursive: true });
  try {
    await copyFile(task.inputPath, partial);
    await rename(partial, task.outputPath);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
  return {
    status: 'done',
    outputBytes: (await stat(task.outputPath)).size,
    code: 'not-protected',
    detail: 'Was not locked. Copied as it is.',
  };
}

/** Turns an engine's answer into what the list shows. All wording lives here. */
async function toOutcome(
  result: UnlockResult,
  task: SingleTask,
  suppliedPasswords: number,
  copyUnprotected: boolean,
  kind: UnlockKind | undefined,
): Promise<Outcome> {
  switch (result.kind) {
    case 'unlocked': {
      const outputBytes = (await stat(task.outputPath)).size;
      if (kind === 'rar') return { status: 'done', outputBytes, detail: RAR_AS_ZIP };
      if (!result.withoutPassword) {
        return result.editProtection
          ? { status: 'done', outputBytes, detail: 'Edit protection removed as well.' }
          : { status: 'done', outputBytes };
      }
      // Each kind of file is only credited with what was really done to it.
      // A PDF's print and copy limits are always gone from the copy; an
      // Office file says whether edit protection was found and taken out.
      let detail = 'Needed no password.';
      if (kind === 'pdf') detail = 'Needed no password. Restrictions removed.';
      else if (result.editProtection) detail = 'Needed no password. Edit protection removed.';
      return { status: 'done', outputBytes, code: 'unlocked-without-password', detail };
    }
    case 'not-protected':
      if (result.converted) {
        return {
          status: 'done',
          outputBytes: (await stat(task.outputPath)).size,
          code: 'not-protected',
          detail: `Was not locked. ${RAR_AS_ZIP}`,
        };
      }
      if (copyUnprotected) return copyAsIs(task);
      return {
        status: 'skipped',
        code: 'not-protected',
        detail: result.editProtectionKept
          ? 'Opens without a password. Its edit protection cannot be removed.'
          : 'Already opens without a password.',
      };
    case 'wrong-password':
      if (suppliedPasswords === 0) {
        return {
          status: 'failed',
          code: 'password-needed',
          detail: 'Type its password above.',
        };
      }
      return {
        status: 'failed',
        code: 'wrong-password',
        detail:
          suppliedPasswords === 1
            ? 'The password did not open this file.'
            : `None of your ${suppliedPasswords} passwords opened this file.`,
      };
    case 'unsupported':
      return { status: 'failed', code: 'unsupported', detail: result.reason };
    case 'unreadable':
      return { status: 'failed', code: 'read-error', detail: result.reason };
    case 'engine-missing':
      return {
        status: 'failed',
        code: 'engine-missing',
        detail: 'A part of the app needed for this file is missing. Reinstalling should fix it.',
      };
    case 'addon-missing':
      return {
        status: 'failed',
        code: 'addon-missing',
        detail: 'Needs the 7-Zip add-on. Install it on the Add-Ons page, then try again.',
      };
  }
}

/**
 * Removes a password the user knows. Writes an unprotected copy; the
 * protected original is only ever read.
 */
export async function unlockFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = UnlockOptionsSchema.parse(task.options);
  const passwords = candidatePasswords(ctx.secrets);
  const kind = unlockKindForExt(extname(task.inputPath));

  let result: UnlockResult;
  switch (kind) {
    case 'pdf':
      result = await unlockPdf(task.inputPath, task.outputPath, passwords, ctx);
      break;
    case 'office':
    case 'office-legacy':
      result = await unlockOffice(
        task.inputPath,
        task.outputPath,
        passwords,
        ctx,
        kind === 'office',
        (fraction) => ctx.progress(task.jobId, fraction),
      );
      break;
    case 'zip':
      result = await unlockZip(task.inputPath, task.outputPath, passwords, ctx, (fraction) =>
        ctx.progress(task.jobId, fraction),
      );
      break;
    case '7z':
    case 'rar':
      result = await unlockArchive(
        task.inputPath,
        task.outputPath,
        passwords,
        ctx,
        kind,
        // A RAR that was never locked cannot be copied as it is: its copy is
        // planned as a ZIP, so the engine has to write one.
        kind === 'rar' && options.copyUnprotected,
        (fraction) => ctx.progress(task.jobId, fraction),
      );
      break;
    default:
      result = { kind: 'unsupported', reason: 'This kind of file cannot be unlocked.' };
  }
  return toOutcome(result, task, passwords.length, options.copyUnprotected, kind);
}
