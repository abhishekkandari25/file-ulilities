import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { AbortError } from './errors';

// Tesseract (the OCR engine) compiled to WebAssembly, from the tesseract.js
// and tesseract.js-core packages. It runs in a worker thread of the engine
// process: a file's pages are read one after another in it, and stopping it
// (Cancel, or the file is done) frees all its memory at once.
//
// Only tesseract.js's worker half is used, wired to this module directly
// rather than through the package's own front end, which would fetch its
// engine and language data from the internet when it cannot find them. Here
// everything comes from local files: the engine from the app, each language
// from the one file named for it, nothing else. The thread also refuses every
// way out to the network (fetch, http, https, sockets), so a mistake cannot
// turn into a download; attempts are counted, for the tests to prove there
// were none.
//
// The engine build is the full one with SIMD: it reads with the neural-network
// recogniser (OEM 1) as fast as the smaller LSTM-only builds, and it can also
// tell which way up a page is, which they cannot. Every Electron this app runs
// on has WebAssembly SIMD, so no fallback build is shipped.

/** A page to read: 8-bit greyscale, row after row with no padding. */
export interface GreyImage {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface OcrSetup {
  /** Language codes, the main language first. */
  languages: readonly string[];
  /** The data file of every language, and of the orientation data (`osd`) when it is used. */
  files: Readonly<Record<string, string>>;
  /** Turn pages the right way up before reading them; needs the `osd` file. */
  orientation: boolean;
}

export interface OcrPage {
  /** The text found, in reading order. Blank when there is none. */
  text: string;
  /** A one-page PDF of just the text, invisible, laid out over the image at `dpi`. */
  pdf: Uint8Array;
}

/** Tesseract stopped inside a call, or its thread did; the engine is gone. */
export class OcrCrash extends Error {
  constructor(message: string) {
    super(`The text reader stopped: ${message}`);
    this.name = 'OcrCrash';
  }

