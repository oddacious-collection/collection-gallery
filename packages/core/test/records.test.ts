/**
 * Collector records (ADM-13; M6 step 5): valuations with history, the
 * provenance timeline and documents. Every change is audited and kept in the
 * item's revision history (INV-2); documents are checked by their bytes,
 * stripped of metadata, kept private and trashed for 30 days.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import { parseAdminListQuery, searchAdminItems } from '../src/admin/item-list.ts';
import { createItem, listRevisions, restoreRevision, trashItem } from '../src/admin/items.ts';
import {
  DOCUMENT_MAX_BYTES,
  addDocument,
  addProvenance,
  addValuation,
  documentFileName,
  getDocumentObject,
  listRecords,
  purgeRemovedDocuments,
  removeDocument,
  removeProvenance,
  removeValuation,
  restoreDocument,
  updateDocument,
  updateValuation,
} from '../src/admin/records.ts';
import {
  orientationExif,
  prepareDocument,
  readOrientation,
  stripPngMetadata,
} from '../src/media/document.ts';
import { parseJpeg } from '../src/media/jpeg.ts';
import { parseWebp } from '../src/media/webp.ts';
import { ACTOR, count } from './db-helpers.ts';
import {
  HTML_TAIL,
  SENTINEL,
  SVG,
  bytesContain,
  cameraExifSegment,
  exifChunk,
  makeJpeg,
  makeWebp,
} from './image-fixtures.ts';

const enc = new TextEncoder();
const DAY = 86_400_000;

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DomainError) return { code: err.code, ...err.details };
    if (err instanceof Error && err.name === 'ZodError') return 'invalid';
    throw err;
  }
  return 'no error';
}

const item = (title: string) => createItem(env.DB, { title }, ACTOR);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  return out; // CRC left as zeros: the server walks structure, it doesn't decode.
}

function makePng(extra: Uint8Array[] = [], trailing?: Uint8Array): Uint8Array {
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', new Uint8Array(13).fill(1)),
    ...extra,
    pngChunk('IDAT', new Uint8Array(40).fill(7)),
    pngChunk('IEND', new Uint8Array(0)),
    ...(trailing ? [trailing] : []),
  ]);
}

/** An APP1 EXIF segment with an orientation tag followed by GPS-looking junk. */
function orientedExifSegment(orientation: number): Uint8Array {
  const body = concat([enc.encode('Exif\0\0'), orientationExif(orientation), enc.encode(SENTINEL)]);
  const len = body.length + 2;
  return concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff]), body]);
}

