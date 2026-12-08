/**
 * The languages text can be read in (OCR), by their Tesseract codes. Each is
 * one file of Tesseract's "fast" language data; English ships with the app,
 * the others are add-ons (see `data-packs.ts`).
 *
 * This file must stay free of runtime imports: it is shared with the
 * sandboxed window.
 */

/** The one language that ships inside the app, so reading works offline from the start. */
export const BUNDLED_LANGUAGE = 'eng';

/**
 * The file that lets OCR turn pages the right way up. Same source as the
 * languages, but not a language: it is never offered as one.
 */
export const ORIENTATION_DATA = 'osd';

/** Code → name, in British English. Variants say what sets them apart in brackets. */
export const OCR_LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  afr: 'Afrikaans',
  amh: 'Amharic',
  ara: 'Arabic',
  asm: 'Assamese',
  aze: 'Azerbaijani',
  aze_cyrl: 'Azerbaijani (Cyrillic)',
  bel: 'Belarusian',
  ben: 'Bengali',
  bod: 'Tibetan',
  bos: 'Bosnian',
  bre: 'Breton',
  bul: 'Bulgarian',
  cat: 'Catalan',
  ceb: 'Cebuano',
  ces: 'Czech',
  chi_sim: 'Chinese (Simplified)',
  chi_sim_vert: 'Chinese (Simplified, vertical)',
  chi_tra: 'Chinese (Traditional)',
  chi_tra_vert: 'Chinese (Traditional, vertical)',
  chr: 'Cherokee',
  cos: 'Corsican',
  cym: 'Welsh',
  dan: 'Danish',
  deu: 'German',
  deu_latf: 'German (Fraktur)',
  div: 'Dhivehi',
  dzo: 'Dzongkha',
  ell: 'Greek',
  eng: 'English',
  enm: 'English (Middle, 1100 to 1500)',
  epo: 'Esperanto',
  est: 'Estonian',
  eus: 'Basque',
  fao: 'Faroese',
  fas: 'Persian',
  fil: 'Filipino',
  fin: 'Finnish',
  fra: 'French',
  frm: 'French (Middle, 1400 to 1600)',
  fry: 'Frisian',
  gla: 'Scottish Gaelic',
  gle: 'Irish',
  glg: 'Galician',
  grc: 'Greek (Ancient)',
  guj: 'Gujarati',
  hat: 'Haitian Creole',
  heb: 'Hebrew',
  hin: 'Hindi',
  hrv: 'Croatian',
  hun: 'Hungarian',
  hye: 'Armenian',
  iku: 'Inuktitut',
  ind: 'Indonesian',
  isl: 'Icelandic',
  ita: 'Italian',
  ita_old: 'Italian (Old)',
  jav: 'Javanese',
  jpn: 'Japanese',
  jpn_vert: 'Japanese (vertical)',
  kan: 'Kannada',
  kat: 'Georgian',
  kat_old: 'Georgian (Old)',
  kaz: 'Kazakh',
  khm: 'Khmer',
  kir: 'Kyrgyz',
  kmr: 'Kurdish (Kurmanji)',
  kor: 'Korean',
  kor_vert: 'Korean (vertical)',
  lao: 'Lao',
  lat: 'Latin',
  lav: 'Latvian',
  lit: 'Lithuanian',
  ltz: 'Luxembourgish',
  mal: 'Malayalam',
  mar: 'Marathi',
  mkd: 'Macedonian',
  mlt: 'Maltese',
  mon: 'Mongolian',
  mri: 'Maori',
  msa: 'Malay',
  mya: 'Burmese',
  nep: 'Nepali',
  nld: 'Dutch',
  nor: 'Norwegian',
  oci: 'Occitan',
  ori: 'Odia',
  pan: 'Punjabi',
  pol: 'Polish',
  por: 'Portuguese',
  pus: 'Pashto',
  que: 'Quechua',
  ron: 'Romanian',
  rus: 'Russian',
  san: 'Sanskrit',
  sin: 'Sinhala',
  slk: 'Slovak',
  slv: 'Slovenian',
  snd: 'Sindhi',
  spa: 'Spanish',
  spa_old: 'Spanish (Old)',
  sqi: 'Albanian',
  srp: 'Serbian (Cyrillic)',
  srp_latn: 'Serbian (Latin)',
  sun: 'Sundanese',
  swa: 'Swahili',
  swe: 'Swedish',
  syr: 'Syriac',
  tam: 'Tamil',
  tat: 'Tatar',
  tel: 'Telugu',
  tgk: 'Tajik',
  tha: 'Thai',
  tir: 'Tigrinya',
  ton: 'Tongan',
  tur: 'Turkish',
  uig: 'Uyghur',
  ukr: 'Ukrainian',
  urd: 'Urdu',
  uzb: 'Uzbek',
  uzb_cyrl: 'Uzbek (Cyrillic)',
  vie: 'Vietnamese',
  yid: 'Yiddish',
  yor: 'Yoruba',
};

/** A language's name, or its code when the app has no name for it. */
export const languageName = (code: string): string => OCR_LANGUAGE_NAMES[code] ?? code;

/** "English", "English and German", "English, German and French". */
export function languageList(codes: readonly string[]): string {
  const names = codes.map(languageName);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The shape of a language code: Tesseract's own, which is also the data file's name. */
export const LANGUAGE_CODE_PATTERN = /^[a-z]{3}(?:_[a-z]{3,4}){0,2}$/;
