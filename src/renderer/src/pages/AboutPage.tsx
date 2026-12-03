import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AppInfo } from '@shared/api';
import type { LinkKey } from '@shared/channels';
import type { Settings } from '@shared/settings';
import { PageHeader } from '../app/PageHeader';
import { Button, Field, Select } from '../components/ui';
import { useSettingsStore } from '../store/settings';

const PROMISES = [
  'Every file is processed on this computer. Nothing is uploaded.',
  'The app makes no network requests: no telemetry, analytics, crash reports or update checks. Requests to anything but its own files are blocked.',
  'Originals are never modified or replaced. Outputs go to a separate file.',
  'No history is kept. The queue is forgotten when you close the app; only your preferences are saved.',
  'Links below open in your browser, and only when you click them.',
];

const THEMES: ReadonlyArray<{ value: Settings['theme']; label: string }> = [
  { value: 'system', label: 'Match system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const LINKS: ReadonlyArray<{ key: LinkKey; label: string }> = [
  { key: 'repository', label: 'Source code' },
  { key: 'releases', label: 'Releases' },
  { key: 'license', label: 'Licence (MIT)' },
];

const NOTICES = [
  'sharp and libvips (Apache-2.0 / LGPL-3.0-or-later) — image processing',
  'pdf-lib (MIT) — PDF creation',
  'libheif and libde265 (LGPL-3.0) — reading HEIC/HEIF photos',
  'bmp-ts and decode-ico (MIT) — reading BMP and ICO files',
  'Electron, React, Tailwind CSS (MIT)',
];

export function AboutPage() {
  const theme = useSettingsStore((state) => state.settings.theme);
  const update = useSettingsStore((state) => state.update);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    let alive = true;
    void window.api.app.info().then((result) => {
      if (alive) setInfo(result);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <PageHeader title="About & Privacy" subtitle="What this app does, and what it never does." />
      <div className="min-h-0 flex-1 overflow-y-auto bg-panel p-6">
        <div className="max-w-2xl space-y-6">
          <section>
            <h2 className="text-[13.5px] font-semibold">Privacy</h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px]">
              {PROMISES.map((promise) => (
                <li key={promise}>{promise}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="text-[13.5px] font-semibold">Appearance</h2>
            <Field label="Theme" className="mt-2">
              <Select
                label="Theme"
                value={theme}
                options={THEMES}
                onChange={(next) => update({ theme: next })}
              />
            </Field>
          </section>

          <section>
            <h2 className="text-[13.5px] font-semibold">Project</h2>
            <div className="mt-2 flex flex-wrap gap-2">
              {LINKS.map((link) => (
                <Button
                  key={link.key}
                  icon={<ExternalLink size={13} />}
                  onClick={() => void window.api.app.openLink(link.key)}
                >
                  {link.label}
                </Button>
              ))}
            </div>
          </section>

          <section>
            <h2 className="text-[13.5px] font-semibold">Open-source components</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-muted">
              {NOTICES.map((notice) => (
                <li key={notice}>{notice}</li>
              ))}
            </ul>
          </section>

          {info && (
            <p className="select-text text-[12px] tabular-nums text-faint">
              {info.name} {info.version} · {info.platform} {info.arch} · Electron{' '}
              {info.versions.electron} · Chromium {info.versions.chrome} · Node {info.versions.node}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
