# File Utilities

A desktop app for bulk file jobs — compress, resize and convert images, combine
them into a PDF, remove a password you know from documents or put one on them,
watermark PDFs and pictures, shrink, merge and split PDFs or turn their pages into images, make scans searchable, compress, convert, crop
and cut videos or join clips, convert and cut sound or take it out of videos, make ZIP archives
and unpack any archive — that does all of its work on your own computer. No uploads, no telemetry, no account.

Built with Electron, React, TypeScript and Tailwind CSS. MIT licensed.

> **Status: early.** Images, Unlock, Protect, Watermark, PDF (compress, merge, pages, images, make searchable), Video
> (convert, join), Audio, Archives, Spreadsheets and the Add-On Manager work today. Install it
> from the [releases](#install), or [run it from source](#run-it-from-source).

## Install

Download the file for your computer from the
[latest release](https://github.com/abhishekkandari25/file-ulilities/releases/latest).
`x64` (on Linux `x86_64` or `amd64`) is for Intel and AMD processors, `arm64` for
Arm ones: Apple Silicon Macs, Snapdragon laptops.

| Computer | File                                                                                      |
| -------- | ----------------------------------------------------------------------------------------- |
| Windows  | `file-utilities-<version>-win-x64-setup.exe`; the `.zip` runs without being installed     |
| macOS    | `file-utilities-<version>-mac-arm64.dmg` (Apple Silicon) or `-mac-x64.dmg` (Intel)        |
| Linux    | `file-utilities-<version>-linux-x86_64.AppImage`, or `-linux-amd64.deb` for Debian/Ubuntu |

The builds are not signed yet, so the first time:

- **Windows** says "Windows protected your PC". Click **More info**, then **Run
  anyway**.
- **macOS** says Apple cannot check the app for malicious software, and may add
  "This software needs to be updated. Contact the developer for more
  information." Nothing is wrong with it: it is not notarised by Apple. Close the
  message (not **Move to Trash**), open **System Settings → Privacy & Security**,
  scroll down to the message about File Utilities, click **Open Anyway** and
  confirm. macOS asks only once.
- **Linux:** make the AppImage executable (`chmod +x`) and run it. It needs FUSE 2
  (`sudo apt install libfuse2t64` on Ubuntu 24.04 and newer, `libfuse2` before).
  If it does not start, install the `.deb` instead:
  `sudo apt install ./file-utilities-<version>-linux-amd64.deb`.

`SHA256SUMS.txt` in the release lists every file's SHA-256: compare it with
`Get-FileHash <file>` (PowerShell), `shasum -a 256 <file>` (macOS) or
`sha256sum <file>` (Linux).

The app never checks for updates or goes online by itself; new versions appear on
the releases page.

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
- **Rotate** — turn 90° either way or 180°, and mirror left to right or top to
  bottom, as the picture is seen (a photo is put upright first). Crop and resize
  then apply to the turned picture. Animations are turned frame by frame.
- **Adjust** — brightness and contrast, from -100 to 100. They change lightness
  only, so colours keep their hue, transparency is left alone and areas made
  white for JPEG stay white. At 0 the file comes out exactly as before.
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

**Metadata**

Makes a copy of a file that says nothing about who made it, or with what.

- **PDFs:** the document information (title, author, subject, keywords, the
  programs that made the file, its dates) and the XMP metadata are removed
  completely, and the copy is checked before it is saved. Limits on printing or
  copying are kept.
- **Word, Excel and PowerPoint** (`.docx`, `.xlsx`, `.pptx` and their macro and
  template kinds): the core, extended and custom properties are emptied: author,
  who saved it last, company, manager, title, template, editing time, dates and
  anything a company's own software added. Every other part of the file is
  copied as it is, byte for byte.
- Nothing on the pages, sheets or slides is changed. **Comments and tracked
  changes keep the names on them**: a row says so when a file has any, since
  taking those out is a decision for whoever wrote the file.
- A file that has nothing to remove gets no copy. One with a password is left to
  Unlock, a signed PDF is left alone (the copy would break its signature), and
  the older `.doc`, `.xls` and `.ppt` formats are not read.
- For photos, use Images: its copies carry no camera details or location.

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

**PDF → Page numbers**

Draws a line along the top of every page, along the bottom, or both, on a copy.

- Type what each line says. `{page}`, `{total}`, `{date}` and `{file}` are filled
  in on every page: `Page {page} of {total}` gives "Page 3 of 12". Examples to
  start from, and a preview of a sample page, are beside the boxes.
- Each line sits on the left, in the centre or on the right. Size and colour are
  your choice, the date is written three ways (14 December 2026, December 14,
  2026, 2026-12-14), and the first page can be left without, as a cover is.
- **Bates numbers:** set the number of the first page (up to 99,999,999) and how
  many digits it has; `DOC{page}` with six digits gives DOC000001, DOC000002…
  Every file starts again at the first number: a run does not carry on from one
  file to the next, and each row says which numbers its file got.
- The lines follow the page: upright on pages that are turned, inside a page's
  crop box, and smaller on a page too narrow for them. They are drawn as shapes
  with the bundled Noto Sans, each letter stored once however many pages use it,
  so they look the same in every reader. The same characters as Watermark.
- The lines go **over** whatever is already at the edge of a page; nothing is
  moved out of their way. Text, links, forms and bookmarks are kept, as are
  limits on printing or copying. A PDF that needs a password to open is left to
  Unlock, and a signed PDF is numbered with a note that its signature is no
  longer valid in the copy.

**PDF → To images**

- Draws each page as a PNG (every pixel kept) or a JPEG (smaller; quality
  1-100) at 72, 150 or 300 DPI. A page is drawn as a viewer shows it, with its
  notes and filled-in form fields, on white.
- All pages by default, or only those typed in the same way as under Pages
  (`1-3, 5, 8-last`).
- One page gives one image named after the PDF (`report.png`). More give a
  folder named after it with one image per page, numbered so they sort
  (`report/page-001.png` for a PDF of 100 pages or more).
- Drawn by [PDFium](https://pdfium.googlesource.com/pdfium/), the PDF engine in
  Chrome, built as WebAssembly and shipped inside the app: nothing to install.
- PDFs are treated as untrusted. A page that would be over 100 million pixels
  (or 65,500 on a side) at the chosen resolution is drawn smaller, and its row
  says so. A PDF over 500 MB is not opened, at most 10,000 pages are drawn at a
  time, and the disk is checked for room first.
- A PDF that needs a password to open, or limits printing or copying, is left
  to Unlock: an image would keep none of its limits.

**PDF → To text**

- Saves the text of a PDF, a scan or a photo as a plain text file
  (`report.pdf` → `output/report.txt`): UTF-8, one page after another with an
  empty line between them.
- Text a PDF already has is taken as it is, which costs next to nothing. A page
  that is a picture is read as in Make searchable, in the languages you choose,
  so one file can mix both. A row says how many pages were read that way and how
  many had nothing on them.
- It is the words in the order the file stores them: columns, tables and other
  layout are not kept. Reading a picture is never perfect: check what matters.
- A PDF that has a password, or that limits copying, is left to Unlock, since a
  text file keeps no limits. A file with no text anywhere gets no copy.

**PDF → Office → PDF** (with your own [LibreOffice](#libreoffice))

- Turns Word (.doc, .docx, .docm, .dot, .dotx), PowerPoint (.ppt, .pptx, .pptm,
  .pps, .ppsx), RTF and OpenDocument text and presentations (.odt, .odp) into
  PDFs, one each with the same name (`report.docx` → `output/report.pdf`). The
  row says how many pages it has: "12 pages."
- What a file is decides, not its name: a spreadsheet, a ZIP archive or a PDF
  named `.docx` is turned away before LibreOffice is started.
- **Laid out by LibreOffice,** so a page can differ a little from Word or
  PowerPoint. A font that is not on the computer is replaced by a similar one
  (one with the same letter widths where LibreOffice has it, such as Carlito
  for Calibri), which can move line and page breaks. The PDF does not say
  which fonts were replaced; install the fonts for an exact match.
- **A file with a password is skipped** ("Has a password. Unlock it first.")
  without starting LibreOffice, so LibreOffice never sits waiting for one. A
  Word or PowerPoint password is found by reading the file, an OpenDocument
  one in the package's list of encrypted parts. A file Office encrypted with
  its own built-in password (as it does for "read-only recommended") is
  decrypted and converted. Remove a password with Unlock (Word and
  PowerPoint) or in LibreOffice, then convert the copy without it.
- **A private LibreOffice for each file.** Every conversion starts LibreOffice
  with a private, throwaway profile in the temporary folder, never your own:
  your LibreOffice settings, recent files and trusted folders are never read or
  changed, and LibreOffice can be open while the tool runs. The file is copied
  into a private folder, converted there, and the PDF is checked (not empty,
  really a PDF, opens) before it is written beside its final name as
  `.partial` and renamed into place. The private folder is removed whatever
  happens.
- **Documents are treated as untrusted:**
  - **Macros never run.** The profile sets macro security to "very high" with
    no trusted folders and macros switched off. A test proves it with a
    document whose macro writes a file and is bound to opening it and to every
    event a PDF export could set off: opened by LibreOffice with a profile that
    allows macros, it does write the file (so the test document works);
    converted by the tool, it never does; opened with the tool's profile, it
    has not after 30 seconds.
  - **Nothing is fetched from the internet.** Links are never updated as a
    document opens, and every web address goes to a proxy that is nowhere
    (port 9 of the computer itself), with no exceptions. A test proves it with
    documents (.odt, .docx, .odp, .rtf) whose pictures, background, frame,
    section, object, template and fields link to a web server on the computer:
    LibreOffice with a plain profile requests them; converted by the tool, the
    server gets no request at all. Update checks, crash reports, Java and
    OpenCL are switched off too.
  - **Links to other computers are refused.** A path such as
    `\\server\share\picture.png` (or `smb://`, WebDAV and the like) is opened
    as a file, logging in to that computer as you, and no proxy covers that. So
    the tool reads a document before converting it and refuses one whose
    pictures, objects, sections, templates or fields point at another computer,
    however the address is written (encoded, split across pieces of a field).
    Hyperlinks are kept: they are only followed if someone clicks them in the
    PDF.
  - **What is not covered,** honestly: the old binary formats (.doc, .ppt) are
    not read for such links, since that cannot be done reliably without reading
    them as Word does; a network drive mapped to a letter (`Z:\`) looks like
    this computer and is not caught; Java being off, and the checks of a
    digitally signed document's certificate (which can go online to see whether
    it was revoked), are set but not proven by a test.
- **Limits.** Files up to 500 MB. LibreOffice gets 3 minutes for a file up to
  10 MB and one more minute for every further 10 MB, at most 15; past that it
  is stopped and the row says so. Stop stops it at once. A file LibreOffice
  cannot read, a crash, or an empty or damaged PDF fails that row only.
- **Two files at a time.** Each LibreOffice takes about 350 MB at its peak. On
  a 4-core, 8-thread laptop, six small files took 21.5 s one at a time,
  13 to 16 s two at a time, 13 s three and 12 s four at a time: two gets most
  of the gain, and each one more costs another 350 MB. A small file takes 4 to
  5 seconds, most of it LibreOffice starting. The row shows a moving bar while
  it converts, since LibreOffice says nothing about how far along it is.

**PDF → Make searchable**

- Reads the text in scanned PDFs and in photos of pages, and adds it as an
  invisible layer, so the text can be searched, selected and copied. Each file
  gets a new PDF (`scan.pdf` → `output/scan.pdf`, `receipt.jpg` →
  `output/receipt.pdf`).
- **PDFs keep everything they had.** Nothing is redrawn: the text is appended to
  the original file as an update, so the new copy is the original plus a small
  layer of text, and looks exactly like it. The text sits over the words as
  they appear, also on pages that are turned, cropped or use an unusual unit.
- Pages that already have text are left alone, and the row says how many:
  "Added text to 8 of 10 pages; 2 already had text." A PDF in which every page
  has text is left out as "Already searchable".
- **Images** (JPEG, PNG, TIFF with all its pages, WebP, GIF, AVIF, HEIC, BMP)
  become a PDF with one page each, sized from the image's own resolution (or to
  fit A4 when it has none), and the camera's orientation applied. A JPEG is put
  in as it is, not re-compressed; other images are stored losslessly.
- **Languages.** English comes with the app. Up to four can be chosen at once,
  the first being the one read best; each one more makes reading slower. Other
  languages are free [add-ons](#add-ons) of a few megabytes each, and only
  installed ones can be chosen. If one chosen earlier has since been removed, the
  tool says so and waits until another is chosen. Scans should be the right way
  up, unless the Page orientation add-on is installed: then pages that are
  sideways or upside down are turned before they are read.
- Read by [Tesseract](https://github.com/tesseract-ocr/tesseract) 5, built as
  WebAssembly ([tesseract.js](https://github.com/naptha/tesseract.js)) and shipped
  inside the app. On a recent laptop it reads a full A4 page in 2 to 4 seconds
  (a very dense one in up to 9), three files at once. Each file in progress
  takes about 130 MB for Tesseract, and with the page being read and the PDF
  itself, 350 MB for a 20 MB scan; that stays level however many pages it has.
  Progress moves page by page, and Stop stops at once.
- **Nothing goes online while it reads.** Text recognition runs in worker threads
  in which every way of reaching the network is replaced by one that refuses, and
  it is handed only the language files of the task. A test checks that no
  attempt is made.
- A PDF with a password, or protected against changes, is left to Unlock. A
  digitally signed PDF is left as it is, since added text would break the
  signature. A PDF over 300 MB or 2,000 pages, or an image over 250 megapixels,
  is not read; a page that would be over 40 million pixels at 300 DPI is read
  smaller.

**Video** (with the [ffmpeg add-on](#add-ons))

Takes MP4, MOV, MKV, WebM, AVI, WMV, MTS/M2TS, MPEG, 3GP and FLV. One video is
worked on at a time, with every core; the other tools keep running beside it.
Convert and Join take turns rather than encode at once: a join started during a
conversion waits for the video being converted, then the next video waits for the
join, and the one waiting says so.

| Save as                          | Codec           | Notes                                                              |
| -------------------------------- | --------------- | ------------------------------------------------------------------ |
| Same as original                 | each file's own | MP4, MOV, MKV and WebM stay as they are; the rest become H.264 MP4 |
| MP4 · H.264                      | H.264           | plays everywhere                                                   |
| MP4 · H.265                      | H.265 (HEVC)    | about half the size; tagged so Apple devices play it               |
| MP4 · AV1, WebM · AV1, MKV · AV1 | AV1 (SVT-AV1)   | smallest, slowest to make                                          |
| WebM · VP9                       | VP9             | for websites                                                       |
| MOV · H.264, MOV · H.265         | H.264, H.265    | for Apple devices and video editors; H.265 tagged for Apple        |
| MKV · H.264, MKV · H.265         | H.264, H.265    | for VLC and other computer players                                 |
| MKV · VP9                        | VP9             | for computer players                                               |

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
- **Sound** — kept (copied when it fits), made smaller, or removed. WebM, and
  MKV with VP9 or AV1, get Opus; everything else AAC. An MKV gets the other one
  when the installed ffmpeg lacks it, and its row says so.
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

**Join clips** (the Join tab of the Video page)

- Joins every clip in the list into one video, in the order of the list. Drag a
  row by its handle, use its arrows, or sort the list. It needs two clips or more.
- The format comes from the same list as Convert, greyed out the same way.
  "Same as original" is not offered, since the file is named before any clip is
  read.
- Clips that match each other (video codec, size, frame rate, colour format,
  orientation and sound format) are joined as they are, without re-encoding,
  when the container can hold their codecs. The chosen codec is then not used:
  matching H.264 clips stay H.264 in an MKV or MOV, and the result says so
  ("Joined without re-encoding, so it keeps the clips’ H.264.").
- Otherwise every clip is re-encoded at high quality. Each is fitted into the
  first clip's frame with black bars, never stretched or cropped, at the first
  clip's frame rate, and the sound is brought to one rate and layout. A clip with
  no sound gets silence of its own length.
- A re-encode takes one clip at a time. Each clip becomes a segment in the
  join's `.partial` folder: its picture is encoded, its sound is kept lossless
  (24-bit FLAC), and both are cut to the same exact length. One last pass puts
  the segments together, copying the picture and encoding the sound once, so
  there is no gap or click where two clips meet. Memory stays the same however
  many clips there are: about 85 MB for small clips and 720 MB at 1080p. When
  every clip was opened at once, 60 small clips took 455 MB and 30 at 1080p took
  1.4 GB. In exchange, a long list of very short clips takes longer, since each
  clip starts its own encoder.
- The result says which happened, for example "Joined without re-encoding." or
  "Re-encoded, because the clips differ in size." Each row says what changed for
  that clip.
- Location and other metadata are removed; the sound's language is kept. Only
  each clip's first sound track goes in, and subtitles are left out.
- The list of clips that ffmpeg reads is written in the join's own `.partial`
  folder, and every entry in it may only be a local video file. A file name with
  a line break cannot go in such a list, so those clips are re-encoded instead;
  so are all clips with an ffmpeg older than 5.0.
- The free space needed is checked first, the segments of a re-encode included.
  Nothing is left behind when a join is cancelled or fails, and a clip that
  cannot be re-encoded is named in its own row. There is no limit on the number
  of clips.
- A join never runs beside a conversion on the Convert tab: it starts once the
  video being converted is done, and the bar says that it is waiting.

**Audio** (with the [ffmpeg add-on](#add-ons))

Takes MP3, WAV, M4A/M4B, AAC, FLAC, OGG, Opus, WMA, AIFF, AMR, MKA, CAF and AC3,
and every video the Video tool takes, for its sound.

| Save as   | Small / Standard / High | Notes                                         |
| --------- | ----------------------- | --------------------------------------------- |
| MP3       | 128 / 192 / 320 kbps    | plays everywhere; 48 kHz at most              |
| M4A (AAC) | 96 / 160 / 256 kbps     | a little smaller than MP3 at the same quality |
| WAV       | —                       | 16-bit, at the file's own sample rate         |

- **Cut** — one start and end for the whole batch, typed as "1:30" or "90", as
  in Video. A file that ends before the cut starts is left out, and its row says
  so.
- **Even out loudness** — a switch. Each file is measured first, then raised or
  lowered as a whole to -16 LUFS, with peaks kept under -1.5 dB (EBU R128, the
  level streaming services and podcasts aim for), so a batch plays at one level.
  It takes two passes, so about twice as long. A silent file is left as it is.
  When raising a file evenly would push its peaks too high, ffmpeg narrows the
  gap between its loud and quiet parts instead, and may fall short of -16; the
  row says so, and how loud the copy came out (the second pass's own report,
  so it is right for whichever ffmpeg is installed: ffmpeg 9 also does this for
  a file with no loudness range at all, such as a steady tone).
- **From a video** — its first sound track, without the picture. A video with no
  sound is left out, and its row says so.
- **Tags** — title, artist, album, album artist, composer, genre, date, track,
  disc and copyright are kept; anything else, such as a video's location or
  dates, is not. A cover picture (JPEG or PNG) is kept in MP3 and M4A; WAV cannot
  hold one.
- Only real sound and video files are opened: a playlist dressed up as an `.mp3`
  is refused.
- An ffmpeg built without the MP3 encoder (LAME) has MP3 greyed out, with the
  reason; a file asked for as MP3 anyway is refused before any work starts.

**Archives → Create ZIP**

Every file in the list, in the order shown, as one ZIP archive. Takes any kind
of file.

- A folder you add keeps its folders inside the ZIP; files added on their own go
  at the top. Two files with the same name (ignoring letter case, as Windows and
  macOS do) become "name.txt" and "name (2).txt", and the second row says so.
- Empty folders are not carried into the ZIP: the list holds files, not folders.
- Files are read from the disk and written to it as they go, so a ZIP larger than
  the computer's memory is fine; past 4 GB, or 65,535 files, it becomes a ZIP64
  archive, which every current unzip tool opens.
- Names are written in UTF-8, so accents and other scripts survive, and each file
  keeps its modification time.
- Pictures, videos, archives and Office files are compressed already: they are
  stored as they are, which is faster and costs nothing in size.

**Archives → Extract** (all but ZIP with the [7-Zip add-on](#add-ons))

Unpacks ZIP, 7z, RAR, TAR, GZ/TGZ, BZ2/TBZ2, XZ/TXZ, ZST, LZMA, ISO, CAB and a
few older kinds, each into a new folder named after the archive. ZIP is opened by
the app itself; a ZIP packed with an unusual method (BZip2, LZMA) needs the
add-on too. A compressed TAR (`photos.tar.gz`) comes out as its files, not as a
TAR, in a folder called `photos`.

- **Nothing in an archive is trusted.** It is read in full before anything is
  written: names that lead outside its folder (`../`, absolute paths) or links
  anywhere in it, and the whole archive is refused. 7-Zip would quietly write
  such a file somewhere else than the archive says; the app does not let it.
- An archive whose files unpack to more than it says (a "zip bomb") is stopped as
  soon as it overshoots, and nothing is kept. One that would not fit on the disk
  is refused before it starts. More than a million entries is refused.
- Names Windows cannot hold (`:`, `?`, a trailing dot, `CON`…) get a `_`, and two
  names that differ only in letter case are numbered; the row says so.
- **Passwords.** An archive with a password opens with the ones you type above
  the list: one or several, each tried exactly as typed, and files in one archive
  may each have a different one. Every protected file has to open (each is
  decrypted in full and checked first), or nothing is kept. The row says
  **Locked** when no password is typed and **Wrong password** when none fits;
  type another and press Enter. Like Unlock's, the passwords stay in memory:
  never saved, logged or put on a command line, and forgotten when you quit.
- The folder is built as `<name>.partial` and renamed when it is complete, so a
  stopped or failed extraction leaves nothing behind. The archive is only read.

**Spreadsheets**

Takes Excel workbooks (.xlsx, .xlsm, .xls) and CSV files, and saves each as CSV or
as an Excel workbook (.xlsx).

- **Workbook → CSV** — every sheet that holds something. One such sheet gives
  `name.csv`; several give a folder `name` with one CSV per sheet, named after the
  sheet (characters Windows cannot hold become `_`). Hidden sheets are included,
  and the row says so. Each CSV starts at cell A1.
- **CSV files are written** in UTF-8 with a byte order mark, so Excel reads accents
  right, with commas and Windows line ends, and quoted where needed (RFC 4180).
- **Text cannot run as a formula** (**Stop text from running as a formula**, on until
  unticked, CSV only). A spreadsheet program runs a CSV cell that starts with `=`,
  `+`, `-` or `@` as a formula, and a formula can fetch from the internet or start
  a program. Such a cell (also one starting with a tab or a line break, or with a
  full-width `＝ ＋ － ＠`) gets an apostrophe in front, so it is shown as text; the
  apostrophe stays visible in the cell. Numbers such as `-5` and cells of only
  dashes are left as they are, and the row says how many cells changed. An .xlsx
  needs none of this: its text cells are text, never formulas.
- **Values only.** A formula gives the value it last showed; it is never worked
  out again. Numbers keep every digit Excel stored, and dates are written as
  `2026-03-01` or `2026-03-01 14:30:00`. Formatting, charts, pictures, comments and
  macros are not kept, in a CSV or in a new .xlsx; an .xlsm loses its macros.
- **CSV → workbook** — UTF-8 (with or without a byte order mark) and UTF-16 with
  one are read as they are; anything else as Windows-1252, and the row says so. The
  separator (comma, semicolon or tab) is worked out from the file, or taken from a
  first line such as `sep=;`. Plain numbers become numbers. Numbers with leading
  zeros or more than 15 digits stay text, and so does anything that could be read
  two ways (a decimal comma, a date), so the conversion changes nothing. Text that
  starts with `=` stays text, never a formula.
- **Cleanup**, each off until ticked: **Trim spaces** at either end of a cell,
  non-breaking ones too; **Drop blank rows**; **Remove duplicate rows**, those the
  same in every cell as one above them (the first is kept). Trimming comes first.
  The row says what changed, e.g. "2 sheets. Removed 12 blank rows and 3 duplicates."
- A file already in the format chosen, with no cleanup ticked, is left as it is,
  and its row says **Nothing to do**. A CSV kept as CSV is read first when
  formulas are being stopped, and written again only if a cell needed it.
- **Limits.** Files up to 100 MB (50 MB for .xls) and 5,000,000 filled cells; a
  sheet may span at most 50,000,000 cells from A1. A new .xlsx keeps to Excel's own
  limits (1,048,576 rows, 16,384 columns, 32,767 characters in a cell). A workbook
  is checked before it is read: one whose parts unpack to more than they say (a
  "zip bomb"), to more than 300 MB in all, or point at each other in a loop is
  refused, and its row says why.
- A workbook with a password is left to Unlock. Each copy is written beside its
  final name and renamed when complete, so a stopped or failed run leaves nothing
  behind.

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

**Help and tours**

- **Help** (at the bottom of the menu) lists every tool with what it does, what
  it takes and what it needs, in one searchable page: type "password", "smaller"
  or "scan" to find the tool for the job. Each entry opens its tool, or shows
  its tour.
- A **tour** points at each part of a tool in turn and says what it is for. The
  first tool you open gets the full walk through the window; after that, a tool
  opened for the first time gets only what is different about it.
- The **Tour** button at the top right of every tool shows that tool's full tour
  again, whenever you want it. Tours can be stopped from starting by themselves
  on any tour's card or on the Help page, where "Show every tour again" also
  brings them all back.

## Resource monitor

The bottom of the side bar shows how much of the computer the app is using right
now, for example "CPU 12% · 640 MB". Click it for the last minute as two small
charts, and a breakdown: this window, the app core, graphics, background
services, each worker and what it is working on, and the programs those workers
run ("ffmpeg for Video Join", "7-Zip for Archives").

- **Processor** is a share of the whole computer, all cores together, the way
  Task Manager counts it: a program keeping one core of eight busy shows 12.5%,
  so the total never passes 100%. It comes from each process's CPU time between
  two readings, so a process shows "—" until its second reading.
- **Memory** is what the app holds for itself, without libraries shared with the
  rest of the system. On Windows that is private memory, the figure Chromium
  calls the memory footprint and Task Manager shows as "Commit size". It counts
  memory set aside whether or not it is in RAM right now, so it reads higher than
  Task Manager's default "Memory" column. On Linux it is the process's own pages,
  in RAM or swapped out. On macOS it is resident memory, which counts shared
  libraries too and so reads a little high.
- **Helper programs** are found only through the workers that started them, and
  read in place: kernel32 on Windows (through the bundled
  [koffi](https://koffi.dev/), no program started), `/proc` on Linux, and one
  `ps` per reading on macOS.
- **It costs next to nothing, and only while you can see it.** Readings are taken
  every 2 seconds, every second while the breakdown is open, and not at all while
  the window is minimised or hidden. Measured on an 8-core Windows machine the
  whole app uses about 0.06% of the computer more with the readout on, 0.12% with
  the breakdown open.
- **Nothing is kept or sent.** The last minute lives in memory and is dropped
  when the window is hidden; nothing is written to disk, logged or sent anywhere.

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
  saved (`settings.json` in the app's user-data folder), along with the folder
  you last added files from, so that Add files and Add folder open there next
  time, and which tours you have been shown.
- **Passwords stay in memory.** What you type under Unlock, Protect or Extract is never saved, logged
  or put on a command line (the PDF and archive engines read it from standard
  input), and is cleared when the window closes.
- **A sandboxed UI.** The window has no Node.js access (`contextIsolation`,
  `sandbox`, no `nodeIntegration`). It can reach the main process only through a
  small typed bridge, and every call is origin-checked and schema-validated on the
  other side.

## Add-ons

Some engines are too large, or too differently licensed, to ship inside the app.
There are three:

- **ffmpeg** (with ffprobe), which the Video and Audio tools use.
  GPL.
- **7-Zip**, which Unlock uses to open RAR and 7z archives, and Archives to
  unpack everything but a ZIP. LGPL, with a
  restriction on its RAR code: that code may not be used to re-create RAR's own
  compression method.
- **LibreOffice**, which PDF → Office → PDF uses. MPL-2.0. Only ever your own
  copy: see [LibreOffice](#libreoffice) below.

Each is a separate program under its own licence; the app runs it and stays MIT.

There are three ways to get ffmpeg or 7-Zip, all on the Add-Ons page:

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
  since it may have been upgraded. Its version is checked again at start-up as
  well: against the minimum each time, and by running it once whenever the
  program file has changed since it last answered. A copy that is now too old,
  or no longer answers, stops being used, and its card says why.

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
everything the Video and Audio tools use; the plain `brew install ffmpeg` has all of it but
one, turning HDR video into standard-range H.264 (it is built without zimg). A
Mac app started from the Finder does not see the shell's PATH, so the app looks
in `/opt/homebrew/opt/ffmpeg-full/bin`, `/opt/homebrew/bin`, their `/usr/local`
twins and MacPorts' `/opt/local/bin` itself, and opens the "Use my own copy"
picker there.
7-Zip downloads are offered for Windows, Linux and macOS, and hold the 7-Zip
project's own builds. So far only the Windows x64 downloads have been installed
and run. For a 7-Zip of your own, take the build from 7-zip.org: the one Homebrew
installs is built without the RAR decoder and is not accepted.

### LibreOffice

LibreOffice is only ever your own copy. It is about 350 MB, too large for the
app to download and keep for you, so its card has no download or import button
and links nowhere by itself: install it from
[libreoffice.org](https://www.libreoffice.org) (or with
`winget install TheDocumentFoundation.LibreOffice` on Windows,
`brew install --cask libreoffice` on a Mac), then choose it on the Add-Ons page.

- **Found where its installers put it:** on Windows, `LibreOffice\program` in
  Program Files (64-bit and 32-bit); on macOS, `/Applications/LibreOffice.app`
  and the one in your own Applications folder; on Linux,
  `/usr/lib/libreoffice/program`, `/usr/lib64/…`, `/usr/local/lib/…`,
  `/opt/libreoffice*/program` (newest first) and `soffice` on your PATH. A copy
  found is offered with "Use it"; anything else is chosen with "Use my own
  copy…" (`soffice.exe` in the `program` folder on Windows, the app itself on a
  Mac, `soffice` on Linux).
- **What is run is the program itself** (`soffice.bin`; on a Mac
  `Contents/MacOS/soffice`), not the launcher you choose, which starts it as a
  child of its own: stopping the launcher, as Stop and the time limit do, would
  leave LibreOffice converting. Its version is what `soffice.bin --version`
  prints; the launcher on Windows prints nothing.
- **26.8.3 or newer.** It is handed documents from anywhere, and earlier
  versions have published flaws a document can use as it is opened (see
  LibreOffice's [security advisories](https://www.libreoffice.org/about-us/security/advisories/)).
  An older copy is refused with its version and the one needed. A
  distribution's own package often lags behind; take one from libreoffice.org.
- **The Snap and Flatpak packages are refused.** They run in a sandbox of their
  own, which cannot read the private folders the app converts in and cannot be
  stopped reliably.

### Languages and page orientation

Make searchable reads English out of the box. Two more kinds of add-on are data
files it reads, not programs, the same on every system, and are offered one at a
time on the Add-Ons page:

- **Text recognition languages.** Every language of Tesseract's "fast" language
  data: 122 of them, from 0.4 to 12 MB each (most are 1 to 5 MB). All are offered
  because which languages people's scans are in cannot be guessed, and each costs
  nothing until it is downloaded. The "fast" data is a little less accurate than
  Tesseract's larger "best" data, but several times smaller and quicker. Left
  out: English (it comes with the
  app), `equ` (the equations data of Tesseract's older engine, not a language),
  and `frk`, which is only a link to another file in that repository.
- **Page orientation** (`osd.traineddata`, 10 MB). With it, pages that are
  sideways or upside down are turned the right way before they are read.

Each is downloaded, or imported from a file (several at once, each named after
its language, such as `deu.traineddata`), in the same way as the programs: the
SHA-256 of every file is pinned in `src/main/addons/catalog.json`, the download
goes through the same narrow gate, and a file that does not match is deleted. An
imported file is matched by its fingerprint whatever its name; one that matches
none is installed only if you say so, and only after its header has been checked
to be Tesseract language data. Removing one deletes its file. The files come
from the [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast)
repository at a pinned commit, mirrored unchanged in this repository's
releases. They are Apache-2.0.

## Run it from source

Requires Node.js 22.12 or newer (24 recommended).

```sh
npm install      # also downloads Electron and the bundled PDF engine (qpdf)
npm run dev      # start the app with hot reload
```

`npm install` fetches the qpdf build for your platform into `resources/bin/`.
That is qpdf's own release, except on macOS, where it is this repository's
build (see [Publishing qpdf for macOS](#publishing-qpdf-for-macos)). The
download is checked against a SHA-256 hash pinned in
`scripts/binaries.json`. That is a build-time download; the app itself never
goes online. Run `npm run fetch:binaries` to repeat it. It fetches Tesseract's
English language data (4 MB, for Make searchable) into `resources/tessdata/` in
the same way, pinned in `scripts/bundled-data.json`. The licence texts of qpdf
and libjpeg-turbo come the same way.

SheetJS (the `xlsx` package, which the Spreadsheets tool uses) comes from the
SheetJS CDN, `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, not from the
npm registry: SheetJS publishes its current releases only there, and the last
one on the registry (0.18.5) has known security flaws that were fixed later.
`package-lock.json` pins the tarball's sha512, and `.npmrc` sets
`allow-remote=root`, because npm 12 refuses a dependency given as a URL unless the
project allows it (`root` allows this package.json's own, nothing deeper). It is
bundled with the app; nothing is fetched while it runs.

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

### Releasing the app

`.github/workflows/release.yml` builds the installers on GitHub's runners, each
platform on its own (sharp installs native code for the host only): Windows,
macOS and Linux, each for x64 and arm64. On every pull request it is a dry run,
and the installers stay on the run's page for a week, to try them.

1. Set `version` in `package.json`, run `npm install` so the lock file follows,
   and merge to `main`.
2. Tag that commit and push the tag: `git tag v0.1.0` and `git push origin v0.1.0`.
   The workflow refuses a tag that is not `v` plus the version.
3. When it finishes, a draft release holds the installers and `SHA256SUMS.txt`.
   Try them, edit the notes, and publish it as the latest release.

The Mac app is signed ad hoc and nothing else is signed; see [Install](#install)
for what that means to users. The icon is `build/icon.svg`. After changing it,
render the PNG every OS's icon is made from:
`node -e "require('sharp')('build/icon.svg').png().toFile('build/icon.png')"`.

### Publishing qpdf for macOS

On Windows and Linux the app ships qpdf's own release. On macOS it ships qpdf built
from its source by `.github/workflows/qpdf-macos.yml` and published in this
repository's releases. qpdf's own Mac release needs macOS 15 or newer, and it
opens RC4-encrypted PDFs only on Macs that have Homebrew's OpenSSL. This build
uses qpdf's own encryption code instead of OpenSSL and runs on macOS 13 and newer.

1. Run the workflow. It runs on a pull request that changes it and, once it is on
   `main`, from the Actions tab. It builds qpdf and libjpeg-turbo from pinned
   sources on both kinds of Mac and runs both projects' tests. Then it checks that the
   result needs nothing a Mac might lack and can open every kind of PDF
   encryption.
2. Download the two zips from the run's page, each with its SHA-256.
3. Create a release with a new tag and attach both zips as they are:
   `gh release create qpdf-12.4.3-macos-1 qpdf-12.4.3-bin-macos-arm64.zip qpdf-12.4.3-bin-macos-x86_64.zip --title "qpdf 12.4.3 for macOS"`.
   Each zip holds `SOURCE.txt`, which names the run that built it and the
   sources it was built from, together with the licences. Put that text in the
   release notes.
4. Point `mac-arm64` and `mac-x64` in `scripts/binaries.json` at the two files
   and their SHA-256 values. Then run `npm run fetch:binaries` on a Mac and
   commit.

Every run gives different bytes, because the zips record when they were built.
Always pin the files you published. To update qpdf, change the version and
SHA-256 in the workflow and in `binaries.json` together, then publish a new
release.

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

The language data (`tessdata`) works the same way, with files instead of
archives. Its entry in `addon-sources.json` names the upstream repository and
commit; `node scripts/build-addon-mirror.mjs --addon=tessdata --pin` lists that
commit's files from GitHub and pins each one's size and SHA-256 (after checking
it against the Git blob id), and the same command without `--pin` copies them,
checked, into `release-addons/<release>/` with the licence, `SOURCE.txt` and
`SHA256SUMS.txt`. `--files=deu,osd` limits it to a few, for tests. Attach the
`.traineddata` files and those three as they are (about 340 MB in all).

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
                                                         passwords         qpdf, PDFium, zip.js
```

- **`src/main`** owns the queue and the batch state machine
  (`jobs/job-manager.ts`), decides where outputs go (`files/output-path.ts`),
  validates IPC (`ipc/`), and locks the app down (`security.ts`). `monitor/`
  measures the app's own processor and memory use for the side bar.
- **`src/engine`** runs inside Electron utility processes. A file that crashes a
  native library takes down one worker and fails one row; the app and the rest of
  the batch carry on. Killing the process is also what makes Cancel dependable.
- **`src/preload`** exposes `window.api` and nothing else.
- **`src/renderer`** is the UI. It holds no state of its own about jobs; it
  mirrors what main pushes.
- **`src/shared`** holds the contracts all of them agree on.

### Adding a tool

A tool is three files; the queue, IPC and worker pool do not change.

1. **Manifest** in `src/shared/tools/` — id, accepted extensions (or `any`), a zod schema for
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
file at a time (`maxConcurrent`), since each of its tasks already uses every core,
and that takes turns with `video-join` so the two never encode at once (`sharesSlot`);
`pdf-pages` shows one whose output can be a folder of files (`outputKind`), which
the processor writes as a `.partial` folder and renames into place;
`pdf-to-images` shows one whose output is a file or a folder, whichever the
file turns out to need (`outputKind: 'file-or-folder'`): both names are kept
free, and the processor returns the folder's path in its outcome. Its
`src/engine/lib/pdfium.ts` draws one page to a raster and is meant to be
reused (for OCR, for one). It reads a PDF from disk as PDFium asks for it, and
since WebAssembly memory never shrinks, it drops its PDFium instance (keeping
the compiled module) once one grew past 256 MB or has been idle for 10 seconds.
`archive-create` shows an aggregate tool that takes every kind of file
(`accepts: 'any'`), keeps the folders its files were found in (each input's
`relDir`) and adds a note to some of the rows (`notes` in its outcome);
`archive-extract` names its outputs itself (`outputStem`: `photos.tar.gz`
unpacks to `photos`) and gives a command-line engine a stop signal of its own
(`signal` in `ctx.exec`), stopping that one program but not the task.
`video-join` shows an aggregate tool whose outcome `detail` is shown next to the
finished file (`result.detail`), and which moves each input's row as the one
ffmpeg run passes through it.
`pdf-ocr` shows one that reads data add-ons (`usesData`): the paths of the
installed language files travel with each task, looked up as it starts, so a
language removed mid-batch fails that file with a clear message rather than the
batch. Its `src/engine/lib/tesseract.ts` runs Tesseract in a worker thread with
the network switched off, and `src/engine/processors/pdf-ocr/text-layer.ts`
places the words with the matrix PDFium gives for each page.

## Roadmap

- **PDF Compress** — optional use of a Ghostscript you already have installed,
  for PDFs the built-in picture pass cannot shrink.
- **Add-ons** — an ffmpeg download for macOS.
- **Video** — encoding on the graphics card, a different cut for each file.
- **Installers** — signed Windows and macOS builds, which open without a warning.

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
compiled into the app: it is shipped as a separate program. On Windows it is the
project's own release, unmodified, with the Microsoft Visual C++ runtime that
release carries. On macOS it is built from qpdf's unmodified source by this
repository, without OpenSSL. On Linux it is the project's own release,
unmodified, with the libraries that release carries, themselves unmodified from
Ubuntu 22.04: GnuTLS, Nettle, libidn2, libunistring and libtasn1 (LGPL), p11-kit
(BSD-3-Clause), libffi (MIT) and libjpeg-turbo. Their licences, each one's exact
Ubuntu package and where its source code is ship in the Linux app as
`licenses/qpdf-linux-libraries/` (kept in
[resources/qpdf-linux-libraries/](resources/qpdf-linux-libraries/README.txt);
check that list again when updating qpdf). Every one of these builds contains
[libjpeg-turbo](https://libjpeg-turbo.org) (IJG and BSD-3-Clause): it is built
into qpdf on Windows and macOS, and ships as its own library on Linux. This
software is based in part on the work of the Independent JPEG Group. The
licences ship as `licenses/qpdf-LICENSE.txt`, `licenses/qpdf-NOTICE.md`,
`licenses/libjpeg-turbo-LICENSE.md` and `licenses/libjpeg-turbo-README.ijg.txt`.
Nothing under the AGPL (Ghostscript, MuPDF) is bundled.

Spreadsheets reads and writes workbooks with
[SheetJS Community Edition](https://sheetjs.com) 0.20.3 (Apache-2.0), installed
from the SheetJS CDN (see [Run it from source](#run-it-from-source)), and checks
each .xlsx with zip.js before SheetJS reads it.

PDF → To images draws pages with [PDFium](https://pdfium.googlesource.com/pdfium/)
(BSD-3-Clause / Apache-2.0), compiled to WebAssembly together with FreeType,
HarfBuzz, ICU, Abseil, libjpeg-turbo, zlib, Little CMS, OpenJPEG, Anti-Grain
Geometry and fast_float, each under its own licence, and loaded by
[@hyzyla/pdfium](https://github.com/hyzyla/pdfium) (MIT). The package's
`THIRD_PARTY_NOTICES.md` lists every component with its licence text. The
`.wasm` file runs in the engine's own worker processes and is the same on every
platform.

PDF → Make searchable reads text with [Tesseract](https://github.com/tesseract-ocr/tesseract)
(Apache-2.0), compiled to WebAssembly together with
[Leptonica](http://www.leptonica.org) (BSD-2-Clause) and the image libraries it
is built with (libpng, libtiff, zlib), each under its own licence, by
[tesseract.js-core](https://github.com/naptha/tesseract.js-core) (Apache-2.0),
and driven through [tesseract.js](https://github.com/naptha/tesseract.js)'s
worker script (Apache-2.0). Tesseract's English language data from
[tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) (Apache-2.0)
ships with the app; the other languages and the page-orientation data, from the
same repository and under the same licence, are add-ons. The licences ship as
`licenses/tesseract.js-LICENSE.md`, `licenses/tesseract.js-core-LICENSE.txt`
and `licenses/tessdata-LICENSE.txt`.

The add-ons are never part of the app: [ffmpeg](https://ffmpeg.org) (GPL-3.0-or-later)
and [7-Zip](https://www.7-zip.org) (LGPL-2.1-or-later, with a restriction on its
RAR code) are fetched, imported or pointed to by whoever uses the app, and run as
separate programs. [LibreOffice](https://www.libreoffice.org) (MPL-2.0) is only
ever the user's own installed copy, run as a separate program.

HEIC photos are HEVC-coded, and HEVC is covered by patents in some countries. sharp
leaves it out for that reason; this app reads it through libheif-js. If you
distribute builds commercially, check whether that matters where you ship.
