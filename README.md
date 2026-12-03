# File Utilities

A desktop app for bulk file jobs — compress, resize and convert images, combine
them into a PDF, remove a password you know from documents, shrink PDFs — that
does all of its work on your own computer. No uploads, no telemetry, no account.

Built with Electron, React, TypeScript and Tailwind CSS. MIT licensed.

> **Status: early.** Images, Unlock, PDF Compress and the Add-On Manager work
> today. Video and Audio are planned and appear in the app as "Soon". There are no
> installers yet; run it from source.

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

**Unlock**

Makes a copy without the password, for files whose password you know. It does
not guess, recover or crack passwords, and the original keeps its protection.

| File                                              | Password to open                             | Limits on editing                                                                    |
| ------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------ |
| PDF                                               | removed                                      | print / copy / edit restrictions removed                                             |
| Word, Excel, PowerPoint (`.docx` `.xlsx` `.pptx`) | removed                                      | "password to modify", protected sheets, locked workbooks, restricted editing removed |
| Word, Excel (`.doc` `.xls`)                       | removed (some old schemes are not supported) | kept: cannot be removed from the old formats                                         |
| PowerPoint (`.ppt`)                               | untested                                     | kept                                                                                 |
| ZIP                                               | removed                                      | —                                                                                    |

The password to open always has to be typed. Limits on editing never needed one:
they are a note inside a file that already opens, asking the application to
refuse changes, and the copy simply leaves the note out.

- Type one password, or several: every file is tried with each, exactly as typed.
  Nothing is varied or guessed. Caps Lock is pointed out, and so is a stray space
  at either end (the usual result of a paste), with a one-click fix.
- Each row says what happened in plain words: **Unlocked**, **Wrong password**,
  **Needs password**, **Not locked**, **Not supported**. When some files are still
  locked, a new password box is ready; type and press Enter, and only those files
  are tried again.
