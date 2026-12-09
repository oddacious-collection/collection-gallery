/**
 * The video header check (D-60). Files are made with Mediabunny, the library
 * the uploader uses, from fake encoded packets (the check never decodes
 * pictures), then tampered with to prove each rule.
 */
import { describe, expect, it } from 'vitest';
import {
  Mp4Error,
  VIDEO_LONG_CLIP_S,
  VIDEO_MAX_DURATION_S,
  isLongClip,
  verifyMp4Header,
  videoOutputSize,
} from '../src/media/mp4.ts';
import { makeMp4 } from './video-fixtures.ts';

function reason(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof Mp4Error) return err.reason;
    throw err;
  }
  return 'ok';
}

function detailOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof Mp4Error) return err.detail;
    throw err;
  }
  return 'ok';
}

function indexOf(bytes: Uint8Array, type: string, from = 0): number {
  for (let i = from; i < bytes.length - 4; i++) {
    if (String.fromCharCode(...bytes.subarray(i, i + 4)) === type) return i - 4;
  }
  return -1;
}

describe('video header check (D-60)', () => {
  it('accepts what the uploader writes: H.264 + AAC, 1080p, fast start, no metadata', async () => {
    const file = await makeMp4({ seconds: 3 });
    const info = verifyMp4Header(file, file.length);
    expect(info).toMatchObject({ width: 1920, height: 1080, hasAudio: true });
    expect(info.durationS).toBeCloseTo(3, 0);
    expect(info.headerBytes).toBeLessThan(file.length);
    // Only the header is needed, not the media data.
    expect(verifyMp4Header(file.subarray(0, info.headerBytes + 16), file.length).width).toBe(1920);
    // Portrait and silent videos too.
    const tall = await makeMp4({ width: 1080, height: 1920, audio: false });
    expect(verifyMp4Header(tall, tall.length)).toMatchObject({ width: 1080, hasAudio: false });
  });

  it('accepts B-frame timing (ctts + cslg), but only a cslg of the standard size', async () => {
    // Some browsers' H.264 encoders reorder frames; Mediabunny then writes
    // cslg (owner's Instagram import, 2026-11-28: "has_metadata: box cslg").
    const file = await makeMp4({ seconds: 2, bFrames: true });
    const cslg = indexOf(file, 'cslg');
    expect(cslg).toBeGreaterThan(0);
    expect(indexOf(file, 'ctts')).toBeGreaterThan(0);
    expect(verifyMp4Header(file, file.length)).toMatchObject({ width: 1920, hasAudio: true });
    // An odd-length frame count too (the last frame keeps its place).
    const odd = await makeMp4({ seconds: 61 / 30, bFrames: true, audio: false });
    expect(reason(() => verifyMp4Header(odd, odd.length))).toBe('ok');
    // Flags set, or a version that doesn't exist: refused.
    const flagged = file.slice();
    flagged[cslg + 8 + 3] = 1;
    expect(detailOf(() => verifyMp4Header(flagged, flagged.length))).toBe('cslg size');
    const v2 = file.slice();
    v2[cslg + 8] = 2;
    expect(detailOf(() => verifyMp4Header(v2, v2.length))).toBe('cslg size');
    // A cslg that's been made longer to carry extra bytes: refused. The stbl
    // box is rebuilt with a cslg grown by 8 bytes (every parent grows too).
    const grown = new Uint8Array(file.length + 8);
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const cslgEnd = cslg + view.getUint32(cslg);
    grown.set(file.subarray(0, cslgEnd));
    grown.set(file.subarray(cslgEnd), cslgEnd + 8);
    const gv = new DataView(grown.buffer);
    for (const type of ['moov', 'trak', 'mdia', 'minf', 'stbl', 'cslg']) {
      // The enclosing box of each type that starts before the cslg.
      let at = -1;
      for (let i = indexOf(grown, type); i >= 0 && i <= cslg; i = indexOf(grown, type, i + 5)) {
        if (i + gv.getUint32(i) >= cslgEnd) at = i;
      }
      if (at >= 0) gv.setUint32(at, gv.getUint32(at) + 8);
    }
    expect(detailOf(() => verifyMp4Header(grown, grown.length))).toBe('cslg size');
  });

  it('refuses any allowed box carrying bytes beyond its own fields', async () => {
    // Boxes we descend into, and how many bytes of fields come before their children.
    const CONTAINERS: Record<string, number> = {
      moov: 0,
      trak: 0,
      edts: 0,
      mdia: 0,
      minf: 0,
      dinf: 0,
      stbl: 0,
      dref: 8,
      stsd: 8,
      avc1: 78,
      mp4a: 28,
    };
    /** Every box in the file: [type, start, end, depth path of parents]. */
    const boxes = (file: Uint8Array) => {
      const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
      const out: Array<{ type: string; start: number; end: number; parents: number[] }> = [];
      const walk = (from: number, to: number, parents: number[]) => {
        for (let at = from; at + 8 <= to;) {
          const size = view.getUint32(at);
          const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
          out.push({ type, start: at, end: at + size, parents });
          if (type in CONTAINERS)
            walk(at + 8 + (CONTAINERS[type] ?? 0), at + size, [...parents, at]);
          at += size;
        }
      };
      walk(0, file.length, []);
      return out;
    };
    /** The file with `extra` bytes appended inside the first `type` box (`nth` of them), parents grown. */
    const pad = (file: Uint8Array, type: string, extra: Uint8Array, nth = 0) => {
      const target = boxes(file).filter((b) => b.type === type)[nth];
      if (!target) throw new Error(`no ${type}`);
      const out = new Uint8Array(file.length + extra.length);
      out.set(file.subarray(0, target.end));
      out.set(extra, target.end);
      out.set(file.subarray(target.end), target.end + extra.length);
      const v = new DataView(out.buffer);
      for (const at of [...target.parents, target.start])
        v.setUint32(at, v.getUint32(at) + extra.length);
      // Chunk offsets point into mdat, which moved: shift them too.
      for (const b of boxes(out).filter((x) => x.type === 'stco')) {
        const n = v.getUint32(b.start + 12);
        for (let i = 0; i < n; i++) {
          const at = b.start + 16 + 4 * i;
          v.setUint32(at, v.getUint32(at) + extra.length);
        }
      }
      return out;
    };
    const file = await makeMp4({ seconds: 2, bFrames: true });
    const present = new Set(boxes(file).map((b) => b.type));
    const four = new Uint8Array([0x53, 0x45, 0x43, 0x52]); // "SECR"
    // The unpadded file passes, so each refusal below is down to the padding.
    expect(reason(() => verifyMp4Header(file, file.length))).toBe('ok');
    const checked: string[] = [];
    for (const type of [
      'mvhd',
      'tkhd',
      'mdhd',
      'hdlr',
      'vmhd',
      'smhd',
      'url ',
      'avcC',
      'btrt',
      'pasp',
      'esds',
      'stts',
      'ctts',
      'cslg',
      'stsc',
      'stsz',
      'stco',
      'stss',
      'sgpd',
      'sbgp',
      'elst',
    ]) {
      if (!present.has(type)) continue;
      checked.push(type);
      const padded = pad(file, type, four);
      const err = (() => {
        try {
          verifyMp4Header(padded, padded.length);
          return 'accepted';
        } catch (e) {
          return e instanceof Mp4Error ? `${e.reason}: ${e.detail ?? ''}` : String(e);
        }
      })();
      // The handler name is free text, so extra printable bytes there are a longer name;
      // non-printable ones are refused as before.
      expect(err, type).toMatch(type === 'hdlr' ? /has_metadata: handler name/ : /^has_metadata: /);
    }
    // Most of them are in every file the uploader makes.
    expect(checked).toEqual(
      expect.arrayContaining([
        'mvhd',
        'tkhd',
        'mdhd',
        'avcC',
        'esds',
        'stts',
        'ctts',
        'cslg',
        'stsz',
        'stco',
        'stss',
      ]),
    );
  });

  it('refuses a data reference to another place and a filled encoder-name field', async () => {
    const file = await makeMp4({ seconds: 2 });
    const url = indexOf(file, 'url ');
    const local = file.slice();
    local[url + 11] = 0; // flags 0: "the media is somewhere else"
    expect(detailOf(() => verifyMp4Header(local, local.length))).toBe('url flags');
    const avc1 = indexOf(file, 'avc1', indexOf(file, 'stsd'));
    const named = file.slice();
    named[avc1 + 8 + 43 + 20] = 0x41; // a byte after the encoder name, in its padding
    expect(detailOf(() => verifyMp4Header(named, named.length))).toBe('encoder name');
  });

  it('refuses descriptive metadata and real timestamps', async () => {
    const titled = await makeMp4({ title: 'SENTINEL-LOCATION' });
    expect(reason(() => verifyMp4Header(titled, titled.length))).toBe('has_metadata');
    const dated = await makeMp4({ keepTimes: true });
    expect(reason(() => verifyMp4Header(dated, dated.length))).toBe('has_metadata');
  });

  it('refuses hidden bytes in the media data, and a wrong declared size', async () => {
    const file = await makeMp4();
    // Grow mdat by 4 bytes that no sample points to.
    const mdat = indexOf(file, 'mdat');
    const grown = new Uint8Array(file.length + 4);
    grown.set(file);
    const view = new DataView(grown.buffer);
    view.setUint32(mdat, view.getUint32(mdat) + 4);
    expect(reason(() => verifyMp4Header(grown, grown.length))).toBe('hidden_data');
    expect(reason(() => verifyMp4Header(file, file.length + 1))).toBe('wrong_size');
    // Trailing data after mdat.
    const tail = new Uint8Array(file.length + 8);
    tail.set(file);
    expect(reason(() => verifyMp4Header(tail, tail.length))).toBe('wrong_size');
  });

  it('refuses unknown boxes, renamed boxes and over-long handler names', async () => {
    const file = await makeMp4();
    const hacked = file.slice();
    const stss = indexOf(hacked, 'stss');
    hacked.set([0x78, 0x79, 0x7a, 0x21], stss + 4); // "xyz!"
    expect(reason(() => verifyMp4Header(hacked, hacked.length))).toBe('has_metadata');
    const named = file.slice();
    const hdlr = indexOf(named, 'hdlr');
    named[hdlr + 8 + 24] = 0x01; // a control character in the handler name
    expect(reason(() => verifyMp4Header(named, named.length))).toBe('has_metadata');
  });

  it('refuses too long, too large and non-fast-start files', async () => {
    const long = await makeMp4({ seconds: 301, audio: false });
    expect(reason(() => verifyMp4Header(long, long.length))).toBe('too_long');
    const big = await makeMp4({ width: 3840, height: 2160 });
    expect(reason(() => verifyMp4Header(big, big.length))).toBe('too_large_picture');
    const notMp4 = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(reason(() => verifyMp4Header(notMp4, notMp4.length))).toBe('wrong_type');
    // mdat before moov.
    const file = await makeMp4();
    const ftypEnd = new DataView(file.buffer).getUint32(0);
    const moovAt = ftypEnd;
    const moovSize = new DataView(file.buffer).getUint32(moovAt);
    const swapped = new Uint8Array(file.length);
    swapped.set(file.subarray(0, ftypEnd));
    swapped.set(file.subarray(moovAt + moovSize), ftypEnd);
    swapped.set(file.subarray(moovAt, moovAt + moovSize), file.length - moovSize);
    expect(reason(() => verifyMp4Header(swapped, swapped.length))).toBe('not_fast_start');
  });

  it('refuses every place an iPhone or camera puts the location (M4 step 6)', async () => {
    const LOCATION = '+37.7749-122.4194+010.000/';
    // A box: 32-bit size, 4-byte type (latin-1, so "©xyz" is A9 78 79 7A), payload.
    const box = (type: string, ...parts: Uint8Array[]): Uint8Array => {
      const body = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(8 + body);
      new DataView(out.buffer).setUint32(0, out.length);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
      let at = 8;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    };
    const text = (s: string) => new TextEncoder().encode(s);
    const zeros = (n: number) => new Uint8Array(n);
    /** Appends `child` inside the box at `path` (e.g. ['moov', 'trak']), growing each parent. */
    const insert = (file: Uint8Array, path: string[], child: Uint8Array): Uint8Array => {
      const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
      const parents: number[] = [];
      let from = 0;
      let to = file.length;
      for (const type of path) {
        let at = from;
        while (at < to && String.fromCharCode(...file.subarray(at + 4, at + 8)) !== type) {
          at += view.getUint32(at);
        }
        if (at >= to) throw new Error(`no ${type}`);
        parents.push(at);
        from = at + 8;
        to = at + view.getUint32(at);
      }
      const out = new Uint8Array(file.length + child.length);
      out.set(file.subarray(0, to));
      out.set(child, to);
      out.set(file.subarray(to), to + child.length);
      const outView = new DataView(out.buffer);
      for (const p of parents) outView.setUint32(p, view.getUint32(p) + child.length);
      return out;
    };

    // Apple's QuickTime metadata: moov/meta with an mdta handler, a keys
    // table naming com.apple.quicktime.location.ISO6709, and its value in ilst.
    const keyName = text('com.apple.quicktime.location.ISO6709');
    const keyEntry = new Uint8Array(8 + keyName.length);
    new DataView(keyEntry.buffer).setUint32(0, keyEntry.length);
    keyEntry.set(text('mdta'), 4);
    keyEntry.set(keyName, 8);
    const keysCount = zeros(8);
    new DataView(keysCount.buffer).setUint32(4, 1);
    const appleMeta = box(
      'meta',
      zeros(4),
      box('hdlr', zeros(8), text('mdta'), zeros(13)),
      box('keys', keysCount, keyEntry),
      box('ilst', box('\u0000\u0000\u0000\u0001', box('data', zeros(8), text(LOCATION)))),
    );
    // The older QuickTime place: moov/udta/©xyz.
    const xyz = box('udta', box('©xyz', zeros(4), text(LOCATION)));

    const file = await makeMp4({ seconds: 2 });
    for (const [where, tampered] of [
      ['moov/meta', insert(file, ['moov'], appleMeta)],
      ['moov/udta/©xyz', insert(file, ['moov'], xyz)],
      ['moov/trak/udta/©xyz', insert(file, ['moov', 'trak'], xyz)],
      ['moov/trak/mdia/meta', insert(file, ['moov', 'trak', 'mdia'], appleMeta)],
    ] as const) {
      expect(
        reason(() => verifyMp4Header(tampered, tampered.length)),
        where,
      ).toBe('has_metadata');
    }
    // A clean file passes the same helper untouched (the test isn't refusing everything).
    expect(reason(() => verifyMp4Header(file, file.length))).toBe('ok');
  });
});

