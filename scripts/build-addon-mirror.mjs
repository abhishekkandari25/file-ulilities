// Prepares the add-on files this project mirrors on its own releases, and
// records their fingerprints in the app.
//
//   node scripts/build-addon-mirror.mjs                    every add-on, every target
//   node scripts/build-addon-mirror.mjs --addon=7zip       one add-on
//   node scripts/build-addon-mirror.mjs --target=win-x64   one target
//
// For each target in scripts/addon-sources.json it
//   1. downloads the upstream build and checks it against the SHA-256 recorded
//      there (so a changed upstream file stops the script);
//   2. keeps only what the app runs, plus the licence, and adds a note saying
//      where the programs and their source code come from;
//   3. writes that as a plain ZIP into release-addons/<release>/;
//   4. records the ZIP's size and SHA-256 in src/main/addons/catalog.json.
//
// Nothing is uploaded. Publishing is a separate, deliberate step: create a
// release with the tag named in the sources file and attach the files from
// release-addons/<release>/ exactly as they are (see RELEASE-NOTES.md there).
// The app only accepts a download whose SHA-256 equals the one in catalog.json,
// so the catalogue and the uploaded files must come from the same run.
//
// Run by a maintainer, not at install time, so it may use the project's
// dependencies. `tar` is needed for upstream .tar.xz files. An upstream .exe
// is a 7-Zip installer, which only 7-Zip can open: on Windows the small 7zr.exe
// named in the sources file is downloaded (and checked) for that; elsewhere a
// 7-Zip that is already installed is used: `7zz`, or the one SEVEN_ZIP names.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import {
  configure,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';

configure({ useWebWorkers: false });

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = join(ROOT, 'scripts', 'addon-sources.json');
const CATALOG = join(ROOT, 'src', 'main', 'addons', 'catalog.json');
const OUT = join(ROOT, 'release-addons');
const CACHE = join(OUT, '.cache');

const option = (name) =>
  process.argv
    .slice(2)
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const only = option('target');
const onlyAddon = option('addon');

