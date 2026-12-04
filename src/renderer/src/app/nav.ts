import type { ToolId } from '@shared/tools';
import {
  AudioLines,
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
  'images' | 'unlock' | 'protect' | 'watermark' | 'pdf' | 'video' | 'audio' | 'add-ons' | 'about';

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
  {
    id: 'pdf',
    label: 'PDF',
    icon: FileText,
    tools: ['pdf-compress', 'pdf-merge', 'pdf-pages'],
  },
  { id: 'video', label: 'Video', icon: Video, tools: ['video'] },
  { id: 'audio', label: 'Audio', icon: AudioLines, planned: true },
];

export const APP_NAV: readonly NavItem[] = [
  { id: 'add-ons', label: 'Add-Ons', icon: Puzzle },
  { id: 'about', label: 'About & Privacy', icon: ShieldCheck },
];
