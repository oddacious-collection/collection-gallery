/**
 * Collector documents (ADM-13, M6 step 5): receipts, certificates and other
 * papers attached to an item. Admin-only, kept in the private bucket and only
 * ever downloaded as an attachment (ABU-04).
 *
 * What kind of file it is comes from its first bytes, never its name or the
 * browser's type. PDFs are kept exactly as they are (owner, M6 question 6).
 * Pictures of documents lose every piece of metadata on the server before
 * they are stored, so a phone photo of a receipt never keeps where or when it
 * was taken:
 *
 * - JPEG: every APPn and COM segment goes (the strict walk in jpeg.ts). Only
 *   the EXIF orientation survives, rewritten as a one-tag block, so a photo
 *   taken sideways still opens the right way up.
 * - PNG: only the chunks needed to draw the picture are kept (IHDR, PLTE,
 *   IDAT, IEND and a few colour/size hints); text, EXIF, times and anything
 *   unknown go. An unknown *critical* chunk is refused.
 * - WebP: EXIF, XMP and colour-profile chunks go (the strict walk in webp.ts).
 */
import { FormatError, ascii, concat, setU16le, setU32le, u16le, u32le } from './bytes.ts';
import { parseJpeg } from './jpeg.ts';
import { parseWebp } from './webp.ts';

/** The largest document accepted (25 MB). */
export const DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

export const DOCUMENT_TYPES = {
  pdf: { mime: 'application/pdf', ext: 'pdf' },
  jpeg: { mime: 'image/jpeg', ext: 'jpg' },
  png: { mime: 'image/png', ext: 'png' },
  webp: { mime: 'image/webp', ext: 'webp' },
} as const;
export type DocumentType = keyof typeof DOCUMENT_TYPES;

// ------------------------------------------------------------------ JPEG orientation

const TAG_ORIENTATION = 0x0112;
const TYPE_SHORT = 3;
const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

/** The EXIF orientation (1–8) in IFD0 of a TIFF block, or 1 if there is none or it can't be read. */
export function readOrientation(tiff: Uint8Array): number {
  try {
    const order = ascii(tiff, 0, 2);
    if (order !== 'II' && order !== 'MM') return 1;
    const le = order === 'II';
    const r16 = (at: number) => {
      if (at + 2 > tiff.length) throw new FormatError('truncated');
      return le ? u16le(tiff, at) : ((tiff[at] ?? 0) << 8) | (tiff[at + 1] ?? 0);
    };
    const r32 = (at: number) => {
      if (at + 4 > tiff.length) throw new FormatError('truncated');
      return le
        ? u32le(tiff, at)
        : (tiff[at] ?? 0) * 2 ** 24 +
            (((tiff[at + 1] ?? 0) << 16) | ((tiff[at + 2] ?? 0) << 8) | (tiff[at + 3] ?? 0));
    };
    if (r16(2) !== 42) return 1;
    const ifd = r32(4);
    const count = r16(ifd);
    for (let i = 0; i < count; i++) {
      const at = ifd + 2 + i * 12;
      if (r16(at) !== TAG_ORIENTATION) continue;
      if (r16(at + 2) !== TYPE_SHORT || r32(at + 4) !== 1) return 1;
      const o = r16(at + 8);
      return o >= 1 && o <= 8 ? o : 1;
    }
    return 1;
  } catch {
    return 1;
  }
}

/** A minimal little-endian TIFF block holding only the orientation tag. */
export function orientationExif(orientation: number): Uint8Array {
  const tiff = new Uint8Array(8 + 2 + 12 + 4);
  tiff.set([0x49, 0x49, 0x2a, 0x00], 0);
  setU32le(tiff, 4, 8);
  setU16le(tiff, 8, 1);
  setU16le(tiff, 10, TAG_ORIENTATION);
  setU16le(tiff, 12, TYPE_SHORT);
  setU32le(tiff, 14, 1);
  setU16le(tiff, 18, orientation);
  setU32le(tiff, 22, 0); // no next IFD
  return tiff;
}

/** A JPEG with all metadata removed except its orientation. */
export function stripJpegForDocument(b: Uint8Array): Uint8Array {
  const info = parseJpeg(b);
  let orientation = 1;
  for (const seg of info.metadata) {
    if (seg.marker !== 0xe1) continue;
    const body = b.subarray(seg.start + 4, seg.end);
    if (EXIF_ID.some((v, i) => body[i] !== v)) continue;
    orientation = readOrientation(body.subarray(EXIF_ID.length));
    break;
  }
  const kept = info.keep.map(([s, e]) => b.subarray(s, e));
  if (orientation === 1) return concat(kept);
  const tiff = orientationExif(orientation);
  const length = 2 + EXIF_ID.length + tiff.length;
  const app1 = concat([
    new Uint8Array([0xff, 0xe1, (length >>> 8) & 0xff, length & 0xff, ...EXIF_ID]),
    tiff,
  ]);
  // keep[0] is SOI; the orientation segment goes right after it.
  const [soi, ...rest] = kept;
  return concat([soi ?? new Uint8Array(), app1, ...rest]);
}

