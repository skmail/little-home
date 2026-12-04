/**
 * A canvas stand-in for the pixel painters: the same width / height / getContext('2d') /
 * createImageData / putImageData calls they make on a real canvas, kept as a plain RGBA buffer. It
 * needs no DOM, so a painter runs unchanged in a worker, and its pixels cross as one transfer.
 * toHtmlCanvas() puts them on a real canvas on the main thread, so the CanvasTexture upload is the
 * same as when the painter drew on that canvas itself.
 */
export class PaintCanvas {
  width = 0;
  height = 0;
  /** RGBA bytes from the last putImageData, row 0 at the top (canvas order). */
  pixels: Uint8ClampedArray | null = null;

  getContext(_kind: '2d'): PaintCanvas {
    return this;
  }

  createImageData(width: number, height: number): { width: number; height: number; data: Uint8ClampedArray } {
    return { width, height, data: new Uint8ClampedArray(width * height * 4) };
  }

  putImageData(img: { data: Uint8ClampedArray }, _dx: number, _dy: number): void {
    this.pixels = img.data;
  }

  static from(width: number, height: number, pixels: Uint8ClampedArray): PaintCanvas {
    const c = new PaintCanvas();
    c.width = width;
    c.height = height;
    c.pixels = pixels;
    return c;
  }
}

/** Joins row bands painted apart (top band first) into whole maps, map by map. */
export function stackPaintRows(top: PaintCanvas[], bottom: PaintCanvas[]): PaintCanvas[] {
  return top.map((t, i) => {
    const b = bottom[i];
    const pixels = new Uint8ClampedArray(t.pixels!.length + b.pixels!.length);
    pixels.set(t.pixels!, 0);
    pixels.set(b.pixels!, t.pixels!.length);
    return PaintCanvas.from(t.width, t.height + b.height, pixels);
  });
}

/** A real canvas holding the painted pixels (main thread only). */
export function toHtmlCanvas(p: PaintCanvas): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = p.width;
  c.height = p.height;
  const ctx = c.getContext('2d')!;
  ctx.putImageData(new ImageData(p.pixels as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
  return c;
}
