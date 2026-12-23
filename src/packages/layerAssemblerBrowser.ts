import {
  assertCanvasDimensions,
  LayerAssemblyError,
  type TightBounds,
} from './layerAssembler.ts';
import { downloadBlob } from '../sarCard/sarWorkshopStore.ts';

export interface DecodedBrowserLayerImage {
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

const SUPPORTED_EXT_RE = /\.(?:png|webp)$/i;
const SUPPORTED_MIME_SET = new Set(['image/png', 'image/webp']);

function isSupportedImageFile(file: File): boolean {
  if (file.type && SUPPORTED_MIME_SET.has(file.type.toLowerCase())) return true;
  return SUPPORTED_EXT_RE.test(file.name);
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function loadViaImageElement(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D) => void;
  cleanup: () => void;
}> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        draw: (ctx) => ctx.drawImage(img, 0, 0),
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image element decode failed'));
    };
    img.src = url;
  });
}

/** Decodes a local PNG or WebP File into straight RGBA pixels using `createImageBitmap` with `Image` fallback. */
export async function decodeLayerImageFile(file: File): Promise<DecodedBrowserLayerImage> {
  if (!isSupportedImageFile(file)) {
    throw new LayerAssemblyError(
      'UNSUPPORTED_FILE',
      `"${file.name}" is not a PNG or WebP image.`,
      { fileName: file.name, type: file.type }
    );
  }

  let width = 0;
  let height = 0;
  let draw: ((ctx: CanvasRenderingContext2D) => void) | null = null;
  let cleanup = () => {};

  try {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, { premultiplyAlpha: 'none' });
        width = bitmap.width;
        height = bitmap.height;
        draw = (ctx) => ctx.drawImage(bitmap, 0, 0);
        cleanup = () => bitmap.close();
      } catch {
        const fallback = await loadViaImageElement(file);
        width = fallback.width;
        height = fallback.height;
        draw = fallback.draw;
        cleanup = fallback.cleanup;
      }
    } else {
      const fallback = await loadViaImageElement(file);
      width = fallback.width;
      height = fallback.height;
      draw = fallback.draw;
      cleanup = fallback.cleanup;
    }

    if (width <= 0 || height <= 0 || !draw) {
      throw new Error('Zero-size image');
    }
    assertCanvasDimensions(file.name, width, height);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas context unavailable');
    ctx.clearRect(0, 0, width, height);
    draw(ctx);
    const imageData = ctx.getImageData(0, 0, width, height);
    return {
      fileName: file.name,
      width,
      height,
      rgba: imageData.data,
    };
  } catch (err) {
    if (err instanceof LayerAssemblyError) throw err;
    throw new LayerAssemblyError(
      'DECODE_FAILED',
      `Failed to decode "${file.name}": ${err instanceof Error ? err.message : String(err)}`,
      { fileName: file.name }
    );
  } finally {
    cleanup();
  }
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((out) => {
      if (out) resolve(out);
      else reject(new Error('Failed to encode PNG blob'));
    }, 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Crops an RGBA buffer to `bounds` and encodes it as a standalone PNG byte array. */
export async function encodeRgbaCropToPng(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  _srcH: number,
  bounds: TightBounds
): Promise<Uint8Array> {
  const canvas = createCanvas(bounds.w, bounds.h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');

  const cropped = new Uint8ClampedArray(bounds.w * bounds.h * 4);
  const rowBytes = bounds.w * 4;
  for (let row = 0; row < bounds.h; row++) {
    const srcStart = ((bounds.y + row) * srcW + bounds.x) * 4;
    const dstStart = row * rowBytes;
    cropped.set(rgba.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
  ctx.putImageData(new ImageData(cropped, bounds.w, bounds.h), 0, 0);
  return canvasToPngBytes(canvas);
}

/** Builds a square 256×256 padded portrait avatar PNG from a selected source layer crop. */
export async function buildAvatarPng(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  _srcH: number,
  bounds: TightBounds,
  size = 256
): Promise<Uint8Array> {
  const cropCanvas = createCanvas(bounds.w, bounds.h);
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) throw new Error('2D canvas context unavailable');

  const cropped = new Uint8ClampedArray(bounds.w * bounds.h * 4);
  const rowBytes = bounds.w * 4;
  for (let row = 0; row < bounds.h; row++) {
    const srcStart = ((bounds.y + row) * srcW + bounds.x) * 4;
    const dstStart = row * rowBytes;
    cropped.set(rgba.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
  cropCtx.putImageData(new ImageData(cropped, bounds.w, bounds.h), 0, 0);

  const outCanvas = createCanvas(size, size);
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) throw new Error('2D canvas context unavailable');

  const pad = Math.round(size * 0.08);
  const inner = size - pad * 2;
  const scale = Math.min(inner / bounds.w, inner / bounds.h);
  const drawW = bounds.w * scale;
  const drawH = bounds.h * scale;
  outCtx.drawImage(cropCanvas, (size - drawW) * 0.5, (size - drawH) * 0.5, drawW, drawH);
  return canvasToPngBytes(outCanvas);
}

/** Triggers a client-side download for an assembled character pack ZIP blob. */
export function downloadZipBlob(blob: Blob, fileName: string): void {
  downloadBlob(blob, fileName);
}
