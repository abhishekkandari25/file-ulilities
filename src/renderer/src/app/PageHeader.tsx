import { Signpost } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ToolId } from '@shared/tools';
import { Button } from '../components/ui';
import { useTour } from '../help/tour-store';

export function PageHeader({
  title,
  subtitle,
  tour,
  children,
}: {
  title: string;
  subtitle: string;
  /**
   * The tool this header is above. Its tour starts by itself the first time
   * the tool is opened, and the header's Tour button shows it again.
   */
  tour?: ToolId;
  children?: ReactNode;
}) {
  const showTour = useTour(tour);
  return (
    <header
      data-tour="header"
      className="flex shrink-0 items-center gap-4 border-b border-line px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <h1 className="text-[16px] font-semibold leading-tight">{title}</h1>
        <p className="mt-0.5 truncate text-[12.5px] text-muted" title={subtitle}>
          {subtitle}
        </p>
      </div>
      {children}
      {tour && (
        <Button
          variant="ghost"
          icon={<Signpost size={14} />}
          data-tour="restart"
          title="Shows how this tool works, step by step"
          onClick={showTour}
        >
          Tour
        </Button>
      )}
    </header>
  );
}