// ------------------------------------------------------------------ PNG

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Chunks kept: what's needed to draw the picture, nothing that describes it. */
const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'sBIT',
  'pHYs',
  'bKGD',
]);

function u32be(b: Uint8Array, at: number): number {
  if (at + 4 > b.length) throw new FormatError('truncated');
  return (
    (b[at] ?? 0) * 2 ** 24 + (((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0))
  );
}

export function isPng(b: Uint8Array): boolean {
  return b.length >= 8 && PNG_SIGNATURE.every((v, i) => b[i] === v);
}

/** A PNG with only its drawing chunks (see PNG_KEEP); anything after IEND is refused. */
export function stripPngMetadata(b: Uint8Array): Uint8Array {
  if (!isPng(b)) throw new FormatError('not_png');
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let pos = 8;
  let first = true;
  let sawData = false;
  for (;;) {
    if (pos + 12 > b.length) throw new FormatError('truncated');
    const length = u32be(b, pos);
    const type = ascii(b, pos + 4, 4);
    if (!/^[A-Za-z]{4}$/.test(type)) throw new FormatError('bad_chunk');
    const end = pos + 12 + length;
    if (end > b.length) throw new FormatError('truncated');
    if (first && type !== 'IHDR') throw new FormatError('bad_layout');
    first = false;
    if (PNG_KEEP.has(type)) {
      parts.push(b.subarray(pos, end));
    } else if (type[0] === type[0]?.toUpperCase()) {
      // A critical chunk we don't know: the picture may depend on it.
      throw new FormatError('unsupported_chunk');
    }
    if (type === 'IDAT') sawData = true;
    pos = end;
    if (type === 'IEND') break;
  }
  if (pos !== b.length) throw new FormatError('trailing_data');
  if (!sawData) throw new FormatError('no_image');
  return concat(parts);
}

// ------------------------------------------------------------------ WebP

const VP8X_ICC = 0x20;
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

/** A still WebP with its EXIF, XMP and colour-profile chunks removed. */
export function stripWebpMetadata(b: Uint8Array): Uint8Array {
  const info = parseWebp(b);
  if (info.metadata.length === 0) return b;
  const drop = new Set(info.metadata.map((m) => m.start));
  const body = concat(
    info.chunks.filter((c) => !drop.has(c.start)).map((c) => b.slice(c.start, c.end)),
  );
  // The first chunk is VP8X (metadata needs it): clear the flags for what went.
  body[8] = (body[8] ?? 0) & ~(VP8X_ICC | VP8X_EXIF | VP8X_XMP);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  setU32le(header, 4, 4 + body.length);
  header.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  return concat([header, body]);
}

// ------------------------------------------------------------------ any document

/** What kind of document the bytes are, or null if not one we accept. */
export function documentTypeOf(b: Uint8Array): DocumentType | null {
  if (ascii(b, 0, 5) === '%PDF-') return 'pdf';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (isPng(b)) return 'png';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  return null;
}

export class DocumentError extends Error {
  override readonly name = 'DocumentError';
  readonly reason: 'document_type' | 'document_unreadable' | 'document_too_large';
  constructor(reason: DocumentError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * The bytes to store for an uploaded document, and its type. Pictures are
 * stripped of metadata; PDFs are unchanged. Throws DocumentError.
 */
export function prepareDocument(b: Uint8Array): {
  type: DocumentType;
  mime: string;
  ext: string;
  bytes: Uint8Array;
} {
  if (b.length > DOCUMENT_MAX_BYTES) throw new DocumentError('document_too_large');
  const type = documentTypeOf(b);
  if (!type) throw new DocumentError('document_type');
  let bytes: Uint8Array;
  try {
    bytes =
      type === 'jpeg'
        ? stripJpegForDocument(b)
        : type === 'png'
          ? stripPngMetadata(b)
          : type === 'webp'
            ? stripWebpMetadata(b)
            : b;
  } catch (err) {
    if (err instanceof FormatError) throw new DocumentError('document_unreadable');
    throw err;
  }
  return { type, ...DOCUMENT_TYPES[type], bytes };
}
