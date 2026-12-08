import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { binFolderName } from '@shared/platform';
import { exec } from '../../src/engine/lib/exec';
import { ADDONS, CATALOG, fileNameOf } from '../../src/main/addons/definitions';
import { extractArchive } from '../../src/main/addons/extract';

// The real 7-Zip, for the tests of what the app does with it.
//
// It is an add-on, so it is not in the repository. The tests use the very file
// the app would download: `node scripts/build-addon-mirror.mjs --addon=7zip`
// leaves it in release-addons/. Without it they are skipped.

/** The mirror file holding 7-Zip for this machine, or null if it has not been made. */
export const SEVEN_ZIP_FILE: string | null = (() => {
  const pinned = CATALOG['7zip'];
  const target = pinned?.targets[binFolderName(process.platform, process.arch)];
  if (!pinned || !target) return null;
  const file = join(process.cwd(), 'release-addons', pinned.release, target.file);
  return existsSync(file) ? file : null;
})();

/** Unpacks that file into a new folder, as the Add-On Manager does, and returns the program. */
export async function installSevenZip(into: string): Promise<string> {
  const { files } = await extractArchive(SEVEN_ZIP_FILE!, into, new AbortController().signal);
  const wanted = fileNameOf(ADDONS['7zip'].programs[0]!, process.platform);
  const found = files.find((file) => file.split('/').at(-1) === wanted);
  if (!found) throw new Error(`${wanted} is not in ${SEVEN_ZIP_FILE}`);
  const program = join(into, found);
  if (process.platform !== 'win32') await chmod(program, 0o755);
  return program;
}

export interface TreeEntry {
  /** With forward slashes; a folder ends in one. */
  name: string;
  /** Omit for a folder. */
  text?: string;
  date?: Date;
}

/** In the order every listing here is compared in. */
export const byName = <T extends { name: string }>(entries: readonly T[]): T[] =>
  [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/** Writes files and folders for an archive to be made from. */
export async function writeTree(dir: string, entries: readonly TreeEntry[]): Promise<void> {
  for (const entry of entries) {
    const path = join(dir, ...entry.name.split('/').filter(Boolean));
    if (entry.text === undefined) {
      await mkdir(path, { recursive: true });
      continue;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, entry.text);
    if (entry.date) await utimes(path, entry.date, entry.date);
  }
}

/** Everything in a folder, at any depth. Throws at a link: none is expected. */
export async function readTree(dir: string, prefix = ''): Promise<TreeEntry[]> {
  const found: TreeEntry[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`${prefix}${entry.name} is a link`);
    if (entry.isDirectory()) {
      found.push({ name: `${prefix}${entry.name}/` });
      found.push(...(await readTree(path, `${prefix}${entry.name}/`)));
    } else {
      found.push({
        name: `${prefix}${entry.name}`,
        text: await readFile(path, 'utf8'),
        date: (await lstat(path)).mtime,
      });
    }
  }
  return byName(found);
}

/**
 * Packs a folder into a 7z archive. The password is given the way the app
 * gives one, on standard input, so that any password at all can be tested.
 */
export async function make7z(
  program: string,
  archive: string,
  from: string,
  options: { password?: string; hideNames?: boolean } = {},
): Promise<void> {
  const protection =
    options.password === undefined ? [] : ['-p', ...(options.hideNames ? ['-mhe=on'] : [])];
  const made = await exec(
    program,
    ['a', '-t7z', ...protection, '-y', '-bd', '-sccUTF-8', '--', archive, '.'],
    { cwd: from, stdin: `${options.password ?? ''}\n` },
  );
  if (made.code !== 0) throw new Error(`7-Zip could not make the archive: ${made.stderr}`);
}

/**
 * Reads a 7z archive back with no password at all: what it holds, and whether
 * any of it is still marked as encrypted. Throws if it does not open.
 */
export async function read7z(
  program: string,
  archive: string,
  into: string,
): Promise<{ entries: TreeEntry[]; encrypted: boolean }> {
  const listing = await exec(program, ['l', '-slt', '-sccUTF-8', '--', archive], { stdin: '\n' });
  await mkdir(into, { recursive: true });
  const unpacked = await exec(program, ['x', '-y', '-bd', '-sccUTF-8', '--', archive], {
    cwd: into,
    stdin: '\n',
  });
  if (listing.code !== 0 || unpacked.code !== 0) {
    throw new Error(`The archive does not open without a password: ${unpacked.stderr}`);
  }
  return { entries: await readTree(into), encrypted: /^Encrypted = \+/m.test(listing.stdout) };
}