describe('valuations (ADM-13)', () => {
  it('keeps a history; the latest by date is the estimate; edits change only what is given', async () => {
    const row = await item('Valued');
    const t0 = new Date('2032-06-01T10:00:00Z');
    await addValuation(
      env.DB,
      row.id,
      { date: '2020-01-01', valueCents: 10_000, source: 'Dealer' },
      ACTOR,
      t0,
    );
    const later = await addValuation(
      env.DB,
      row.id,
      { date: '2024-05-01', valueCents: 25_000, note: 'Auction comps' },
      ACTOR,
      new Date(t0.getTime() + 1000),
    );
    // Entered later, but dated earlier: not the estimate.
    await addValuation(
      env.DB,
      row.id,
      { date: '2022-03-01', valueCents: 15_000 },
      ACTOR,
      new Date(t0.getTime() + 2000),
    );
    let records = await listRecords(env.DB, row.id);
    expect(records.valuations.map((v) => v.date)).toEqual([
      '2024-05-01',
      '2022-03-01',
      '2020-01-01',
    ]);
    expect(records.estimate?.valueCents).toBe(25_000);
    expect(records.estimate?.currency).toBe('USD');

    await updateValuation(env.DB, later.id, { valueCents: 30_000 }, ACTOR);
    records = await listRecords(env.DB, row.id);
    expect(records.estimate).toMatchObject({ valueCents: 30_000, note: 'Auction comps' });

    expect(
      await failure(addValuation(env.DB, row.id, { date: '2024-02-30', valueCents: 1 }, ACTOR)),
    ).toBe('invalid');
    expect(
      await failure(addValuation(env.DB, row.id, { date: '2024-02-01', valueCents: -1 }, ACTOR)),
    ).toBe('invalid');
    expect(await count('audit_log', "target_id = ? AND action LIKE 'valuation.%'", row.id)).toBe(4);
  });

  it('a deleted valuation stays in the history and comes back with Restore', async () => {
    const row = await item('Restorable value');
    const t0 = new Date('2032-06-02T10:00:00Z');
    const v = await addValuation(
      env.DB,
      row.id,
      { date: '2021-01-01', valueCents: 500 },
      ACTOR,
      t0,
    );
    await removeValuation(env.DB, v.id, ACTOR, new Date(t0.getTime() + 1000));
    // Added after the delete: a restore to before the delete removes it.
    await addValuation(
      env.DB,
      row.id,
      { date: '2023-01-01', valueCents: 900 },
      ACTOR,
      new Date(t0.getTime() + 2000),
    );
    expect((await listRecords(env.DB, row.id)).valuations.map((x) => x.valueCents)).toEqual([900]);

    const revisions = await listRevisions(env.DB, row.id);
    const withIt = revisions.find(
      (r) => r.snapshot.valuations?.length === 1 && r.snapshot.valuations[0]?.id === v.id,
    );
    expect(withIt).toBeDefined();
    await restoreRevision(env.DB, withIt?.id ?? '', ACTOR, new Date(t0.getTime() + 3000));
    const after = await listRecords(env.DB, row.id);
    expect(after.valuations).toEqual([expect.objectContaining({ id: v.id, valueCents: 500 })]);
  });

  it('the item list shows, filters and sorts by the current estimate (ADM-10)', async () => {
    const tag = `est${Math.random().toString(36).slice(2, 8)}`;
    const low = await item(`${tag} low`);
    const high = await item(`${tag} high`);
    const none = await item(`${tag} none`);
    await addValuation(env.DB, low.id, { date: '2030-01-01', valueCents: 90_000 }, ACTOR);
    // An old high value, then a newer lower one: the estimate is the newer one.
    await addValuation(env.DB, low.id, { date: '2031-01-01', valueCents: 5_000 }, ACTOR);
    await addValuation(env.DB, high.id, { date: '2031-01-01', valueCents: 70_000 }, ACTOR);
    const list = async (qs: string) =>
      (await searchAdminItems(env.DB, parseAdminListQuery(new URLSearchParams(`q=${tag}&${qs}`))))
        .rows;
    const sorted = await list('sort=value&dir=desc');
    expect(sorted.map((r) => [r.id, r.estimateCents])).toEqual([
      [high.id, 70_000],
      [low.id, 5_000],
      [none.id, null],
    ]);
    expect((await list('value_min=100')).map((r) => r.id)).toEqual([high.id]);
    expect((await list('value_max=100')).map((r) => r.id)).toEqual([low.id]);
  });

  it('an item in the trash takes no new records', async () => {
    const row = await item('Trashed records');
    await trashItem(env.DB, row.id, ACTOR);
    expect(
      await failure(addValuation(env.DB, row.id, { date: '2024-01-01', valueCents: 1 }, ACTOR)),
    ).toEqual({ code: 'conflict', reasons: ['in_trash'] });
  });
});

