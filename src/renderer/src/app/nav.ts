import {
  AudioLines,
  Images,
  LockKeyholeOpen,
  Puzzle,
  ShieldCheck,
  Shrink,
  Video,
  type LucideIcon,
} from 'lucide-react';

export type PageId = 'images' | 'unlock' | 'pdf-compress' | 'video' | 'audio' | 'add-ons' | 'about';

export interface NavItem {
  id: PageId;
  label: string;
  icon: LucideIcon;
  /** Not built yet; shown with a "Soon" tag. */
  planned?: boolean;
}

export const TOOL_NAV: readonly NavItem[] = [
  { id: 'images', label: 'Images', icon: Images },
  { id: 'unlock', label: 'Unlock', icon: LockKeyholeOpen, planned: true },
  { id: 'pdf-compress', label: 'PDF Compress', icon: Shrink, planned: true },
  { id: 'video', label: 'Video', icon: Video, planned: true },
  { id: 'audio', label: 'Audio', icon: AudioLines, planned: true },
];

export const APP_NAV: readonly NavItem[] = [
  { id: 'add-ons', label: 'Add-Ons', icon: Puzzle },
  { id: 'about', label: 'About & Privacy', icon: ShieldCheck },
];
