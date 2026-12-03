import { PageHeader } from '../app/PageHeader';

const STEPS = [
  'Nothing is downloaded unless you click Install. The app shows the host, size, licence and expected SHA-256 first.',
  'The download is checked against a SHA-256 hash that ships inside the app, then unpacked and smoke-tested before it is switched on.',
  'Offline? Import an archive you fetched yourself, or point the app at an ffmpeg you already have.',
];

/** Explains the add-on model. The manager itself arrives with the Video and Audio tools. */
export function AddOnsPage() {
  return (
    <>
      <PageHeader
        title="Add-Ons"
        subtitle="Optional engines that are too large to ship with the app."
      />
      <div className="min-h-0 flex-1 overflow-y-auto bg-panel p-6">
        <div className="max-w-2xl">
          <div className="rounded-lg border border-line">
            <div className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">Media engine</div>
                <div className="text-[12.5px] text-muted">
                  ffmpeg and ffprobe, for the Video and Audio tools.
                </div>
              </div>
              <span className="rounded bg-sunken px-2 py-0.5 text-[11.5px] text-muted">
                Not available yet
              </span>
            </div>
          </div>

          <h2 className="mt-6 text-[13.5px] font-semibold">How add-ons will work</h2>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[13px] text-fg">
            {STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="mt-4 text-[12.5px] text-muted">
            Installing an add-on is the only thing in this app that will ever use the network.
          </p>
        </div>
      </div>
    </>
  );
}