const log = (text) => console.log(`[addon-mirror] ${text}`);
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function sha256Of(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Downloads `url` unless a copy with the right SHA-256 is already cached. */
async function fetchUpstream(url, expected) {
  await mkdir(CACHE, { recursive: true });
  const path = join(CACHE, basename(new URL(url).pathname));
  if (existsSync(path) && (await sha256Of(path)) === expected) return path;

  log(`downloading ${basename(path)}`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body)
    throw new Error(`${url}: the server answered ${response.status}`);
  const partial = `${path}.partial`;
  await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
  const actual = await sha256Of(partial);
  if (actual !== expected) {
    await rm(partial, { force: true });
    throw new Error(
      `${basename(path)} is not the file recorded in addon-sources.json.\n  expected ${expected}\n  received ${actual}`,
    );
  }
  await rename(partial, path);
  return path;
}

/** "bin/*.dll" → a test for paths relative to the archive's single top folder. */
function matcher(patterns) {
  const tests = patterns.map(
    (pattern) =>
      new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`, 'i'),
  );
  return (path) => tests.some((test) => test.test(path));
}

/**
 * Path without the archive's top-level folder ("ffmpeg-n9.1-…/bin/x" → "bin/x").
 * A `flat` archive has no such folder: its files are at the top already.
 */
const inside = (path, flat) => {
  const slashed = path.replace(/\\/g, '/');
  return flat ? slashed : slashed.replace(/^[^/]+\//, '');
};

/** The wanted files of an upstream ZIP, as { path, data }. */
async function fromZip(archive, keep, flat) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(archive))));
  const files = [];
  for (const entry of await reader.getEntries()) {
    const path = inside(entry.filename, flat);
    if (entry.directory || !keep(path)) continue;
    files.push({ path, data: await entry.getData(new Uint8ArrayWriter()) });
  }
  await reader.close();
  return files;
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

/**
 * Unpacks a .tar.xz into `dir` with the system's tar. The archive is fed
 * through standard input and tar runs inside `dir`, so that it is never given
 * a path: GNU tar reads "C:\\…" as the name of a remote machine.
 */
function untar(archive, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-x', '-J', '-f', '-'], {
      cwd: dir,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let complaint = '';
    child.stderr.on('data', (chunk) => {
      complaint += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(complaint.trim() || `tar exited with ${code}`)),
    );
    child.stdin.on('error', () => undefined);
    createReadStream(archive).pipe(child.stdin);
  });
}

/** The wanted files among those unpacked into `dir`, as { path, data }. */
async function keptFrom(dir, keep, flat) {
  const files = [];
  for (const path of await walk(dir)) {
    const name = inside(relative(dir, path), flat);
    if (keep(name)) files.push({ path: name, data: new Uint8Array(await readFile(path)) });
  }
  return files;
}

/** The wanted files of an upstream .tar.xz, unpacked with the system's tar. */
async function fromTar(archive, keep, flat) {
  const dir = await mkdtemp(join(tmpdir(), 'addon-mirror-'));
  try {
    try {
      await untar(archive, dir);
    } catch (error) {
      throw new Error(
        `tar could not unpack ${basename(archive)} (is xz support installed?): ${error.message}`,
        { cause: error },
      );
    }
    return await keptFrom(dir, keep, flat);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Unpacks a 7-Zip installer into `dir`: 7-Zip unpacks into the folder it runs in. */
function unpackInstaller(sevenZip, archive, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(sevenZip, ['x', '-y', '-bd', '--', archive], {
      cwd: dir,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let complaint = '';
    child.stderr.on('data', (chunk) => {
      complaint += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(complaint.trim() || `it exited with ${code}`)),
    );
  });
}

/** The wanted files of an upstream 7-Zip installer for Windows (see the top of this file). */
async function fromInstaller(archive, keep, addon) {
  const sevenZip =
    process.platform === 'win32'
      ? await fetchUpstream(addon.unpacker.url, addon.unpacker.sha256)
      : (process.env.SEVEN_ZIP ?? '7zz');
  const dir = await mkdtemp(join(tmpdir(), 'addon-mirror-'));
  try {
    try {
      await unpackInstaller(sevenZip, archive, dir);
    } catch (error) {
      throw new Error(
        `${basename(sevenZip)} could not unpack ${basename(archive)}: ${error.message}`,
        { cause: error },
      );
    }
    // An installer keeps its files at the top, whatever the add-on's other archives do.
    return await keptFrom(dir, keep, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const sourceNote = (addon, target, key) =>
  [
    `${addon.name} ${addon.version} for ${key}, as used by the File Utilities app.`,
    '',
    'The programs in this archive are unmodified. They were taken from this build',
    `by ${addon.builtBy}:`,
    `  ${target.url}`,
    `  SHA-256 ${target.sha256}`,
    `Only what the app runs was kept: ${addon.kept}.`,
    '',
    `Licence: ${addon.licence}. The full text is in ${addon.licenceFile}.`,
    '',
    'Source code:',
    ...addon.source.map((line) => `  ${line}`),
    '',
  ].join('\r\n');

async function build(id, addon, key, target) {
  const upstream = await fetchUpstream(target.url, target.sha256);
  const keep = matcher(target.keep);
  const flat = addon.flat === true;
  let kept;
  if (upstream.endsWith('.zip')) kept = await fromZip(upstream, keep, flat);
  else if (upstream.endsWith('.exe')) kept = await fromInstaller(upstream, keep, addon);
  else kept = await fromTar(upstream, keep, flat);

  for (const wanted of target.keep.filter((pattern) => !pattern.includes('*'))) {
    if (!kept.some((file) => file.path.toLowerCase() === wanted.toLowerCase())) {
      throw new Error(`${key}: ${wanted} was not found in ${basename(upstream)}`);
    }
  }
  kept.push({ path: 'SOURCE.txt', data: new TextEncoder().encode(sourceNote(addon, target, key)) });
  kept.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // A plain ZIP with fixed dates and no extras, so that the same inputs give
  // the same bytes, and therefore the same SHA-256, on any machine.
  const date = new Date(`${addon.built}T00:00:00Z`);
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    keepOrder: true,
    extendedTimestamp: false,
    dataDescriptor: false,
    level: 9,
  });
  for (const file of kept) {
    await writer.add(file.path, new Uint8ArrayReader(file.data), { lastModDate: date });
  }
  const bytes = await writer.close();

  const name = `${id}-${addon.version}-${key}.zip`;
  const dir = join(OUT, addon.release);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  log(`${name}: ${kept.length} files, ${mb(bytes.length)}, sha256 ${sha256}`);
  return { file: name, bytes: bytes.length, sha256 };
}

const releaseNotes = (addon, built) =>
  [
    `# ${addon.name} ${addon.version} for File Utilities`,
    '',
    'These files are fetched by the app, on request only, from its Add-Ons page.',
    'The app accepts each one only if its SHA-256 matches the value below, which',
    'ships inside the app. **Attach the files exactly as they are; do not rebuild',
    'or re-compress them.**',
    '',
    '| File | Size | SHA-256 |',
    '| --- | --- | --- |',
    ...Object.values(built).map(
      (item) => `| \`${item.file}\` | ${mb(item.bytes)} | \`${item.sha256}\` |`,
    ),
    '',
    `## Licence`,
    '',
    `${addon.licence}. Each archive contains the full licence text (${addon.licenceFile})`,
    'and a note of exactly which upstream build its programs were taken from',
    '(SOURCE.txt). The programs are unmodified.',
    '',
    '## Source code',
    '',
    ...addon.source.map((line) => `- ${line}`),
    '',
  ].join('\n');

const sources = JSON.parse(await readFile(SOURCES, 'utf8'));
const catalog = JSON.parse(await readFile(CATALOG, 'utf8'));

for (const [id, addon] of Object.entries(sources)) {
  if (onlyAddon && onlyAddon !== id) continue;
  const previous = catalog[id]?.release === addon.release ? catalog[id].targets : {};
  const built = { ...previous };
  for (const [key, target] of Object.entries(addon.targets)) {
    if (only && only !== key) continue;
    built[key] = await build(id, addon, key, target);
  }
  const ordered = Object.fromEntries(Object.entries(built).sort(([a], [b]) => a.localeCompare(b)));
  catalog[id] = { version: addon.version, release: addon.release, targets: ordered };

  const dir = join(OUT, addon.release);
  const present = [];
  for (const item of Object.values(ordered)) {
    if (
      existsSync(join(dir, item.file)) &&
      (await stat(join(dir, item.file))).size === item.bytes
    ) {
      present.push(item);
    }
  }
  await writeFile(
    join(dir, 'SHA256SUMS.txt'),
    present.map((item) => `${item.sha256}  ${item.file}\n`).join(''),
  );
  await writeFile(join(dir, 'RELEASE-NOTES.md'), releaseNotes(addon, ordered));
  log(`${addon.release}: ${present.length} file(s) ready in ${relative(ROOT, dir)}`);
}

await writeFile(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`);
log(`catalogue updated: ${relative(ROOT, CATALOG)}`);
