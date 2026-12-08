import {
  Check,
  CircleAlert,
  Download,
  ExternalLink,
  FileUp,
  LoaderCircle,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type {
  DataImportResult,
  DataItemActivity,
  DataItemState,
  DataPackState,
  InstalledDataItem,
} from '@shared/data-packs';
import { formatBytes } from '@shared/format';
import { ORIENTATION_DATA } from '@shared/ocr-languages';
import { Button, cx, IconButton } from '../components/ui';
import { useDataPacksStore } from '../store/data-packs';

// The data add-ons on the Add-Ons page: Tesseract's language files, offered
// one at a time, and the file that turns pages the right way up.

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1 text-[13px]">
      <dt className="w-32 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

function LinkButton({ children, onClick }: { children: ReactNode; onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded text-accent underline-offset-2 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {children}
      <ExternalLink size={12} aria-hidden />
    </button>
  );
}

function StatusPill({
  busy,
  installed,
  children,
}: {
  busy: boolean;
  installed: boolean;
  children: ReactNode;
}) {
  return (
    <span
      data-testid="addon-status"
      className={cx(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium',
        busy
          ? 'bg-accent-soft text-accent'
          : installed
            ? 'bg-ok-soft text-ok'
            : 'bg-sunken text-muted',
      )}
    >
      {busy ? (
        <LoaderCircle size={13} className="spin" aria-hidden />
      ) : (
        installed && <Check size={13} aria-hidden />
      )}
      {children}
    </span>
  );
}

/** What is happening, in words, and how far along it is (null = no way to tell). */
function describe(activity: DataItemActivity): { text: string; fraction: number | null } | null {
  switch (activity.phase) {
    case 'idle':
      return null;
    case 'downloading':
      return {
        text: `Downloading… ${formatBytes(activity.received)} of ${formatBytes(activity.total)}`,
        fraction: activity.total > 0 ? activity.received / activity.total : null,
      };
    case 'checking':
      return { text: 'Checking it against its fingerprint…', fraction: null };
  }
}

function Progress({ fraction }: { fraction: number | null }) {
  return (
    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden>
      <div
        className={cx(
          'h-full rounded-full bg-accent transition-[width]',
          fraction === null && 'w-1/3 animate-pulse',
        )}
        style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }}
      />
    </div>
  );
}

/** How an installed file got here, and whether that can be vouched for. */
function provenance(installed: InstalledDataItem): { text: string; trusted: boolean } {
  if (installed.source === 'bundled') return { text: 'Comes with the app.', trusted: true };
  const how = installed.source === 'download' ? 'Downloaded' : 'Imported from a file';
  return installed.verified
    ? { text: `${how}; it matched its fingerprint.`, trusted: true }
    : {
        text: `${how}. Not the file this app expects; you chose to install it anyway.`,
        trusted: false,
      };
}

function ItemError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="mt-1 flex items-start gap-1.5 text-[12.5px] font-medium text-bad">
      <CircleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
      {error}
    </p>
  );
}

/** One language: its name, where it stands, and the one thing that can be done with it. */
function LanguageRow({ item }: { item: DataItemState }) {
  const { data } = window.api.addons;
  const progress = describe(item.activity);
  const how = item.installed ? provenance(item.installed) : null;
  return (
    <li data-testid={`data-item-${item.code}`} className="px-3 py-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 text-[13px]">
            <span className="font-medium">{item.name}</span>
            <span className="font-mono text-[11.5px] text-faint">{item.code}</span>
          </div>
          {progress ? (
            <>
              <div role="status" className="text-[12px] text-muted">
                {progress.text}
              </div>
              <Progress fraction={progress.fraction} />
            </>
          ) : how ? (
            <div
              className={cx(
                'flex items-start gap-1 text-[12px]',
                how.trusted ? 'text-muted' : 'font-medium text-warn',
              )}
            >
              {!how.trusted && <TriangleAlert size={12} className="mt-0.5 shrink-0" aria-hidden />}
              {how.text}
            </div>
          ) : (
            item.download && (
              <div
                className="text-[12px] text-faint"
                title={`SHA-256 of the file: ${item.download.sha256}`}
              >
                {formatBytes(item.download.bytes)}
              </div>
            )
          )}
        </div>
        {progress ? (
          <IconButton
            label={`Stop downloading ${item.name}`}
            onClick={() => void data.cancel('tessdata', item.code)}
          >
            <X size={14} />
          </IconButton>
        ) : item.installed ? (
          item.installed.source !== 'bundled' && (
            <Button
              variant="ghost"
              icon={<Trash2 size={13} />}
              aria-label={`Remove ${item.name}`}
              onClick={() => void data.remove('tessdata', item.code)}
            >
              Remove
            </Button>
          )
        ) : (
          item.download && (
            <Button
              icon={<Download size={13} />}
              aria-label={`Download ${item.name}`}
              onClick={() => void data.download('tessdata', item.code)}
            >
              Download
            </Button>
          )
        )}
      </div>
      <ItemError error={progress ? null : item.error} />
    </li>
  );
}

