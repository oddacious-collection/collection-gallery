/**
 * Admin request bodies (SEC-05, SEC-12): size limits are checked before and
 * while a body is read, never after reading it whole.
 */
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import { readBody, readJson } from '../src/admin/http.ts';

/** A body sent in `chunks` pieces of `size` bytes, with no declared length; counts the pieces taken. */
function chunkedRequest(chunks: number, size: number, headers: Record<string, string> = {}) {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled === chunks) {
          controller.close();
          return;
        }
        pulled++;
        controller.enqueue(new Uint8Array(size).fill(0x20));
      },
    },
    // Nothing is fetched until something reads (no read-ahead).
    { highWaterMark: 0 },
  );
  const request = new Request('https://admin.test/api', { method: 'PUT', body, headers });
  return { request, pulled: () => pulled };
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DomainError) return err.details?.['reason'];
    throw err;
  }
  return 'no error';
}

describe('readBody', () => {
  it('reads a body within the limit, chunked or not', async () => {
    const { request } = chunkedRequest(3, 10);
    expect((await readBody(request, 30)).length).toBe(30);
    const plain = new Request('https://admin.test/api', { method: 'PUT', body: 'hello' });
    expect(new TextDecoder().decode(await readBody(plain, 5))).toBe('hello');
    const empty = new Request('https://admin.test/api', { method: 'PUT' });
    expect((await readBody(empty, 5)).length).toBe(0);
  });

  it('stops a chunked body as soon as it goes over the limit', async () => {
    const { request, pulled } = chunkedRequest(1000, 1024);
    expect(await reasonOf(readBody(request, 4096, 'file_too_large'))).toBe('file_too_large');
    // It stopped after the fifth piece (5 KB), not after reading all 1,000.
    expect(pulled()).toBeLessThan(10);
  });

  it('refuses a declared length over the limit, or one that isn’t a number, before reading', async () => {
    const big = chunkedRequest(1, 10, { 'content-length': '999999' });
    expect(await reasonOf(readBody(big.request, 100))).toBe('too_large');
    expect(big.pulled()).toBe(0);
    const odd = chunkedRequest(1, 10, { 'content-length': '1e3' });
    expect(await reasonOf(readBody(odd.request, 100))).toBe('too_large');
  });
});

describe('readJson', () => {
  it('refuses a chunked JSON body over the limit', async () => {
    const { request, pulled } = chunkedRequest(1000, 1024, { 'content-type': 'application/json' });
    expect(await reasonOf(readJson(request, 8 * 1024))).toBe('too_large');
    expect(pulled()).toBeLessThan(20);
  });

  it('parses JSON within the limit', async () => {
    const request = new Request('https://admin.test/api', {
      method: 'POST',
      body: '{"title":"Été"}',
      headers: { 'content-type': 'application/json' },
    });
    expect(await readJson(request)).toEqual({ title: 'Été' });
  });
});
