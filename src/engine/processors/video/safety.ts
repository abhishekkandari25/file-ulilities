import { resolve } from 'node:path';

/**
 * Demuxers a dropped file may be read with: MP4/MOV/3GP, Matroska/WebM, AVI,
 * WMV, MPEG transport and program streams, and FLV.
 *
 * ffmpeg picks a demuxer from the file's content, not its name, and some of
 * its demuxers follow references: a "video" that is really an HLS playlist or
 * a concat list makes ffmpeg read other files, or go online, and put what it
 * finds into the output. Nothing outside this list is ever opened.
 */
export const DEMUXER_WHITELIST = 'mov,matroska,avi,asf,mpegts,mpeg,flv';

/** Placed before every input: the demuxers above, and plain local files only. */
export const INPUT_GUARDS: readonly string[] = [
  '-format_whitelist',
  DEMUXER_WHITELIST,
  '-protocol_whitelist',
  'file',
];

/**
 * A path as ffmpeg must be given it. Absolute, so that it never starts with
 * "-" and is never read as an option, and with an explicit `file:` so that a
 * name like "concat:a|b" or "http:x" is never read as a protocol.
 */
export function inputUrl(path: string): string {
  return `file:${resolve(path)}`;
}

export const outputUrl = inputUrl;