  /** It ran out of memory, rather than meeting a fault in the image. */
  get outOfMemory(): boolean {
    return /memory|OOM|enlarge|allocat/i.test(this.message);
  }
}

/** Page segmentation: find the blocks of text on the page, as a reader would. */
const PSM_AUTO = '3';
/** The same, after turning the page by what the orientation data says. */
const PSM_AUTO_OSD = '1';
/** Recognise with the neural network only: what the "fast" data holds. */
const OEM_LSTM = 1;

/** Runs in the worker thread. Plain JavaScript: it is passed as a string. Exported for the tests. */
export const OCR_THREAD_BOOTSTRAP = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { createRequire } = require('node:module');
const fs = require('node:fs');

const blocked = [];
const refuse = (what) =>
  function () {
    blocked.push(what);
    throw new Error('Network use is blocked here (' + what + ').');
  };
globalThis.fetch = refuse('fetch');
if (typeof globalThis.WebSocket === 'function') globalThis.WebSocket = refuse('WebSocket');
for (const name of ['node:http', 'node:https']) {
  const m = require(name);
  m.request = refuse(name + ' request');
  m.get = refuse(name + ' get');
}
const net = require('node:net');
net.connect = refuse('net.connect');
net.createConnection = refuse('net.createConnection');
net.Socket.prototype.connect = refuse('net.Socket connect');
require('node:tls').connect = refuse('tls.connect');
require('node:http2').connect = refuse('http2.connect');
require('node:dgram').createSocket = refuse('dgram.createSocket');

const worker = createRequire(workerData.workerScript)(workerData.workerScript);
const Core = createRequire(workerData.core)(workerData.core);
const files = new Map(Object.entries(workerData.files));

worker.setAdapter({
  getCore: async () => Core,
  gunzip: () => {
    throw new Error('Compressed language data is not used.');
  },
  fetch: refuse('adapter fetch'),
  readCache: async (path) => {
    const match = /^lang:\\/([a-z_]+)\\.traineddata$/.exec(path);
    const file = match ? files.get(match[1]) : undefined;
    if (!file) throw new Error('Not a language file of this task: ' + path);
    return fs.readFileSync(file);
  },
  writeCache: async () => {},
  deleteCache: async () => {},
  checkCache: async () => false,
});

parentPort.on('message', (packet) => {
  if (packet.action === 'blocked') {
    parentPort.postMessage({ blocked: blocked.slice() });
    return;
  }
  worker.dispatchHandlers(packet, (message) => parentPort.postMessage(message));
});
`;

interface Reply {
  jobId?: string;
  status?: 'resolve' | 'reject' | 'progress';
  data?: unknown;
  blocked?: string[];
}

interface Pending {
  resolve(data: unknown): void;
  reject(error: Error): void;
  progress?(fraction: number): void;
}

/** Where the engine's files are. Inside a packaged app they are unpacked: a thread cannot run code from the archive. */
export function ocrEnginePaths(): { workerScript: string; core: string } {
  const require = createRequire(__filename);
  const unpacked = (path: string): string =>
    path.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return {
    workerScript: unpacked(require.resolve('tesseract.js/src/worker-script/index.js')),
    core: unpacked(require.resolve('tesseract.js-core/tesseract-core-simd.js')),
  };
}

/**
 * One Tesseract, with its languages loaded, in its own thread. Reads one page
 * at a time. Aborting `signal` stops it at once, wherever it is.
 */
export class OcrEngine {
  private readonly pending = new Map<string, Pending>();
  private nextJob = 1;
  private failure: Error | null = null;
  private stopped = false;
  private blockedReply: ((list: string[]) => void) | null = null;
  private readonly onAbort = (): void => {
    this.fail(new AbortError());
    void this.stop();
  };

  private constructor(
    private readonly worker: Worker,
    private readonly signal: AbortSignal,
  ) {
    worker.on('message', (reply: Reply) => this.receive(reply));
    worker.on('error', (error: Error) => this.fail(new OcrCrash(error.message)));
    worker.on('exit', (code) => {
      this.stopped = true;
      this.fail(new OcrCrash(`its thread ended (code ${code})`));
    });
    signal.addEventListener('abort', this.onAbort, { once: true });
  }

  /** Starts Tesseract and loads the languages (and orientation data). */
  static async start(setup: OcrSetup, signal: AbortSignal): Promise<OcrEngine> {
    if (signal.aborted) throw new AbortError();
    const names = [...setup.languages, ...(setup.orientation ? ['osd'] : [])];
    const files: Record<string, string> = {};
    for (const name of names) {
      const file = setup.files[name];
      if (!file) throw new Error(`No data file for "${name}".`);
      files[name] = file;
    }
    const worker = new Worker(OCR_THREAD_BOOTSTRAP, {
      eval: true,
      workerData: { ...ocrEnginePaths(), files },
      // Tesseract prints warnings; they are not wanted, but must be drained.
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const engine = new OcrEngine(worker, signal);
    try {
      await engine.call('load', { options: { lstmOnly: false, corePath: '', logging: false } });
      await engine.call('loadLanguage', {
        langs: names.join('+'),
        options: { langPath: 'lang:', cachePath: 'lang:', cacheMethod: 'none', gzip: false },
      });
      await engine.call('initialize', {
        langs: setup.languages.join('+'),
        oem: OEM_LSTM,
        config: {},
      });
      await engine.call('setParameters', {
        params: { tessedit_pageseg_mode: setup.orientation ? PSM_AUTO_OSD : PSM_AUTO },
      });
      return engine;
    } catch (error) {
      await engine.stop();
      throw error;
    }
  }

  /**
   * Reads one page: its text, and a PDF of that text laid out for an image
   * of `dpi` pixels per inch. `progress` hears 0..1 as the page is read.
   */
  async read(
    image: GreyImage,
    dpi: number,
    progress?: (fraction: number) => void,
  ): Promise<OcrPage> {
    const pgm = toPgm(image);
    const result = (await this.call(
      'recognize',
      {
        image: pgm,
        options: { pdfTextOnly: true, pdfTitle: '', user_defined_dpi: String(Math.round(dpi)) },
        output: { text: true, pdf: true },
      },
      [pgm.buffer as ArrayBuffer],
      progress,
    )) as { text?: unknown; pdf?: unknown };
    const pdf = result.pdf instanceof Uint8Array ? result.pdf : null;
    if (!pdf) throw new OcrCrash('it gave no text layer');
    return { text: typeof result.text === 'string' ? result.text : '', pdf };
  }

  /** Every attempt this thread made to reach the network (none, if all is well). */
  blockedAttempts(): Promise<string[]> {
    if (this.stopped) return Promise.resolve([]);
    return new Promise((resolve) => {
      this.blockedReply = resolve;
      this.worker.postMessage({ action: 'blocked' });
    });
  }

  /** Stops the thread and frees its memory. Safe to call more than once. */
  async stop(): Promise<void> {
    this.signal.removeEventListener('abort', this.onAbort);
    if (this.stopped) return;
    this.stopped = true;
    this.fail(new OcrCrash('it was stopped'));
    await this.worker.terminate();
  }

  private call(
    action: string,
    payload: unknown,
    transfer: ArrayBuffer[] = [],
    progress?: (fraction: number) => void,
  ): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    const jobId = `job-${this.nextJob++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject, progress });
      this.worker.postMessage({ workerId: 'ocr', jobId, action, payload }, transfer);
    });
  }

  private receive(reply: Reply): void {
    if (reply.blocked) {
      this.blockedReply?.(reply.blocked);
      this.blockedReply = null;
      return;
    }
    const pending = reply.jobId ? this.pending.get(reply.jobId) : undefined;
    if (!pending) return;
    if (reply.status === 'progress') {
      const value = (reply.data as { status?: string; progress?: number } | undefined) ?? {};
      if (value.status === 'recognizing text' && typeof value.progress === 'number') {
        pending.progress?.(Math.min(1, Math.max(0, value.progress)));
      }
      return;
    }
    this.pending.delete(reply.jobId!);
    if (reply.status === 'resolve') pending.resolve(reply.data);
    else pending.reject(new OcrCrash(String(reply.data ?? 'unknown error')));
  }

  /** Fails everything waiting, and anything asked from now on. */
  private fail(error: Error): void {
    this.failure ??= error;
    for (const pending of this.pending.values()) pending.reject(this.failure);
    this.pending.clear();
    this.blockedReply?.([]);
    this.blockedReply = null;
  }
}

/**
 * The image as a PGM file, the simplest format Tesseract reads. Its header
 * carries a long comment so that nothing in the first bytes can look like the
 * EXIF marker Tesseract searches for there: it would turn the image by it.
 */
function toPgm(image: GreyImage): Uint8Array {
  const header = Buffer.from(
    `P5\n#${' '.repeat(600)}\n${image.width} ${image.height}\n255\n`,
    'latin1',
  );
  // A buffer of its own, so it can be handed to the thread without a copy.
  const pgm = new Uint8Array(new ArrayBuffer(header.length + image.width * image.height));
  pgm.set(header, 0);
  pgm.set(image.data.subarray(0, image.width * image.height), header.length);
  return pgm;
}
