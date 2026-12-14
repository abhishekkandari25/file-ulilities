import type { ToolId } from '@shared/tools';
import type { PageId } from '../app/nav';

/**
 * One tool, as the Help page lists it and as its tour introduces it. Written
 * once here so that the two can never say different things.
 */
export interface Feature {
  /** The tool behind it, which is also the id of its tour. */
  id: ToolId;
  /** The page it is on, and the tab of that page where there are several. */
  page: PageId;
  tab?: string;
  name: string;
  /** How to get there, as the window words it: "PDF → Page numbers". */
  where: string;
  /** What it does. */
  summary: string;
  /** The files it takes, in plain words. */
  takes: string;
  /** What there is to choose before starting. */
  options: string;
  /** What it needs that does not come with the app. */
  needs?: string;
  /** Other words someone might look for it with. */
  keywords: string;
}

export const FEATURES: readonly Feature[] = [
  {
    id: 'images',
    page: 'images',
    tab: 'convert',
    name: 'Compress & convert images',
    where: 'Images → Compress & convert',
    summary:
      'Makes smaller copies of pictures, changes their format, and resizes, crops or turns them, many at once.',
    takes: 'JPEG, PNG, WebP, HEIC, AVIF, TIFF, GIF, BMP and other pictures.',
    options:
      'Choose the format to save as and the quality. A size, a crop, a turn and a largest file size are there if you want them; a preset sets several at once.',
    keywords: 'photo picture resize shrink smaller jpg png webp heic avif rotate flip crop icon',
  },
  {
    id: 'images-to-pdf',
    page: 'images',
    tab: 'pdf',
    name: 'Combine images into a PDF',
    where: 'Images → Combine into PDF',
    summary: 'Puts pictures together into one PDF, a page each, in the order of the list.',
    takes: 'JPEG, PNG, WebP, HEIC, AVIF, TIFF, GIF, BMP and other pictures.',
    options:
      'Choose the page size and the margin, and name the PDF. Drag the rows, or use the Order buttons, to put the pages in order.',
    keywords: 'photo picture scan pages jpg to pdf album',
  },
  {
    id: 'unlock',
    page: 'unlock',
    name: 'Unlock',
    where: 'Unlock',
    summary:
      'Makes copies without the password of files whose password you know, and lifts limits on printing, copying and editing. It never guesses a password.',
    takes: 'PDF, Word, Excel, PowerPoint, ZIP, 7z and RAR.',
    options:
      'Type the passwords the files might have. Every file is tried with each of them. They stay in memory and are never saved.',
    needs: '7z and RAR need the 7-Zip add-on.',
    keywords: 'password remove decrypt open restriction protected sheet locked',
  },
  {
    id: 'protect',
    page: 'protect',
    name: 'Protect',
    where: 'Protect',
    summary: 'Puts a password to open on copies of files.',
    takes: 'PDF, Word, Excel, PowerPoint and ZIP.',
    options:
      'Type the password, and once more to be sure of it. For ZIP archives, choose strong encryption or the older kind that every program opens.',
    keywords: 'password add encrypt lock secure aes',
  },
  {
    id: 'watermark',
    page: 'watermark',
    name: 'Watermark',
    where: 'Watermark',
    summary:
      'Draws a line of text, such as CONFIDENTIAL or DRAFT, over every page of PDFs and over pictures.',
    takes: 'PDFs, and JPEG, PNG, WebP, HEIC and other pictures.',
    options:
      'Type the text, then choose where it goes, its size, its colour and how strong it is. The preview shows it as it will be drawn.',
    keywords: 'stamp confidential draft copy text overlay mark',
  },
  {
    id: 'metadata',
    page: 'metadata',
    name: 'Remove metadata',
    where: 'Metadata',
    summary:
      'Removes what a file says about itself: author, company, who changed it last, dates, the program it was made with, and custom properties.',
    takes: 'PDFs, and Word, Excel and PowerPoint files (.docx, .xlsx, .pptx).',
    options:
      'There is nothing to choose. Afterwards each row says how much was removed, and whether comments or tracked changes in the file still name people.',
    keywords: 'author properties privacy hidden information clean scrub sanitize xmp details',
  },
  {
    id: 'pdf-compress',
    page: 'pdf',
    tab: 'compress',
    name: 'Compress PDFs',
    where: 'PDF → Compress',
    summary:
      'Makes smaller copies of PDFs by storing the pictures inside them more tightly. Text stays as sharp as it was.',
    takes: 'PDFs.',
    options:
      'Choose how far to go: the stronger the level, the smaller the file and the softer its pictures. A copy that would not be smaller is never saved.',
    keywords: 'shrink smaller reduce size email scan',
  },
  {
    id: 'pdf-merge',
    page: 'pdf',
    tab: 'merge',
    name: 'Merge PDFs',
    where: 'PDF → Merge',
    summary: 'Puts several PDFs together into one, in the order of the list.',
    takes: 'PDFs.',
    options:
      'Name the new PDF. Drag the rows, or use the Order buttons, to put the files in order.',
    keywords: 'combine join append together one file',
  },
  {
    id: 'pdf-pages',
    page: 'pdf',
    tab: 'pages',
    name: 'Keep, remove, turn or split pages',
    where: 'PDF → Pages',
    summary: 'Keeps or removes pages, turns them, or splits a PDF into several.',
    takes: 'PDFs.',
    options:
      'Choose Keep, Remove, Rotate or Split, then type the pages it applies to, such as 1-3, 7.',
    keywords: 'delete extract rotate split range separate organise',
  },
  {
    id: 'pdf-number',
    page: 'pdf',
    tab: 'number',
    name: 'Page numbers, headers and footers',
    where: 'PDF → Page numbers',
    summary:
      'Adds a line at the top or the bottom of every page: "Page 3 of 12", a date, the file\'s name, or Bates numbers.',
    takes: 'PDFs.',
    options:
      'Type what goes at the top and at the bottom. {page}, {total}, {date} and {file} are filled in on every page. Then choose which side each line sits on, the number to start at and how many digits it has.',
    keywords: 'numbering header footer bates stamp date legal count',
  },
  {
    id: 'pdf-to-images',
    page: 'pdf',
    tab: 'images',
    name: 'PDF pages to images',
    where: 'PDF → To images',
    summary: 'Saves each page of a PDF as a PNG or JPEG picture.',
    takes: 'PDFs.',
    options: 'Choose PNG or JPEG, how sharp the pictures are, and which pages to save.',
    keywords: 'picture png jpg export render screenshot',
  },
  {
    id: 'extract-text',
    page: 'pdf',
    tab: 'text',
    name: 'Text of a PDF, scan or photo',
    where: 'PDF → To text',
    summary: 'Saves the text of PDFs, scans and photos as plain text files (.txt).',
    takes: 'PDFs, and images: JPEG, PNG, TIFF, WebP, GIF, AVIF, HEIC and BMP.',
    options:
      'Text a PDF already has is saved as it is. For pages that are pictures, choose the languages they are written in; reading those takes longer.',
    needs: 'English comes with the app. Other languages are free downloads on the Add-Ons page.',
    keywords: 'extract copy txt ocr read recognise words notepad',
  },
  {
    id: 'office-to-pdf',
    page: 'pdf',
    tab: 'office',
    name: 'Word and PowerPoint to PDF',
    where: 'PDF → Office → PDF',
    summary: 'Turns documents and presentations into PDFs.',
    takes: 'Word, PowerPoint, RTF, and OpenDocument text and presentations.',
    options: 'There is nothing to choose: each file becomes a PDF of the same name.',
    needs: 'Needs LibreOffice, which you install yourself and point to on the Add-Ons page.',
    keywords: 'docx pptx doc ppt odt convert export libreoffice',
  },
  {
    id: 'pdf-ocr',
    page: 'pdf',
    tab: 'ocr',
    name: 'Make scans searchable',
    where: 'PDF → Make searchable',
    summary:
      'Reads the text in scanned PDFs and pictures and adds it as an invisible layer, so the PDF can be searched and its text copied.',
    takes: 'PDFs, and images: JPEG, PNG, TIFF, WebP, GIF, AVIF, HEIC and BMP.',
    options:
      'Choose the languages the files are written in. The first is read best, and each one more makes reading slower.',
    needs: 'English comes with the app. Other languages are free downloads on the Add-Ons page.',
    keywords: 'ocr scan recognise text find select copy',
  },
  {
    id: 'video',
    page: 'video',
    tab: 'convert',
    name: 'Compress & convert videos',
    where: 'Video → Convert',
    summary: 'Makes videos smaller, changes their format, and resizes, crops or cuts them.',
    takes: 'MP4, MOV, MKV, WebM, AVI, WMV and other videos.',
    options:
      'Choose the format to save as and how small to make it, or a file size to fit. A size, a crop, the sound and a start and end time are there if you want them.',
    needs: 'Needs the ffmpeg add-on, a free download on the Add-Ons page.',
    keywords: 'shrink smaller mp4 h264 hevc trim cut clip mute resolution',
  },
  {
    id: 'video-join',
    page: 'video',
    tab: 'join',
    name: 'Join videos',
    where: 'Video → Join',
    summary: 'Joins several videos into one, in the order of the list.',
    takes: 'MP4, MOV, MKV, WebM, AVI, WMV, MTS, MPEG, 3GP and FLV.',
    options:
      'Name the new video and choose its format. Drag the rows, or use the Order buttons, to put the clips in order.',
    needs: 'Needs the ffmpeg add-on, a free download on the Add-Ons page.',
    keywords: 'merge combine concatenate clips together',
  },
  {
    id: 'archive-create',
    page: 'archives',
    tab: 'create',
    name: 'Create a ZIP',
    where: 'Archives → Create ZIP',
    summary: 'Puts files and folders together into one ZIP archive.',
    takes: 'Any kind of file, and folders.',
    options: 'Name the archive. To put a password on it afterwards, use Protect.',
    keywords: 'zip compress pack bundle folder archive',
  },
  {
    id: 'archive-extract',
    page: 'archives',
    tab: 'extract',
    name: 'Unpack archives',
    where: 'Archives → Extract',
    summary: 'Unpacks archives, each into a folder of its own.',
    takes: 'ZIP, 7z, RAR, TAR, GZ, BZ2, XZ, ZST, ISO, CAB and more.',
    options:
      'There is nothing to choose. An archive that has a password is left to Unlock, and one that is not safe to unpack is not unpacked at all.',
    needs: 'All but ZIP need the 7-Zip add-on, a free download on the Add-Ons page.',
    keywords: 'unzip extract unrar open decompress 7z rar tar',
  },
  {
    id: 'audio',
    page: 'audio',
    name: 'Audio',
    where: 'Audio',
    summary:
      'Converts sound files to MP3, WAV or M4A, takes the sound out of videos, cuts it, and evens out loudness.',
    takes: 'MP3, WAV, M4A, FLAC, OGG and other sound files, and videos.',
    options:
      'Choose the format to save as and its quality. A start and end time, and evening out loudness, are there if you want them.',
    needs: 'Needs the ffmpeg add-on, a free download on the Add-Ons page.',
    keywords: 'mp3 wav m4a music song extract sound from video trim volume normalise',
  },
  {
    id: 'spreadsheets',
    page: 'spreadsheets',
    name: 'Spreadsheets',
    where: 'Spreadsheets',
    summary:
      'Turns Excel workbooks into CSV and back, and clears out stray spaces, blank rows and duplicate rows.',
    takes: 'Excel workbooks (.xlsx, .xlsm, .xls) and CSV files.',
    options:
      'Choose CSV or Excel to save as, then any cleaning up you want done on the way. Values are kept; formulas, formatting and charts are not.',
    keywords: 'excel csv xlsx convert clean trim duplicates blank rows table',
  },
];

export function featureOf(id: ToolId): Feature {
  const found = FEATURES.find((feature) => feature.id === id);
  if (!found) throw new Error(`No help is written for the tool "${id}".`);
  return found;
}

const words = (text: string): string[] => text.toLowerCase().split(/\s+/u).filter(Boolean);

/** The features that have every word typed somewhere in what is written about them. */
export function searchFeatures(query: string): Feature[] {
  const wanted = words(query);
  if (wanted.length === 0) return [...FEATURES];
  return FEATURES.filter((feature) => {
    const text = [
      feature.name,
      feature.where,
      feature.summary,
      feature.takes,
      feature.options,
      feature.needs ?? '',
      feature.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return wanted.every((word) => text.includes(word));
  });
}
