import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

// LibreOffice is never downloaded by this app: the user's own copy is used
// where it is. What is run is the program itself (soffice.bin), not the
// launcher people know (soffice, soffice.exe), because the launcher starts
// the real program as a child of its own: stopping the launcher, as Cancel
// and the time limit do, would leave that child converting.

/** The file system calls the resolver needs, so that tests can give it another. */
export interface LibreOfficeFs {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  /** Where a path really leads, links followed; the path itself when that cannot be told. */
  realpath(path: string): string;
  /** Names in a folder, or none when it cannot be read. */
  list(path: string): string[];
}

export const realFs: LibreOfficeFs = {
  exists: (path) => existsSync(path),
  isDirectory: (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },
  realpath: (path) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  },
  list: (path) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
};

const pathOn = (platform: NodeJS.Platform) => (platform === 'win32' ? win32 : posix);

/**
 * Where LibreOffice's own installers put it, newest first where several can
 * sit side by side. Each is a folder holding the launcher the user would
 * recognise (`soffice.exe`, `soffice`), which `resolveLibreOffice` then turns
 * into the program to run.
 */
export function libreOfficeDirs(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  fs: LibreOfficeFs = realFs,
): string[] {
  const path = pathOn(platform);
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter(
      (root): root is string => Boolean(root),
    );
    return [...new Set(roots.map((root) => path.join(root, 'LibreOffice', 'program')))];
  }
  if (platform === 'darwin') {
    return [
      '/Applications/LibreOffice.app/Contents/MacOS',
      path.join(home, 'Applications', 'LibreOffice.app', 'Contents', 'MacOS'),
    ];
  }
  // The Document Foundation's own packages go to /opt/libreoffice<version>.
  const versions = fs
    .list('/opt')
    .filter((name) => /^libreoffice\d+(?:\.\d+)*$/i.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  return [
    '/usr/lib/libreoffice/program',
    '/usr/lib64/libreoffice/program',
    '/usr/local/lib/libreoffice/program',
    ...versions.map((name) => path.join('/opt', name, 'program')),
  ];
}

export type ResolvedProgram = { path: string } | { refused: string };

const SANDBOXED =
  'runs in a sandbox of its own, which cannot read the private folders this app converts in, and cannot be stopped reliably. Install LibreOffice from libreoffice.org or your distribution instead, and choose that.';

/**
 * The program to run for the file the user chose, or why it cannot be used.
 *
 * - Windows: `soffice.exe` (or `soffice.com`) is a launcher; `soffice.bin`
 *   beside it is the program.
 * - macOS: the app itself (`LibreOffice.app`) may be chosen;
 *   `Contents/MacOS/soffice` inside it is the program.
 * - Linux and the rest: `soffice` is usually a link to a shell script that
 *   starts `soffice.bin` beside it, which is what is run. The Snap and Flatpak
 *   packages are refused.
 */
export function resolveLibreOffice(
  picked: string,
  platform: NodeJS.Platform,
  fs: LibreOfficeFs = realFs,
): ResolvedProgram {
  const path = pathOn(platform);

  if (platform === 'win32') {
    const program = path.join(path.dirname(picked), 'soffice.bin');
    return fs.exists(program)
      ? { path: program }
      : {
          refused:
            'That is not LibreOffice: soffice.bin was not found next to it. Choose soffice.exe in the “program” folder of LibreOffice.',
        };
  }

  if (platform === 'darwin') {
    const real = fs.realpath(picked);
    const program = /\.app$/i.test(real) ? path.join(real, 'Contents', 'MacOS', 'soffice') : real;
    return fs.exists(program) && !fs.isDirectory(program)
      ? { path: program }
      : {
          refused:
            'That is not LibreOffice. Choose LibreOffice in Applications, or the soffice program inside it.',
        };
  }

  const real = fs.realpath(picked);
  if (path.basename(real) === 'snap' || real.startsWith('/snap/')) {
    return { refused: `That is the Snap package of LibreOffice, which ${SANDBOXED}` };
  }
  if (real.includes('/flatpak/')) {
    return { refused: `That is the Flatpak package of LibreOffice, which ${SANDBOXED}` };
  }
  const program =
    path.basename(real) === 'soffice.bin' ? real : path.join(path.dirname(real), 'soffice.bin');
  return fs.exists(program)
    ? { path: program }
    : {
        refused:
          'That is not LibreOffice, or not all of it: soffice.bin was not found beside it. Choose soffice in the “program” folder of LibreOffice.',
      };
}
