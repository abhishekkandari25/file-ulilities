// The part of opentype.js 2 this app uses. The package ships no types.
declare module 'opentype.js' {
  export type PathCommand =
    | { type: 'M' | 'L'; x: number; y: number }
    | { type: 'Q'; x1: number; y1: number; x: number; y: number }
    | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { type: 'Z' };

  export interface Path {
    /** In the font's own units at `fontSize`, with y pointing down. */
    commands: PathCommand[];
  }

  export interface Font {
    unitsPerEm: number;
    /** Laid out with kerning and the font's standard ligatures. */
    getPath(text: string, x: number, y: number, fontSize: number): Path;
    tables: { cmap: { glyphIndexMap: Record<number, number> } };
  }

  export function parse(buffer: ArrayBuffer): Font;
}