- A file that opens for anyone but cannot be printed, copied from or edited (a
  restricted PDF, a workbook with protected sheets, a document with a "password
  to modify") needs no password at all: add it and press Unlock.
- Only the protecting element is taken out of an Office file. Every other part is
  copied as it is, and settings that are present but switched off are left alone.
- Not supported yet: RAR and 7z archives, and OpenDocument files (`.odt`, `.ods`,
  `.odp`).
- Tested against files written by LibreOffice as well as the app's own fixtures
  (`tests/fixtures/office`). Microsoft Office itself has not been tried yet.
- Passwords are kept in memory only. They are never written to settings, logs or
  any file, never passed on a command line, and are gone when you close the app.
  An end-to-end test searches the app's whole profile folder for them.

**PDF Compress**

| Level          | What it does                                                      |
| -------------- | ----------------------------------------------------------------- |
| **Light**      | Re-packs the file. Nothing visible changes; savings are small.    |
| **Medium**     | Also reduces pictures to 150 dpi. Fine on screen and in print.    |
| **Aggressive** | Pictures at 100 dpi, visibly softer. For email and upload limits. |

- Scans and photo-heavy PDFs shrink the most. Only pictures are changed; typed
  text, fonts and vector drawings are left exactly as they are.
- A copy that would not be smaller is never saved. Choosing a stronger level
  afterwards re-tries just the files that did not shrink.
- Pictures that cannot be re-encoded safely are left alone: masks, transparency,
  CMYK, indexed colour, and flat artwork such as diagrams, which JPEG would smear.
- Digitally signed PDFs are left out unless you tick a box for that run, because
  any rewrite invalidates the signature. Password-protected PDFs are left out
  with a pointer to Unlock.

**The queue**

- Drop files or whole folders (scanned recursively), or choose them. Each row
  shows its sizes and, in one place, its status, the reason for it, and its
  progress while it is being worked on.
- One main button says what it will do ("Unlock 6 files", "Compress 3 files") and
  the line beside it says what to do next. Rows that failed for a reason you have
  since fixed are picked up again by that same button.
- A folder you add is always scanned. Output folders the app finds _inside_ it
  are left out, so a second run does not re-process its own results, and the
  app says when it has done that. To use those outputs, add that folder itself.
- **Pause** stops starting new files and lets the ones in flight finish.
  **Cancel** aborts them, deletes anything half-written and puts them back in the
  queue.

## Privacy and safety

These are enforced in code and checked by tests, not just promised:

- **No network, with one exception you trigger yourself.** The page's
  Content-Security-Policy has `connect-src 'none'`, every request that is not for
  the app's own files is cancelled at the session level, and Chromium's background
  services (component updates, spellcheck dictionary downloads and so on) are
  switched off. There is no updater, crash reporter or analytics. An end-to-end
  test fails if anything even attempts to leave the machine. The exception is
  downloading an add-on, described under [Add-ons](#add-ons).
- **Originals are never modified.** Outputs go to an `output` folder next to each
  original by default. Whatever naming rules you choose, the app refuses to write
  to a path that is one of your originals, and never gives two files in a batch
  the same output.
- **No half-written files.** Outputs are written to `<name>.partial` and renamed
  when complete.
- **No history.** The queue is forgotten when you quit. Only preferences are
  saved (`settings.json` in the app's user-data folder).
- **Passwords stay in memory.** What you type under Unlock is never saved, logged
  or put on a command line (the PDF engine reads it from standard input), and is
  cleared when the window closes.
- **A sandboxed UI.** The window has no Node.js access (`contextIsolation`,
  `sandbox`, no `nodeIntegration`). It can reach the main process only through a
  small typed bridge, and every call is origin-checked and schema-validated on the
  other side.

## Add-ons

Some engines are too large, or too differently licensed, to ship inside the app.
The first is **ffmpeg** (with ffprobe), which the Video and Audio tools will use.
It is a separate program under the GPL; the app runs it and stays MIT.

There are three ways to get one, all on the Add-Ons page:

- **Download and install.** The only thing in the app that goes online, and only
  when you press the button. The page shows what will be fetched, from which
  host, how large it is and its SHA-256 before you do.
- **Import from a file.** For computers that are offline: fetch the same file
  elsewhere and pick it. If it is the expected file it counts as verified; if it
  is anything else the app asks before going on, and marks it as unverified.
- **Use my own copy.** Point the app at an ffmpeg you already have (it also
  notices one on your PATH). Nothing is copied; removing it only forgets it.

How the download is kept honest:

- **The fingerprint ships inside the app** (`src/main/addons/catalog.json`). A
  hash fetched from the same place as the file would prove nothing, so a new
  add-on version means a new app release. A file that does not match is deleted
  without being unpacked or run.
- **One narrow gate.** Downloads run in a network session of their own, with no
  cookies or cache, that lets a request out only while a download you started is
  in progress, and only to the mirror's hosts over HTTPS. Each step of a redirect
  is checked the same way. The window's own session stays fully blocked.
- **Nothing in an archive is trusted.** Names that climb out of the folder,
  absolute paths, links, password-protected entries and absurd sizes are refused
  before anything is written.
- **Tested before it is switched on.** Each program is run once and must answer as
  itself. Only then is the add-on put in place, in one step, so a failed or
  cancelled install leaves things as they were.
- **The window cannot steer any of it.** It can only name an add-on. Addresses
  come from the catalogue, and files and programs from pickers you answer.

Downloads are offered for Windows and Linux (x64 and arm64); so far only the
Windows x64 one has been installed and run. On macOS, install ffmpeg yourself (for
example `brew install ffmpeg`) and use your own copy.

## Run it from source

Requires Node.js 22.12 or newer (24 recommended).

```sh
npm install      # also downloads Electron and the bundled PDF engine (qpdf)
npm run dev      # start the app with hot reload
```

`npm install` fetches the official qpdf build for your platform into
`resources/bin/` and checks it against a SHA-256 hash pinned in
`scripts/binaries.json`. That is a build-time download; the app itself never
goes online. Run `npm run fetch:binaries` to repeat it.

| Command                               | What it does                                       |
| ------------------------------------- | -------------------------------------------------- |
| `npm run dev`                         | Run the app in development                         |
| `npm run build`                       | Build main, preload and renderer into `out/`       |
| `npm test`                            | Unit and integration tests (Vitest)                |
| `npm run test:e2e`                    | Build, then drive the real app window (Playwright) |
| `npm run typecheck`                   | TypeScript, all three projects                     |
| `npm run lint`                        | ESLint                                             |
| `npm run fetch:binaries`              | Download and verify the bundled engines again      |
| `node scripts/build-addon-mirror.mjs` | Prepare the add-on files and pin their hashes      |
| `npm run package`                     | Unpacked app in `release/` for the current OS      |
| `npm run dist`                        | Installers for the current OS (unsigned)           |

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

The add-on tests point the app at a small web server on your own machine in place
of the mirror, which the app accepts only when run from source. The ones that
install the real ffmpeg need the mirror file and are skipped without it; run
`node scripts/build-addon-mirror.mjs --target=win-x64` (or your platform) once to
get it.

### Publishing the add-on files

The app downloads add-ons from this repository's own releases, so that the address
and the bytes behind it never change.

1. Edit `scripts/addon-sources.json`: the upstream build of each platform and its
   SHA-256, the version, and a new `release` tag.
2. Run `node scripts/build-addon-mirror.mjs`. It downloads each upstream build,
   checks it, keeps only what the app runs plus the licence and a note of where
   the source code is, writes the result to `release-addons/<release>/`, and
   records each file's size and SHA-256 in `src/main/addons/catalog.json`. The
   same inputs always give the same bytes.
3. Create a release with exactly that tag and attach the `.zip` files as they are
   (`RELEASE-NOTES.md` in the same folder is its description):
   `gh release create <release> release-addons/<release>/*.zip --notes-file release-addons/<release>/RELEASE-NOTES.md`
4. Check it for real. This downloads the file from GitHub through the app, in a
   throwaway profile, and then runs the installed program:
   `FILE_UTILS_LIVE_DOWNLOAD=1 npx playwright test e2e/addons-live.spec.ts`
   (it is skipped unless asked for, because it goes online).
5. Commit `catalog.json` and `addon-sources.json`, and release the app.

ffmpeg is GPL software. Whoever publishes these files is redistributing it, and has
to keep the licence text and the pointer to the source code that the script puts
in each archive and in the release notes.

**Windows note:** if every test file fails with "Vitest failed to find the
runner", your shell's working directory has a lower-case drive letter (`c:\…`).
Node then loads Vitest twice. `cd` to the same path with an upper-case `C:\` and
run again.

## How it is put together

```
renderer (sandboxed React)  ⇄  preload (window.api)  ⇄  main  ⇄  pool of utility processes
   UI, mirrors the queue        narrow typed bridge      queue, files,     one task each:
                                                         IPC, security,    sharp, pdf-lib,
                                                         passwords         qpdf, zip.js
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

`images` (per-file) and `images-to-pdf` (aggregate) are the simplest worked
examples. `unlock` shows a tool that takes session passwords (`usesSecrets`) and
drives a bundled command-line engine; `pdf-compress` shows one whose main button
re-tries rows after a setting changes (`RunPlan` in the renderer).

## Roadmap

- **PDF Compress** — optional use of a Ghostscript you already have installed,
  for PDFs the built-in picture pass cannot shrink.
- **Unlock** — 7z and RAR archives, through an optional add-on.
- **Add-ons** — a download for macOS; 7-Zip, for RAR and 7z.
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

Unlock and PDF Compress use [qpdf](https://qpdf.sourceforge.io) (Apache-2.0),
[officecrypto-tool](https://github.com/zurmokeeper/officecrypto-tool) (MIT) and
[zip.js](https://gildas-lormeau.github.io/zip.js/) (BSD-3-Clause). qpdf is not
compiled into the app: the project's own release for each platform is shipped
unmodified as a separate program, together with the libraries that release
carries, some of which have their own licences (LGPL among them on Linux).
Nothing under the AGPL (Ghostscript, MuPDF) is bundled.

HEIC photos are HEVC-coded, and HEVC is covered by patents in some countries. sharp
leaves it out for that reason; this app reads it through libheif-js. If you
distribute builds commercially, check whether that matters where you ship.
