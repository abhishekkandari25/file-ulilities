import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '../components/ui';
import { useQueueStore } from '../store/queue';
import { APP_NAV, TOOL_NAV, type NavItem, type PageId } from './nav';
import { ResourceMeter } from './ResourceMeter';

function NavButton({
  item,
  current,
  onSelect,
}: {
  item: NavItem;
  current: boolean;
  onSelect(id: PageId): void;
}) {
  const Icon = item.icon;
  // Work carries on while another page is open; the dot says where.
  const busy = useQueueStore(
    (state) => item.tools?.some((id) => state.tools[id].batch.phase !== 'idle') ?? false,
  );
  return (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={() => onSelect(item.id)}
      className={cx(
        'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors',
        'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
        current
          ? 'bg-accent-soft font-medium text-accent'
          : 'text-muted hover:bg-sunken hover:text-fg',
      )}
    >
      <Icon size={16} aria-hidden />
      <span className="flex-1 truncate">{item.label}</span>
      {busy && <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-label="Running" />}
      {item.planned && (
        <span className="rounded bg-sunken px-1.5 py-px text-[10.5px] text-faint">Soon</span>
      )}
    </button>
  );
}

function CheckUpdatesButton() {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.api.app.info().then((info) => {
      if (alive) setVersion(info.version);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <button
      type="button"
      title="Open GitHub Releases in your browser"
      onClick={() => void window.api.app.openLink('releases')}
      className={cx(
        'flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors',
        'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
        'text-muted hover:bg-sunken hover:text-fg',
      )}
    >
      <RefreshCw size={16} aria-hidden className="shrink-0" />
      <span className="min-w-0 flex-1 truncate pl-0.5">Check for updates</span>
      {version && (
        <span className="shrink-0 text-[11px] text-faint tabular-nums">v{version}</span>
      )}
    </button>
  );
}

export function NavRail({ page, onSelect }: { page: PageId; onSelect(id: PageId): void }) {
  return (
    <nav
      aria-label="Tools"
      className="flex w-52 shrink-0 flex-col border-r border-line bg-bg px-2.5 py-3"
    >
      <div className="px-2.5 pb-3">
        <div className="text-[14px] font-semibold tracking-tight">File Utilities</div>
        <div className="text-[11.5px] text-faint">Local only. Nothing leaves this computer.</div>
      </div>
      {/* Scrolls by itself in a window too short for every tool. */}
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-2">
        {TOOL_NAV.map((item) => (
          <NavButton key={item.id} item={item} current={page === item.id} onSelect={onSelect} />
        ))}
      </div>
      <div className="flex shrink-0 flex-col gap-0.5 border-t border-line pt-2.5">
        {APP_NAV.map((item) => (
          <NavButton key={item.id} item={item} current={page === item.id} onSelect={onSelect} />
        ))}
        <CheckUpdatesButton />
        <ResourceMeter />
      </div>
    </nav>
  );
}
