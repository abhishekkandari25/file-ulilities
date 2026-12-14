import type { ToolId } from '@shared/tools';
import {
  AudioLines,
  CircleQuestionMark,
  Eraser,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Images,
  LockKeyhole,
  LockKeyholeOpen,
  Puzzle,
  ShieldCheck,
  Stamp,
  Video,
  type LucideIcon,
} from 'lucide-react';

export type PageId =
  | 'images'
  | 'unlock'
  | 'protect'
  | 'watermark'
  | 'metadata'
  | 'pdf'
  | 'video'
  | 'archives'
  | 'audio'
  | 'spreadsheets'
  | 'help'
  | 'add-ons'
  | 'about';

/** A page, and the tab of it to open where it has several. */
export interface View {
  page: PageId;
  tab?: string;
}

export interface NavItem {
  id: PageId;
  label: string;
  icon: LucideIcon;
  /** Not built yet; shown with a "Soon" tag. */
  planned?: boolean;
  /** The queues behind this page; a dot shows while any of them is running. */
  tools?: readonly ToolId[];
}

export const TOOL_NAV: readonly NavItem[] = [
  { id: 'images', label: 'Images', icon: Images, tools: ['images', 'images-to-pdf'] },
  { id: 'unlock', label: 'Unlock', icon: LockKeyholeOpen, tools: ['unlock'] },
  { id: 'protect', label: 'Protect', icon: LockKeyhole, tools: ['protect'] },
  { id: 'watermark', label: 'Watermark', icon: Stamp, tools: ['watermark'] },
  { id: 'metadata', label: 'Metadata', icon: Eraser, tools: ['metadata'] },
  {
    id: 'pdf',
    label: 'PDF',
    icon: FileText,
    tools: [
      'pdf-compress',
      'pdf-merge',
      'pdf-pages',
      'pdf-number',
      'pdf-to-images',
      'extract-text',
      'office-to-pdf',
      'pdf-ocr',
    ],
  },
  { id: 'video', label: 'Video', icon: Video, tools: ['video', 'video-join'] },
  {
    id: 'archives',
    label: 'Archives',
    icon: FileArchive,
    tools: ['archive-create', 'archive-extract'],
  },
  { id: 'audio', label: 'Audio', icon: AudioLines, tools: ['audio'] },
  { id: 'spreadsheets', label: 'Spreadsheets', icon: FileSpreadsheet, tools: ['spreadsheets'] },
];

export const APP_NAV: readonly NavItem[] = [
  { id: 'help', label: 'Help', icon: CircleQuestionMark },
  { id: 'add-ons', label: 'Add-Ons', icon: Puzzle },
  { id: 'about', label: 'About & Privacy', icon: ShieldCheck },
];
