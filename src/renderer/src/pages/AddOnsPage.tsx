import {
  Check,
  CircleAlert,
  Download,
  ExternalLink,
  FileArchive,
  FolderOpen,
  HardDrive,
  LoaderCircle,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { AddonActivity, AddonState, InstalledAddon } from '@shared/addons';
import { formatBytes } from '@shared/format';
import { describeFfmpegFeatures } from '@shared/tools/video';
import { PageHeader } from '../app/PageHeader';
import { Button, cx } from '../components/ui';
import { useAddonsStore } from '../store/addons';
import { DataPackCards } from './DataPackCards';

/** What is happening, in words, and how far along it is (null = no way to tell). */
function describe(activity: AddonActivity): { text: string; fraction: number | null } | null {
  switch (activity.phase) {
    case 'idle':
      return null;
    case 'downloading':
      return {
        text: `Downloading… ${formatBytes(activity.received)} of ${formatBytes(activity.total)}`,
        fraction: activity.total > 0 ? activity.received / activity.total : null,
      };
    case 'checking':
      return { text: 'Checking the file against its fingerprint…', fraction: null };
    case 'unpacking':
      return {
        text: `Unpacking… ${Math.round(activity.fraction * 100)}%`,
        fraction: activity.fraction,
      };
    case 'testing':
      return { text: 'Making sure it runs on this computer…', fraction: null };
  }
}

/** How an installed add-on got here, and whether that can be vouched for. */
function provenance(installed: InstalledAddon): { text: string; trusted: boolean } {
  if (installed.source === 'own') {
    return { text: 'Your own copy, used where it is. This app did not check it.', trusted: true };
  }
  const how = installed.source === 'download' ? 'Downloaded by this app.' : 'Imported from a file.';
  return installed.verified
    ? { text: `${how} Its fingerprint matched the one this app expects.`, trusted: true }
    : {
        text: `${how} It is not the file this app expects; you chose to install it anyway.`,
        trusted: false,
      };
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1 text-[13px]">
      <dt className="w-32 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

const listOf = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * What an installed ffmpeg can write, in the Video and Audio tools' terms, and what to
 * do about what it cannot: a fuller copy, or the add-on's own download.
 */
function FfmpegAbilities({ state }: { state: AddonState }) {
  const { info, installed } = state;
  if (!installed?.features) return null;
  const { can, cannot } = describeFfmpegFeatures(installed.features);
  // The pinned download has everything; anything else may not.
  const pinned = installed.source !== 'own' && installed.verified;
  const letGo = installed.source === 'own' ? '“Stop using it”' : '“Remove”';
  const remedy = pinned
    ? null
    : info.download
      ? `The add-on’s own download can do all of it: choose ${letGo}, then download it.`
      : `A fuller copy can do all of it. ${info.ownHint}, then choose ${letGo} and “Use my own copy”.`;
  return (
    <>
      <Fact label="Can write">
        {can.length > 0
          ? `${listOf(can)}.`
          : 'None of the formats the Video and Audio tools offer.'}
      </Fact>
      {cannot.length > 0 && (
        <Fact label="Cannot">
          <span className="font-medium text-warn">{listOf(cannot)}.</span>{' '}
          <span className="text-muted">
            The Video and Audio tools grey these out.{remedy ? ` ${remedy}` : ''}
          </span>
        </Fact>
      )}
    </>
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

function AddonCard({ state }: { state: AddonState }) {
  const { info, installed, activity, error, foundAt } = state;
  const { api } = window;
  const { id } = info;
  const progress = describe(activity);
  const busy = progress !== null;
  const main = info.programs[0] ?? info.title;
  const how = installed ? provenance(installed) : null;

  return (
    <section
      aria-label={info.title}
      className="rounded-lg border border-line bg-panel"
      data-testid={`addon-${id}`}
    >
      <header className="flex items-start gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold">{info.title}</h2>
          <p className="mt-0.5 text-[12.5px] text-muted">
            {info.summary} {info.usedBy}
          </p>
        </div>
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
          {busy ? 'Working' : installed ? 'Installed' : 'Not installed'}
        </span>
      </header>

      <dl className="px-4 py-2">
        <Fact label="Contains">{info.programs.join(' and ')}</Fact>
        <Fact label="Licence">
          {info.licence}. <span className="text-muted">{info.licenceNote}</span>{' '}
          <LinkButton onClick={() => void api.app.openLink(`${id}Licence`)}>
            About the licence
          </LinkButton>
        </Fact>
        {info.download && !installed && (
          <>
            <Fact label="Download">
              {main} {info.download.version} · {formatBytes(info.download.bytes)} · from{' '}
              <span className="font-medium">{info.download.host}</span>{' '}
              <LinkButton onClick={() => void api.app.openLink(`${id}Files`)}>
                The files and their source
              </LinkButton>
            </Fact>
            <Fact label="Fingerprint">
              <span
                className="select-all break-all font-mono text-[12px] text-muted"
                title="SHA-256 of the download. Click to select it."
              >
                {info.download.sha256}
              </span>
            </Fact>
          </>
        )}
        {installed && how && (
          <>
            <Fact label="Version">
              {main} {installed.version}
            </Fact>
            {id === 'ffmpeg' && <FfmpegAbilities state={state} />}
            <Fact label="Where">
              <span className="select-text break-all text-muted">{installed.location}</span>
            </Fact>
            <Fact label="Origin">
              <span
                className={cx(
                  'inline-flex items-start gap-1.5',
                  !how.trusted && 'font-medium text-warn',
                )}
              >
                {!how.trusted && (
                  <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
                )}
                {how.text}
              </span>
            </Fact>
          </>
        )}
      </dl>

      <footer className="border-t border-line px-4 py-3">
        {progress ? (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div role="status" className="text-[13px]">
                {progress.text}
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden>
                <div
                  className={cx(
                    'h-full rounded-full bg-accent transition-[width]',
                    progress.fraction === null && 'w-1/3 animate-pulse',
                  )}
                  style={
                    progress.fraction === null
                      ? undefined
                      : { width: `${Math.round(progress.fraction * 100)}%` }
                  }
                />
              </div>
            </div>
            <Button
              variant="danger"
              icon={<X size={14} />}
              onClick={() => void api.addons.cancel(id)}
            >
              Cancel
            </Button>
          </div>
        ) : installed ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button icon={<FolderOpen size={14} />} onClick={() => void api.addons.reveal(id)}>
              Show in folder
            </Button>
            <Button
              variant="ghost"
              icon={<Trash2 size={13} />}
              onClick={() => void api.addons.remove(id)}
            >
              {installed.source === 'own' ? 'Stop using it' : 'Remove'}
            </Button>
            <span className="text-[12px] text-faint">
              {installed.source === 'own'
                ? 'Your copy stays where it is; the app only forgets it.'
                : 'Removing deletes it from the app’s own folder.'}
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {info.download && (
                <Button
                  variant="primary"
                  icon={<Download size={14} />}
                  onClick={() => void api.addons.download(id)}
                >
                  Download and install ({formatBytes(info.download.bytes)})
                </Button>
              )}
              {!info.ownOnly && (
                <Button
                  icon={<FileArchive size={14} />}
                  onClick={() => void api.addons.importArchive(id)}
                >
                  Import from a file…
                </Button>
              )}
              <Button icon={<HardDrive size={14} />} onClick={() => void api.addons.useOwn(id)}>
                Use my own copy…
              </Button>
            </div>
            {info.ownOnly ? (
              <p className="text-[12.5px] text-muted" data-testid="addon-own-only">
                {info.ownOnly} Install it yourself, then choose it with “Use my own copy”.{' '}
                {info.ownHint}.
              </p>
            ) : info.download ? (
              <p className="text-[12.5px] text-muted">
                Downloading is the only time this app goes online, and only when you press the
                button. The file is checked against the fingerprint above before anything in it is
                run. Offline? Fetch the same file on another computer and import it.
              </p>
            ) : (
              <p className="text-[12.5px] text-muted">
                There is no ready-made download for this system. Install {main} yourself (
                {info.ownHint}), then choose it with “Use my own copy”.
              </p>
            )}
            {foundAt && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-sunken px-3 py-2 text-[13px]">
                <span className="min-w-0 flex-1">
                  Found on this computer:{' '}
                  <span className="select-text break-all text-muted">{foundAt}</span>
                </span>
                <Button onClick={() => void api.addons.useFound(id)}>Use this copy</Button>
              </div>
            )}
          </div>
        )}
        {error && !busy && (
          <p
            role="alert"
            className="mt-2.5 flex items-start gap-1.5 text-[13px] font-medium text-bad"
          >
            <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
            {error}
          </p>
        )}
      </footer>
    </section>
  );
}

/** Optional programs: what each is, where it comes from, and the three ways to get it. */
export function AddOnsPage() {
  const order = useAddonsStore((state) => state.order);
  const states = useAddonsStore((state) => state.states);

  return (
    <>
      <PageHeader
        title="Add-Ons"
        subtitle="Optional programs and language files that are too large, or too differently licensed, to ship with the app. Nothing is fetched unless you ask."
      />
      <div className="min-h-0 flex-1 overflow-y-auto bg-bg p-6">
        <div className="flex max-w-3xl flex-col gap-4">
          {order.map((id) => {
            const state = states[id];
            return state ? <AddonCard key={id} state={state} /> : null;
          })}
          <DataPackCards />
          <p className="text-[12.5px] text-muted">
            An add-on is a separate program that this app runs on your files, on this computer. The
            app only ever hands it files, never a network address.
          </p>
        </div>
      </div>
    </>
  );
}
