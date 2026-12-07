import { createHash, randomUUID } from 'node:crypto';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecResult } from '../../lib/exec';
import {
  convertArgs,
  JAVA_SETTINGS_XML,
  PROFILE_SEED_VERSION,
  RESTART_EXIT_CODE,
  withProfileSettings,
} from './profile';

// The first time LibreOffice starts in a new profile it spends seconds setting
// it up, then exits asking to be started again. So one profile is prepared
// once (the "template"), with the safe settings in it, and every conversion
// gets a fresh copy of it: about a tenth of a second, instead of seconds.
//
// The template lives in the system's temporary folder, in a folder of this
// app's own, named after the LibreOffice it was made with and the settings it
// holds: another LibreOffice, or other settings, get another template. Nothing
// a conversion does reaches it: each works in its own copy, deleted after.

/** Runs LibreOffice with these arguments (no shell) and waits for it. */
export type RunOffice = (args: readonly string[]) => Promise<ExecResult>;

/** Times LibreOffice is started again when it asks to be (see `RESTART_EXIT_CODE`). */
export const MAX_RESTARTS = 3;

/** How long a template nobody has used is kept. */
const STALE_MS = 24 * 60 * 60 * 1000;

const READY = 'ready';
const PROFILE = 'profile';
const JAVA = 'javasettings.xml';

/** The folder of this app's templates, or null when it cannot be trusted. */
async function templatesRoot(): Promise<string | null> {
  // On Windows and macOS the temporary folder is the user's own. Elsewhere it
  // is shared, so the folder carries the user's id and must be theirs alone.
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const root = join(
    tmpdir(),
    uid === null ? 'file-utilities-office' : `file-utilities-office-${uid}`,
  );
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return null;
    if (uid !== null && (info.uid !== uid || (info.mode & 0o077) !== 0)) return null;
    return root;
  } catch {
    return null;
  }
}

/** Names a template after what it is made of: this LibreOffice, and these settings. */
async function templateKey(soffice: string): Promise<string> {
  const info = await stat(soffice);
  return createHash('sha256')
    .update(`${PROFILE_SEED_VERSION}\0${soffice}\0${info.size}\0${info.mtimeMs}`)
    .digest('hex')
    .slice(0, 16);
}

/** A first conversion of a tiny file, which sets the profile up. */
async function warmUp(dir: string, run: RunOffice): Promise<void> {
  const work = join(dir, 'warm-up');
  await mkdir(join(work, 'out'), { recursive: true });
  const input = join(work, 'warm-up.rtf');
  await writeFile(input, '{\\rtf1\\ansi warm-up\\par}');
  const args = convertArgs({
    profile: join(dir, PROFILE),
    javaSettings: join(dir, JAVA),
    outDir: join(work, 'out'),
    input,
  });
  let result: ExecResult | null = null;
  for (let attempt = 0; attempt < MAX_RESTARTS; attempt += 1) {
    result = await run(args);
    if (result.code !== RESTART_EXIT_CODE) break;
  }
  const made = await stat(join(work, 'out', 'warm-up.pdf')).catch(() => null);
  if (result?.code !== 0 || !made || made.size === 0) {
    const said = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`.trim().split('\n', 1)[0];
    throw new Error(
      `LibreOffice could not start${result?.code ? ` (exit code ${result.code})` : ''}.${said ? ` It said: ${said.slice(0, 200)}` : ''}`,
    );
  }
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/**
 * Makes a profile in `dir` (which must be empty): the safe settings written
 * before LibreOffice first starts in it, LibreOffice started once to set it
 * up, and the settings written again over whatever it saved.
 */
export async function buildProfile(dir: string, run: RunOffice): Promise<void> {
  const user = join(dir, PROFILE, 'user');
  await mkdir(user, { recursive: true });
  await writeFile(join(user, 'registrymodifications.xcu'), withProfileSettings(null));
  await writeFile(join(dir, JAVA), JAVA_SETTINGS_XML);
  await warmUp(dir, run);
  const saved = await readFile(join(user, 'registrymodifications.xcu'), 'utf8').catch(() => null);
  await writeFile(join(user, 'registrymodifications.xcu'), withProfileSettings(saved));
}

/** Deletes templates of other LibreOffices or settings that nobody has used for a day. */
async function sweep(root: string, keep: string): Promise<void> {
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (name === keep) continue;
    const path = join(root, name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > STALE_MS) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * The template for this LibreOffice, made if there is none yet; null when no
 * trustworthy place for one could be found (each conversion then sets up its
 * own profile, more slowly).
 */
async function template(soffice: string, run: RunOffice): Promise<string | null> {
  const root = await templatesRoot();
  if (!root) return null;
  const key = await templateKey(soffice);
  const dir = join(root, key);
  // Looked at every time (it is one small file): something else may have
  // deleted the template since.
  const isReady = async () => (await readFile(join(dir, READY), 'utf8').catch(() => null)) === key;
  if (await isReady()) {
    // Marked as used, so that it is not swept as stale.
    const now = new Date();
    await utimes(dir, now, now).catch(() => undefined);
    return dir;
  }

  // Made beside, then renamed into place: whoever renames first wins, and
  // nobody ever sees half a template. Another conversion (in this process or
  // another) may be making one at the same time; the loser uses the winner's.
  const building = await mkdtemp(join(root, `building-${randomUUID().slice(0, 8)}-`));
  try {
    await buildProfile(building, run);
    await writeFile(join(building, READY), key);
    try {
      await rename(building, dir);
    } catch {
      if (!(await isReady())) {
        // A broken one left by a crash: replaced.
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        await rename(building, dir);
      }
    }
  } finally {
    await rm(building, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => undefined,
    );
  }
  await sweep(root, key);
  return dir;
}

export interface JobProfile {
  profile: string;
  javaSettings: string;
}

/**
 * A fresh profile for one conversion, in `jobDir`: a copy of the template, or
 * (with no template) one set up here. Deleted with `jobDir`.
 */
export async function profileFor(
  soffice: string,
  jobDir: string,
  run: RunOffice,
): Promise<JobProfile> {
  const paths = { profile: join(jobDir, PROFILE), javaSettings: join(jobDir, JAVA) };
  const source = await template(soffice, run);
  if (source) {
    try {
      await cp(join(source, PROFILE), paths.profile, { recursive: true });
      await writeFile(paths.javaSettings, JAVA_SETTINGS_XML);
      return paths;
    } catch {
      // Deleted meanwhile (a cleaner of temporary files): set one up here instead.
      await rm(paths.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  await buildProfile(jobDir, run);
  return paths;
}
