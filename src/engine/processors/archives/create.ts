import { mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import { configure, ZipWriter } from '@zip.js/zip.js';
import type { AggregateTask, Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { ArchiveCreateOptionsSchema } from '@shared/tools/archives';
import type { JobContext } from '../../context';
import { PathPlanner } from '../../lib/archive-paths';
import { throwIfAborted } from '../../lib/errors';
import { fileSink, FileReader } from '../../lib/zip-io';

// This already runs in a worker process of its own; zip.js's web workers
// would add nothing here.
configure({ useWebWorkers: false });

/**
 * Files that are compressed already. Deflating them again costs time and
 * saves next to nothing, so they are stored as they are.
 */
const ALREADY_COMPRESSED = new Set(
  [
    // Pictures
    'jpg jpeg jpe jfif png gif webp avif heic heif jxl',
    // Sound and video
    'mp3 m4a aac ogg opus flac mp4 m4v mov mkv webm avi wmv',
    // Archives
    'zip 7z rar gz tgz bz2 xz zst cab jar apk',
    // Office files and e-books, which are ZIP archives inside
    'docx docm xlsx xlsm pptx pptm odt ods odp epub',
  ]
    .join(' ')
    .split(' ')
    .map((ext) => `.${ext}`),
);

/** One file of the list, and where it goes in the archive. */
interface Planned {
  jobId: string;
  inputPath: string;
  name: string;
  size: number;
  modified: Date;
}

/**
 * Where each file goes in the archive: under the folders it was added in,
 * loose files at the top. A name another file already took (ignoring case,
 * as Windows and macOS do when the archive is opened) is numbered.
 */
export function planEntries(
  inputs: readonly { jobId: string; inputPath: string; relDir?: string }[],
): { jobId: string; inputPath: string; name: string; renamed: boolean }[] {
  const planner = new PathPlanner();
  return inputs.map(({ jobId, inputPath, relDir = '' }) => {
    const folders = relDir.split(/[\\/]/).filter((part) => part !== '');
    const { path, numbered } = planner.file([...folders, basename(inputPath)]);
    return { jobId, inputPath, name: path, renamed: numbered };
  });
}

/**
 * Every file of the list, in the order shown, as one ZIP archive. Files are
 * read from the disk and written to it as they go, so an archive larger than
 * the memory of the computer is no problem; ZIP64 is used where the sizes
 * call for it. Names are written in UTF-8 and keep their modification times.
 */
export async function createZip(task: AggregateTask, ctx: JobContext): Promise<Outcome> {
  ArchiveCreateOptionsSchema.parse(task.options);

  const planned: Planned[] = [];
  const notes: { jobId: string; detail: string }[] = [];
  for (const entry of planEntries(task.inputs)) {
    let info;
    try {
      info = await stat(entry.inputPath);
    } catch {
      return {
        status: 'failed',
        code: 'read-error',
        detail: 'The file no longer exists. Remove it from the list.',
        jobId: entry.jobId,
      };
    }
    planned.push({ ...entry, size: info.size, modified: info.mtime });
    if (entry.renamed) {
      notes.push({
        jobId: entry.jobId,
        detail: `Another file had the same name, so this one is “${entry.name.split('/').at(-1)}” in the ZIP.`,
      });
    }
  }

  const partial = partialPathFor(task.outputPath);
  let target: FileHandle | undefined;
  await mkdir(dirname(task.outputPath), { recursive: true });
  try {
    target = await open(partial, 'w');
    const writer = new ZipWriter(fileSink(target), { bufferedWrite: false, keepOrder: true });
    for (const file of planned) {
      throwIfAborted(ctx.signal);
      const source = await open(file.inputPath, 'r');
      try {
        await writer.add(file.name, new FileReader(source, file.size), {
          level: ALREADY_COMPRESSED.has(extname(file.name).toLowerCase()) ? 0 : 6,
          lastModDate: file.modified,
          signal: ctx.signal,
          onprogress: async (done) => ctx.progress(file.jobId, done / Math.max(1, file.size)),
        });
      } finally {
        await source.close().catch(() => undefined);
      }
      ctx.progress(file.jobId, 1);
    }
    await writer.close();
    await target.close();
    target = undefined;
    await rename(partial, task.outputPath);
  } catch (error) {
    await target?.close().catch(() => undefined);
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }

  return {
    status: 'done',
    outputBytes: (await stat(task.outputPath)).size,
    ...(notes.length > 0 ? { notes } : {}),
  };
}
