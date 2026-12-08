import type { AddonState } from '@shared/addons';

// Run tags for the tools that run on ffmpeg (Video, Join and Audio): a row
// left out because of the settings or the engine is retried once either changes.

/**
 * A short fingerprint of some text (32-bit FNV-1a, as hex). Only ever compared
 * with another, to notice a change: run tags must stay short to cross to the
 * main process, and a path or a set of options can be long.
 */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Which ffmpeg a run used, as far as it matters: a row it could not do is
 * worth another go with a different copy, or the same one upgraded.
 */
export function engineKey(ffmpeg: AddonState | undefined): string {
  const installed = ffmpeg?.installed;
  if (!installed) return 'none';
  return [installed.location, installed.version, ...(installed.features ?? ['?'])].join('\n');
}

/** A run tag is "<settings>.<engine>", each as a fingerprint. */
export const settingsPartOf = (tag: string | undefined): string | undefined => tag?.split('.')[0];

/**
 * The other way out for rows this copy of ffmpeg could not do: a copy that
 * can. Nothing for the add-on's own download, which has everything.
 */
export function fullerCopyAdvice(ffmpeg: AddonState | undefined): string {
  const installed = ffmpeg?.installed;
  if (!installed || (installed.source !== 'own' && installed.verified)) return '';
  return ffmpeg.info.download !== null
    ? ' Or use the add-on’s own download, which can do it all (Add-Ons page).'
    : ' Or install a fuller ffmpeg and choose it on the Add-Ons page.';
}
