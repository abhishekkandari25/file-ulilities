#!/usr/bin/env node
// Fetches the command-line engines the app ships with (see binaries.json)
// into resources/bin/<os>-<arch>/, for this machine by default, and the data
// files it ships with (see bundled-data.json), the same for every system,
// into resources/<name>/.
//
//   node scripts/fetch-binaries.mjs            fetch for this machine
//   node scripts/fetch-binaries.mjs --strict   exit non-zero on any problem
//   node scripts/fetch-binaries.mjs --target=linux-x64
//   node scripts/fetch-binaries.mjs --force    re-extract even if up to date
//
// This is a build-time step (it runs on `npm install`). The app itself never
// downloads anything: what is fetched here is copied into the installer.
//
// Every archive is checked against a SHA-256 pinned in binaries.json before a
// single byte of it is unpacked, and every data file against the one pinned
// in bundled-data.json before it is put in place. Those hashes come from the upstream project's
// own signed checksum file, except for qpdf on macOS, which is this repository's own build
// (.github/workflows/qpdf-macos.yml); bumping a version means updating them by hand.
//
// Deliberately dependency-free, including the ZIP reader, so that it works in
// a fresh checkout and cannot be affected by anything in node_modules.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, posix, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { crc32, inflateRawSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'node_modules', '.cache', 'file-utilities-binaries');

const flags = new Set(process.argv.slice(2).filter((arg) => !arg.includes('=')));
const option = (name) =>
  process.argv
    .slice(2)
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3);

// Same naming as electron-builder's ${os}-${arch}, and as src/shared/platform.ts.
const hostOs =
  process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform;
const host = `${hostOs}-${process.arch}`;
const target = option('target') ?? host;
const strict = flags.has('--strict') || Boolean(process.env.CI);
const force = flags.has('--force');

const log = (message) => console.log(`[binaries] ${message}`);

