import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  sanitizeDownloadName,
  meaningfulFilename,
  extractUrlFilename,
  extractDataUrlExtension,
  isDirWritable,
  sniffMagicBytes,
  formatDownloadTimestamp,
  computeFinalName,
  DownloadFinalizer
} = require('../../electron/dist/deck/downloadFinalizer.js');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-musmul-dl-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('3-layer filename resolution prefers meaningful suggested name, then URL name, then placeholder', () => {
  withTempDir((dir) => {
    const finalizer = new DownloadFinalizer();

    const p1 = finalizer.reserveDestination(dir, 'https://cdn.example.com/download', 'sunset over bay.png');
    assert.equal(path.basename(p1), 'sunset over bay.png');

    // Simultaneous same-name downloads reserve distinct paths.
    const p2 = finalizer.reserveDestination(dir, 'https://cdn.example.com/b', 'sunset over bay.png');
    assert.notEqual(p1, p2);
    assert.equal(path.basename(p2), 'sunset over bay (1).png');

    finalizer.releaseDestination(p1);
    finalizer.releaseDestination(p2);

    const p3 = finalizer.reserveDestination(dir, 'https://cdn.example.com/media/cat%20photo.jpg?sig=abc', 'download.bin');
    assert.equal(path.basename(p3), 'cat photo.jpg');

    const p4 = finalizer.reserveDestination(dir, 'https://cdn.example.com/get?filename=report%202026.pdf&sig=x', null);
    assert.equal(path.basename(p4), 'report 2026.pdf');

    const p5 = finalizer.reserveDestination(
      dir,
      'https://muse.ai/api/files/9f2c1ab4-0000-4000-8000-000000000000/download',
      'download.bin'
    );
    assert.equal(path.basename(p5), 'download.bin');
    assert.equal(extractUrlFilename('https://cdn.example.com/get?name=my-clip.mp4'), 'my-clip.mp4');
  });
});

test('sanitizeDownloadName and meaningfulFilename block traversal, reserved names, bidi spoofing, and long UTF-8', () => {
  assert.equal(meaningfulFilename('../../evil.png'), 'evil.png');
  assert.equal(meaningfulFilename('..\\..\\evil.png'), 'evil.png');
  assert.equal(meaningfulFilename('CON.png'), 'CON_.png');
  assert.equal(meaningfulFilename('CON .png'), 'CON_.png');
  assert.equal(meaningfulFilename('report .pdf'), 'report.pdf');
  assert.equal(meaningfulFilename('name.png...'), 'name.png');

  const spoof = sanitizeDownloadName('report\u202etxt.exe');
  assert.ok(!spoof.includes('\u202e'));
  const zw = sanitizeDownloadName('re\u200bport\ufeff.pdf');
  assert.ok(!zw.includes('\u200b') && !zw.includes('\ufeff'));

  const fourByteGlyph = String.fromCodePoint(0x1f600);
  const longName = sanitizeDownloadName(`${fourByteGlyph.repeat(180)}.png`);
  assert.ok(Buffer.byteLength(longName, 'utf8') <= 200);
  assert.ok(longName.endsWith('.png'));

  for (const rejected of [
    'download.bin',
    'download__1.bin',
    'Unknown',
    'image.png',
    '12345678.png',
    '9f2c1ab4000040008000000000000000.png',
    'aGVsbG8td29ybGQtdGhpcy1pcw.png'
  ]) {
    assert.equal(meaningfulFilename(rejected), null, `${rejected} should be rejected`);
  }
  for (const kept of ['IMG_20261218_074752.jpg', 'my-report.pdf', 'cat.png']) {
    assert.ok(meaningfulFilename(kept) !== null, `${kept} should be kept`);
  }
});

test('sniffMagicBytes identifies media/docs/archives and refuses executables', () => {
  const cases = [
    [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'png'],
    [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'jpg'],
    [Buffer.from('GIF89a'), 'gif'],
    [Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'latin1'), 'webp'],
    [Buffer.from('RIFF\x24\x00\x00\x00WAVE', 'latin1'), 'wav'],
    [Buffer.from('RIFF\x24\x00\x00\x00AVI ', 'latin1'), 'avi'],
    [Buffer.from('\x00\x00\x00\x18ftypmp42', 'latin1'), 'mp4'],
    [Buffer.from('\x00\x00\x00\x18ftypqt  ', 'latin1'), 'mov'],
    [Buffer.from('\x00\x00\x00\x18ftypavif', 'latin1'), 'avif'],
    [Buffer.from('\x00\x00\x00\x18ftypM4A ', 'latin1'), 'm4a'],
    [Buffer.from('ID3\x04\x00', 'latin1'), 'mp3'],
    [Buffer.from('OggS\x00', 'latin1'), 'ogg'],
    [Buffer.from('fLaC\x00', 'latin1'), 'flac'],
    [Buffer.from('%PDF-1.7'), 'pdf'],
    [Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'zip'],
    [Buffer.from([0x1f, 0x8b, 0x08]), 'gz'],
    [Buffer.from('Rar!\x1a\x07', 'latin1'), 'rar'],
    [Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), '7z'],
    [Buffer.from([0x49, 0x49, 0x2a, 0x00]), 'tif'],
    [Buffer.from([0x00, 0x00, 0x01, 0x00]), 'ico'],
    [Buffer.concat([Buffer.from('BM'), Buffer.alloc(24, 0)]), 'bmp'],
    [Buffer.from('  <!doctype html><html></html>'), 'html'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'svg'],
    [Buffer.from('<?xml version="1.0"?>\n<svg></svg>'), 'svg'],
    [Buffer.from('{"a": 1}'), 'json']
  ];
  for (const [buf, expected] of cases) {
    assert.equal(sniffMagicBytes(buf)?.ext, expected, `expected .${expected}`);
  }

  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('\x42\x82\x84webm', 'latin1')]);
  assert.equal(sniffMagicBytes(webm)?.ext, 'webm');
  assert.equal(sniffMagicBytes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))?.ext, 'mkv');
  assert.equal(sniffMagicBytes(Buffer.from('MZ\x90\x00', 'latin1')), null);
  assert.equal(sniffMagicBytes(Buffer.from('plain text')), null);
});

