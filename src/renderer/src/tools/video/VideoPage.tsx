import { Ban, Equal, PackageX, Puzzle, Ruler, Scissors } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatUnavailable, videoManifest } from '@shared/tools/video';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Segmented } from '../../components/ui';
import { useAddonsStore } from '../../store/addons';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { AddonNotice } from './AddonNotice';
import { engineKey, fingerprint, fullerCopyAdvice, settingsPartOf } from './run-tags';
import { VideoJoinWorkspace } from './VideoJoinWorkspace';
import { VideoOptionsPanel } from './VideoOptionsPanel';

// The Audio tool reads its run tags from here.
export { engineKey, fingerprint, fullerCopyAdvice, settingsPartOf } from './run-tags';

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

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Convert';
  return retrying === startable
    ? `Try ${plural(startable, 'video')} again`
    : `Convert ${plural(startable, 'video')}`;
};

/** The Convert tab: compress, convert, crop and cut, one output per video. */
function ConvertWorkspace({ onOpenAddOns }: { onOpenAddOns(): void }) {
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
  );
}

type Tab = 'convert' | 'join';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'convert', label: 'Convert' },
  { value: 'join', label: 'Join' },
];

const SUBTITLES: Record<Tab, string> = {
  convert:
    'Compress, convert, crop and cut videos in bulk. One video is worked on at a time, with every core.',
  join: 'Joins clips into one video, in the order of the list. Clips that match are joined without re-encoding.',
};

/** Video, with the ffmpeg add-on. Each tab keeps its own queue, so switching loses nothing. */
export function VideoPage({
  initialTab,
  onOpenAddOns,
}: {
  initialTab?: string;
  onOpenAddOns(): void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab === 'join' ? 'join' : 'convert');
  return (
    <>
      <PageHeader
        title="Video"
        subtitle={SUBTITLES[tab]}
        tour={tab === 'convert' ? 'video' : 'video-join'}
      >
        <Segmented<Tab> label="Video tool" value={tab} options={TABS} onChange={setTab} />
      </PageHeader>
      {tab === 'convert' ? (
        <ConvertWorkspace onOpenAddOns={onOpenAddOns} />
      ) : (
        <VideoJoinWorkspace onOpenAddOns={onOpenAddOns} />
      )}
    </>
  );
}
