import { join } from 'node:path';
import type { AddonPrograms } from '@shared/addons';
import type { DataFiles } from '@shared/data-packs';
import { binFolderName } from '@shared/platform';
import { binaryResolver } from '../../src/engine/binaries';
import type { JobContext } from '../../src/engine/context';
import { exec } from '../../src/engine/lib/exec';

/** Where `npm install` puts the bundled command-line engines for this machine. */
export const TEST_BIN_DIR = join(
  process.cwd(),
  'resources',
  'bin',
  binFolderName(process.platform, process.arch),
);

export interface TestContext extends JobContext {
  /** Every progress value reported, in order. */
  values: number[];
}

/**
 * The context a processor gets in the app, minus the worker process around
 * it: real bundled engines, real child processes, progress recorded.
 */
export function testContext(
  options: {
    signal?: AbortSignal;
    secrets?: string[];
    addons?: AddonPrograms;
    data?: DataFiles;
  } = {},
): TestContext {
  const signal = options.signal ?? new AbortController().signal;
  const values: number[] = [];
  return {
    signal,
    values,
    progress: (_jobId, value) => {
      values.push(value);
    },
    secrets: options.secrets ?? [],
    binary: binaryResolver(TEST_BIN_DIR),
    addon: (id) => options.addons?.[id] ?? null,
    data: (pack) => options.data?.[pack] ?? null,
    exec: (file, args, execOptions) =>
      exec(file, args, {
        ...execOptions,
        signal: execOptions?.signal ? AbortSignal.any([signal, execOptions.signal]) : signal,
      }),
  };
}
