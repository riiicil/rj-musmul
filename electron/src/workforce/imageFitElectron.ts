// Electron nativeImage bindings for inline image fitting (<= 2 MiB) and
// thumbnail generation. Imported exclusively by electron/src/main.ts so core
// Studio modules stay free of Electron imports.

import { nativeImage } from 'electron';
import { fitImage, type FitCodec, type FittedImage } from './studioRules';
import { defaultMediaProbe, type MediaProbe, type ProbeResult } from './studioMedia';

export function shrinkImageElectron(bytes: Uint8Array, maxBytes: number): FittedImage | null {
  const img = nativeImage.createFromBuffer(
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  );
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  // Probe transparency on a small copy to avoid allocating a full-res bitmap buffer.
  const probe = img.resize({ width: Math.min(width, 256), quality: 'good' }).toBitmap();
  let hasAlpha = false;
  for (let i = 3; i < probe.length; i += 4) {
    if (probe[i] !== 255) {
      hasAlpha = true;
      break;
    }
  }
  const codec: FitCodec = {
    width,
    height,
    hasAlpha,
    encode(format, scale, quality) {
      const sized =
        scale === 1
          ? img
          : img.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: 'best'
            });
      return format === 'jpeg' ? sized.toJPEG(quality) : sized.toPNG();
    }
  };
  return fitImage(codec, maxBytes);
}

export function createElectronMediaProbe(): MediaProbe {
  return async (filePath: string, mime: string): Promise<ProbeResult> => {
    const base = await defaultMediaProbe(filePath, mime);
    if (mime.startsWith('image/')) {
      try {
        const img = nativeImage.createFromPath(filePath);
        if (!img.isEmpty()) {
          const { width, height } = img.getSize();
          const thumbImg = width > 320 ? img.resize({ width: 320, quality: 'good' }) : img;
          const thumbnail = new Uint8Array(thumbImg.toJPEG(80));
          return {
            width: width > 0 ? width : base.width,
            height: height > 0 ? height : base.height,
            durationMs: null,
            thumbnail
          };
        }
      } catch {
        // Fall back to header-parsed dimensions without a thumbnail.
      }
    }
    return base;
  };
}