test('formatDownloadTimestamp and computeFinalName match donor behavior', () => {
  assert.equal(formatDownloadTimestamp(0), '19700101-000000');
  assert.equal(formatDownloadTimestamp(1_700_000_000), '20231114-221320');
  assert.equal(formatDownloadTimestamp(1_796_000_000), '20261130-005320');

  const png = sniffMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.equal(computeFinalName('download.bin', png, '20261218-074752'), 'muse-image-20261218-074752.png');
  assert.equal(computeFinalName('holiday.jpg', png, '20261218-074752'), 'holiday.png');
  assert.equal(computeFinalName('holiday.png', png, '20261218-074752'), null);
  assert.equal(computeFinalName('notes.bin', null, '20261218-074752'), null);
  assert.equal(computeFinalName('download.bin', null, '20261218-074752'), 'muse-download-20261218-074752.bin');
});

test('finalizeFile renames atomically without overwriting and discardPartial removes failed transfers', () => {
  withTempDir((dir) => {
    const finalizer = new DownloadFinalizer();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

    const first = path.join(dir, 'download.bin');
    fs.writeFileSync(first, png);
    const renamed1 = finalizer.finalizeFile(first, 1_796_000_000);
    assert.equal(path.basename(renamed1), 'muse-image-20261130-005320.png');
    assert.equal(fs.existsSync(first), false);
    assert.deepEqual(fs.readFileSync(renamed1), png);

    const second = path.join(dir, 'download.bin');
    fs.writeFileSync(second, png);
    const renamed2 = finalizer.finalizeFile(second, 1_796_000_000);
    assert.equal(path.basename(renamed2), 'muse-image-20261130-005320 (1).png');
    assert.ok(fs.existsSync(renamed1) && fs.existsSync(renamed2));

    assert.equal(finalizer.discardPartial(renamed2), true);
    assert.equal(fs.existsSync(renamed2), false);
    assert.equal(finalizer.discardPartial(renamed2), false);
  });
});

test('UP-03: blob/data download improvements, text-sniff guard, glued digits, and writable probe', () => {
  // Glued digits stay meaningful; separator counters still rejected.
  for (const kept of ['file2026.pdf', 'image1.png', 'Card final Kaggle']) {
    assert.ok(meaningfulFilename(kept) !== null, `${kept} should be kept`);
  }
  assert.equal(meaningfulFilename('download__1.bin'), null);

  // Text sniffing never renames meaningful .txt files into .json/.html/.svg.
  const json = sniffMagicBytes(Buffer.from('[TODO] buy milk ]'));
  assert.equal(computeFinalName('notes.txt', json, '20261229-121437'), null);
  const html = sniffMagicBytes(Buffer.from('<!doctype html><html></html>'));
  assert.equal(computeFinalName('page.txt', html, '20261229-121437'), null);
  assert.equal(computeFinalName('download.bin', html, '20261229-121437'), 'muse-document-20261229-121437.html');
  const png = sniffMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.equal(computeFinalName('Card final Kaggle', png, '20261229-121437'), 'Card final Kaggle.png');

  // data: URL MIME extension fallback blocks dangerous types.
  assert.equal(extractDataUrlExtension('data:image/png;base64,iVBOR'), 'png');
  assert.equal(extractDataUrlExtension('data:application/pdf;base64,JVBERi0='), 'pdf');
  assert.equal(extractDataUrlExtension('data:application/x-msdownload;base64,TVqQ'), null);
  assert.equal(extractDataUrlExtension('blob:https://muse.ai/1234'), null);

  withTempDir((dir) => {
    assert.equal(isDirWritable(dir), true);
    const finalizer = new DownloadFinalizer();
    const dataDest = finalizer.reserveDestination(dir, 'data:image/webp;base64,UklGR', null);
    assert.equal(path.basename(dataDest), 'download.webp');
    finalizer.noteRequested('blob:https://muse.ai/test-1', dataDest, 1000);
    assert.equal(finalizer.recentDestination('blob:https://muse.ai/test-1', 1500), dataDest);
    assert.equal(finalizer.recentDestination('blob:https://muse.ai/test-1', 2000), null);
    assert.equal(finalizer.takeFinished('blob:https://muse.ai/test-1', null), dataDest);
    assert.equal(finalizer.takeFinished('blob:https://muse.ai/test-1', null), null);
  });
});
