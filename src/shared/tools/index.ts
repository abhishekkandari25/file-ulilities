import { archiveCreateManifest, archiveExtractManifest } from './archives';
import { audioManifest } from './audio';
import { extractTextManifest } from './extract-text';
import { imagesManifest } from './images';
import { imagesToPdfManifest } from './images-to-pdf';
import { metadataManifest } from './metadata';
import { officeToPdfManifest } from './office-to-pdf';
import { pdfCompressManifest } from './pdf-compress';
import { pdfMergeManifest } from './pdf-merge';
import { pdfNumberManifest } from './pdf-number';
import { pdfOcrManifest } from './pdf-ocr';
import { pdfPagesManifest } from './pdf-pages';
import { pdfToImagesManifest } from './pdf-to-images';
import { protectManifest } from './protect';
import { spreadsheetsManifest } from './spreadsheets';
import { acceptsExtension, TOOL_IDS, type Accepts, type ToolId, type ToolManifest } from './types';
import { unlockManifest } from './unlock';
import { videoManifest } from './video';
import { videoJoinManifest } from './video-join';
import { watermarkManifest } from './watermark';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- registry is heterogeneous by design
export type AnyToolManifest = ToolManifest<any>;

export const TOOLS: Record<ToolId, AnyToolManifest> = {
  images: imagesManifest,
  'images-to-pdf': imagesToPdfManifest,
  unlock: unlockManifest,
  protect: protectManifest,
  watermark: watermarkManifest,
  'pdf-compress': pdfCompressManifest,
  'pdf-merge': pdfMergeManifest,
  'pdf-pages': pdfPagesManifest,
  'pdf-to-images': pdfToImagesManifest,
  'office-to-pdf': officeToPdfManifest,
  video: videoManifest,
  'video-join': videoJoinManifest,
  'archive-create': archiveCreateManifest,
  'archive-extract': archiveExtractManifest,
  audio: audioManifest,
  spreadsheets: spreadsheetsManifest,
  'pdf-ocr': pdfOcrManifest,
  'extract-text': extractTextManifest,
  metadata: metadataManifest,
  'pdf-number': pdfNumberManifest,
};

export function getTool(id: ToolId): AnyToolManifest {
  return TOOLS[id];
}

export function isToolId(value: unknown): value is ToolId {
  return typeof value === 'string' && (TOOL_IDS as readonly string[]).includes(value);
}

export { acceptsExtension, TOOL_IDS };
export type { Accepts, ToolId, ToolManifest };
