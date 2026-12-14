import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { binFolderName } from '../src/shared/platform';

// Shared by every spec: how the app is started, and where its bundled
// command-line engines are.
//
// Set FILE_UTILS_E2E_EXECUTABLE to a packaged executable to run the suites
// against it. That build must keep the inspector fuse on, or Playwright cannot
// attach: `npm run package -- -c.electronFuses.enableNodeCliInspectArguments=true`.

export const projectRoot = resolve(__dirname, '..');
const packagedExecutable = process.env.FILE_UTILS_E2E_EXECUTABLE;

export interface Launched {
  app: ElectronApplication;
  page: Page;
  /** The throwaway profile folder the app is using. */
  profile: string;
}

/**
 * Starts the built app on a throwaway profile inside `dir`, for packaged
 * builds too. Without that the suite would read, and its option-changing
 * tests would overwrite, the real settings of whoever runs it. `extraEnv` is
 * added to the app's environment.
 *
 * A new profile starts with tours turned off: a tool's tour would otherwise
 * open, over the tool, the first time each spec went to it. `tours: true`
 * leaves the profile as a new user has it.
 */
export async function launchApp(
  dir: string,
  extraEnv: Record<string, string> = {},
  { tours = false }: { tours?: boolean } = {},
): Promise<Launched> {
  // Never the dev server: these suites test the built app.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value;
  }
  Object.assign(env, extraEnv);
  const profile = join(dir, 'profile');
  const settings = join(profile, 'settings.json');
  if (!tours && !existsSync(settings)) {
    await mkdir(profile, { recursive: true });
    await writeFile(settings, JSON.stringify({ autoTours: false }));
  }
  const profileArg = `--user-data-dir=${profile}`;
  const app = await electron.launch(
    packagedExecutable
      ? { executablePath: packagedExecutable, args: [profileArg], env }
      : { args: ['.', profileArg], cwd: projectRoot, env },
  );
  const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  if (resolve(userData).toLowerCase() !== resolve(profile).toLowerCase()) {
    await app.close();
    throw new Error(`Refusing to run against a real profile: ${userData}`);
  }
  return { app, page: await app.firstWindow(), profile };
}

const run = promisify(execFile);

/** Runs the bundled qpdf (fetched by `npm install`) and returns its exit code. */
export async function qpdf(...args: string[]): Promise<{ code: number; stdout: string }> {
  const file = join(
    projectRoot,
    'resources',
    'bin',
    binFolderName(process.platform, process.arch),
    'qpdf',
    'bin',
    process.platform === 'win32' ? 'qpdf.exe' : 'qpdf',
  );
  try {
    const { stdout } = await run(file, args, { windowsHide: true });
    return { code: 0, stdout };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: string };
    if (typeof failed.code !== 'number') throw error;
    return { code: failed.code, stdout: failed.stdout ?? '' };
  }
}
