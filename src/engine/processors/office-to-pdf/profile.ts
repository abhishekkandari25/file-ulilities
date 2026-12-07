import { pathToFileURL } from 'node:url';

// LibreOffice keeps everything it remembers in a "user profile" folder. Every
// conversion here runs in a private, throwaway one, never the user's own: the
// user's settings, recent files and trusted folders are never read or changed,
// and LibreOffice can be open on the same computer at the same time (two
// copies of LibreOffice never share a profile, so they never meet).
//
// The private profile also holds the settings that make it safe to hand
// LibreOffice a stranger's file. They are written into
// `user/registrymodifications.xcu`, where LibreOffice keeps a user's choices,
// before LibreOffice first starts in it.

/**
 * Bump when the settings below change: profiles prepared with other settings
 * (see `template.ts`) are then not reused.
 */
export const PROFILE_SEED_VERSION = 1;

type SettingValue = boolean | number | string | { list: readonly string[] };

export interface ProfileSetting {
  /** The group, as LibreOffice's configuration names it. */
  path: string;
  name: string;
  value: SettingValue;
}

const SCRIPTING = '/org.openoffice.Office.Common/Security/Scripting';
const INET = '/org.openoffice.Inet/Settings';

/**
 * Where web requests are sent instead of the web: port 9 of this computer,
 * the "discard" port, where nothing listens on an ordinary computer. A request
 * sent there fails at once, without leaving the computer.
 */
export const BLACK_HOLE = { host: '127.0.0.1', port: 9 } as const;

export const PROFILE_SETTINGS: readonly ProfileSetting[] = [
  // Macros. A conversion from the command line already loads documents with
  // macros switched off; these make sure of it from the profile's side too.
  // 3 is "very high": only macros from trusted folders, and there are none.
  { path: SCRIPTING, name: 'MacroSecurityLevel', value: 3 },
  { path: SCRIPTING, name: 'DisableMacrosExecution', value: true },
  { path: SCRIPTING, name: 'SecureURL', value: { list: [] } },
  { path: SCRIPTING, name: 'BlockUntrustedRefererLinks', value: true },

  // Linked content (pictures, sections, objects that live in other files) is
  // never updated as a document opens. Writer counts 0 as "never", Calc 1.
  { path: '/org.openoffice.Office.Writer/Content/Update', name: 'Link', value: 0 },
  { path: '/org.openoffice.Office.Calc/Content/Update', name: 'Link', value: 1 },

  // Some linked pictures are fetched all the same (a paragraph's background,
  // a presentation's pictures, a document's template). Every web address goes
  // through a "proxy" that is nowhere, so nothing reaches the network, and
  // nothing is exempt from it.
  { path: INET, name: 'ooInetProxyType', value: 1 },
  { path: INET, name: 'ooInetNoProxy', value: '' },
  { path: INET, name: 'ooInetHTTPProxyName', value: BLACK_HOLE.host },
  { path: INET, name: 'ooInetHTTPProxyPort', value: BLACK_HOLE.port },
  { path: INET, name: 'ooInetHTTPSProxyName', value: BLACK_HOLE.host },
  { path: INET, name: 'ooInetHTTPSProxyPort', value: BLACK_HOLE.port },
  { path: INET, name: 'ooInetFTPProxyName', value: BLACK_HOLE.host },
  { path: INET, name: 'ooInetFTPProxyPort', value: BLACK_HOLE.port },

  // A document's own printer settings are not loaded (they can name a
  // printer on another computer); the PDF is laid out on the default paper.
  { path: '/org.openoffice.Office.Common/Save/Document', name: 'LoadPrinter', value: false },
  // Nothing that reaches outside: no update checks, no crash reports, and no
  // graphics-card code (OpenCL), which is tested on first start.
  {
    path: "/org.openoffice.Office.Jobs/Jobs/org.openoffice.Office.Jobs:Job['UpdateCheck']/Arguments",
    name: 'AutoCheckEnabled',
    value: false,
  },
  { path: '/org.openoffice.Office.Common/Misc', name: 'CrashReport', value: false },
  { path: '/org.openoffice.Office.Common/Misc', name: 'UseOpenCL', value: false },
];

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const typeOf = (value: SettingValue): string =>
  typeof value === 'boolean'
    ? 'xs:boolean'
    : typeof value === 'number'
      ? 'xs:int'
      : typeof value === 'string'
        ? 'xs:string'
        : 'oor:string-list';

