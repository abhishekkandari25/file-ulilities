import type { FileHandle } from 'node:fs/promises';
import { Reader } from '@zip.js/zip.js';

// Ways for the ZIP library to read from and write to files directly, so that
// a large archive is never held in memory.

/** Reads ranges of an open file on demand. */
export class FileReader extends Reader<void> {
  constructor(
    private readonly handle: FileHandle,
    size: number,
  ) {
    super();
    this.size = size;
  }

  override async readUint8Array(offset: number, length: number): Promise<Uint8Array> {
    const wanted = Math.max(0, Math.min(length, this.size - offset));
    const buffer = new Uint8Array(wanted);
    let done = 0;
    while (done < wanted) {
      const { bytesRead } = await this.handle.read(buffer, done, wanted - done, offset + done);
      if (bytesRead === 0) break;
      done += bytesRead;
    }
    return done === wanted ? buffer : buffer.subarray(0, done);
  }
}

/**
 * A sink that writes straight to an open file, waiting for the disk before
 * taking more. `onBytes` is told how much has just been written.
 */
export function fileSink(
  handle: FileHandle,
  onBytes?: (count: number) => void,
): WritableStream<Uint8Array> {
  return new WritableStream<Uint8Array>(
    {
      async write(chunk) {
        let done = 0;
        while (done < chunk.length) {
          const { bytesWritten } = await handle.write(chunk, done, chunk.length - done, null);
          done += bytesWritten;
        }
        onBytes?.(chunk.length);
      },
    },
    { highWaterMark: 1 },
  );
}
