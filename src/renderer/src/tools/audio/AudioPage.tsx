import { AudioLines, PackageX, Puzzle, Scissors, VolumeX } from 'lucide-react';
import { useMemo } from 'react';
import { audioFormatUnavailable, audioManifest } from '@shared/tools/audio';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Button } from '../../components/ui';
import { useAddonsStore } from '../../store/addons';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { engineKey, fingerprint, fullerCopyAdvice, settingsPartOf } from '../video/VideoPage';
import { AudioOptionsPanel } from './AudioOptionsPanel';

registerPresenter('audio', (job) => {
  if (job.status === 'processing') return { label: 'Converting' };
  if (job.status === 'done') return { label: 'Converted', icon: AudioLines };
  switch (job.code) {
    case 'too-short':
      return { label: 'Too short', tone: 'nothing', icon: Scissors };
    case 'no-sound':
      return { label: 'No sound', tone: 'nothing', icon: VolumeX };
    case 'addon-missing':
      return { label: 'Needs add-on', tone: 'needs-you', icon: Puzzle };
    case 'encoder-missing':
      return { label: 'Not in this ffmpeg', tone: 'needs-you', icon: PackageX };
    default:
      return undefined;
  }
});

/** Left out because of the cut: worth another go once it changes. */
const SETTLED_BY_OPTIONS = new Set(['too-short']);

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Convert';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Convert ${plural(startable, 'file')}`;
};

/** Shown while ffmpeg is not installed: files can be listed, but nothing can run yet. */
function AddonNotice({ onOpenAddOns }: { onOpenAddOns(): void }) {
  return (
    <div
      role="note"
      data-testid="audio-addon-notice"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-warn-soft px-3 py-2 text-[13px]"
    >
      <Puzzle size={15} className="shrink-0 text-warn" aria-hidden />
      <span className="min-w-0 flex-1">
        Audio runs on the ffmpeg add-on, which is installed separately. Files can be added now and
        converted once it is there.
      </span>
      <Button onClick={onOpenAddOns}>Open Add-Ons</Button>
    </div>
  );
}

/** Audio: convert, take the sound out of videos, cut and even out loudness, with ffmpeg. */
export function AudioPage({ onOpenAddOns }: { onOpenAddOns(): void }) {
  const [options, setOptions] = useToolOptions(audioManifest);
  const ffmpeg = useAddonsStore((state) => state.states.ffmpeg);
  const hasEngine = Boolean(ffmpeg?.installed);
  const features = ffmpeg?.installed?.features ?? null;
  // Settings and engine as a run tag: a row left out because of either is
  // retried once it changes.
  const settings = useMemo(() => fingerprint(JSON.stringify(options)), [options]);
  const engine = fingerprint(engineKey(ffmpeg));
  const tag = `${settings}.${engine}`;
  const blocker = audioFormatUnavailable(options.format, features);

  const plan = useMemo<RunPlan>(
    () => ({
      tag,
      blocker,
      retryable: (job) =>
        (hasEngine && job.code === 'addon-missing') ||
        (job.code === 'encoder-missing' && job.ranWith !== tag) ||
        (job.code !== undefined &&
          SETTLED_BY_OPTIONS.has(job.code) &&
          settingsPartOf(job.ranWith) !== settings),
    }),
    [tag, settings, blocker, hasEngine],
  );

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'file')} left out earlier will be tried again with these settings.`,
      };
    }
    const needAddon = countByCode(stats, 'addon-missing');
    if (needAddon > 0 && !hasEngine) {
      return {
        tone: 'warn',
        text: `${plural(needAddon, 'file needs', 'files need')} the ffmpeg add-on. Install it on the Add-Ons page, then come back and try again.`,
      };
    }
    const lacking = countByCode(stats, 'encoder-missing');
    if (lacking > 0) {
      return {
        tone: 'warn',
        text: `${plural(lacking, 'file needs', 'files need')} something this copy of ffmpeg cannot do; ${lacking === 1 ? 'its row says' : 'each row says'} what to change.${fullerCopyAdvice(ffmpeg)}`,
      };
    }
    const tooShort = countByCode(stats, 'too-short');
    if (tooShort > 0) {
      return {
        tone: 'info',
        text: `${plural(tooShort, 'file ends', 'files end')} before the cut starts, so ${tooShort === 1 ? 'it was' : 'they were'} left out.`,
      };
    }
    const silent = countByCode(stats, 'no-sound');
    if (silent > 0) {
      return {
        tone: 'info',
        text: `${plural(silent, 'video has', 'videos have')} no sound, so there was nothing to take.`,
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="Audio"
        tour="audio"
        subtitle="Convert to MP3, WAV or M4A, take the sound out of videos, cut, and even out loudness, in bulk."
      />
      <ToolWorkspace
        tool={audioManifest}
        options={options}
        optionsPanel={
          <div className="flex flex-col gap-3">
            {ffmpeg && !hasEngine && <AddonNotice onOpenAddOns={onOpenAddOns} />}
            <AudioOptionsPanel value={options} onChange={setOptions} features={features} />
          </div>
        }
        startLabel={startLabel}
        dropHint="audio files, videos or folders"
        kinds="MP3, WAV, M4A, AAC, FLAC, OGG, Opus, WMA, AIFF and AMR, and videos for their sound."
        plan={plan}
        nextStep={nextStep}
      />
    </>
  );
}
