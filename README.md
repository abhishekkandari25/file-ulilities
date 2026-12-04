# File Utilities

A desktop app for bulk file jobs — compress, resize and convert images, combine
them into a PDF, remove a password you know from documents or put one on them,
watermark PDFs and pictures, shrink, merge and split PDFs, compress, convert, crop
and cut videos — that does
all of its work on your own computer. No uploads, no telemetry, no account.

Built with Electron, React, TypeScript and Tailwind CSS. MIT licensed.

> **Status: early.** Images, Unlock, Protect, Watermark, PDF (compress, merge, pages), Video and the
> Add-On Manager work today. Audio is planned and appears in the app as "Soon". There are no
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
| 7z (with the 7-Zip add-on)                        | removed                                      | —                                                                                    |
| RAR (with the 7-Zip add-on)                       | removed; the copy is a ZIP                   | —                                                                                    |

The password to open always has to be typed. Limits on editing never needed one:
they are a note inside a file that already opens, asking the application to
refuse changes, and the copy simply leaves the note out.

- Type one password, or several: every file is tried with each, exactly as typed.
  Nothing is varied or guessed. Caps Lock is pointed out, and so is a stray space
  at either end (the usual result of a paste), with a one-click fix.
- Each row says what happened in plain words: **Unlocked**, **Wrong password**,
  **Needs password**, **Not locked**, **Not supported**, **Needs add-on**. When
  some files are still locked, a new password box is ready; type and press Enter,
  and only those files are tried again.
