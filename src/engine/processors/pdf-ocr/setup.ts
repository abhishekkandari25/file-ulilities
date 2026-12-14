import { access } from 'node:fs/promises';
import { languageList, ORIENTATION_DATA } from '@shared/ocr-languages';
import type { JobContext } from '../../context';
import type { OcrSetup } from '../../lib/tesseract';
import type { Failure } from './common';

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * What Tesseract needs to read in `languages`, or why it cannot: a language
 * chosen earlier may have been removed since.
 */
export async function ocrSetup(
  languages: readonly string[],
  ctx: JobContext,
): Promise<OcrSetup | Failure> {
  const files = ctx.data('tessdata') ?? {};
  const missing: string[] = [];
  for (const code of languages) {
    const file = files[code];
    if (!file || !(await exists(file))) missing.push(code);
  }
  if (missing.length > 0) {
    const one = missing.length === 1;
    return {
      status: 'failed',
      code: 'addon-missing',
      detail: `${languageList(missing)} ${one ? 'is' : 'are'} no longer installed. Add ${one ? 'it' : 'them'} again on the Add-Ons page, or choose other languages.`,
    };
  }
  const orientation = files[ORIENTATION_DATA];
  return {
    languages: [...languages],
    files,
    orientation: orientation !== undefined && (await exists(orientation)),
  };
}