describe('longer videos: 5 minutes, 720p over 2½ minutes (D-NEW-C-1)', () => {
  it('sets the limit to 5 minutes and the 720p rule at 2½ minutes', () => {
    expect(VIDEO_MAX_DURATION_S).toBe(300);
    expect(VIDEO_LONG_CLIP_S).toBe(150);
  });

  it('accepts a 4:59 720p clip with sound and refuses 5:01, from a synthetic header', async () => {
    // Fake packets: a real 5-minute container structure, only a few hundred KB.
    const ok = await makeMp4({ seconds: 299, width: 1280, height: 720 });
    const info = verifyMp4Header(ok, ok.length);
    expect(info).toMatchObject({ width: 1280, height: 720, hasAudio: true });
    expect(info.durationS).toBeCloseTo(299, 0);
    // The server checks the header alone (the first chunk), as on upload.
    expect(verifyMp4Header(ok.subarray(0, info.headerBytes + 16), ok.length).durationS).toBe(
      info.durationS,
    );
    const over = await makeMp4({ seconds: 301, width: 1280, height: 720 });
    expect(detailOf(() => verifyMp4Header(over, over.length))).toBe('301.0');
    // A clip trimmed to exactly 5:00 may end a little later (sound frames):
    // the uploader and the server both allow half a second for it.
    const rounded = await makeMp4({ seconds: 300.3, width: 1280, height: 720 });
    expect(verifyMp4Header(rounded, rounded.length).durationS).toBeGreaterThan(300);
  });

  it('makes clips over 2½ minutes at 720p, keeping the shape and never enlarging', () => {
    // Up to 2½ minutes: up to 1080p, as before.
    expect(videoOutputSize(1920, 1080, 60)).toEqual({ width: 1920, height: 1080 });
    expect(videoOutputSize(1920, 1080, 150)).toEqual({ width: 1920, height: 1080 });
    expect(videoOutputSize(3840, 2160, 120)).toEqual({ width: 1920, height: 1080 });
    expect(videoOutputSize(1080, 1920, 90)).toEqual({ width: 1080, height: 1920 });
    // Longer: 720p, landscape and portrait (iPhone), 4K included.
    expect(videoOutputSize(1920, 1080, 150.1)).toEqual({ width: 1280, height: 720 });
    // Trims are in tenths; the encoded file may run a few hundredths over its
    // trim. A 2:30.0 trim and its master (150.03 s) get the same size.
    expect(isLongClip(150)).toBe(false);
    expect(isLongClip(150.034)).toBe(false);
    expect(isLongClip(150.3 - 0.3)).toBe(false);
    expect(isLongClip(150.1)).toBe(true);
    expect(isLongClip(150.3 - 0.2)).toBe(true);
    expect(videoOutputSize(1920, 1080, 150.034)).toEqual({ width: 1920, height: 1080 });
    expect(videoOutputSize(1920, 1080, 300)).toEqual({ width: 1280, height: 720 });
    expect(videoOutputSize(1080, 1920, 240)).toEqual({ width: 720, height: 1280 });
    expect(videoOutputSize(3840, 2160, 300)).toEqual({ width: 1280, height: 720 });
    // Other shapes keep their aspect ratio: 4:3 and square.
    expect(videoOutputSize(1440, 1080, 200)).toEqual({ width: 960, height: 720 });
    expect(videoOutputSize(1080, 1080, 200)).toEqual({ width: 720, height: 720 });
    // A wide panorama is held by its long side.
    expect(videoOutputSize(2560, 1080, 200)).toEqual({ width: 1280, height: 540 });
    // Never enlarged: a small or 720p clip stays as it is.
    expect(videoOutputSize(1280, 720, 300)).toEqual({ width: 1280, height: 720 });
    expect(videoOutputSize(640, 360, 300)).toEqual({ width: 640, height: 360 });
    expect(videoOutputSize(480, 360, 60)).toEqual({ width: 480, height: 360 });
    // Always even (H.264), and the server accepts every result.
    for (const [w, h, s] of [
      [1918, 1078, 200],
      [1366, 768, 280],
      [1081, 1921, 160],
    ] as const) {
      const out = videoOutputSize(w, h, s);
      expect(out.width % 2).toBe(0);
      expect(out.height % 2).toBe(0);
      expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(1280);
      expect(Math.min(out.width, out.height)).toBeLessThanOrEqual(720);
      expect(Math.abs(out.width / out.height - w / h)).toBeLessThan(0.01);
    }
  });
});
