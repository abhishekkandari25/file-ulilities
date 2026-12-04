import { existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddonPrograms } from '@shared/addons';
import { binFolderName } from '@shared/platform';
import { exec } from '../../src/engine/lib/exec';
import { ADDONS, CATALOG, fileNameOf } from '../../src/main/addons/definitions';
import { extractArchive } from '../../src/main/addons/extract';

// The real ffmpeg, for the tests of the Video tool.
//
// It is an add-on, so it is not in the repository. The tests use the very file
// the app would download: `node scripts/build-addon-mirror.mjs --addon=ffmpeg`
// leaves it in release-addons/. Without it they are skipped.

const target = CATALOG.ffmpeg?.targets[binFolderName(process.platform, process.arch)];

/** The mirror file holding ffmpeg for this machine, or null if it has not been made. */
export const FFMPEG_FILE: string | null = (() => {
  const pinned = CATALOG.ffmpeg;
  if (!pinned || !target) return null;
  const file = join(process.cwd(), 'release-addons', pinned.release, target.file);
  return existsSync(file) ? file : null;
})();

let installing: Promise<AddonPrograms> | undefined;

/**
 * Unpacks that file once per machine (it is large) into a folder named after
 * its fingerprint, and returns the add-on as a task would get it.
 */
export function installFfmpeg(): Promise<AddonPrograms> {
  installing ??= (async () => {
    const home = join(tmpdir(), `fu-test-ffmpeg-${target!.sha256.slice(0, 12)}`);
    const programs = ADDONS.ffmpeg.programs;
    const find = (spec: (typeof programs)[number]): string =>
      join(home, 'bin', fileNameOf(spec, process.platform));
    if (!programs.every((spec) => existsSync(find(spec)))) {
      // Unpacked beside, then moved into place, so that test files running
      // at the same time never see half of it.
      const staging = `${home}.${process.pid}.${Date.now()}`;
      await mkdir(staging, { recursive: true });
      const { files } = await extractArchive(FFMPEG_FILE!, staging, new AbortController().signal);
      const main = files.find((file) => /(^|\/)bin\/ffmpeg(\.exe)?$/.test(file));
      if (!main) throw new Error(`ffmpeg is not in ${FFMPEG_FILE}`);
      const root = join(staging, ...main.split('/').slice(0, -2));
      try {
        await rename(root, home);
      } catch {
        // Another test file got there first.
      }
      await rm(staging, { recursive: true, force: true });
    }
    const found = Object.fromEntries(programs.map((spec) => [spec.name, find(spec)]));
    if (process.platform !== 'win32') {
      for (const path of Object.values(found)) await chmod(path, 0o755);
    }
    return { ffmpeg: found };
  })();
  return installing;
}

/**
 * Makes a test clip with ffmpeg's own pattern and tone generators. `extra`
 * goes between the inputs and the output, e.g. codec or metadata options.
 */
export async function makeClip(
  ffmpeg: string,
  output: string,
  options: {
    seconds?: number;
    size?: string;
    rate?: number;
    audio?: boolean;
    extra?: readonly string[];
  } = {},
): Promise<void> {
  const { seconds = 2, size = '320x240', rate = 25, audio = true, extra = [] } = options;
  const args = [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=duration=${seconds}:size=${size}:rate=${rate}`,
  ];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`);
  args.push(...extra, output);
  const result = await exec(ffmpeg, args);
  if (result.code !== 0) throw new Error(`making ${output} failed: ${result.stderr}`);
}

export interface ProbedStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  color_transfer?: string;
  channels?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

/** What ffprobe says about a file, for checking a copy. */
export async function probe(
  ffprobe: string,
  path: string,
): Promise<{
  format: { format_name: string; duration: string; tags?: Record<string, string> };
  streams: ProbedStream[];
}> {
  const result = await exec(ffprobe, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    path,
  ]);
  if (result.code !== 0) throw new Error(`ffprobe ${path} failed: ${result.stderr}`);
  return JSON.parse(result.stdout) as never;
}
