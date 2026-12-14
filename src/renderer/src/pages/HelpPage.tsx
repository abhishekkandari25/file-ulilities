import { ArrowRight, Puzzle, Search, Signpost, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { TOOL_NAV, type PageId } from '../app/nav';
import { PageHeader } from '../app/PageHeader';
import { Button, Checkbox, cx, IconButton } from '../components/ui';
import { FEATURES, searchFeatures, type Feature } from '../help/features';
import { useSettingsStore } from '../store/settings';

const STEPS: ReadonlyArray<{ title: string; text: string }> = [
  {
    title: 'Add files',
    text: 'Drop files or folders anywhere in the window, or use Add files and Add folder.',
  },
  {
    title: 'Choose',
    text: "Set the tool's options at the top. They are remembered for next time.",
  },
  {
    title: 'Say where copies go',
    text: 'A subfolder next to the originals, unless you choose another place. Originals are never changed.',
  },
  {
    title: 'Start',
    text: 'Press the button at the bottom right. Each row then says what happened to its file.',
  },
];

function FeatureCard({
  feature,
  onOpen,
}: {
  feature: Feature;
  onOpen(feature: Feature, tour: boolean): void;
}) {
  return (
    <li
      data-testid={`help-${feature.id}`}
      className="flex flex-col rounded-lg border border-line bg-panel p-3.5"
    >
      <div className="flex items-baseline gap-2">
        <h3 className="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug">{feature.name}</h3>
        <span className="shrink-0 text-[11.5px] text-faint">{feature.where}</span>
      </div>
      <p className="mt-1 text-[13px] leading-snug">{feature.summary}</p>
      <p className="mt-1.5 text-[12px] leading-snug text-muted">Takes {feature.takes}</p>
      {feature.needs && (
        <p className="mt-1 flex items-start gap-1.5 text-[12px] leading-snug text-muted">
          <Puzzle size={12} aria-hidden className="mt-[2px] shrink-0" />
          {feature.needs}
        </p>
      )}
      <div className="mt-auto flex gap-2 pt-3">
        <Button
          icon={<ArrowRight size={13} />}
          aria-label={`Open ${feature.name}`}
          onClick={() => onOpen(feature, false)}
        >
          Open
        </Button>
        <Button
          variant="ghost"
          icon={<Signpost size={13} />}
          aria-label={`Show the tour of ${feature.name}`}
          onClick={() => onOpen(feature, true)}
        >
          Show tour
        </Button>
      </div>
    </li>
  );
}

/** Help: every tool in one place, with a way to open it and to see its tour. */
export function HelpPage({
  onOpen,
  onOpenPage,
}: {
  onOpen(feature: Feature, tour: boolean): void;
  onOpenPage(page: PageId): void;
}) {
  const [query, setQuery] = useState('');
  const autoTours = useSettingsStore((state) => state.settings.autoTours);
  const seen = useSettingsStore((state) => state.settings.toursSeen.length);
  const update = useSettingsStore((state) => state.update);

  const found = useMemo(() => searchFeatures(query), [query]);
  // In the order of the menu on the left, a heading for each of its entries.
  const groups = TOOL_NAV.map((item) => ({
    item,
    features: found.filter((feature) => feature.page === item.id),
  })).filter((group) => group.features.length > 0);
  const searching = query.trim() !== '';

  return (
    <>
      <PageHeader title="Help" subtitle="Every tool, what it is for, and where to find it." />
      <div className="min-h-0 flex-1 overflow-y-auto bg-bg p-6">
        <div className="mx-auto max-w-4xl space-y-7">
          <div className="relative">
            <Search
              size={15}
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              type="search"
              aria-label="Search the tools"
              placeholder="What do you want to do? Try: password, smaller, scan, page numbers"
              value={query}
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
              className={cx(
                'h-10 w-full rounded-lg border border-line-strong bg-panel pr-9 pl-9 text-[13.5px] text-fg',
                'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                'placeholder:text-faint [&::-webkit-search-cancel-button]:hidden',
              )}
            />
            {searching && (
              <IconButton
                label="Clear the search"
                className="absolute top-1/2 right-2 -translate-y-1/2"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </IconButton>
            )}
          </div>

          {!searching && (
            <section aria-labelledby="help-how">
              <h2 id="help-how" className="text-[13.5px] font-semibold">
                How every tool works
              </h2>
              <ol className="mt-2 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                {STEPS.map((step, index) => (
                  <li key={step.title} className="rounded-lg border border-line bg-panel p-3">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11.5px] font-semibold text-accent"
                      >
                        {index + 1}
                      </span>
                      <span className="text-[13px] font-medium">{step.title}</span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] leading-snug text-muted">{step.text}</p>
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-[12.5px] text-muted">
                Everything happens on this computer. A file that cannot be done is left out, and its
                row says why.
              </p>
            </section>
          )}

          <section aria-labelledby="help-tools">
            <h2 id="help-tools" className="text-[13.5px] font-semibold" aria-live="polite">
              {searching
                ? `${found.length} of ${FEATURES.length} tools match`
                : `The ${FEATURES.length} tools`}
            </h2>
            {groups.length === 0 ? (
              <p className="mt-2 text-[13px] text-muted">
                No tool matches “{query.trim()}”. Try fewer words, or other ones.
              </p>
            ) : (
              groups.map(({ item, features }) => {
                const Icon = item.icon;
                return (
                  <div key={item.id} className="mt-3.5">
                    <h3 className="flex items-center gap-1.5 text-[12px] font-medium text-muted">
                      <Icon size={13} aria-hidden />
                      {item.label}
                    </h3>
                    <ul className="mt-1.5 grid gap-2.5 lg:grid-cols-2">
                      {features.map((feature) => (
                        <FeatureCard key={feature.id} feature={feature} onOpen={onOpen} />
                      ))}
                    </ul>
                  </div>
                );
              })
            )}
          </section>

          {!searching && (
            <>
              <section aria-labelledby="help-tours">
                <h2 id="help-tours" className="text-[13.5px] font-semibold">
                  Tours
                </h2>
                <p className="mt-1 text-[13px] text-muted">
                  A tour points at each part of a tool and says what it is for. The Tour button at
                  the top right of every tool shows that tool&apos;s tour whenever you want it.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2">
                  <Checkbox checked={autoTours} onChange={(next) => update({ autoTours: next })}>
                    Show a tool&apos;s tour the first time I open it
                  </Checkbox>
                  <Button disabled={seen === 0} onClick={() => update({ toursSeen: [] })}>
                    Show every tour again
                  </Button>
                  <span className="text-[12px] text-muted" data-testid="tours-seen">
                    {seen === 0
                      ? 'No tour has been shown yet.'
                      : `Shown so far: ${seen} of ${FEATURES.length}.`}
                  </span>
                </div>
              </section>

              <section aria-labelledby="help-more">
                <h2 id="help-more" className="text-[13.5px] font-semibold">
                  More
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button onClick={() => onOpenPage('about')}>
                    What the tools will not do, and privacy
                  </Button>
                  <Button onClick={() => onOpenPage('add-ons')}>Add-Ons</Button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}