describe('provenance (ADM-13)', () => {
  it('takes vague dates, keeps a timeline, and survives in the history', async () => {
    const row = await item('With provenance');
    const t0 = new Date('2032-06-03T10:00:00Z');
    const a = await addProvenance(
      env.DB,
      row.id,
      { date: '1987', type: 'acquired', counterparty: 'Estate sale' },
      ACTOR,
      t0,
    );
    await addProvenance(
      env.DB,
      row.id,
      { date: '1990-05', type: 'exhibited', description: 'Local museum' },
      ACTOR,
      new Date(t0.getTime() + 1000),
    );
    expect((await listRecords(env.DB, row.id)).provenance.map((p) => p.date)).toEqual([
      '1987',
      '1990-05',
    ]);
    for (const date of ['1987-13', '87', '1990-02-30', 'soon']) {
      expect(await failure(addProvenance(env.DB, row.id, { date, type: 'other' }, ACTOR))).toBe(
        'invalid',
      );
    }
    // A document attached to the event stays with the item when the event goes.
    const doc = await addDocument(
      env.DB,
      env,
      row.id,
      { filename: 'receipt.pdf', provenanceEventId: a.id },
      enc.encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
      ACTOR,
    );
    await removeProvenance(env.DB, a.id, ACTOR, new Date(t0.getTime() + 2000));
    const after = await listRecords(env.DB, row.id);
    expect(after.provenance.map((p) => p.type)).toEqual(['exhibited']);
    expect(after.documents.find((d) => d.id === doc.id)?.provenanceEventId).toBeNull();
    const revisions = await listRevisions(env.DB, row.id);
    const before = revisions.find((r) => r.snapshot.provenance?.some((p) => p.id === a.id));
    await restoreRevision(env.DB, before?.id ?? '', ACTOR, new Date(t0.getTime() + 3000));
    expect((await listRecords(env.DB, row.id)).provenance.map((p) => p.id)).toContain(a.id);
  });
});

