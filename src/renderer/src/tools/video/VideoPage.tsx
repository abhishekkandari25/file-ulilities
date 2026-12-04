import { Ban, Equal, PackageX, Puzzle, Ruler, Scissors } from 'lucide-react';
import { useMemo } from 'react';
import type { AddonState } from '@shared/addons';
import { formatUnavailable, videoManifest } from '@shared/tools/video';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Button } from '../../components/ui';
import { useAddonsStore } from '../../store/addons';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { VideoOptionsPanel } from './VideoOptionsPanel';

registerPresenter('video', (job) => {
  switch (job.code) {
    case 'not-smaller':
      return { label: 'Not smaller', tone: 'nothing', icon: Equal };
    case 'too-short':
      return { label: 'Too short', tone: 'nothing', icon: Scissors };
    case 'target-too-small':
      return { label: 'Too long for size', tone: 'needs-you', icon: Ruler };
    case 'addon-missing':
      return { label: 'Needs add-on', tone: 'needs-you', icon: Puzzle };
    case 'encoder-missing':
      return { label: 'Not in this ffmpeg', tone: 'needs-you', icon: PackageX };
    case 'unsupported':
      return { label: 'Not supported', icon: Ban };
    default:
      return undefined;
  }
});

/** Left out for a reason the settings decide: worth another go once they change. */
const SETTLED_BY_OPTIONS = new Set(['not-smaller', 'too-short', 'target-too-small']);

/**
 * A short fingerprint of some text (32-bit FNV-1a, as hex). Only ever compared
 * with another, to notice a change: run tags must stay short to cross to the
 * main process, and a path or a set of options can be long.
 */
function fingerprint(text: string): string {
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
function engineKey(ffmpeg: AddonState | undefined): string {
  const installed = ffmpeg?.installed;
  if (!installed) return 'none';
  return [installed.location, installed.version, ...(installed.features ?? ['?'])].join('\n');
}

/** A run tag is "<settings>.<engine>", each as a fingerprint. */
const settingsPartOf = (tag: string | undefined): string | undefined => tag?.split('.')[0];

/**
 * The other way out for rows this copy of ffmpeg could not do: a copy that
 * can. Nothing for the add-on's own download, which has everything.
 */
function fullerCopyAdvice(ffmpeg: AddonState | undefined): string {
  const installed = ffmpeg?.installed;
  if (!installed || (installed.source !== 'own' && installed.verified)) return '';
  return ffmpeg.info.download !== null
    ? ' Or use the add-on’s own download, which can do it all (Add-Ons page).'
    : ' Or install a fuller ffmpeg and choose it on the Add-Ons page.';
}

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Convert';
  return retrying === startable
    ? `Try ${plural(startable, 'video')} again`
    : `Convert ${plural(startable, 'video')}`;
};

/** Shown while ffmpeg is not installed: files can be listed, but nothing can run yet. */
function AddonNotice({ onOpenAddOns }: { onOpenAddOns(): void }) {
  return (
    <div
      role="note"
      data-testid="video-addon-notice"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-warn-soft px-3 py-2 text-[13px]"
    >
      <Puzzle size={15} className="shrink-0 text-warn" aria-hidden />
      <span className="min-w-0 flex-1">
        Video runs on the ffmpeg add-on, which is installed separately. Files can be added now and
        converted once it is there.
      </span>
      <Button onClick={onOpenAddOns}>Open Add-Ons</Button>
    </div>
  );
}

/** Video: compress, convert, crop and cut with the ffmpeg add-on. */
export function VideoPage({ onOpenAddOns }: { onOpenAddOns(): void }) {
  const [options, setOptions] = useToolOptions(videoManifest);
  const ffmpeg = useAddonsStore((state) => state.states.ffmpeg);
  const hasEngine = Boolean(ffmpeg?.installed);
  const features = ffmpeg?.installed?.features ?? null;
  // Settings and engine as a run tag: a row left out because of either is
  // retried once it changes.
  const settings = useMemo(() => fingerprint(JSON.stringify(options)), [options]);
  const engine = fingerprint(engineKey(ffmpeg));
  const tag = `${settings}.${engine}`;
  const blocker = formatUnavailable(options.format, features);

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
        text: `${plural(retrying, 'video')} left out earlier will be tried again with these settings.`,
      };
    }
    const needAddon = countByCode(stats, 'addon-missing');
    if (needAddon > 0 && !hasEngine) {
      return {
        tone: 'warn',
        text: `${plural(needAddon, 'video needs', 'videos need')} the ffmpeg add-on. Install it on the Add-Ons page, then come back and try again.`,
      };
    }
    const lacking = countByCode(stats, 'encoder-missing');
    if (lacking > 0) {
      return {
        tone: 'warn',
        text: `${plural(lacking, 'video needs', 'videos need')} something this copy of ffmpeg cannot do; ${lacking === 1 ? 'its row says' : 'each row says'} what to change.${fullerCopyAdvice(ffmpeg)}`,
      };
    }
    const tooLong = countByCode(stats, 'target-too-small');
    if (tooLong > 0) {
      return {
        tone: 'warn',
        text: `${plural(tooLong, 'video is', 'videos are')} too long to fit ${options.targetMB} MB. Choose a larger size, or cut ${tooLong === 1 ? 'it' : 'them'} shorter.`,
      };
    }
    const tooShort = countByCode(stats, 'too-short');
    if (tooShort > 0) {
      return {
        tone: 'info',
        text: `${plural(tooShort, 'video ends', 'videos end')} before the cut starts, so ${tooShort === 1 ? 'it was' : 'they were'} left out.`,
      };
    }
    const same = countByCode(stats, 'not-smaller');
    if (same > 0) {
      return {
        tone: 'info',
        text: `${plural(same, 'video')} did not get smaller, so no copy was saved. A lower quality may help.`,
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="Video"
        subtitle="Compress, convert, crop and cut videos in bulk. One video is worked on at a time, with every core."
      />
      <ToolWorkspace
        tool={videoManifest}
        options={options}
        optionsPanel={
          <div className="flex flex-col gap-3">
            {ffmpeg && !hasEngine && <AddonNotice onOpenAddOns={onOpenAddOns} />}
            <VideoOptionsPanel value={options} onChange={setOptions} features={features} />
          </div>
        }
        startLabel={startLabel}
        dropHint="videos or folders"
        kinds="MP4, MOV, MKV, WebM, AVI, WMV, MTS, MPEG, 3GP and FLV."
        plan={plan}
        nextStep={nextStep}
      />
    </>
  );
}
