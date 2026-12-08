import { closeSync, openSync, readSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { throwIfAborted } from './errors';

// PDFium (the PDF engine in Chrome) compiled to WebAssembly, from the
// @hyzyla/pdfium package. It draws PDF pages to pixels with no native code and
// nothing to install. This module only opens files and turns one page into a
// raster; what is done with the pixels (an image file, OCR) is up to callers.
//
// The WebAssembly module is compiled once per engine process and kept. An
// instance of it (PDFium's memory and state) is made from it on first use, in
// a few milliseconds. A file is not copied in: PDFium reads the parts it needs
// from disk, as it needs them. Every handle (document, form, page, bitmap,
// buffer) is freed as soon as it is done with.
//
// WebAssembly memory only grows: one large page leaves PDFium holding its
// bitmap's worth of memory long after the image is saved. So an instance is
// dropped, and its memory with it, once no document is open in it and it grew
// past RELEASE_ABOVE_BYTES, or has had nothing to do for IDLE_RELEASE_MS. A trap
// inside PDFium (a crafted file can cause one) leaves an instance unusable, so
// it is dropped too. The next file gets a fresh one.

/** The PDFium functions this module calls, from the Emscripten build. */
interface Pdfium {
  _FPDF_InitLibrary(): void;
  _FPDF_LoadCustomDocument(access: number, password: number): number;
  _FPDF_GetLastError(): number;
  _FPDF_CloseDocument(doc: number): void;
  _FPDF_GetPageCount(doc: number): number;
  _FPDF_GetPageSizeByIndexF(doc: number, index: number, size: number): number;
  _FPDF_GetSecurityHandlerRevision(doc: number): number;
  _FPDF_GetDocUserPermissions(doc: number): number;
  _FPDF_LoadPage(doc: number, index: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDFDOC_InitFormFillEnvironment(doc: number, info: number): number;
  _FPDFDOC_ExitFormFillEnvironment(form: number): void;
  _FORM_OnAfterLoadPage(page: number, form: number): void;
  _FORM_OnBeforeClosePage(page: number, form: number): void;
  _FPDFBitmap_CreateEx(
    width: number,
    height: number,
    format: number,
    buffer: number,
    stride: number,
  ): number;
  _FPDFBitmap_FillRect(
    bitmap: number,
    left: number,
    top: number,
    width: number,
    height: number,
    color: number,
  ): void;
  _FPDF_RenderPageBitmap(
    bitmap: number,
    page: number,
    x: number,
    y: number,
    width: number,
    height: number,
    rotate: number,
    flags: number,
  ): void;
  _FPDF_FFLDraw(
    form: number,
    bitmap: number,
    page: number,
    x: number,
    y: number,
    width: number,
    height: number,
    rotate: number,
    flags: number,
  ): void;
  _FPDFBitmap_Destroy(bitmap: number): void;
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(textPage: number): void;
  _FPDFText_CountChars(textPage: number): number;
  _FPDFText_GetText(textPage: number, start: number, count: number, buffer: number): number;
  _FPDFText_FindStart(textPage: number, query: number, flags: number, start: number): number;
  _FPDFText_FindNext(search: number): number;
  _FPDFText_FindClose(search: number): void;
  _FPDFText_GetSchResultIndex(search: number): number;
  _FPDFText_GetSchCount(search: number): number;
  _FPDFText_CountRects(textPage: number, start: number, count: number): number;
  _FPDFText_GetRect(
    textPage: number,
    index: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): number;
  _FPDF_DeviceToPage(
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    deviceX: number,
    deviceY: number,
    pageX: number,
    pageY: number,
  ): number;
  /** Puts a JavaScript function in the function table, so PDFium can call it. */
  addFunction(callback: (...args: number[]) => number, signature: string): number;
  wasmExports: { malloc(size: number): number; free(pointer: number): void };
  /** Re-read after every call: the heap is replaced whenever memory grows. */
  HEAPU8: Uint8Array;
}

/** The parts of the WebAssembly API used here; the project's types have none. */
interface WasmModule {
  readonly wasmModule: unique symbol;
}
interface WasmApi {
  compile(bytes: Uint8Array): Promise<WasmModule>;
  Instance: new (module: WasmModule, imports: object) => object;
}
const { WebAssembly: wasm } = globalThis as unknown as { WebAssembly: WasmApi };

// FPDF_GetLastError
const ERR_PASSWORD = 4;
const ERR_SECURITY = 5;

// FPDF_RenderPageBitmap flags. Annotations are drawn, as a viewer shows them;
// LCD text and print mode are not, so the page looks as it does on screen.
const FPDF_ANNOT = 0x01;
const FPDF_REVERSE_BYTE_ORDER = 0x10; // BGR in memory becomes RGB
const FPDF_RENDER_LIMITEDIMAGECACHE = 0x200;
const RENDER_FLAGS = FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER | FPDF_RENDER_LIMITEDIMAGECACHE;

const FPDFBITMAP_BGR = 2;
const WHITE = 0xffffffff;

// FPDF_GetDocUserPermissions: bit 3 printing, bit 5 copying text and images.
const PERMIT_PRINT = 0x4;
const PERMIT_COPY = 0x10;

/** FPDF_FORMFILLINFO: a version number and callbacks, all left empty. */
const FORM_INFO_BYTES = 256;
/** FPDF_FILEACCESS in 32-bit WebAssembly: file length, read callback, its argument. */
const FILE_ACCESS_BYTES = 12;
/** int GetBlock(void* param, unsigned long position, unsigned char* buffer, unsigned long size) */
const GET_BLOCK_SIGNATURE = 'iiiii';

/** An instance whose memory grew past this is dropped when its last document is closed. */
export const RELEASE_ABOVE_BYTES = 256 * 1024 * 1024;
/** An instance with no document open for this long is dropped. */
export const IDLE_RELEASE_MS = 10_000;

/** PDFium stopped inside a call; the instance it was running in is gone. */
export class PdfiumCrash extends Error {
  constructor(cause: unknown) {
    super(`PDFium stopped: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'PdfiumCrash';
  }

  /** The crash was PDFium running out of memory, not a fault in the file as such. */
  get outOfMemory(): boolean {
    return /memory|enlarge|OOM|allocat/i.test(this.message);
  }
}

/** An open file PDFium reads from. */
interface Source {
  id: number;
  fd: number;
  size: number;
  /** The FPDF_FILEACCESS in PDFium's memory that points at it. */
  access: number;
}

/** One instance of PDFium: its memory, its state, and the files open in it. */
class Engine {
  /** Documents open in this instance, and opens under way. */
  users = 0;
  /** No longer handed out; its memory goes once no document holds it. */
  retired = false;
  /** A call trapped: nothing more is called in this instance. */
  crashed = false;
  private readonly sources = new Map<number, Source>();
  private nextSource = 1;
  private readonly getBlock: number;

  constructor(readonly pdfium: Pdfium) {
    this.getBlock = pdfium.addFunction(
      (id, position, buffer, size) => this.read(id, position >>> 0, buffer >>> 0, size >>> 0),
      GET_BLOCK_SIGNATURE,
    );
  }

  get heapBytes(): number {
    return this.pdfium.HEAPU8.byteLength;
  }

  /** Calls into PDFium. A trap drops this instance and is thrown as a PdfiumCrash. */
  run<T>(work: () => T): T {
    if (this.crashed) throw new PdfiumCrash(new Error('an earlier call failed'));
    try {
      return work();
    } catch (error) {
      this.crashed = true;
      retire(this);
      throw new PdfiumCrash(error);
    }
  }

  /** Lets PDFium read the open file `fd`. The file is closed if this fails. */
  attach(fd: number, size: number): Source {
    try {
      const id = this.nextSource++;
      const access = this.run(() => {
        const pointer = this.pdfium.wasmExports.malloc(FILE_ACCESS_BYTES);
        if (pointer === 0) throw new Error('out of memory');
        const view = new DataView(this.pdfium.HEAPU8.buffer);
        view.setUint32(pointer, size, true);
        view.setUint32(pointer + 4, this.getBlock, true);
        view.setUint32(pointer + 8, id, true);
        return pointer;
      });
      const source = { id, fd, size, access };
      this.sources.set(id, source);
      return source;
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  /** Stops reading a file and closes it. Only once PDFium has closed the document. */
  detach(source: Source): void {
    this.sources.delete(source.id);
    try {
      if (!this.crashed) this.run(() => this.pdfium.wasmExports.free(source.access));
    } catch {
      // The instance trapped and has been dropped; its memory goes with it.
    } finally {
      closeSync(source.fd);
    }
  }

  /**
   * PDFium's GetBlock callback: copies `size` bytes of the file from
   * `position` to `buffer` in its memory. Non-zero means done. It never
   * throws, since an exception would unwind through PDFium mid-call.
   */
  private read(id: number, position: number, buffer: number, size: number): number {
    try {
      const source = this.sources.get(id);
      if (!source || position + size > source.size) return 0;
      // Read here, not kept: the heap is replaced whenever memory grows.
      const heap = this.pdfium.HEAPU8;
      for (let done = 0; done < size;) {
        const read = readSync(source.fd, heap, buffer + done, size - done, position + done);
        if (read === 0) return 0;
        done += read;
      }
      return 1;
    } catch {
      return 0;
    }
  }
}

interface ModuleOptions {
  instantiateWasm(imports: object, done: (instance: object, module: WasmModule) => void): object;
}

let compiled: Promise<WasmModule> | undefined;
let loading: Promise<Engine> | undefined;
/** The instance handed out to new documents, once loaded. */
let loaded: Engine | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function instantiate(): Promise<Engine> {
  // A lazy require rather than import(): the worker bundle is CommonJS, and
  // require is what resolves these paths, including inside a packaged app.
  const require = createRequire(__filename);
  const { PDFiumModule } = require('@hyzyla/pdfium') as {
    PDFiumModule(options: ModuleOptions): Promise<unknown>;
  };
  compiled ??= readFile(require.resolve('@hyzyla/pdfium/pdfium.wasm')).then((bytes) =>
    wasm.compile(bytes),
  );
  let module: WasmModule;
  try {
    module = await compiled;
  } catch (error) {
    compiled = undefined;
    throw error;
  }
  const pdfium = (await PDFiumModule({
    instantiateWasm(imports, done) {
      done(new wasm.Instance(module, imports), module);
      return {};
    },
  })) as Pdfium;
  pdfium._FPDF_InitLibrary();
  return new Engine(pdfium);
}

function loadEngine(): Promise<Engine> {
  loading ??= instantiate().then((engine) => {
    loaded = engine;
    // Dropped again if no document comes to use it.
    scheduleIdleRelease();
    return engine;
  });
  const current = loading;
  // A failed load is tried again next time rather than remembered.
  current.catch(() => {
    if (loading === current) loading = undefined;
  });
  return current;
}

/** The instance for a new document, counted as in use until `release`. */
async function acquire(): Promise<Engine> {
  for (;;) {
    const engine = await loadEngine();
    // Dropped while this waited: load a fresh one.
    if (engine.retired) continue;
    engine.users += 1;
    clearTimeout(idleTimer);
    idleTimer = undefined;
    return engine;
  }
}

/** A document no longer uses `engine`. */
function release(engine: Engine): void {
  engine.users -= 1;
  if (engine.users > 0 || engine.retired) return;
  if (engine.heapBytes > RELEASE_ABOVE_BYTES) retire(engine);
  else scheduleIdleRelease();
}

/**
 * Hands `engine` out no more. Nothing inside it needs tearing down: once no
 * document holds it, the instance and all its memory are garbage.
 */
function retire(engine: Engine): void {
  engine.retired = true;
  if (loaded !== engine) return;
  loaded = undefined;
  loading = undefined;
  clearTimeout(idleTimer);
  idleTimer = undefined;
}

function scheduleIdleRelease(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (loaded && loaded.users === 0) retire(loaded);
  }, IDLE_RELEASE_MS);
  // Never what keeps the process running.
  idleTimer.unref();
}

/** Loads the engine now, so a missing or broken install shows before any file is read. */
export async function pdfiumAvailable(): Promise<boolean> {
  try {
    await loadEngine();
    return true;
  } catch {
    return false;
  }
}

/** What PDFium holds now: whether an instance is loaded, its memory, its open documents. */
export function pdfiumStatus(): { loaded: boolean; heapBytes: number; openDocuments: number } {
  return loaded
    ? { loaded: true, heapBytes: loaded.heapBytes, openDocuments: loaded.users }
    : { loaded: false, heapBytes: 0, openDocuments: 0 };
}

/**
 * The loaded instance's memory, for tests that check it is let go. Hold it
 * only through a WeakRef: any other reference keeps it alive.
 */
export function pdfiumMemoryForTests(): ArrayBuffer | undefined {
  return loaded?.pdfium.HEAPU8.buffer as ArrayBuffer | undefined;
}

export type OpenResult =
  | { kind: 'ok'; doc: PdfDocument }
  /** Needs a password to open. */
  | { kind: 'locked' }
  /** Protected by a scheme PDFium cannot open. */
  | { kind: 'unsupported' }
  /** Damaged, or not a PDF at all. */
  | { kind: 'unreadable' }
  /** Larger than the caller allows. */
  | { kind: 'too-large'; bytes: number };

/**
 * Opens a PDF without a password. The file stays open, and PDFium reads from
 * it while pages are drawn, until the document is closed.
 */
export async function openPdf(
  path: string,
  options: { maxBytes: number; signal?: AbortSignal },
): Promise<OpenResult> {
  const { size } = await stat(path);
  if (size > options.maxBytes) return { kind: 'too-large', bytes: size };
  if (size === 0) return { kind: 'unreadable' };
  if (options.signal) throwIfAborted(options.signal);

  const engine = await acquire();
  const { pdfium } = engine;
  let source: Source | undefined;
  let opened = false;
  try {
    source = engine.attach(openSync(path, 'r'), size);
    const access = source.access;
    const doc = engine.run(() => pdfium._FPDF_LoadCustomDocument(access, 0));
    if (doc === 0) {
      const error = engine.run(() => pdfium._FPDF_GetLastError());
      if (error === ERR_PASSWORD) return { kind: 'locked' };
      if (error === ERR_SECURITY) return { kind: 'unsupported' };
      return { kind: 'unreadable' };
    }
    const result = new PdfDocument(engine, doc, source);
    opened = true;
    return { kind: 'ok', doc: result };
  } finally {
    if (!opened) {
      if (source) engine.detach(source);
      release(engine);
    }
  }
}

/** A page's size in points (1/72 inch), as it is shown: its rotation applied. */
export interface PageSize {
  width: number;
  height: number;
}

/** 8-bit RGB pixels, row after row with no padding, top-left first. */
export interface Raster {
  data: Buffer;
  width: number;
  height: number;
  channels: 3;
}

/** A point in a page's own space: the space its content is drawn in, in points (1/72 inch). */
export interface PagePoint {
  x: number;
  y: number;
}

/** A box in a page's own space, as PDFium reports where text is. */
export interface TextBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** FPDFText_FindStart flags: none, so the search ignores case and matches inside words. */
const FIND_ANY = 0;

export class PdfDocument {
  readonly pageCount: number;
  /** The file is encrypted (it opened without a password, so with an empty one). */
  readonly encrypted: boolean;
  private readonly permissions: number;
  private readonly form: number;
  private readonly formInfo: number;
  /** Null once closed, so a closed document does not keep its instance alive. */
  private engine: Engine | null;

  constructor(
    engine: Engine,
    private readonly doc: number,
    private readonly source: Source,
  ) {
    this.engine = engine;
    const { pdfium } = engine;
    this.pageCount = engine.run(() => pdfium._FPDF_GetPageCount(doc));
    this.encrypted = engine.run(() => pdfium._FPDF_GetSecurityHandlerRevision(doc)) !== -1;
    this.permissions = engine.run(() => pdfium._FPDF_GetDocUserPermissions(doc)) >>> 0;
    // Form fields are drawn by the form layer, not with the page: without it
    // a filled-in field would come out empty.
    this.formInfo = engine.run(() => pdfium.wasmExports.malloc(FORM_INFO_BYTES));
    let form = 0;
    if (this.formInfo !== 0) {
      for (const version of [1, 2]) {
        form = engine.run(() => {
          pdfium.HEAPU8.fill(0, this.formInfo, this.formInfo + FORM_INFO_BYTES);
          new DataView(pdfium.HEAPU8.buffer).setInt32(this.formInfo, version, true);
          return pdfium._FPDFDOC_InitFormFillEnvironment(doc, this.formInfo);
        });
        if (form !== 0) break;
      }
    }
    this.form = form;
  }

  /** Whether the file's owner allows both printing and copying (always, when not encrypted). */
  get canPrintAndCopy(): boolean {
    return (this.permissions & (PERMIT_PRINT | PERMIT_COPY)) === (PERMIT_PRINT | PERMIT_COPY);
  }

  /** Read without parsing the page's content, so it is cheap for every page. Null if unreadable. */
  pageSize(index: number): PageSize | null {
    const engine = this.use();
    const { pdfium } = engine;
    return engine.run(() => {
      const size = pdfium.wasmExports.malloc(8);
      if (size === 0) return null;
      try {
        if (!pdfium._FPDF_GetPageSizeByIndexF(this.doc, index, size)) return null;
        const view = new DataView(pdfium.HEAPU8.buffer);
        return { width: view.getFloat32(size, true), height: view.getFloat32(size + 4, true) };
      } finally {
        pdfium.wasmExports.free(size);
      }
    });
  }

  /**
   * Draws page `index` (from 0) at exactly `width` × `height` pixels on white,
   * with its annotations and form fields, as a viewer shows it. Null when the
   * page cannot be read or there is no memory for the bitmap.
   */
  renderPage(index: number, size: { width: number; height: number }): Raster | null {
    const engine = this.use();
    const { pdfium } = engine;
    const { doc, form } = this;
    const { width, height } = size;
    // Rows start on a 4-byte boundary, as PDFium's own bitmaps do.
    const stride = Math.ceil((width * 3) / 4) * 4;
    return engine.run(() => {
      const buffer = pdfium.wasmExports.malloc(stride * height);
      if (buffer === 0) return null;
      let bitmap = 0;
      let page = 0;
      let trapped = false;
      try {
        bitmap = pdfium._FPDFBitmap_CreateEx(width, height, FPDFBITMAP_BGR, buffer, stride);
        if (bitmap === 0) return null;
        page = pdfium._FPDF_LoadPage(doc, index);
        if (page === 0) return null;
        if (form !== 0) pdfium._FORM_OnAfterLoadPage(page, form);
        pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, WHITE);
        pdfium._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, RENDER_FLAGS);
        if (form !== 0) {
          pdfium._FPDF_FFLDraw(form, bitmap, page, 0, 0, width, height, 0, RENDER_FLAGS);
          pdfium._FORM_OnBeforeClosePage(page, form);
        }
        pdfium._FPDF_ClosePage(page);
        page = 0;

        // Copied out of the heap: the pixels outlive this call, the heap may not.
        const rowBytes = width * 3;
        const heap = pdfium.HEAPU8;
        const data = Buffer.allocUnsafe(rowBytes * height);
        if (stride === rowBytes) {
          data.set(heap.subarray(buffer, buffer + rowBytes * height));
        } else {
          for (let row = 0; row < height; row += 1) {
            const from = buffer + row * stride;
            data.set(heap.subarray(from, from + rowBytes), row * rowBytes);
          }
        }
        return { data, width, height, channels: 3 };
      } catch (error) {
        trapped = true;
        throw error;
      } finally {
        // After a trap the instance is dropped whole; calling into it again
        // would only hide the first error.
        if (!trapped && page !== 0) {
          if (form !== 0) pdfium._FORM_OnBeforeClosePage(page, form);
          pdfium._FPDF_ClosePage(page);
        }
        if (!trapped) {
          if (bitmap !== 0) pdfium._FPDFBitmap_Destroy(bitmap);
          pdfium.wasmExports.free(buffer);
        }
      }
    });
  }

  /**
   * The text of page `index` as a reader finds it: what search and copy see.
   * Null when the page cannot be read.
   */
  pageText(index: number): string | null {
    return this.withTextPage(index, (pdfium, textPage) => {
      const count = pdfium._FPDFText_CountChars(textPage);
      if (count <= 0) return '';
      const buffer = pdfium.wasmExports.malloc((count + 1) * 2);
      if (buffer === 0) return null;
      try {
        const written = pdfium._FPDFText_GetText(textPage, 0, count, buffer);
        // UTF-16, little-endian, ending in a zero the count includes.
        const units = Math.max(0, written - 1);
        return Buffer.from(pdfium.HEAPU8.subarray(buffer, buffer + units * 2)).toString('utf16le');
      } finally {
        pdfium.wasmExports.free(buffer);
      }
    });
  }

  /**
   * Where `query` is on page `index`, case ignored: for each place it is found,
   * the boxes its characters cover (one per line it spans), in the page's own
   * space. Null when the page cannot be read.
   */
  findText(index: number, query: string): TextBox[][] | null {
    return this.withTextPage(index, (pdfium, textPage) => {
      const encoded = Buffer.from(`${query}\0`, 'utf16le');
      const text = pdfium.wasmExports.malloc(encoded.length);
      const box = pdfium.wasmExports.malloc(32);
      if (text === 0 || box === 0) {
        if (text !== 0) pdfium.wasmExports.free(text);
        if (box !== 0) pdfium.wasmExports.free(box);
        return null;
      }
      pdfium.HEAPU8.set(encoded, text);
      const search = pdfium._FPDFText_FindStart(textPage, text, FIND_ANY, 0);
      try {
        const found: TextBox[][] = [];
        while (search !== 0 && pdfium._FPDFText_FindNext(search)) {
          const start = pdfium._FPDFText_GetSchResultIndex(search);
          const length = pdfium._FPDFText_GetSchCount(search);
          const boxes: TextBox[] = [];
          const rects = pdfium._FPDFText_CountRects(textPage, start, length);
          for (let rect = 0; rect < rects; rect += 1) {
            if (!pdfium._FPDFText_GetRect(textPage, rect, box, box + 8, box + 16, box + 24)) {
              continue;
            }
            const view = new DataView(pdfium.HEAPU8.buffer);
            boxes.push({
              left: view.getFloat64(box, true),
              top: view.getFloat64(box + 8, true),
              right: view.getFloat64(box + 16, true),
              bottom: view.getFloat64(box + 24, true),
            });
          }
          found.push(boxes);
        }
        return found;
      } finally {
        if (search !== 0) pdfium._FPDFText_FindClose(search);
        pdfium.wasmExports.free(text);
        pdfium.wasmExports.free(box);
      }
    });
  }

  /**
   * Where pixels of page `index`, drawn at `size` as `renderPage` draws it,
   * are in the page's own space: the space its content is drawn in, its crop,
   * offsets and rotation undone. Null when the page cannot be read.
   */
  devicePointsToPage(
    index: number,
    size: { width: number; height: number },
    pixels: readonly { x: number; y: number }[],
  ): PagePoint[] | null {
    const engine = this.use();
    const { pdfium } = engine;
    return engine.run(() => {
      const page = pdfium._FPDF_LoadPage(this.doc, index);
      if (page === 0) return null;
      const out = pdfium.wasmExports.malloc(16);
      try {
        if (out === 0) return null;
        const points: PagePoint[] = [];
        for (const pixel of pixels) {
          const ok = pdfium._FPDF_DeviceToPage(
            page,
            0,
            0,
            size.width,
            size.height,
            0,
            Math.round(pixel.x),
            Math.round(pixel.y),
            out,
            out + 8,
          );
          if (!ok) return null;
          const view = new DataView(pdfium.HEAPU8.buffer);
          points.push({ x: view.getFloat64(out, true), y: view.getFloat64(out + 8, true) });
        }
        return points;
      } finally {
        if (out !== 0) pdfium.wasmExports.free(out);
        pdfium._FPDF_ClosePage(page);
      }
    });
  }

  /** Runs `work` with page `index`'s text loaded. Null when the page cannot be read. */
  private withTextPage<T>(
    index: number,
    work: (pdfium: Pdfium, textPage: number) => T | null,
  ): T | null {
    const engine = this.use();
    const { pdfium } = engine;
    return engine.run(() => {
      const page = pdfium._FPDF_LoadPage(this.doc, index);
      if (page === 0) return null;
      const textPage = pdfium._FPDFText_LoadPage(page);
      try {
        return textPage === 0 ? null : work(pdfium, textPage);
      } finally {
        if (textPage !== 0) pdfium._FPDFText_ClosePage(textPage);
        pdfium._FPDF_ClosePage(page);
      }
    });
  }

  /**
   * Frees everything the document holds and closes its file. Safe to call more
   * than once, or after a crash. The last document closed in an instance that
   * grew large lets the instance go.
   */
  close(): void {
    const { engine } = this;
    if (!engine) return;
    this.engine = null;
    const { pdfium } = engine;
    try {
      engine.run(() => {
        if (this.form !== 0) pdfium._FPDFDOC_ExitFormFillEnvironment(this.form);
        if (this.formInfo !== 0) pdfium.wasmExports.free(this.formInfo);
        pdfium._FPDF_CloseDocument(this.doc);
      });
    } catch {
      // The instance trapped and has been dropped; its memory goes with it.
    } finally {
      engine.detach(this.source);
      release(engine);
    }
  }

  private use(): Engine {
    if (!this.engine) throw new Error('The PDF has been closed.');
    return this.engine;
  }
}