/** Says what an import did: what went in, and what did not and why. */
function ImportOutcome({
  result,
  names,
}: {
  result: DataImportResult | null;
  names: (code: string) => string;
}) {
  if (!result || (!result.ok && result.cancelled)) return null;
  if (!result.ok) {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-[13px] font-medium text-bad">
        <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
        {result.error}
      </p>
    );
  }
  const list = result.installed.map(names);
  return (
    <div
      role="status"
      data-testid="data-import-outcome"
      className="flex flex-col gap-1 text-[13px]"
    >
      {list.length > 0 && (
        <p className="flex items-start gap-1.5 text-ok">
          <Check size={14} className="mt-0.5 shrink-0" aria-hidden />
          {`Installed ${list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`}.`}
        </p>
      )}
      {result.problems.map((problem) => (
        <p key={problem} className="flex items-start gap-1.5 text-warn">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
          {problem}
        </p>
      ))}
    </div>
  );
}

const IMPORT_HELP =
  'Downloading is the only time this app goes online, and only when you press a button. Each file is checked against its fingerprint before it is used. Offline? Fetch the same files on another computer (“The files and their source” lists them) and import them.';

function useImport(): [DataImportResult | null, () => Promise<void>] {
  const [result, setResult] = useState<DataImportResult | null>(null);
  const run = async (): Promise<void> => {
    setResult(null);
    setResult(await window.api.addons.data.importFiles('tessdata'));
  };
  return [result, run];
}

function LanguagesCard({ pack, languages }: { pack: DataPackState; languages: DataItemState[] }) {
  const { api } = window;
  const [query, setQuery] = useState('');
  const [imported, runImport] = useImport();
  const installed = languages.filter((item) => item.installed || item.activity.phase !== 'idle');
  const offered = languages.filter((item) => item.download);
  const sizes = offered.map((item) => item.download!.bytes);
  const busy = languages.some((item) => item.activity.phase !== 'idle');
  const names = (code: string): string =>
    pack.items.find((item) => item.code === code)?.name ?? code;

  const available = useMemo(() => {
    const words = query.trim().toLowerCase();
    return languages.filter(
      (item) =>
        !item.installed &&
        item.activity.phase === 'idle' &&
        (words === '' || item.name.toLowerCase().includes(words) || item.code.startsWith(words)),
    );
  }, [languages, query]);

  return (
    <section
      aria-label="Text recognition languages"
      className="rounded-lg border border-line bg-panel"
      data-testid="addon-tessdata"
    >
      <header className="flex items-start gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold">Text recognition languages</h2>
          <p className="mt-0.5 text-[12.5px] text-muted">
            The languages Make searchable (on the PDF page) can read. English comes with the app;
            add the others you need, one at a time.
          </p>
        </div>
        <StatusPill busy={busy} installed>
          {busy ? 'Working' : `${languages.filter((item) => item.installed).length} installed`}
        </StatusPill>
      </header>

      <dl className="px-4 py-2">
        <Fact label="Licence">
          {pack.licence}. <span className="text-muted">Free to use and share.</span>{' '}
          <LinkButton onClick={() => void api.app.openLink('tessdataLicence')}>
            About the licence
          </LinkButton>
        </Fact>
        {pack.version && pack.host && (
          <Fact label="Download">
            Tesseract’s “fast” language data of {pack.version} · from{' '}
            <span className="font-medium">{pack.host}</span>{' '}
            <LinkButton onClick={() => void api.app.openLink('tessdataFiles')}>
              The files and their source
            </LinkButton>
          </Fact>
        )}
        {sizes.length > 0 && (
          <Fact label="On offer">
            {`Every language the data covers: ${offered.length}, from ${formatBytes(Math.min(...sizes))} to ${formatBytes(Math.max(...sizes))} each.`}{' '}
            <span className="text-muted">
              The “fast” data is a little less accurate than the larger kind, but several times
              smaller and quicker.
            </span>
          </Fact>
        )}
      </dl>

      <div className="border-t border-line px-4 py-3">
        <h3 className="text-[12px] font-medium text-muted">On this computer</h3>
        <ul
          aria-label="Installed languages"
          className="mt-1.5 divide-y divide-line rounded-md border border-line"
        >
          {installed.map((item) => (
            <LanguageRow key={item.code} item={item} />
          ))}
        </ul>

        <div className="mt-3 flex items-center gap-2">
          <h3 className="text-[12px] font-medium text-muted">Available</h3>
          <label className="ml-auto flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-panel px-2 focus-within:outline-2 focus-within:outline-accent">
            <Search size={13} className="text-faint" aria-hidden />
            <input
              type="search"
              aria-label="Find a language"
              placeholder="Find a language"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="w-44 bg-transparent text-[13px] outline-none"
            />
          </label>
        </div>
        <ul
          aria-label="Languages to download"
          className="mt-1.5 max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line"
        >
          {available.map((item) => (
            <LanguageRow key={item.code} item={item} />
          ))}
          {available.length === 0 && (
            <li className="px-3 py-2 text-[13px] text-muted">
              {query.trim() === ''
                ? 'Every language is installed.'
                : `No language matches “${query.trim()}”.`}
            </li>
          )}
        </ul>
      </div>

      <footer className="flex flex-col gap-2.5 border-t border-line px-4 py-3">
        <div>
          <Button icon={<FileUp size={14} />} onClick={() => void runImport()}>
            Import from a file…
          </Button>
        </div>
        <ImportOutcome result={imported} names={names} />
        <p className="text-[12.5px] text-muted">
          {IMPORT_HELP} Several files can be chosen at once; each must be named after its language,
          such as deu.traineddata.
        </p>
      </footer>
    </section>
  );
}

function OrientationCard({ pack, item }: { pack: DataPackState; item: DataItemState }) {
  const { api } = window;
  const { data } = api.addons;
  const [imported, runImport] = useImport();
  const progress = describe(item.activity);
  const how = item.installed ? provenance(item.installed) : null;
  const names = (code: string): string =>
    pack.items.find((known) => known.code === code)?.name ?? code;

  return (
    <section
      aria-label="Page orientation"
      className="rounded-lg border border-line bg-panel"
      data-testid="addon-osd"
    >
      <header className="flex items-start gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold">Page orientation</h2>
          <p className="mt-0.5 text-[12.5px] text-muted">
            Lets Make searchable turn pages that are sideways or upside down the right way before
            reading them. Without it, pages are read as they are, so scans should be the right way
            up.
          </p>
        </div>
        <StatusPill busy={progress !== null} installed={item.installed !== null}>
          {progress ? 'Working' : item.installed ? 'Installed' : 'Not installed'}
        </StatusPill>
      </header>

      <dl className="px-4 py-2">
        <Fact label="Licence">
          {pack.licence}. <span className="text-muted">Free to use and share.</span>{' '}
          <LinkButton onClick={() => void api.app.openLink('tessdataLicence')}>
            About the licence
          </LinkButton>
        </Fact>
        {item.download && !item.installed && (
          <>
            <Fact label="Download">
              osd.traineddata {pack.version} · {formatBytes(item.download.bytes)} · from{' '}
              <span className="font-medium">{pack.host}</span>{' '}
              <LinkButton onClick={() => void api.app.openLink('tessdataFiles')}>
                The files and their source
              </LinkButton>
            </Fact>
            <Fact label="Fingerprint">
              <span
                className="select-all break-all font-mono text-[12px] text-muted"
                title="SHA-256 of the download. Click to select it."
              >
                {item.download.sha256}
              </span>
            </Fact>
          </>
        )}
        {how && (
          <Fact label="Origin">
            <span
              className={cx(
                'inline-flex items-start gap-1.5',
                !how.trusted && 'font-medium text-warn',
              )}
            >
              {!how.trusted && <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />}
              {how.text}
            </span>
          </Fact>
        )}
      </dl>

      <footer className="flex flex-col gap-2.5 border-t border-line px-4 py-3">
        {progress ? (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div role="status" className="text-[13px]">
                {progress.text}
              </div>
              <Progress fraction={progress.fraction} />
            </div>
            <Button
              variant="danger"
              icon={<X size={14} />}
              onClick={() => void data.cancel('tessdata', ORIENTATION_DATA)}
            >
              Cancel
            </Button>
          </div>
        ) : item.installed ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              icon={<Trash2 size={13} />}
              onClick={() => void data.remove('tessdata', ORIENTATION_DATA)}
            >
              Remove
            </Button>
            <span className="text-[12px] text-faint">
              Removing deletes it from the app’s own folder.
            </span>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {item.download && (
                <Button
                  variant="primary"
                  icon={<Download size={14} />}
                  onClick={() => void data.download('tessdata', ORIENTATION_DATA)}
                >
                  Download and install ({formatBytes(item.download.bytes)})
                </Button>
              )}
              <Button icon={<FileUp size={14} />} onClick={() => void runImport()}>
                Import from a file…
              </Button>
            </div>
            <p className="text-[12.5px] text-muted">{IMPORT_HELP}</p>
          </>
        )}
        <ImportOutcome result={imported} names={names} />
        <ItemError error={progress ? null : item.error} />
      </footer>
    </section>
  );
}

/** The data add-ons, after the programs. Nothing shows until the main process has listed them. */
export function DataPackCards() {
  const pack = useDataPacksStore((state) => state.packs.tessdata);
  if (!pack) return null;
  const orientation = pack.items.find((item) => item.code === ORIENTATION_DATA);
  const languages = pack.items.filter((item) => item.code !== ORIENTATION_DATA);
  return (
    <>
      <LanguagesCard pack={pack} languages={languages} />
      {orientation && <OrientationCard pack={pack} item={orientation} />}
    </>
  );
}
