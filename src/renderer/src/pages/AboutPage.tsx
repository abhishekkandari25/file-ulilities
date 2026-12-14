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
  'The app makes no network requests of its own: no telemetry, analytics, crash reports or update checks. Requests to anything but its own files are blocked.',
  'There is one exception, and it is yours to make: pressing Download on the Add-Ons page fetches that one file, from the address shown there, and checks it against a fingerprint that ships inside the app.',
  'Originals are never modified or replaced. Outputs go to a separate file.',
  'No history is kept. The queue is forgotten when you close the app. Only your preferences are saved, along with the folder you last added files from, so the next picker opens there, and which tours you have been shown.',
  'Passwords you type under Unlock or Protect stay in memory. They are never saved or logged, and are forgotten when you close the app.',
  'Links below open in your browser, and only when you click them.',
];

const SCOPE = [
  'Unlock removes a password you know. It never guesses, recovers or cracks a password.',
  'Limits that never needed a password are lifted as well: print and copy limits on PDFs, and edit protection in Word, Excel and PowerPoint files (a "password to modify", protected sheets, locked workbooks, restricted editing).',
  'Edit protection can only be removed from the current Office formats (.docx, .xlsx, .pptx), not from the older .doc, .xls and .ppt.',
  'Protect puts a password to open on a copy: AES-256 for PDFs and for Word, Excel and PowerPoint files, and your choice of AES-256 or the older ZipCrypto for ZIP archives. Each copy is opened with the password before it is saved. The names of the files inside a ZIP stay readable, as the ZIP format has it.',
  'Protect cannot put a password on the older .doc, .xls and .ppt formats, on 7z or RAR archives, or on a file that already has one.',
  '7z and RAR archives need the 7-Zip add-on. They are unpacked and packed again without the password, so the copy holds the same files but is a new archive; a RAR comes back as a ZIP, because only WinRAR itself can write RAR.',
  'Watermark draws its text as shapes, so it cannot be selected or copied as text. It can use letters of European languages (Latin, Greek and Cyrillic), digits and common symbols. A PDF that needs a password to open is left as it is.',
  'Metadata removes what a file says about itself: the document information and XMP metadata of a PDF, and the properties of Word, Excel and PowerPoint files (author, company, who saved it last, dates, custom properties). It does not change anything on the pages. Comments and tracked changes keep the names on them, and a row says so when a file has any. A file with a password is left to Unlock, a signed PDF is left alone, and the older .doc, .xls and .ppt formats are not read. For photos, the copies Images makes carry no camera details or location.',
  'PDF → Compress changes only the pictures inside a PDF. Text, fonts and drawings are left as they are, and a signed PDF is left alone unless you say otherwise.',
  'PDF → Merge and Pages work only on PDFs that open without a password. A PDF whose printing or copying is limited is not merged or split, because the new files would not keep those limits.',
  'PDF → Page numbers draws its lines as shapes over whatever is already at the edge of a page; it does not move anything out of the way. Every file starts again at the first number, so a run of Bates numbers does not carry on from one file to the next. It can use letters of European languages (Latin, Greek and Cyrillic), digits and common symbols. A signed PDF gets a numbered copy in which the signature is no longer valid.',
  'PDF → To text saves the text a PDF has, in the order the PDF stores it, and reads pages that are pictures as Make searchable does. Columns, tables and other layout are not kept, and reading is never perfect: check what matters. A PDF that has a password or limits copying is left to Unlock.',
  'PDF → To images draws pages as a viewer shows them, forms and notes included, on white. It works only on PDFs that open without a password and do not limit printing or copying, since an image keeps no limits. A page too large for the resolution chosen is drawn smaller.',
  'PDF → Make searchable adds the text it reads as an invisible layer and changes nothing that can be seen; pages that already have text are left as they are. Reading is never perfect: check what matters. Scans should be the right way up unless the Page orientation add-on is installed. A PDF that has a password or is protected against changes is left to Unlock, and a signed one is left alone.',
  'Archives makes ZIP archives and unpacks ZIP, 7z, RAR, TAR and other archives; all but ZIP need the 7-Zip add-on. An archive that has a password is left to Unlock. One whose files would land outside its folder, or that holds links, is not unpacked at all, and empty folders are not carried into a new ZIP.',
  'Audio needs the ffmpeg add-on. It takes the first sound track of a sound file or a video, and keeps the tags a music player shows and the cover picture (WAV cannot hold one); the location and dates of a video are left out. A copy of ffmpeg built without the MP3 encoder cannot write MP3.',
  'Spreadsheets reads .xlsx, .xlsm, .xls and CSV files and saves CSV or .xlsx, values only: a formula gives the value it last showed and is never worked out again, and formatting, charts, pictures and macros are left out. A workbook with several sheets becomes a folder of CSV files, hidden sheets included. Text from a CSV that starts with "=" stays text in a workbook, never a formula. A file that has a password is left to Unlock.',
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
  'pdf-lib (MIT) — creating PDFs and re-encoding the pictures inside them',
  'qpdf (Apache-2.0) — unlocking, protecting, watermarking, numbering, re-packing, merging and splitting PDFs, and removing their metadata; shipped as a separate program, with the libraries its own release includes',
  'PDFium (BSD-3-Clause / Apache-2.0) — drawing PDF pages as images; built as WebAssembly with FreeType, HarfBuzz, ICU, Abseil, libjpeg-turbo, zlib, Little CMS, OpenJPEG, Anti-Grain Geometry and fast_float, each under its own licence, and loaded by @hyzyla/pdfium (MIT)',
  'Tesseract (Apache-2.0) — reading text in scans and images; built as WebAssembly with Leptonica (BSD-2-Clause), libpng, libtiff and zlib, each under its own licence, by tesseract.js-core (Apache-2.0), and run through tesseract.js (Apache-2.0). Its English language data (tessdata_fast, Apache-2.0) ships with the app; other languages and the page-orientation data are optional add-ons under the same licence',
  'Noto Sans Bold (SIL Open Font License 1.1) — the letters of watermarks and page numbers, drawn as shapes; read with opentype.js (MIT)',
  'officecrypto-tool (MIT) — unlocking and protecting Word, Excel and PowerPoint files',
  'zip.js (BSD-3-Clause) — making, unpacking, unlocking and protecting ZIP archives, rewriting Office files without their properties, and checking Excel workbooks before they are read',
  'SheetJS Community Edition (Apache-2.0) — reading and writing spreadsheets',
  'libheif and libde265 (LGPL-3.0) — reading HEIC/HEIF photos',
  'bmp-ts and decode-ico (MIT) — reading BMP and ICO files',
  'ffmpeg (GPL-3.0-or-later) — an optional add-on, installed separately and run as a separate program; it is not part of this app',
  '7-Zip (LGPL-2.1-or-later, with a restriction on its RAR code) — an optional add-on for unlocking 7z and RAR archives and unpacking other kinds, installed separately and run as a separate program; it is not part of this app',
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
            <h2 className="text-[13.5px] font-semibold">What the tools will and will not do</h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px]">
              {SCOPE.map((line) => (
                <li key={line}>{line}</li>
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
