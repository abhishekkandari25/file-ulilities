import { z } from 'zod';
import { ADDON_IDS, type AddonId } from '@shared/addons';
import { binFolderName } from '@shared/platform';
import { FFMPEG_FEATURE_QUERIES, FFMPEG_FEATURES, parseFfmpegFeatures } from '@shared/tools/video';
import generated from './catalog.json';
import { libreOfficeDirs, resolveLibreOffice, type ResolvedProgram } from './libreoffice';

type PlatformKey = 'darwin' | 'win32' | 'other';

/** One program of an add-on, and how to ask it what it is. */
export interface ProgramSpec {
  /** Its name, which is also its file name (plus `.exe` on Windows). */
  name: string;
  /** Its file name everywhere but on Windows, where its makers call it something else there. */
  unixName?: string;
  /** Arguments that make it print its version and exit. */
  versionArgs: readonly string[];
  /** Matches that output; the first group is the version. */
  versionPattern: RegExp;
  /** What messages call it, when people know it by another name than its file's. */
  displayName?: string;
}

export interface AddonDefinition {
  id: AddonId;
  title: string;
  summary: string;
  /** Which tools use it, and for what, in a sentence. */
  usedBy: string;
  licence: string;
  licenceNote: string;
  /** The first program is the main one: its version is the add-on's. */
  programs: readonly ProgramSpec[];
  /**
   * The oldest version of the main program that is accepted, when older ones
   * are not safe to hand a stranger's file to.
   */
  minVersion?: string;
  /** How to get it without this app; `other` is every system but these two. */
  ownHint: Record<PlatformKey, string>;
  /**
   * Folders its installers put it in, looked in before the PATH. A Mac app
   * started from the Finder is not given the shell's PATH, so Homebrew's and
   * MacPorts' folders are on it only when listed here.
   */
  knownDirs?: Partial<Record<PlatformKey, readonly string[] | (() => readonly string[])>>;
  /**
   * The program to run for the file the user chose (or that was found), when
   * that is not simply the file itself, or why it cannot be used. For a
   * program whose launcher starts the real one as a child: Cancel stops what
   * it started, so it must start the real one.
   */
  resolveOwn?(picked: string, platform: NodeJS.Platform): ResolvedProgram;
  /**
   * Set when the user's own copy is the only way to get it, on every system:
   * why there is nothing to download or import (see `AddonInfo.ownOnly`).
   */
  ownOnly?: string;
  /**
   * How to ask the main program what it can do, beyond running: the
   * arguments of each question, and what the answers add up to (null when
   * they could not be read). Asked after the version, and never in the way:
   * an add-on whose answers cannot be read is installed all the same.
   */
  features?: {
    queries: readonly (readonly string[])[];
    parse(outputs: readonly string[]): string[] | null;
    /**
     * Every name `parse` can report. An answer recorded while this list was
     * different is out of date: a name added since would read as missing.
     */
    asks: readonly string[];
  };
}

const SEPARATE_PROGRAM =
  'A separate program with its own licence. This app runs it; it is not part of the app, which stays MIT.';

