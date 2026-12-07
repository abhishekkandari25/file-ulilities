import { Ban, Film, PackageX, Puzzle } from 'lucide-react';
import { useMemo } from 'react';
import type { Job } from '@shared/jobs';
import { FILE_NAME_PART } from '@shared/output-rules';
import {
  chooseSound,
  codecOfFormat,
  containerOfFormat,
  formatUnavailable,
  SOUND_LABEL,
  videoOutputExt,
  type VideoCodecFormat,
} from '@shared/tools/video';
import { videoJoinManifest } from '@shared/tools/video-join';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Field, Select, TextField } from '../../components/ui';
import { useAddonsStore } from '../../store/addons';
import { countByCode, useQueueStore } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { AddonNotice } from './AddonNotice';
import { engineKey, fingerprint, fullerCopyAdvice } from './run-tags';
import { CODEC_FORMATS, codecFormatHint, formatChoices } from './VideoOptionsPanel';

registerPresenter('video-join', (job) => {
  if (job.status === 'processing') return { label: 'Joining' };
  if (job.status === 'done') return { label: 'Joined', icon: Film };
  switch (job.code) {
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

const isFileName = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 && FILE_NAME_PART.test(trimmed);
};

const startLabel = ({ startable }: BatchSituation): string =>
  startable < 2 ? 'Join' : `Join ${startable} clips`;

/** "it" or "them", for a sentence about `count` files. */
const them = (count: number): string => (count === 1 ? 'it' : 'them');

/**
 * Why clips with sound may not join with this copy of ffmpeg: it lacks the
 * sound the container needs. Null when it has it, or nobody knows.
 */
function soundWarning(format: VideoCodecFormat, features: readonly string[] | null): string | null {
  const container = containerOfFormat(format);
  const sound = chooseSound(container, codecOfFormat(format)!, features);
  if (!sound.missing) return null;
  const what = container === 'mkv' ? 'AAC or Opus' : SOUND_LABEL[sound.codec];
  return `This copy of ffmpeg cannot write ${what} sound, so clips with sound join only when they need no re-encoding.`;
}

/** The Join tab of the Video page: every clip in the list, one after another, as one video. */
export function VideoJoinWorkspace({ onOpenAddOns }: { onOpenAddOns(): void }) {
  const [options, setOptions] = useToolOptions(videoJoinManifest);
  const ffmpeg = useAddonsStore((state) => state.states.ffmpeg);
  const hasEngine = Boolean(ffmpeg?.installed);
  const features = ffmpeg?.installed?.features ?? null;
  // Settings and engine as a run tag: a clip this copy of ffmpeg could not
  // take is tried again once either changes.
  const settings = useMemo(() => fingerprint(JSON.stringify(options)), [options]);
  const engine = fingerprint(engineKey(ffmpeg));
  const tag = `${settings}.${engine}`;
  const cannot = formatUnavailable(options.format, features);

  const retryable = useMemo(
    () =>
      (job: Job): boolean =>
        (hasEngine && job.code === 'addon-missing') ||
        (job.code === 'encoder-missing' && job.ranWith !== tag),
    [hasEngine, tag],
  );
  // The clips that would go into the join: what is waiting, an earlier
  // result's clips, which are joined again, and any worth another go.
  const going = useQueueStore((state) => {
    const queue = state.tools['video-join'];
    let count = 0;
    for (const id of queue.order) {
      const job = queue.jobs[id];
      if (job && (job.status === 'queued' || job.status === 'done' || retryable(job))) count += 1;
    }
    return count;
  });
  const left = useQueueStore((state) => state.tools['video-join'].order.length) - going;

  const plan = useMemo<RunPlan>(
    () => ({
      tag,
      retryable,
      blocker:
        ffmpeg && !hasEngine
          ? 'Joining needs the ffmpeg add-on. Install it on the Add-Ons page.'
          : (cannot ??
            (going !== 1
              ? null
              : left > 0
                ? 'Only one clip in the list can go in, and a join needs two. Add another clip.'
                : 'Add at least one more clip to join.')),
    }),
    [tag, retryable, ffmpeg, hasEngine, cannot, going, left],
  );

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'clip')} left out earlier will be tried again with this ffmpeg.`,
      };
    }
    const lacking = countByCode(stats, 'encoder-missing');
    if (lacking > 0) {
      return {
        tone: 'warn',
        text: `${plural(lacking, 'clip needs', 'clips need')} something this copy of ffmpeg cannot do, and will be left out; ${lacking === 1 ? 'its row says' : 'each row says'} why.${fullerCopyAdvice(ffmpeg)}`,
      };
    }
    // A row that failed stays out of the next join until it is tried again.
    const unreadable = stats.failed + stats.skipped;
    if (unreadable > 0) {
      return {
        tone: 'warn',
        text: `${plural(unreadable, 'clip')} could not be read and will be left out. Remove ${them(unreadable)} from the list, or add a working copy.`,
      };
    }
    return null;
  };

  const sound = soundWarning(options.format, features);
  const formats = formatChoices(CODEC_FORMATS, features);
  const greyed = formats.some((format) => format.disabled);

  return (
    <ToolWorkspace
      tool={videoJoinManifest}
      options={options}
      optionsPanel={
        <div className="flex flex-col gap-2">
          {ffmpeg && !hasEngine && (
            <AddonNotice
              onOpenAddOns={onOpenAddOns}
              later="Clips can be added now and joined once it is there."
            />
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Field label="Save as">
              <Select
                label="Joined video format"
                value={options.format}
                options={formats}
                onChange={(format) => setOptions({ ...options, format })}
              />
            </Field>
            <Field label="File name">
              <TextField
                label="Joined video file name"
                value={options.fileName}
                validate={isFileName}
                onCommit={(fileName) => setOptions({ ...options, fileName: fileName.trim() })}
                className="w-48"
              />
              <span className="text-[12px] text-muted">{videoOutputExt('', options.format)}</span>
            </Field>
          </div>
          {cannot ? (
            <span role="note" className="text-[12px] font-medium text-warn">
              {cannot}
            </span>
          ) : (
            <p className="text-[12px] text-faint">
              {codecFormatHint(options.format)} Clips that match each other are joined as they are,
              with no re-encoding; this codec is used only when they have to be re-encoded.
            </p>
          )}
          {greyed && !cannot && (
            <p className="text-[12px] text-faint">
              Formats marked “not in this ffmpeg” need a fuller copy; see Add-Ons.
            </p>
          )}
          {sound && (
            <span role="note" className="text-[12px] font-medium text-warn">
              {sound}
            </span>
          )}
          <p className="text-[12px] text-faint">
            The clips play one after another, in the order shown below. Drag a row by its handle to
            reorder, or sort the list. A clip of another size or frame rate is fitted to the first
            clip’s frame, with black bars, and its frame rate. Location and other metadata are
            removed; the originals are left as they are.
          </p>
        </div>
      }
      startLabel={startLabel}
      dropHint="videos or folders"
      kinds="MP4, MOV, MKV, WebM, AVI, WMV, MTS, MPEG, 3GP and FLV."
      plan={plan}
      nextStep={nextStep}
      orderLabel="Order"
    />
  );
}
