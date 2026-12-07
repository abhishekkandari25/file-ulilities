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
// A data add-on (one with `files` instead of `targets`, such as Tesseract's
// language data) is the same for every system and is mirrored unchanged:
//
//   node scripts/build-addon-mirror.mjs --addon=tessdata --pin
//       reads the file list of the upstream commit named in the sources file,
//       downloads every file once, checks it against the Git object ID GitHub
//       lists for it at that commit, and records its size and SHA-256 there;
//   node scripts/build-addon-mirror.mjs --addon=tessdata --files=deu,osd
//       copies only those files into release-addons/<release>/ (all of them
//       without --files). The catalogue always lists every pinned file.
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
const onlyFiles = option('files')?.split(',').filter(Boolean) ?? null;
const pinning = process.argv.slice(2).includes('--pin');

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

// ── Data add-ons ──────────────────────────────────────────────────────────

const rawUrl = (addon, file) =>
  `https://raw.githubusercontent.com/${addon.repository}/${addon.commit}/${file}`;

/** Git's object ID of a file's content: what GitHub lists for it at a commit. */
const gitBlobId = (data) =>
  createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');

/** A pack's item code from its file name ("deu.traineddata" → "deu"), or null for other files. */
const itemOf = (addon, file) =>
  file.endsWith(addon.extension) ? file.slice(0, -addon.extension.length) : null;

/**
 * Records the size and SHA-256 of every file of the upstream commit, after
 * checking each against the Git object ID GitHub lists for it there.
 */
async function pinData(id, addon) {
  const api = `https://api.github.com/repos/${addon.repository}/git/trees/${addon.commit}`;
  const response = await fetch(api, { headers: { accept: 'application/vnd.github+json' } });
  if (!response.ok) throw new Error(`${api}: the server answered ${response.status}`);
  const tree = await response.json();
  if (tree.truncated) throw new Error(`${api}: the file list is incomplete`);
  const excluded = new Set(addon.exclude.map((item) => `${item}${addon.extension}`));
  const wanted = tree.tree.filter(
    (entry) =>
      entry.type === 'blob' &&
      // 120000 is a link to another file, which raw.githubusercontent.com serves as its path.
      entry.mode === '100644' &&
      (entry.path === addon.licenceFile ||
        (itemOf(addon, entry.path) !== null && !excluded.has(entry.path))),
  );
  if (!wanted.some((entry) => entry.path === addon.licenceFile)) {
    throw new Error(`${addon.licenceFile} is not at ${addon.repository}@${addon.commit}`);
  }

  const files = {};
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const entry = wanted[next++];
      const url = rawUrl(addon, entry.path);
      const got = await fetch(url, { redirect: 'follow' });
      if (!got.ok) throw new Error(`${url}: the server answered ${got.status}`);
      const data = new Uint8Array(await got.arrayBuffer());
      if (data.length !== entry.size || gitBlobId(data) !== entry.sha) {
        throw new Error(`${entry.path} is not the file GitHub lists at ${addon.commit}`);
      }
      files[entry.path] = {
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      };
      log(`${id}: pinned ${entry.path} (${mb(data.length)})`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  addon.files = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  const all = JSON.parse(await readFile(SOURCES, 'utf8'));
  all[id] = addon;
  await writeFile(SOURCES, `${JSON.stringify(all, null, 2)}\n`);
  log(`${id}: ${wanted.length} files pinned in ${relative(ROOT, SOURCES)}`);
}

const dataSourceNote = (addon) =>
  [
    `${addon.name}, as used by the File Utilities app.`,
    '',
    'The files of this release are unmodified copies of the ones at',
    `  https://github.com/${addon.repository}/tree/${addon.commit}`,
    'Each one can be checked against SHA256SUMS.txt, and against the Git object',
    'ID GitHub lists for it at that commit.',
    '',
    `Licence: ${addon.licence}. The full text is in ${addon.licenceFile}.`,
    '',
  ].join('\r\n');

const dataReleaseNotes = (addon, present) =>
  [
    `# ${addon.name} for File Utilities`,
    '',
    'These files are fetched by the app, on request only, from its Add-Ons page,',
    'one at a time. The app accepts each one only if its SHA-256 matches the',
    'value below, which ships inside the app. **Attach the files exactly as they',
    'are.** They are unmodified copies of the upstream files:',
    '',
    `https://github.com/${addon.repository}/tree/${addon.commit}`,
    '',
    '| File | Size | SHA-256 |',
    '| --- | --- | --- |',
    ...present.map((item) => `| \`${item.file}\` | ${mb(item.bytes)} | \`${item.sha256}\` |`),
    '',
    '## Licence',
    '',
    `${addon.licence}. The full text is in ${addon.licenceFile}; SOURCE.txt says where`,
    'the files come from.',
    '',
  ].join('\n');

/** Copies the pinned files into the release folder, checked, and lists every item in the catalogue. */
async function buildData(id, addon) {
  if (!addon.files || Object.keys(addon.files).length === 0) {
    throw new Error(`${id}: no files are pinned yet. Run with --addon=${id} --pin first.`);
  }
  const items = Object.entries(addon.files)
    .map(([file, pinned]) => ({ item: itemOf(addon, file), file, ...pinned }))
    .filter((entry) => entry.item !== null);
  for (const code of onlyFiles ?? []) {
    if (!items.some((entry) => entry.item === code)) throw new Error(`${id}: no file for ${code}`);
  }

  const dir = join(OUT, addon.release);
  await mkdir(dir, { recursive: true });
  const present = [];
  for (const entry of items) {
    const out = join(dir, entry.file);
    if (!onlyFiles || onlyFiles.includes(entry.item)) {
      if (!existsSync(out) || (await sha256Of(out)) !== entry.sha256) {
        const cached = await fetchUpstream(rawUrl(addon, entry.file), entry.sha256);
        await writeFile(out, await readFile(cached));
      }
    }
    if (existsSync(out) && (await sha256Of(out)) === entry.sha256) {
      present.push(entry);
      log(`${entry.file}: ${mb(entry.bytes)}, sha256 ${entry.sha256}`);
    }
  }
  const licence = addon.files[addon.licenceFile];
  await writeFile(
    join(dir, addon.licenceFile),
    await readFile(await fetchUpstream(rawUrl(addon, addon.licenceFile), licence.sha256)),
  );
  await writeFile(join(dir, 'SOURCE.txt'), dataSourceNote(addon));
  await writeFile(
    join(dir, 'SHA256SUMS.txt'),
    present.map((entry) => `${entry.sha256}  ${entry.file}\n`).join(''),
  );
  await writeFile(join(dir, 'RELEASE-NOTES.md'), dataReleaseNotes(addon, present));
  log(
    `${addon.release}: ${present.length} of ${items.length} file(s) ready in ${relative(ROOT, dir)}`,
  );

  return {
    version: addon.version,
    release: addon.release,
    files: Object.fromEntries(
      items.map((entry) => [
        entry.item,
        { file: entry.file, bytes: entry.bytes, sha256: entry.sha256 },
      ]),
    ),
  };
}

const sources = JSON.parse(await readFile(SOURCES, 'utf8'));
const catalog = JSON.parse(await readFile(CATALOG, 'utf8'));

for (const [id, addon] of Object.entries(sources)) {
  if (onlyAddon && onlyAddon !== id) continue;
  if (addon.repository) {
    if (pinning) await pinData(id, addon);
    catalog[id] = await buildData(id, addon);
    continue;
  }
  if (pinning) throw new Error(`--pin is for data add-ons; ${id} is not one`);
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
