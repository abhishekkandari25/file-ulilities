# File Utilities

A desktop app for bulk file jobs — compress, resize and convert images, combine
them into a PDF — that does all of its work on your own computer. No uploads, no
telemetry, no account.

Built with Electron, React, TypeScript and Tailwind CSS. MIT licensed.

> **Status: early.** The Images tools work today. Unlock, PDF Compress, Video and
> Audio are planned and appear in the app as "Soon". There are no installers yet;
> run it from source.

## What works today

**Images → Compress & convert**

Converting, compressing and resizing are three separate choices. Use any one on
its own, or combine them.

| Format      | Read | Write | Notes                                               |
| ----------- | :--: | :---: | --------------------------------------------------- |
| JPEG        |  ✓   |   ✓   | also `.jpe`, `.jfif`                                |
| PNG         |  ✓   |   ✓   |                                                     |
| WebP        |  ✓   |   ✓   | animation kept                                      |
| AVIF        |  ✓   |   ✓   |                                                     |
| HEIC / HEIF |  ✓   |       | iPhone photos; colour profile (Display P3) honoured |
| GIF         |  ✓   |   ✓   | animation kept                                      |
| TIFF        |  ✓   |   ✓   |                                                     |
| BMP         |  ✓   |   ✓   |                                                     |
| SVG         |  ✓   |       | drawn sharp at whatever size you ask for            |
| ICO         |  ✓   |   ✓   | written with sizes from 16 to 256 px                |

- **Convert** — pick an output format, or keep each file's own. A conversion is
  always saved, whatever size it comes out. With "same as original", formats that
  cannot be written fall back to the nearest one (HEIC → JPEG, SVG → PNG) and the
  row says so.
- **Compress** — a switch. On: quality, lossless mode, or a **maximum file size**
  (for example "≤ 100 KB"), where the app lowers quality first and shrinks
  dimensions only as far as it has to. Off: files are written at high quality, so
  a conversion is only a conversion. "Skip if not smaller" applies only when a
  file keeps its format and dimensions.
- **Resize** — fit a box or scale by percentage; crop to an aspect ratio, anchored
  on the centre or on the subject.
- Metadata (EXIF, GPS) is removed by default. Orientation is applied to the
  pixels first, so photos do not come out sideways.
- Presets: Compress, Convert, Web, Email, ≤ 100 KB, Lossless.

**Images → Combine into PDF**

- One image per page, in the order you set. Pages sized to each image, or A4 /
  US Letter with a margin. JPEG and PNG are embedded untouched unless you ask for
  re-encoding.
- Reorder pages by dragging a row, with the arrow buttons, or by sorting the list
  by name. A finished list can be reordered or added to and combined again; the
  earlier PDF is kept.

**The queue**

- Drop files or whole folders (scanned recursively). Each row shows original
  size, output size, change, status and progress, with show-in-folder, retry and
  remove.
- A folder you add is always scanned. Output folders the app finds _inside_ it
  are left out, so a second run does not re-process its own results, and the
  app says when it has done that. To use those outputs, add that folder itself.
- **Pause** stops starting new files and lets the ones in flight finish.
  **Cancel** aborts them, deletes anything half-written and puts them back in the
  queue.

## Privacy and safety

These are enforced in code and checked by tests, not just promised:

- **No network.** The page's Content-Security-Policy has `connect-src 'none'`,
  every request that is not for the app's own files is cancelled at the session
  level, and Chromium's background services (component updates, spellcheck
  dictionary downloads and so on) are switched off. There is no updater, crash
  reporter or analytics. An end-to-end test fails if anything even attempts to
  leave the machine.
- **Originals are never modified.** Outputs go to an `output` folder next to each
  original by default. Whatever naming rules you choose, the app refuses to write
  to a path that is one of your originals, and never gives two files in a batch
  the same output.
- **No half-written files.** Outputs are written to `<name>.partial` and renamed
  when complete.
