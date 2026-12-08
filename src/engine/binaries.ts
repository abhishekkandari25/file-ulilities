import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BundledBinary } from './context';

// Where each bundled engine lives inside the binaries folder. The folder
// itself is `resources/bin/<os>-<arch>` in development and `<resources>/bin`
// in a packaged app; `scripts/fetch-binaries.mjs` fills it.
const RELATIVE_PATH: Record<BundledBinary, string[]> = {
  qpdf: ['qpdf', 'bin', process.platform === 'win32' ? 'qpdf.exe' : 'qpdf'],
};

/** Builds a lookup for bundled engines under `binDir`. Results are cached. */
export function binaryResolver(binDir: string | null): (name: BundledBinary) => string | null {
  const cache = new Map<BundledBinary, string | null>();
  return (name) => {
    let found = cache.get(name);
    if (found === undefined) {
      const candidate = binDir ? join(binDir, ...RELATIVE_PATH[name]) : null;
      found = candidate && existsSync(candidate) ? candidate : null;
      cache.set(name, found);
    }
    return found;
  };
}
