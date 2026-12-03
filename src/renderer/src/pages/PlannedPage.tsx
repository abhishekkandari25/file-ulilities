import type { LucideIcon } from 'lucide-react';
import { PageHeader } from '../app/PageHeader';
import type { PageId } from '../app/nav';

interface Planned {
  title: string;
  subtitle: string;
  points: string[];
  note?: string;
}

const PLANNED: Partial<Record<PageId, Planned>> = {
  unlock: {
    title: 'Unlock',
    subtitle: 'Remove a password you already know from PDFs, Office files and ZIP archives.',
    points: [
      'One password, or a list that lives only in memory for the session and is never saved.',
      'A clear result per file: Unlocked, Invalid password, Not encrypted, or Unsupported.',
      'Writes a password-free copy; the protected original stays as it is.',
    ],
    note: 'This tool will remove protection only when you supply the password. It does not guess, recover or crack passwords.',
  },
  'pdf-compress': {
    title: 'PDF Compress',
    subtitle: 'Shrink PDFs with Light, Medium and Aggressive presets.',
    points: [
      'Light re-packs the file without touching its content.',
      'Medium and Aggressive also downsample and re-encode embedded images.',
      'Before and after sizes for every file; outputs that come out larger are skipped.',
    ],
  },
  video: {
    title: 'Video',
    subtitle: 'Compress and convert MP4, MOV and MKV in bulk.',
    points: [
      'Compression presets, resolution caps, codec and container conversion, aspect-ratio crop.',
      'Runs on ffmpeg, which is installed separately from the Add-Ons page.',
    ],
  },
  audio: {
    title: 'Audio',
    subtitle: 'Trim, convert and normalise MP3, AAC/M4A, WAV and OGG/Opus in bulk.',
    points: [
      'Trim by start and end time, convert formats, choose a bitrate.',
      'Optional loudness normalisation.',
      'Runs on ffmpeg, which is installed separately from the Add-Ons page.',
    ],
  },
};

/** Placeholder for a tool whose engine has not been built yet. */
export function PlannedPage({ page, icon: Icon }: { page: PageId; icon: LucideIcon }) {
  const planned = PLANNED[page];
  if (!planned) return null;
  return (
    <>
      <PageHeader title={planned.title} subtitle={planned.subtitle} />
      <div className="flex min-h-0 flex-1 items-center justify-center bg-panel p-8">
        <div className="w-full max-w-lg">
          <Icon size={28} className="text-faint" aria-hidden />
          <h2 className="mt-3 text-[15px] font-semibold">Not available yet</h2>
          <p className="mt-1 text-[13px] text-muted">
            This tool is planned and will use the same queue you see under Images.
          </p>
          <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[13px] text-fg">
            {planned.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          {planned.note && (
            <p className="mt-4 rounded-md bg-sunken px-3 py-2 text-[12.5px] text-muted">
              {planned.note}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
