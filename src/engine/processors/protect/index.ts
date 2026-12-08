import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { candidatePasswords } from '@shared/secrets';
import {
  ProtectOptionsSchema,
  protectKindForExt,
  protectPasswordProblem,
} from '@shared/tools/protect';
import type { JobContext } from '../../context';
import { protectOffice } from './office';
import { protectPdf } from './pdf';
import { protectZip } from './zip';

/**
 * Writes a copy of a file that needs a password to open. The original is
 * only ever read, and a copy is saved only once it has been opened with the
 * password.
 */
export async function protectFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = ProtectOptionsSchema.parse(task.options);
  const [password] = candidatePasswords(ctx.secrets);
  if (password === undefined) {
    return {
      status: 'failed',
      code: 'password-needed',
      detail: 'Type a password above, and again to confirm it.',
    };
  }
  const problem = protectPasswordProblem(password);
  if (problem) return { status: 'failed', code: 'error', detail: problem };

  const onProgress = (fraction: number): void => ctx.progress(task.jobId, fraction);
  switch (protectKindForExt(extname(task.inputPath))) {
    case 'pdf':
      return protectPdf(task.inputPath, task.outputPath, password, ctx);
    case 'office':
    case 'office-legacy':
      return protectOffice(task.inputPath, task.outputPath, password, ctx, onProgress);
    case 'zip':
      return protectZip(
        task.inputPath,
        task.outputPath,
        password,
        options.zipEncryption,
        ctx,
        onProgress,
      );
    default:
      return {
        status: 'failed',
        code: 'unsupported',
        detail: 'This kind of file cannot be given a password here.',
      };
  }
}