function valueXml(value: SettingValue): string {
  if (typeof value === 'object') {
    // The separator is named, so that an item may hold spaces.
    return value.list.length === 0
      ? '<value/>'
      : `<value oor:separator="|">${value.list.map(escapeXml).join('|')}</value>`;
  }
  return `<value>${escapeXml(String(value))}</value>`;
}

/** One setting as LibreOffice writes it into `registrymodifications.xcu`. */
export function settingXml({ path, name, value }: ProfileSetting): string {
  return (
    `<item oor:path="${escapeXml(path)}">` +
    `<prop oor:name="${escapeXml(name)}" oor:op="fuse" oor:type="${typeOf(value)}">` +
    `${valueXml(value)}</prop></item>`
  );
}

const XCU_HEAD =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n';
const XCU_TAIL = '</oor:items>';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `registrymodifications.xcu` with these settings in it: a new file when there
 * is none (or it is unreadable), else the one LibreOffice wrote with any value
 * it holds for these settings taken out and these put at the end, where they
 * win.
 */
export function withProfileSettings(
  existing: string | null,
  settings: readonly ProfileSetting[] = PROFILE_SETTINGS,
): string {
  const ours = settings.map(settingXml).join('\n');
  const end = existing?.lastIndexOf(XCU_TAIL) ?? -1;
  if (existing === null || end < 0 || !existing.includes('<oor:items')) {
    return `${XCU_HEAD}${ours}\n${XCU_TAIL}\n`;
  }
  let kept = existing.slice(0, end);
  for (const { path, name } of settings) {
    const item = new RegExp(
      `<item oor:path="${escapeRegExp(escapeXml(path))}">\\s*<prop oor:name="${escapeRegExp(name)}"[^>]*?(?:/>|>[\\s\\S]*?</prop>)\\s*</item>\\s*`,
      'g',
    );
    kept = kept.replace(item, '');
  }
  return `${kept}${ours}\n${XCU_TAIL}\n`;
}

/**
 * Java, which some of LibreOffice uses (some database and scripting parts),
 * is switched off for the conversion. This is the file LibreOffice reads that
 * from; it is given its own path with `UNO_JAVA_JFW_USER_DATA`.
 */
export const JAVA_SETTINGS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
  '<java xmlns="http://openoffice.org/2004/java/framework/1.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n' +
  '<enabled xsi:nil="false">false</enabled>\n' +
  '<userClassPath xsi:nil="true"/>\n' +
  '<vmParameters xsi:nil="true"/>\n' +
  '<jreLocations xsi:nil="true"/>\n' +
  '<javaInfo xsi:nil="true"/>\n' +
  '</java>\n';

/** A folder's or file's address as LibreOffice takes it in `-env:` settings. */
export const fileUrl = (path: string): string => pathToFileURL(path).href;

export interface ConvertPaths {
  /** The private profile folder. */
  profile: string;
  /** The Java settings file (`JAVA_SETTINGS_XML`). */
  javaSettings: string;
  /** Where the PDF is written; private too. */
  outDir: string;
  input: string;
}

/**
 * The arguments of one conversion. No shell is involved and each is its own
 * argument, so no file name is ever read as anything else.
 *
 * - `--headless`: no window, and nothing can ask a question and wait.
 * - `--norestore`: no "recover documents" after a crash.
 * - `--nolockcheck`: the private copy is never locked by anyone else.
 * - `--nodefault`, `--nologo`: no empty document, no splash screen.
 */
export function convertArgs({ profile, javaSettings, outDir, input }: ConvertPaths): string[] {
  return [
    `-env:UserInstallation=${fileUrl(profile)}`,
    `-env:UNO_JAVA_JFW_USER_DATA=${fileUrl(javaSettings)}`,
    '--headless',
    '--norestore',
    '--nolockcheck',
    '--nodefault',
    '--nologo',
    '--convert-to',
    'pdf',
    '--outdir',
    outDir,
    input,
  ];
}

/**
 * The exit code with which LibreOffice asks to be started again: it does so
 * the first time it starts in a new profile, having set the profile up.
 */
export const RESTART_EXIT_CODE = 81;
