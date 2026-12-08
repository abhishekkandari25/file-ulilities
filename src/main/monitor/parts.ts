import type { MonitorPart, MonitorPartKind } from '@shared/monitor';
import { getTool, type ToolId } from '@shared/tools';

// Plain names for the processes the app is made of, and how they are added
// up into rows. Pure, so the wording can be tested.

/** Tools by the name the side bar gives their page (both archive tools live under Archives). */
const TOOL_NAMES: Partial<Record<ToolId, string>> = {
  images: 'Images',
  'images-to-pdf': 'Images to PDF',
  unlock: 'Unlock',
  protect: 'Protect',
  watermark: 'Watermark',
  'pdf-compress': 'PDF Compress',
  'pdf-merge': 'PDF Merge',
  'pdf-pages': 'PDF Pages',
  'pdf-to-images': 'PDF to Images',
  'office-to-pdf': 'Office to PDF',
  video: 'Video',
  'video-join': 'Video Join',
  'archive-create': 'Archives',
  'archive-extract': 'Archives',
  audio: 'Audio',
  spreadsheets: 'Spreadsheets',
};

export function toolName(toolId: ToolId): string {
  return TOOL_NAMES[toolId] ?? getTool(toolId)?.title ?? toolId;
}

/** Command-line programs by the name people know them by. */
const PROGRAM_NAMES: Record<string, string> = {
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffprobe',
  '7z': '7-Zip',
  '7za': '7-Zip',
  '7zr': '7-Zip',
  '7zz': '7-Zip',
  qpdf: 'qpdf',
  // What is run is LibreOffice's program itself, not its launcher.
  'soffice.bin': 'LibreOffice',
  soffice: 'LibreOffice',
};

/** "C:\…\ffmpeg.exe" or "ffmpeg.exe" → "ffmpeg"; "7zz" → "7-Zip". */
export function programName(program: string | undefined): string {
  if (!program) return 'Helper program';
  const base = program
    .split(/[\\/]/)
    .pop()!
    .replace(/\.exe$/i, '');
  const known = PROGRAM_NAMES[base.toLowerCase()];
  if (known) return known;
  // Anything else is shown as it is, within reason.
  const plain = base.replace(/[^\w.+-]/g, '').slice(0, 40);
  return plain || 'Helper program';
}

export function workerLabel(toolId: ToolId | null): string {
  return toolId ? `Working on ${toolName(toolId)}` : 'Idle worker';
}

export function helperLabel(program: string | undefined, toolId: ToolId | null): string {
  const name = programName(program);
  return toolId ? `${name} for ${toolName(toolId)}` : name;
}

/** Process types as `app.getAppMetrics()` gives them. */
export type AppProcessType = string;

export interface AppProcessContext {
  /** The renderer process of the app's window. */
  windowPid: number | null;
  /** Worker processes of the pool, by pid: the tool each is working for, or null when idle. */
  workers: ReadonlyMap<number, ToolId | null>;
}

/** Which row an Electron process belongs to. */
export function classifyAppProcess(
  type: AppProcessType,
  pid: number,
  context: AppProcessContext,
): { kind: MonitorPartKind; label: string } {
  if (context.workers.has(pid)) {
    return { kind: 'worker', label: workerLabel(context.workers.get(pid) ?? null) };
  }
  switch (type) {
    case 'Browser':
      return { kind: 'core', label: 'App core' };
    case 'Tab':
      return pid === context.windowPid
        ? { kind: 'window', label: 'This window' }
        : { kind: 'window', label: 'Other page' };
    case 'GPU':
      return { kind: 'graphics', label: 'Graphics' };
    default:
      // Chromium's own helpers: its network and storage services, and on
      // Linux the zygote that starts the others.
      return { kind: 'services', label: 'Background services' };
  }
}

/** One measured process, already named. */
export interface MeasuredProcess {
  kind: MonitorPartKind;
  label: string;
  cpuPercent: number | null;
  memoryBytes: number;
}

const KIND_ORDER: Record<MonitorPartKind, number> = {
  window: 0,
  core: 1,
  graphics: 2,
  worker: 3,
  helper: 4,
  services: 5,
};

/**
 * Adds up processes with the same name into one row (two idle workers are
 * "Idle worker", twice), then sorts by processor use, memory, and a fixed
 * order of kinds so that rows do not swap places on a tie.
 */
export function groupParts(processes: readonly MeasuredProcess[]): MonitorPart[] {
  const rows = new Map<string, MonitorPart>();
  for (const item of processes) {
    const id = `${item.kind}:${item.label}`;
    const row = rows.get(id);
    if (!row) {
      rows.set(id, {
        id,
        kind: item.kind,
        label: item.label,
        count: 1,
        cpuPercent: item.cpuPercent,
        memoryBytes: item.memoryBytes,
      });
      continue;
    }
    row.count += 1;
    row.memoryBytes += item.memoryBytes;
    if (item.cpuPercent !== null) row.cpuPercent = (row.cpuPercent ?? 0) + item.cpuPercent;
  }
  // Ranked as the panel shows them (one decimal under 10%, whole percents
  // above), so that the column reads sorted; equal figures do not swap places.
  const cpuRank = (row: MonitorPart): number => {
    const cpu = row.cpuPercent;
    if (cpu === null) return -1;
    return cpu < 9.95 ? Math.round(cpu * 10) / 10 : Math.round(cpu);
  };
  return [...rows.values()].sort(
    (a, b) =>
      cpuRank(b) - cpuRank(a) ||
      b.memoryBytes - a.memoryBytes ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.label.localeCompare(b.label),
  );
}
