// Electron nativeImage bindings for inline image fitting (<= 2 MiB) and
// thumbnail generation (including safe ffmpeg video poster-frame extraction).
// Imported exclusively by electron/src/main.ts so core Studio modules stay free of Electron imports.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nativeImage } from 'electron';
import { fitImage, type FitCodec, type FittedImage } from './studioRules';
import {
  THUMB_MAX_EDGE,
  defaultMediaProbe,
  thumbResizeDims,
  type MediaProbe,
  type ProbeResult
} from './studioMedia';

export const VIDEO_POSTER_TIMEOUT_MS = 8_000;
export const IMAGE_THUMB_TIMEOUT_MS = 8_000;

export function extractImageThumbnail(
  filePath: string,
  opts: { ffmpegBin?: string; timeoutMs?: number; maxEdge?: number } = {}
): Promise<Uint8Array | null> {
  const ffmpegBin = opts.ffmpegBin ?? 'ffmpeg';
  const timeoutMs = opts.timeoutMs ?? IMAGE_THUMB_TIMEOUT_MS;
  const maxEdge = Math.max(1, Math.floor(opts.maxEdge ?? THUMB_MAX_EDGE));
  const tmpOut = path.join(os.tmpdir(), `rjmm-thumb-${randomUUID()}.jpg`);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: Uint8Array | null): void => {
      if (settled) return;
      settled = true;
      try {
        fs.rmSync(tmpOut, { force: true });
      } catch {
        // Ignore temp cleanup failures.
      }
      resolve(value);
    };

    try {
      execFile(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          filePath,
          '-frames:v',
          '1',
          '-vf',
          `scale=min(${maxEdge}\\,iw):min(${maxEdge}\\,ih):force_original_aspect_ratio=decrease`,
          '-q:v',
          '4',
          tmpOut
        ],
        { shell: false, timeout: timeoutMs, windowsHide: true },
        (err) => {
          if (err) {
            finish(null);
            return;
          }
          try {
            if (!fs.existsSync(tmpOut)) {
              finish(null);
              return;
            }
            const buf = fs.readFileSync(tmpOut);
            finish(buf.length > 0 ? new Uint8Array(buf) : null);
          } catch {
            finish(null);
          }
        }
      );
    } catch {
      finish(null);
    }
  });
}

export function extractVideoPosterFrame(
  filePath: string,
  opts: { ffmpegBin?: string; timeoutMs?: number } = {}
): Promise<Uint8Array | null> {
  const ffmpegBin = opts.ffmpegBin ?? 'ffmpeg';
  const timeoutMs = opts.timeoutMs ?? VIDEO_POSTER_TIMEOUT_MS;
  const tmpOut = path.join(os.tmpdir(), `rjmm-poster-${randomUUID()}.jpg`);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: Uint8Array | null): void => {
      if (settled) return;
      settled = true;
      try {
        fs.rmSync(tmpOut, { force: true });
      } catch {
        // Ignore temp cleanup failures.
      }
      resolve(value);
    };

    try {
      execFile(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-ss',
          '00:00:00.5',
          '-i',
          filePath,
          '-vframes',
          '1',
          '-vf',
          'scale=320:-2',
          '-q:v',
          '4',
          tmpOut
        ],
        { shell: false, timeout: timeoutMs, windowsHide: true },
        (err) => {
          if (err) {
            finish(null);
            return;
          }
          try {
            if (!fs.existsSync(tmpOut)) {
              finish(null);
              return;
            }
            const buf = fs.readFileSync(tmpOut);
            finish(buf.length > 0 ? new Uint8Array(buf) : null);
          } catch {
            finish(null);
          }
        }
      );
    } catch {
      finish(null);
    }
  });
}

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
        let img = nativeImage.createFromPath(filePath);
        if (img.isEmpty()) {
          img = nativeImage.createFromBuffer(fs.readFileSync(filePath));
        }
        if (!img.isEmpty()) {
          const { width, height } = img.getSize();
          const target = thumbResizeDims(width, height, THUMB_MAX_EDGE);
          const thumbImg =
            target.width < width || target.height < height
              ? img.resize({ width: target.width, height: target.height, quality: 'good' })
              : img;
          const rawThumb = thumbImg.toJPEG(80);
          if (rawThumb.length > 0) {
            return {
              width: width > 0 ? width : base.width,
              height: height > 0 ? height : base.height,
              durationMs: null,
              thumbnail: new Uint8Array(rawThumb)
            };
          }
        }
      } catch {
        // Fall through to ffmpeg thumbnail extraction (e.g. WebP when nativeImage cannot decode).
      }
      const ffmpegThumb = await extractImageThumbnail(filePath);
      if (ffmpegThumb && ffmpegThumb.length > 0) {
        return { ...base, thumbnail: ffmpegThumb };
      }
    } else if (mime.startsWith('video/')) {
      const thumbnail = await extractVideoPosterFrame(filePath);
      if (thumbnail && thumbnail.length > 0) {
        return { ...base, thumbnail };
      }
    }
    return base;
  };
}
