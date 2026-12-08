import { Puzzle } from 'lucide-react';
import { Button } from '../../components/ui';

/** Shown while a tool's add-on is not installed: files can be listed, but nothing can run yet. */
export function AddonNotice({
  onOpenAddOns,
  needs = 'Video runs on the ffmpeg add-on, which is installed separately.',
  later = 'Files can be added now and converted once it is there.',
  testId = 'video-addon-notice',
}: {
  onOpenAddOns(): void;
  /** What the tool runs on, and how it is got. */
  needs?: string;
  /** What can be done meanwhile, and what happens once the add-on is there. */
  later?: string;
  testId?: string;
}) {
  return (
    <div
      role="note"
      data-testid={testId}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-warn-soft px-3 py-2 text-[13px]"
    >
      <Puzzle size={15} className="shrink-0 text-warn" aria-hidden />
      <span className="min-w-0 flex-1">
        {needs} {later}
      </span>
      <Button onClick={onOpenAddOns}>Open Add-Ons</Button>
    </div>
  );
}
