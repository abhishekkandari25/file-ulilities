import { cx } from '../components/ui';
import { useQueueStore } from '../store/queue';
import { APP_NAV, TOOL_NAV, type NavItem, type PageId } from './nav';

function NavButton({
  item,
  current,
  busy,
  onSelect,
}: {
  item: NavItem;
  current: boolean;
  busy: boolean;
  onSelect(id: PageId): void;
}) {
  const Icon = item.icon;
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

export function NavRail({ page, onSelect }: { page: PageId; onSelect(id: PageId): void }) {
  // The Images entry covers both image tools.
  const imagesBusy = useQueueStore(
    (state) =>
      state.tools.images.batch.phase !== 'idle' ||
      state.tools['images-to-pdf'].batch.phase !== 'idle',
  );

  return (
    <nav
      aria-label="Tools"
      className="flex w-52 shrink-0 flex-col border-r border-line bg-bg px-2.5 py-3"
    >
      <div className="px-2.5 pb-3">
        <div className="text-[14px] font-semibold tracking-tight">File Utilities</div>
        <div className="text-[11.5px] text-faint">Local only. Nothing leaves this computer.</div>
      </div>
      <div className="flex flex-col gap-0.5">
        {TOOL_NAV.map((item) => (
          <NavButton
            key={item.id}
            item={item}
            current={page === item.id}
            busy={item.id === 'images' && imagesBusy}
            onSelect={onSelect}
          />
        ))}
      </div>
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-2.5">
        {APP_NAV.map((item) => (
          <NavButton
            key={item.id}
            item={item}
            current={page === item.id}
            busy={false}
            onSelect={onSelect}
          />
        ))}
      </div>
    </nav>
  );
}