describe('documents (ADM-13, ABU-04)', () => {
  it('keeps a PDF exactly as it is, under a random key, with a safe name', async () => {
    const row = await item('Certified');
    const pdf = enc.encode('%PDF-1.4\n% certificate\n%%EOF\n');
    const doc = await addDocument(
      env.DB,
      env,
      row.id,
      { filename: '../../Certificate of authenticity.exe', provenanceEventId: null },
      pdf,
      ACTOR,
    );
    expect(doc).toMatchObject({
      mime: 'application/pdf',
      filename: 'Certificate of authenticity.pdf',
      size: pdf.length,
    });
    expect(doc.key).toMatch(/^[0-9a-z]{26}$/);
    const stored = await getDocumentObject(env.DB, env, doc.id);
    expect(new Uint8Array(await (stored?.object.arrayBuffer() ?? new ArrayBuffer(0)))).toEqual(pdf);
    expect(documentFileName('CON.jpg', 'jpg')).toBe('_CON.jpg');
    expect(documentFileName('', 'pdf')).toBe('file.pdf');
  });

  it('strips every piece of metadata from pictures; a JPEG keeps only its orientation', async () => {
    const sideways = makeJpeg({
      width: 300,
      height: 200,
      extra: [orientedExifSegment(6), cameraExifSegment()],
    });
    const jpeg = prepareDocument(sideways);
    expect(jpeg.mime).toBe('image/jpeg');
    expect(bytesContain(jpeg.bytes, SENTINEL)).toBe(false);
    const meta = parseJpeg(jpeg.bytes).metadata;
    expect(meta).toHaveLength(1);
    const app1 = jpeg.bytes.subarray((meta[0]?.start ?? 0) + 10, meta[0]?.end);
    expect(readOrientation(app1)).toBe(6);
    // Upright: no metadata at all.
    const upright = prepareDocument(
      makeJpeg({ width: 300, height: 200, extra: [cameraExifSegment()] }),
    );
    expect(parseJpeg(upright.bytes).metadata).toHaveLength(0);

    const png = prepareDocument(
      makePng([
        pngChunk('tEXt', enc.encode(`Comment\0${SENTINEL}`)),
        pngChunk('eXIf', enc.encode(SENTINEL)),
        pngChunk('tIME', new Uint8Array(7)),
        pngChunk('pHYs', new Uint8Array(9)),
      ]),
    );
    expect(png.mime).toBe('image/png');
    expect(bytesContain(png.bytes, SENTINEL)).toBe(false);
    expect(bytesContain(png.bytes, 'tIME')).toBe(false);
    expect(bytesContain(png.bytes, 'pHYs')).toBe(true);
    expect(() => stripPngMetadata(makePng([], HTML_TAIL))).toThrow();
    expect(() => stripPngMetadata(makePng([pngChunk('ZZZZ', new Uint8Array(1))]))).toThrow();

    const webp = prepareDocument(
      makeWebp({ width: 64, height: 48, extended: { flags: 0x08, after: [exifChunk()] } }),
    );
    expect(webp.mime).toBe('image/webp');
    expect(bytesContain(webp.bytes, SENTINEL)).toBe(false);
    expect(parseWebp(webp.bytes).metadata).toHaveLength(0);
  });

  it('refuses anything else, broken pictures and files over 25 MB', async () => {
    const row = await item('Refusals');
    const add = (bytes: Uint8Array) =>
      failure(
        addDocument(env.DB, env, row.id, { filename: 'x', provenanceEventId: null }, bytes, ACTOR),
      );
    expect(await add(SVG)).toEqual({ code: 'invalid', reason: 'document_type' });
    expect(await add(HTML_TAIL)).toEqual({ code: 'invalid', reason: 'document_type' });
    expect(await add(enc.encode('PK\u0003\u0004zip'))).toEqual({
      code: 'invalid',
      reason: 'document_type',
    });
    expect(await add(concat([makeJpeg({ width: 10, height: 10 }), HTML_TAIL]))).toEqual({
      code: 'invalid',
      reason: 'document_unreadable',
    });
    const big = new Uint8Array(DOCUMENT_MAX_BYTES + 1);
    big.set(enc.encode('%PDF-'));
    expect(await add(big)).toEqual({ code: 'invalid', reason: 'document_too_large' });
    expect(await count('documents', 'item_id = ?', row.id)).toBe(0);
  });

  it('attaches only to the same item’s events; trash, restore and purge after 30 days', async () => {
    const row = await item('Documented');
    const other = await item('Other');
    const foreign = await addProvenance(env.DB, other.id, { date: '2001', type: 'gifted' }, ACTOR);
    const pdf = enc.encode('%PDF-1.7\n%%EOF\n');
    expect(
      await failure(
        addDocument(
          env.DB,
          env,
          row.id,
          { filename: 'a.pdf', provenanceEventId: foreign.id },
          pdf,
          ACTOR,
        ),
      ),
    ).toEqual({ code: 'invalid', reason: 'unknown_provenance_event' });
    const own = await addProvenance(env.DB, row.id, { date: '2002', type: 'acquired' }, ACTOR);
    const doc = await addDocument(
      env.DB,
      env,
      row.id,
      { filename: 'a.pdf', provenanceEventId: null },
      pdf,
      ACTOR,
    );
    const linked = await updateDocument(
      env.DB,
      doc.id,
      { provenanceEventId: own.id, filename: 'Bill of sale.txt' },
      ACTOR,
    );
    expect(linked).toMatchObject({ provenanceEventId: own.id, filename: 'Bill of sale.pdf' });

    const t0 = new Date('2032-07-01T00:00:00Z');
    await removeDocument(env.DB, doc.id, ACTOR, t0);
    let records = await listRecords(env.DB, row.id);
    expect(records.documents).toHaveLength(0);
    expect(records.trashedDocuments.map((d) => d.id)).toEqual([doc.id]);
    await restoreDocument(env.DB, doc.id, ACTOR);
    records = await listRecords(env.DB, row.id);
    expect(records.documents.map((d) => d.id)).toEqual([doc.id]);

    await removeDocument(env.DB, doc.id, ACTOR, t0);
    expect(await purgeRemovedDocuments(env.DB, env, new Date(t0.getTime() + 29 * DAY))).toBe(0);
    expect(await purgeRemovedDocuments(env.DB, env, new Date(t0.getTime() + 31 * DAY))).toBe(1);
    expect(await env.MEDIA_PRIVATE.head(doc.key)).toBeNull();
    expect(await getDocumentObject(env.DB, env, doc.id)).toBeNull();
    expect(await count('audit_log', "target_id = ? AND action LIKE 'document.%'", row.id)).toBe(6); // add, update, remove, restore, remove, purge
  });
});