- **No history.** The queue is forgotten when you quit. Only preferences are
  saved (`settings.json` in the app's user-data folder).
- **A sandboxed UI.** The window has no Node.js access (`contextIsolation`,
  `sandbox`, no `nodeIntegration`). It can reach the main process only through a
  small typed bridge, and every call is origin-checked and schema-validated on the
  other side.

The one exception to "no network" will be the Add-On Manager (planned): installing
ffmpeg is a download you start with a click, verified against a SHA-256 hash that
ships inside the app.

## Run it from source

Requires Node.js 22.12 or newer (24 recommended).

```sh
npm install      # also downloads the Electron binary
npm run dev      # start the app with hot reload
```

| Command             | What it does                                       |
| ------------------- | -------------------------------------------------- |
| `npm run dev`       | Run the app in development                         |
| `npm run build`     | Build main, preload and renderer into `out/`       |
| `npm test`          | Unit and integration tests (Vitest)                |
| `npm run test:e2e`  | Build, then drive the real app window (Playwright) |
| `npm run typecheck` | TypeScript, all three projects                     |
| `npm run lint`      | ESLint                                             |
| `npm run package`   | Unpacked app in `release/` for the current OS      |
| `npm run dist`      | Installers for the current OS (unsigned)           |

To run the end-to-end suite against a packaged build, package it with the
inspector fuse left on and point the suite at the executable:

```sh
npm run package -- -c.electronFuses.enableNodeCliInspectArguments=true
FILE_UTILS_E2E_EXECUTABLE="release/win-unpacked/File Utilities.exe" npx playwright test
```

The suites create every image they need, except HEIC: HEVC cannot be encoded
with the tools here, so the HEIC tests are skipped unless you supply a photo.

```sh
FILE_UTILS_HEIC_SAMPLE=/path/to/photo.heic npm test
FILE_UTILS_HEIC_SAMPLE=/path/to/photo.heic npm run test:e2e
```

The end-to-end suite always runs in a throwaway profile (`--user-data-dir`), so it
never reads or changes your own settings.

**Windows note:** if every test file fails with "Vitest failed to find the
runner", your shell's working directory has a lower-case drive letter (`c:\…`).
Node then loads Vitest twice. `cd` to the same path with an upper-case `C:\` and
run again.

## How it is put together

```
renderer (sandboxed React)  ⇄  preload (window.api)  ⇄  main  ⇄  pool of utility processes
   UI, mirrors the queue        narrow typed bridge      queue, files,     one task each:
                                                         IPC, security     sharp, pdf-lib
```

- **`src/main`** owns the queue and the batch state machine
  (`jobs/job-manager.ts`), decides where outputs go (`files/output-path.ts`),
  validates IPC (`ipc/`), and locks the app down (`security.ts`).
- **`src/engine`** runs inside Electron utility processes. A file that crashes a
  native library takes down one worker and fails one row; the app and the rest of
  the batch carry on. Killing the process is also what makes Cancel dependable.
- **`src/preload`** exposes `window.api` and nothing else.
- **`src/renderer`** is the UI. It holds no state of its own about jobs; it
  mirrors what main pushes.
- **`src/shared`** holds the contracts all of them agree on.

### Adding a tool

A tool is three files; the queue, IPC and worker pool do not change.

1. **Manifest** in `src/shared/tools/` — id, accepted extensions, a zod schema for
   its options, presets, and whether it is `per-file` or `aggregate` (many inputs,
   one output). Register it in `src/shared/tools/index.ts`.
2. **Processor** in `src/engine/processors/` — `(task, ctx) => Promise<Outcome>`.
   Register it in `src/engine/processors/index.ts`.
3. **Options panel** in `src/renderer/src/tools/`, rendered inside the shared
   `ToolWorkspace`.

`images` (per-file) and `images-to-pdf` (aggregate) are the two worked examples.

## Roadmap

- **Unlock** — remove a password you already know from PDFs (qpdf), Office files
  and ZIP archives; passwords held in memory for the session only. It will not
  guess or crack passwords.
- **PDF Compress** — Light (lossless re-pack), Medium and Aggressive (downsample
  and re-encode embedded images); optional use of a Ghostscript you already have
  installed.
- **Add-On Manager** — optional ffmpeg + ffprobe, hash-verified, with offline
  import.
- **Video and Audio** — compression presets, resolution caps, conversion, trim,
  loudness normalisation.
- **Installers** — signed builds for Windows, macOS and Linux.

## Licence

MIT — see [LICENSE](LICENSE).

Third-party components keep their own licences, notably
[sharp](https://sharp.pixelplumbing.com) (Apache-2.0) with libvips
(LGPL-3.0-or-later), [pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (MIT), and
[libheif-js](https://github.com/catdad-experiments/libheif-js) (LGPL-3.0: libheif
and libde265 compiled to WebAssembly), which reads HEIC. It ships as a separate,
replaceable file rather than inside the app archive.

HEIC photos are HEVC-coded, and HEVC is covered by patents in some countries. sharp
leaves it out for that reason; this app reads it through libheif-js. If you
distribute builds commercially, check whether that matters where you ship.
