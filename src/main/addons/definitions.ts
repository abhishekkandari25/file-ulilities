import { z } from 'zod';
import { ADDON_IDS, type AddonId } from '@shared/addons';
import { binFolderName } from '@shared/platform';
import generated from './catalog.json';

/** One program of an add-on, and how to ask it what it is. */
export interface ProgramSpec {
  /** Its name, which is also its file name (plus `.exe` on Windows). */
  name: string;
  /** Arguments that make it print its version and exit. */
  versionArgs: readonly string[];
  /** Matches that output; the first group is the version. */
  versionPattern: RegExp;
}

export interface AddonDefinition {
  id: AddonId;
  title: string;
  summary: string;
  usedBy: string;
  licence: string;
  licenceNote: string;
  /** The first program is the main one: its version is the add-on's. */
  programs: readonly ProgramSpec[];
}

export const ADDONS: Record<AddonId, AddonDefinition> = {
  ffmpeg: {
    id: 'ffmpeg',
    title: 'Media engine (ffmpeg)',
    summary: 'Reads and writes nearly every video and audio format.',
    usedBy: 'Video and Audio',
    licence: 'GPL version 3 or later',
    licenceNote:
      'A separate program with its own licence. This app runs it; it is not part of the app, which stays MIT.',
    // The whole first line of the banner is asked for, not just its opening
    // words: some programs introduce themselves by whatever name they were
    // started under, and would pass for ffmpeg if renamed. (This is a check
    // that the right program is there and runs, not a proof of where it came
    // from; the fingerprint is that.)
    programs: [
      {
        name: 'ffmpeg',
        versionArgs: ['-version'],
        versionPattern: /^ffmpeg version (\S+) Copyright .* the FFmpeg developers/m,
      },
      {
        name: 'ffprobe',
        versionArgs: ['-version'],
        versionPattern: /^ffprobe version (\S+) Copyright .* the FFmpeg developers/m,
      },
    ],
  },
};

export const programFileName = (name: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? `${name}.exe` : name;

/** How to get an add-on without this app, for systems with no download on offer. */
export function ownHint(id: AddonId, platform: NodeJS.Platform): string {
  const name = ADDONS[id].programs[0]!.name;
  if (platform === 'darwin') return `For example with Homebrew: brew install ${name}`;
  if (platform === 'win32') return `For example with winget: winget install ${name}`;
  return `For example with your package manager: sudo apt install ${name}`;
}

// ── The pinned downloads ────────────────────────────────────────────────
//
// `catalog.json` is written by `scripts/build-addon-mirror.mjs`. It is the
// trust anchor: a download is only ever accepted when its SHA-256 equals the
// one recorded there, and that file ships inside the app. A new add-on
// version therefore means a new app release.

const TargetSchema = z.strictObject({
  file: z.string().regex(/^[\w.-]+\.zip$/),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const CatalogSchema = z.record(
  z.enum(ADDON_IDS),
  z.strictObject({
    version: z.string().min(1).max(40),
    /** Tag of the release on the mirror that holds the files. */
    release: z.string().regex(/^[\w.-]+$/),
    /** Keyed by `<os>-<arch>`, e.g. `win-x64`. */
    targets: z.record(z.string(), TargetSchema),
  }),
);

export type Catalog = z.infer<typeof CatalogSchema>;

/** Throws at start-up if the generated file is malformed, rather than at download time. */
export const CATALOG: Catalog = CatalogSchema.parse(generated);

export interface AddonTarget {
  version: string;
  url: string;
  file: string;
  bytes: number;
  sha256: string;
}

/** The pinned download of an add-on for one system, or null if none is offered. */
export function targetFor(
  id: AddonId,
  platform: NodeJS.Platform,
  arch: string,
  mirror: string,
  catalog: Catalog = CATALOG,
): AddonTarget | null {
  const entry = catalog[id];
  const target = entry?.targets[binFolderName(platform, arch)];
  if (!entry || !target) return null;
  return {
    version: entry.version,
    url: `${mirror}/${entry.release}/${target.file}`,
    file: target.file,
    bytes: target.bytes,
    sha256: target.sha256,
  };
}
