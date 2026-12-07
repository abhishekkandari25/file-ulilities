import nodePath from 'node:path';
import { folderPathFor, type OutputRules } from '@shared/output-rules';

export interface PlanInput {
  inputPath: string;
  /** Folder path relative to the dropped root; only used by `folder` mode. */
  relDir: string;
  /** Output extension with the leading dot. */
  ext: string;
  /** Overrides the input's file name stem (aggregate outputs). */
  baseName?: string;
  /** The output is a folder of files rather than one file. */
  folder?: boolean;
  /**
   * The output is a file, or a folder named like it without its extension
   * (`folderPathFor`); only the processor knows which. Both must be free.
   */
  fileOrFolder?: boolean;
  rules: OutputRules;
  platform: NodeJS.Platform;
  /** Does this path exist on disk? */
  exists(path: string): boolean;
  /** Is this (normalised) path the original of any queued job? */
  isInput(key: string): boolean;
  /** Has another job in this batch already been promised this (normalised) path? */
  isReserved(key: string): boolean;
}

export type PlanResult =
  | { ok: true; path: string }
  | { ok: false; code: 'output-exists' | 'would-overwrite-input'; detail: string };

const MAX_NUMBERED = 9999;

export function pathApi(platform: NodeJS.Platform): nodePath.PlatformPath {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

/** Comparison key for a path: case-insensitive where the file system usually is. */
export function pathKey(path: string, platform: NodeJS.Platform): string {
  const normalised = pathApi(platform).normalize(path);
  return platform === 'win32' || platform === 'darwin' ? normalised.toLowerCase() : normalised;
}

/**
 * Decides where a job's output goes. Guarantees, whatever the rules say:
 * the result is never the path of an original, and never a path another job
 * in the same batch is writing to.
 */
export function planOutputPath(input: PlanInput): PlanResult {
  const { rules, platform } = input;
  const p = pathApi(platform);
  const sourceDir = p.dirname(input.inputPath);
  const stem = input.baseName ?? p.basename(input.inputPath, p.extname(input.inputPath));

  let dir: string;
  if (rules.mode === 'subfolder') {
    dir = p.join(sourceDir, rules.subfolderName);
  } else if (rules.mode === 'folder' && rules.folder) {
    dir = rules.mirrorStructure && input.relDir ? p.join(rules.folder, input.relDir) : rules.folder;
  } else {
    dir = sourceDir;
  }

  const name = `${rules.prefix}${stem}${rules.suffix}`;
  const candidate = (n: number): string =>
    p.join(dir, n === 0 ? `${name}${input.ext}` : `${name} (${n})${input.ext}`);
  const key = (path: string): string => pathKey(path, platform);
  // Every path a candidate may end up as: itself, and its folder twin.
  const variants = (path: string): string[] =>
    input.fileOrFolder ? [path, folderPathFor(path)] : [path];
  const anyOf = (path: string, test: (variant: string) => boolean): boolean =>
    variants(path).some(test);

  const firstNumbered = (): PlanResult => {
    for (let n = 1; n <= MAX_NUMBERED; n += 1) {
      const path = candidate(n);
      if (
        !anyOf(path, (v) => input.isInput(key(v))) &&
        !anyOf(path, (v) => input.isReserved(key(v))) &&
        !anyOf(path, (v) => input.exists(v))
      ) {
        return { ok: true, path };
      }
    }
    return {
      ok: false,
      code: 'output-exists',
      detail: 'Too many files with the same name already exist.',
    };
  };

  const first = candidate(0);

  if (anyOf(first, (v) => input.isInput(key(v)))) {
    // The natural output name is an original. Numbering sidesteps it; the
    // other policies must not, and overwriting is never an option.
    if (rules.collision === 'number') return firstNumbered();
    return {
      ok: false,
      code: 'would-overwrite-input',
      detail: 'The output would replace an original file. Add a suffix or choose another folder.',
    };
  }

  // Two jobs in one batch must never share an output, whatever the policy.
  if (anyOf(first, (v) => input.isReserved(key(v)))) return firstNumbered();

  if (!anyOf(first, (v) => input.exists(v))) return { ok: true, path: first };

  // A folder is never replaced: whatever is in it may not be the app's.
  const folderTaken = input.folder || (input.fileOrFolder && input.exists(folderPathFor(first)));
  const collision = folderTaken && rules.collision === 'overwrite' ? 'number' : rules.collision;
  switch (collision) {
    case 'overwrite':
      return { ok: true, path: first };
    case 'skip':
      return {
        ok: false,
        code: 'output-exists',
        detail: folderTaken ? 'An output folder already exists.' : 'An output file already exists.',
      };
    case 'number':
      return firstNumbered();
  }
}