async function sha256Of(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function download(url, file, expected) {
  await mkdir(dirname(file), { recursive: true });
  const partial = `${file}.partial`;
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`download failed: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
  const actual = await sha256Of(partial);
  if (actual !== expected) {
    await rm(partial, { force: true });
    throw new Error(`checksum mismatch\n  expected ${expected}\n  received ${actual}`);
  }
  await rename(partial, file);
}

/** Lists the entries of a ZIP archive held in memory (no ZIP64, no encryption). */
function readZip(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a ZIP archive');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('ZIP64 archives are not supported');

  const entries = [];
  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('corrupt ZIP directory');
    const madeOnUnix = zip.readUInt8(at + 5) === 3;
    const mode = madeOnUnix ? zip.readUInt32LE(at + 38) >>> 16 : 0;
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    entries.push({
      name,
      method: zip.readUInt16LE(at + 10),
      encrypted: (zip.readUInt16LE(at + 8) & 1) === 1,
      crc: zip.readUInt32LE(at + 16),
      compressedSize: zip.readUInt32LE(at + 20),
      localHeader: zip.readUInt32LE(at + 42),
      mode: mode & 0o777,
      symlink: (mode & 0o170000) === 0o120000,
      directory: name.endsWith('/'),
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

function contentOf(zip, entry) {
  if (entry.encrypted) throw new Error(`${entry.name}: encrypted entries are not supported`);
  const header = entry.localHeader;
  if (zip.readUInt32LE(header) !== 0x04034b50) throw new Error(`${entry.name}: corrupt entry`);
  const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
  const raw = zip.subarray(start, start + entry.compressedSize);
  let data;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) data = inflateRawSync(raw);
  else throw new Error(`${entry.name}: unsupported compression method ${entry.method}`);
  if (crc32(data) !== entry.crc) throw new Error(`${entry.name}: CRC mismatch`);
  return data;
}

async function extract(archive, dest, include) {
  const zip = await readFile(archive);
  const all = readZip(zip).filter((entry) => !entry.directory);

  // Windows archives wrap everything in one folder (qpdf-<version>-msvc64/);
  // the others start at bin/ and lib/. Normalise to the latter.
  const roots = new Set(all.map((entry) => entry.name.split('/')[0]));
  const strip =
    roots.size === 1 && all.every((e) => e.name.includes('/')) ? `${[...roots][0]}/` : '';
  const byName = new Map(all.map((entry) => [entry.name.slice(strip.length), entry]));
  const wanted = include.map((pattern) => new RegExp(pattern));

  let files = 0;
  for (const [name, entry] of byName) {
    if (!wanted.some((pattern) => pattern.test(name))) continue;
    // Names come from the archive: refuse anything that would land outside dest.
    const normal = posix.normalize(name);
    if (normal.startsWith('../') || normal.startsWith('/') || /^[a-zA-Z]:/.test(normal)) {
      throw new Error(`unsafe path in archive: ${name}`);
    }

    const out = join(dest, ...normal.split('/'));
    await mkdir(dirname(out), { recursive: true });

    // A symbolic link is stored as its target's path. Recreate it where that
    // needs no special privilege; on Windows write a copy of the target.
    if (entry.symlink && process.platform !== 'win32') {
      const linkTarget = contentOf(zip, entry).toString('utf8');
      if (
        posix.isAbsolute(linkTarget) ||
        posix.normalize(posix.join(posix.dirname(normal), linkTarget)).startsWith('../')
      ) {
        throw new Error(`${name}: link points outside the archive`);
      }
      await symlink(linkTarget, out);
      files += 1;
      continue;
    }
    let source = entry;
    for (let hops = 0; source.symlink; hops += 1) {
      if (hops > 8) throw new Error(`${name}: symbolic link loop`);
      const linked = posix.normalize(
        posix.join(posix.dirname(normal), contentOf(zip, source).toString('utf8')),
      );
      const next = byName.get(linked);
      if (!next) throw new Error(`${name}: link target ${linked} is not in the archive`);
      source = next;
    }

    await writeFile(out, contentOf(zip, source));
    if (process.platform !== 'win32') await chmod(out, source.mode || 0o644);
    files += 1;
  }
  if (files === 0) throw new Error('nothing in the archive matched the include patterns');
  return files;
}

async function fetchTool(name, tool) {
  const asset = tool.targets[target];
  if (!asset) {
    throw new Error(`no build of ${name} is pinned for ${target}`);
  }
  const dest = join(ROOT, 'resources', 'bin', target, name);
  const stampFile = join(dest, '.fetched.json');
  const stamp = JSON.stringify({ version: tool.version, sha256: asset.sha256 });
  if (!force && existsSync(stampFile) && (await readFile(stampFile, 'utf8')) === stamp) {
    log(`${name} ${tool.version} for ${target}: up to date`);
    return;
  }

  const archive = join(CACHE, `${name}-${asset.sha256}.zip`);
  if (!existsSync(archive) || (await sha256Of(archive)) !== asset.sha256) {
    log(`${name} ${tool.version} for ${target}: downloading`);
    await download(asset.url, archive, asset.sha256);
  }

  await rm(dest, { recursive: true, force: true });
  const files = await extract(archive, dest, asset.include);

  // Only a build for this machine can be run to prove it works.
  if (target === host && tool.probe) {
    const [relative, ...args] = tool.probe;
    const exe = join(dest, ...relative.split('/')) + (process.platform === 'win32' ? '.exe' : '');
    const { stdout } = await promisify(execFile)(exe, args, { windowsHide: true });
    if (!stdout.includes(tool.version)) {
      throw new Error(`${name} ran but did not report version ${tool.version}`);
    }
  }

  await writeFile(stampFile, stamp);
  log(`${name} ${tool.version} for ${target}: ready (${files} files, checksum verified)`);
}

/** Data files are used as they come: each is downloaded, checked and put in place. */
async function fetchData(name, data) {
  const dest = join(ROOT, 'resources', name);
  const stampFile = join(dest, '.fetched.json');
  const stamp = JSON.stringify(
    Object.fromEntries(Object.entries(data.files).map(([file, { sha256 }]) => [file, sha256])),
  );
  if (!force && existsSync(stampFile) && (await readFile(stampFile, 'utf8')) === stamp) {
    log(`${name}: up to date`);
    return;
  }
  for (const [file, { url, sha256 }] of Object.entries(data.files)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(file)) {
      throw new Error(`unsafe file name: ${file}`);
    }
    const cached = join(CACHE, `${name}-${sha256}`);
    if (!existsSync(cached) || (await sha256Of(cached)) !== sha256) {
      log(`${name}: downloading ${file}`);
      await download(url, cached, sha256);
    }
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, file), await readFile(cached));
  }
  await writeFile(stampFile, stamp);
  log(`${name}: ready (${Object.keys(data.files).length} files, checksums verified)`);
}

const manifest = JSON.parse(await readFile(join(ROOT, 'scripts', 'binaries.json'), 'utf8'));
let failed = false;
for (const [name, tool] of Object.entries(manifest)) {
  try {
    await fetchTool(name, tool);
  } catch (error) {
    failed = true;
    console.error(`[binaries] ${name}: ${error instanceof Error ? error.message : error}`);
  }
}
const bundled = JSON.parse(await readFile(join(ROOT, 'scripts', 'bundled-data.json'), 'utf8'));
for (const [name, data] of Object.entries(bundled)) {
  try {
    await fetchData(name, data);
  } catch (error) {
    failed = true;
    console.error(`[binaries] ${name}: ${error instanceof Error ? error.message : error}`);
  }
}

if (failed) {
  if (strict) process.exit(1);
  console.error(
    '[binaries] Continuing without it. The tools that need it will say so when used.\n' +
      '[binaries] Run "npm run fetch:binaries" to try again.',
  );
}