export const ADDONS: Record<AddonId, AddonDefinition> = {
  ffmpeg: {
    id: 'ffmpeg',
    title: 'Media engine (ffmpeg)',
    summary: 'Reads and writes nearly every video and audio format.',
    usedBy: 'Needed by the Video and Audio tools.',
    licence: 'GPL version 3 or later',
    licenceNote: SEPARATE_PROGRAM,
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
    // Homebrew's plain "ffmpeg" lacks zimg, so it cannot turn HDR into
    // standard-range H.264; "ffmpeg-full" has everything the Video tool uses.
    ownHint: {
      darwin: 'For example with Homebrew: brew install ffmpeg-full',
      win32: 'For example with winget: winget install ffmpeg',
      other: 'For example with your package manager: sudo apt install ffmpeg',
    },
    // ffmpeg-full is "keg-only": Homebrew keeps it out of its bin folder, so
    // it is looked for where it is, and first, being the fuller copy.
    knownDirs: {
      darwin: [
        '/opt/homebrew/opt/ffmpeg-full/bin',
        '/usr/local/opt/ffmpeg-full/bin',
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/opt/local/bin',
      ],
    },
    features: {
      queries: FFMPEG_FEATURE_QUERIES,
      parse: parseFfmpegFeatures,
      asks: FFMPEG_FEATURES,
    },
  },
  '7zip': {
    id: '7zip',
    title: 'Archive engine (7-Zip)',
    summary: 'Opens RAR, 7z and other archives.',
    usedBy: 'Unlock needs it for RAR and 7z; Archives needs it to extract anything but a ZIP.',
    licence: 'GNU LGPL, with a restriction on its RAR code',
    licenceNote: SEPARATE_PROGRAM,
    // `7z i` lists what the program can do. Its first line must be that of the
    // full 7-Zip (the reduced 7za and 7zr, and the old p7zip, introduce
    // themselves differently), and the RAR decoder (codec 40305) must be in
    // the list: some packaged copies are built without it. They still name
    // RAR among their formats and can list such an archive, but not unpack it,
    // and would leave Unlock promising a kind of file it could not open.
    programs: [
      {
        name: '7z',
        unixName: '7zz',
        versionArgs: ['i'],
        versionPattern:
          /^7-Zip (?:\(z\) )?(\d+\.\d+) [^\n]*Igor Pavlov[\s\S]*?^[ \dA-Z]*D +40305 +Rar5\s*$/m,
      },
    ],
    // Unlock unpacks archives from anywhere. Versions before this one could be
    // made to write outside the folder they were unpacking into.
    minVersion: '25.01',
    ownHint: {
      darwin:
        'For example the build from 7-zip.org; the copy Homebrew installs cannot unpack RAR and is not accepted',
      win32: 'For example with winget: winget install 7zip.7zip',
      other:
        'For example the build from 7-zip.org; a packaged copy may be unable to unpack RAR, and is then not accepted',
    },
  },
  libreoffice: {
    id: 'libreoffice',
    title: 'Office engine (LibreOffice)',
    summary: 'Reads Word, PowerPoint and OpenDocument files.',
    usedBy: 'Needed by Office → PDF on the PDF page.',
    licence: 'Mozilla Public License 2.0',
    licenceNote: SEPARATE_PROGRAM,
    // soffice.bin prints this to a pipe on every system, without starting
    // anything else or touching a profile ("LibreOffice 26.8.3.2 <build id>",
    // or "LibreOffice 7.3.7.2 30(Build:2)" from a Linux distribution). The
    // launcher soffice.exe prints nothing at all on Windows, which is one
    // reason the program itself is what is recorded (see `resolveOwn`).
    programs: [
      {
        name: 'soffice',
        displayName: 'LibreOffice',
        versionArgs: ['--version'],
        versionPattern: /^LibreOffice(?:Dev)? (\d+(?:\.\d+){1,3})\b/m,
      },
    ],
    // It is handed documents from anywhere. Versions before this one have
    // published flaws that a document can use as it is opened: running code
    // through form controls and Basic libraries, macros run from HTML events,
    // and linked pictures, files and media fetched or copied in without
    // asking (libreoffice.org/about-us/security/advisories, Nov 2026). The
    // older 26.2 series lacks several of the fixes, so it is not enough.
    minVersion: '26.8.3',
    ownHint: {
      darwin: 'For example from libreoffice.org, or with Homebrew: brew install --cask libreoffice',
      win32:
        'For example from libreoffice.org, or with winget: winget install TheDocumentFoundation.LibreOffice',
      other:
        'For example from libreoffice.org: a distribution’s own package is often older than needed, and the Snap and Flatpak packages cannot be used',
    },
    ownOnly:
      'LibreOffice is about 350 MB, too large for this app to download and keep for you, so there is no download here. Version 26.8.3 or newer is needed.',
    knownDirs: {
      win32: () => libreOfficeDirs('win32'),
      darwin: () => libreOfficeDirs('darwin'),
      other: () => libreOfficeDirs('linux'),
    },
    resolveOwn: resolveLibreOffice,
  },
};

export const programFileName = (name: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? `${name}.exe` : name;

/** What a program is called on one system, without any extension. */
export const programNameOn = (spec: ProgramSpec, platform: NodeJS.Platform): string =>
  platform === 'win32' ? spec.name : (spec.unixName ?? spec.name);

/** The file name of a program on one system. */
export const fileNameOf = (spec: ProgramSpec, platform: NodeJS.Platform): string =>
  programFileName(programNameOn(spec, platform), platform);

/** Whether dotted version `a` is older than `b` ("9.10" is newer than "9.9"). */
export function isOlderVersion(a: string, b: string): boolean {
  const parts = (version: string): number[] =>
    version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

const platformKey = (platform: NodeJS.Platform): PlatformKey =>
  platform === 'darwin' || platform === 'win32' ? platform : 'other';

/** How to get an add-on without this app, for systems with no download on offer. */
export function ownHint(id: AddonId, platform: NodeJS.Platform): string {
  return ADDONS[id].ownHint[platformKey(platform)];
}

/** The folders an add-on's installers put it in on one system, if any are known. */
export function knownDirsOf(
  definition: AddonDefinition,
  platform: NodeJS.Platform,
): readonly string[] {
  const dirs = definition.knownDirs?.[platformKey(platform)] ?? [];
  return typeof dirs === 'function' ? dirs() : dirs;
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

// Partial: an add-on with no pinned download at all is still an add-on, got
// by importing a file or using one's own copy.
const CatalogSchema = z.partialRecord(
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

/**
 * Throws at start-up if the generated file is malformed, rather than at
 * download time. The same file pins data add-ons, which have a schema of
 * their own (see `data-packs.ts`).
 */
export const CATALOG: Catalog = CatalogSchema.parse(
  Object.fromEntries(
    Object.entries(generated).filter(([key]) => (ADDON_IDS as readonly string[]).includes(key)),
  ),
);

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
