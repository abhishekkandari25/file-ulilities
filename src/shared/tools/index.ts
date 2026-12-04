import { imagesManifest } from './images';
import { imagesToPdfManifest } from './images-to-pdf';
import { pdfCompressManifest } from './pdf-compress';
import { TOOL_IDS, type ToolId, type ToolManifest } from './types';
import { unlockManifest } from './unlock';
import { videoManifest } from './video';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- registry is heterogeneous by design
export type AnyToolManifest = ToolManifest<any>;

export const TOOLS: Record<ToolId, AnyToolManifest> = {
  images: imagesManifest,
  'images-to-pdf': imagesToPdfManifest,
  unlock: unlockManifest,
  'pdf-compress': pdfCompressManifest,
  video: videoManifest,
};

export function getTool(id: ToolId): AnyToolManifest {
  return TOOLS[id];
}

export function isToolId(value: unknown): value is ToolId {
  return typeof value === 'string' && (TOOL_IDS as readonly string[]).includes(value);
}

export { TOOL_IDS };
export type { ToolId, ToolManifest };