- A file that opens for anyone but cannot be printed, copied from or edited (a
  restricted PDF, a workbook with protected sheets, a document with a "password
  to modify") needs no password at all: add it and press Unlock.
- Only the protecting element is taken out of an Office file. Every other part is
  copied as it is, and settings that are present but switched off are left alone.
- 7z and RAR archives are opened by the optional [7-Zip add-on](#add-ons);
  without it their rows say **Needs add-on**, and are tried again once it is
  installed. 7-Zip cannot take a password off in place, so the archive is unpacked
  and packed again: the copy holds the same files, folders, names and dates, but
  it is a new archive. A RAR comes back as a ZIP, because only WinRAR itself can
  write RAR. One password has to open the whole archive, the disk needs room for
  the unpacked files while the copy is made, and an archive that holds links to
  other files is refused rather than copied without them.
- Not supported yet: OpenDocument files (`.odt`, `.ods`, `.odp`).
- Tested against files written by LibreOffice as well as the app's own fixtures
  (`tests/fixtures/office`). Microsoft Office itself has not been tried yet. RAR
  is tested with archives the test suite builds itself to the published RAR 5
  format; archives written by WinRAR, the older RAR 4 format and multi-part
  archives have not been tried yet.
- Passwords are kept in memory only. They are never written to settings, logs or
  any file, never passed on a command line, and are gone when you close the app.
  An end-to-end test searches the app's whole profile folder for them.

**Protect**

Puts a password to open on a copy of each file. The original is left as it is.

| File                                              | Encryption                                       |
| ------------------------------------------------- | ------------------------------------------------ |
| PDF                                               | AES-256; nothing else is limited once it is open |
| Word, Excel, PowerPoint (`.docx` `.xlsx` `.pptx`) | AES-256, the way Office itself encrypts          |
| ZIP                                               | AES-256 (default) or ZipCrypto, your choice      |

- Type the password twice; Start waits until both are the same. It is hidden
  unless you tick **Show password**, and Caps Lock or a space at either end is
  pointed out.
- Every copy is opened with the password before it is saved: a copy that does not
  open is thrown away, never left for you to find out later.
- **ZIP archives:** AES-256 is strong, but some unzip tools built into Windows and
  macOS cannot open it (7-Zip, WinRAR and Keka can). ZipCrypto opens almost
  anywhere and is easily broken. Either way the names of the files inside stay
  readable, as the ZIP format has it. A ZIP password can only use English
  letters, digits, spaces and keyboard symbols: the format never said how other
  letters become bytes, and 7-Zip neither writes nor opens such passwords.
- Left as they are, and the row says why: a file that already has a password
  (Unlock it first to change it), a PDF whose printing or copying is limited, and
  the older `.doc` `.xls` `.ppt` formats (save them as `.docx` `.xlsx` `.pptx`
  first). 7z and RAR archives are not accepted.
- A password can be at most 127 bytes long (fewer characters with accented or
  non-Latin letters): a PDF reads no more of it, and a longer one would be cut
  short without a word.
- Like Unlock's, the password stays in memory: never saved, logged or put on a
  command line.

**Watermark**

Draws a line of text over every page of a PDF, or over a picture, on a copy. The
original is left as it is.

- **Where:** diagonally or straight across the middle, repeated over the whole
  page, or along the top or bottom edge. Size, colour (grey, black, red, blue,
  white) and opacity are your choice, and a preview shows them on a sample page
  and a sample photo as you type.
- The size follows the page, so the watermark looks the same on a small photo as
  on a poster, and on every page of a PDF whose pages differ in size. It stands
  upright on pages that are turned, and stays inside a page's crop box.
- The text is drawn as shapes, with the bundled Noto Sans: it looks the same in
  every PDF reader and cannot be selected or copied as text. It can use letters of
  European languages (Latin, Greek and Cyrillic), digits and common symbols, up
  to 100 characters; the box says which characters it cannot show.
- **PDFs** keep their text, links, forms and bookmarks; the watermark is laid over
  each page by qpdf. Limits on printing or copying are kept. A PDF that needs a
  password to open is left as it is (Unlock it first), and a signed PDF is
  watermarked with a note that its signature is no longer valid in the copy.
- **Pictures** keep their format (HEIC → JPEG and SVG → PNG, as in Images) and are
  saved at high quality. A photo's orientation is applied first, so the text is
  never sideways; an animated GIF or WebP gets it on every frame. Like Images, the
  copy keeps no location or camera details.

**PDF → Compress**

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

**PDF → Merge**

- Every page of every PDF in the list, in the list's order, as one new PDF.
  Drag rows, use their arrows or sort the list to change the order; the file
  name is yours to choose.
- Each file is checked before anything is written: a PDF with a password, a
  restricted one (its limits would not carry over to the merged file) or a
  damaged one is named on its own row and nothing is saved. Pressing Merge again
  leaves that file out, and the bar says so.

**PDF → Pages**

| Action     | What each PDF becomes                                                        |
| ---------- | ---------------------------------------------------------------------------- |
| **Keep**   | a copy with only the pages typed, in the order typed                         |
| **Remove** | a copy with every page but those                                             |
| **Rotate** | a copy with those pages turned right, left or upside down                    |
| **Split**  | a folder of PDFs: every N pages, or one for each range typed (`a-01-03.pdf`) |

- Pages are typed like `1-3, 5, 8-last`; `odd`, `even`, `all`, open ranges
  (`8-`, `-3`) and backwards ranges (`last-1`, for reversing) work too. Each file
  is read against its own length, so one list works for PDFs of any size: a page
  a file does not have is noted on its row, and a file left with nothing to do
  is left alone and tried again once the settings change.
- A copy keeps a restricted PDF's limits. Splitting one would lose them, so a
  restricted PDF is not split. Signatures do not survive any change, and a
  signed file's row says so.
- A split never replaces an existing folder: a second split of the same file
  goes to a numbered folder beside the first.

**Video** (with the [ffmpeg add-on](#add-ons))

Takes MP4, MOV, MKV, WebM, AVI, WMV, MTS/M2TS, MPEG, 3GP and FLV. One video is
worked on at a time, with every core; the other tools keep running beside it.

| Save as               | Codec           | Notes                                                              |
| --------------------- | --------------- | ------------------------------------------------------------------ |
| Same as original      | each file's own | MP4, MOV, MKV and WebM stay as they are; the rest become H.264 MP4 |
| MP4 · H.264           | H.264           | plays everywhere                                                   |
| MP4 · H.265           | H.265 (HEVC)    | about half the size; tagged so Apple devices play it               |
| MP4 · AV1, WebM · AV1 | AV1 (SVT-AV1)   | smallest, slowest to make                                          |
| WebM · VP9            | VP9             | for websites                                                       |

- **Quality** — High, Balanced or Small (constant quality: each file gets the
  size its content needs); **Fit a file size**, for example "≤ 25 MB", in two
  passes aimed at the size, where a long video is scaled down to stay watchable
  and one that cannot fit is left out with the size it would need; or **Copy as
  is**, with no re-encoding at all, so only the container, the cut and the
  metadata change (a MOV becomes an MP4 in seconds). A video whose codec cannot
  go into the new container is re-encoded at high quality instead, and its row
  says so.
- **Picture** — a cap on the shorter side (2160 down to 360, never enlarged) and
  a centred crop to 16:9, 9:16, 1:1 or 4:5. Phone videos recorded sideways come
  out upright.
- **Cut** — one start and end for the whole batch, typed as "1:30" or "90". A
  copied cut starts at the nearest keyframe, so it may begin a moment early.
- **Sound** — kept (copied when it fits), made smaller, or removed. WebM gets
  Opus, everything else AAC.
- Metadata (location, dates, camera) is removed by default; each track's language
  is kept. HDR stays HDR in H.265, AV1 and VP9, and is converted to standard range
  for H.264. Subtitles are kept from MKV to MKV only, and the row says when they
  were left out.
- A re-compression that would not be smaller is not saved.
- Only real video containers are opened: a playlist or a network address dressed
  up as an `.mp4` is refused, and data tracks such as a camera's GPS log are never
  copied.
- Presets: Smaller MP4, ≤ 25 MB, Vertical 9:16, H.265 archive, AV1 for websites,
  Change container only.
- Software encoders only for now; encoding on the graphics card is not used.
- Not every ffmpeg can write everything. The app asks the installed copy what it
  has, shows it on the Add-Ons page, and greys out the formats and presets it
  lacks. A video that needs something missing is refused before any work starts,
  with a row that says what to change; "Same as original" moves to another codec
  the container takes instead (its row says so). Changing the format, or
  installing a fuller ffmpeg, makes the main button try those rows again.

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
- **Passwords stay in memory.** What you type under Unlock or Protect is never saved, logged
  or put on a command line (the PDF and archive engines read it from standard
  input), and is cleared when the window closes.
- **A sandboxed UI.** The window has no Node.js access (`contextIsolation`,
  `sandbox`, no `nodeIntegration`). It can reach the main process only through a
  small typed bridge, and every call is origin-checked and schema-validated on the
  other side.

## Add-ons

Some engines are too large, or too differently licensed, to ship inside the app.
There are two:

- **ffmpeg** (with ffprobe), which the Video tool uses, and the Audio tool will.
  GPL.
- **7-Zip**, which Unlock uses to open RAR and 7z archives. LGPL, with a
  restriction on its RAR code: that code may not be used to re-create RAR's own
  compression method.

Each is a separate program under its own licence; the app runs it and stays MIT.

There are three ways to get one, all on the Add-Ons page:

- **Download and install.** The only thing in the app that goes online, and only
  when you press the button. The page shows what will be fetched, from which
  host, how large it is and its SHA-256 before you do.
- **Import from a file.** For computers that are offline: fetch the same file
  elsewhere and pick it. If it is the expected file it counts as verified; if it
  is anything else the app asks before going on, and marks it as unverified.
- **Use my own copy.** Point the app at a copy you already have (it also notices
  one on your PATH, ffmpeg in Homebrew's and MacPorts' folders on a Mac, and
  7-Zip where its Windows installer puts it). Nothing is copied; removing it only
  forgets it. Your copy is asked again what it can do each time the app starts,
  since it may have been upgraded.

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
  cancelled install leaves things as they were. 7-Zip must also be version 25.01
  or newer, since older ones could be made to write outside the folder they were
  unpacking into, and must be a build that can unpack RAR, which some packaged
  copies cannot.
- **The window cannot steer any of it.** It can only name an add-on. Addresses
  come from the catalogue, and files and programs from pickers you answer.

ffmpeg downloads are offered for Windows and Linux (x64 and arm64). On macOS,
install ffmpeg yourself and use your own copy. `brew install ffmpeg-full` has
everything the Video tool uses; the plain `brew install ffmpeg` has all of it but
one, turning HDR video into standard-range H.264 (it is built without zimg). A
Mac app started from the Finder does not see the shell's PATH, so the app looks
in `/opt/homebrew/opt/ffmpeg-full/bin`, `/opt/homebrew/bin`, their `/usr/local`
twins and MacPorts' `/opt/local/bin` itself, and opens the "Use my own copy"
picker there.
7-Zip downloads are offered for Windows, Linux and macOS, and hold the 7-Zip
project's own builds. So far only the Windows x64 downloads have been installed
and run. For a 7-Zip of your own, take the build from 7-zip.org: the one Homebrew
installs is built without the RAR decoder and is not accepted.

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
use the real ffmpeg or the real 7-Zip (every test of Unlock on 7z and RAR is one
of them, and every test that really converts a video) need the mirror files and
are skipped without them; run
`node scripts/build-addon-mirror.mjs --target=win-x64` (or your platform) once to
get them. Add `--addon=7zip` to fetch only 7-Zip, which is about a megabyte.

### Publishing the add-on files

The app downloads add-ons from this repository's own releases, so that the address
and the bytes behind it never change.

1. Edit `scripts/addon-sources.json`: for the add-on in question, the upstream
   build of each platform and its SHA-256, the version, and a new `release` tag.
   Each add-on has a release of its own.
2. Run `node scripts/build-addon-mirror.mjs` (with `--addon=<id>` for just one).
   It downloads each upstream build, checks it, keeps only what the app runs plus
   the licence and a note of where the source code is, writes the result to
   `release-addons/<release>/`, and records each file's size and SHA-256 in
   `src/main/addons/catalog.json`. The same inputs always give the same bytes.
   7-Zip's Windows builds are installers that only 7-Zip can open: on Windows the
   script fetches the project's small `7zr.exe` for that, itself pinned by hash;
   elsewhere it uses the `7zz` on your PATH, or the one `SEVEN_ZIP` names.
3. Create a release with exactly that tag and attach the `.zip` files as they are
   (`RELEASE-NOTES.md` in the same folder is its description):
   `gh release create <release> release-addons/<release>/*.zip --notes-file release-addons/<release>/RELEASE-NOTES.md`
4. Check it for real. This downloads the file from GitHub through the app, in a
   throwaway profile, and then runs the installed program:
   `FILE_UTILS_LIVE_DOWNLOAD=1 npx playwright test e2e/addons-live.spec.ts`
   (it is skipped unless asked for, because it goes online).
5. Commit `catalog.json` and `addon-sources.json`, and release the app.

ffmpeg is GPL software and 7-Zip is LGPL. Whoever publishes these files is
redistributing them, and has to keep the licence text and the pointer to the
source code that the script puts in each archive and in the release notes.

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
examples. `unlock` shows a tool that takes session passwords (`usesSecrets`),
drives a bundled command-line engine, and uses an add-on when one is installed
(`usesAddons`); `pdf-compress` shows one whose main button re-tries rows after a
setting changes (`RunPlan` in the renderer); `video` shows one that runs a single
file at a time (`maxConcurrent`), since each of its tasks already uses every core;
`pdf-pages` shows one whose output can be a folder of files (`outputKind`), which
the processor writes as a `.partial` folder and renames into place.

## Roadmap

- **PDF Compress** — optional use of a Ghostscript you already have installed,
  for PDFs the built-in picture pass cannot shrink.
- **Add-ons** — an ffmpeg download for macOS.
- **Audio** — trim, conversion, bitrate, loudness normalisation.
- **Video** — encoding on the graphics card, a different cut for each file.
- **Installers** — signed builds for Windows, macOS and Linux.

## Licence

MIT — see [LICENSE](LICENSE).

Third-party components keep their own licences, notably
[sharp](https://sharp.pixelplumbing.com) (Apache-2.0) with libvips
(LGPL-3.0-or-later), [pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (MIT), and
[libheif-js](https://github.com/catdad-experiments/libheif-js) (LGPL-3.0: libheif
and libde265 compiled to WebAssembly), which reads HEIC. It ships as a separate,
replaceable file rather than inside the app archive.

Watermark draws its text with [Noto Sans](https://notofonts.github.io) Bold (SIL Open
Font License 1.1; the licence ships as `licenses/NotoSans-OFL.txt`), read by
[opentype.js](https://opentype.js.org) (MIT). The font is never embedded in the
files: only the shapes of the letters used are drawn.

Unlock, Protect, Watermark and the PDF tools use [qpdf](https://qpdf.sourceforge.io) (Apache-2.0),
[officecrypto-tool](https://github.com/zurmokeeper/officecrypto-tool) (MIT) and
[zip.js](https://gildas-lormeau.github.io/zip.js/) (BSD-3-Clause). qpdf is not
compiled into the app: the project's own release for each platform is shipped
unmodified as a separate program, together with the libraries that release
carries, some of which have their own licences (LGPL among them on Linux).
Nothing under the AGPL (Ghostscript, MuPDF) is bundled.

The add-ons are never part of the app: [ffmpeg](https://ffmpeg.org) (GPL-3.0-or-later)
and [7-Zip](https://www.7-zip.org) (LGPL-2.1-or-later, with a restriction on its
RAR code) are fetched, imported or pointed to by whoever uses the app, and run as
separate programs.

HEIC photos are HEVC-coded, and HEVC is covered by patents in some countries. sharp
leaves it out for that reason; this app reads it through libheif-js. If you
distribute builds commercially, check whether that matters where you ship.
