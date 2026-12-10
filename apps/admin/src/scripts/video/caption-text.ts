/**
 * Shared by the caption file upload and the in-place caption editor (MED-12,
 * D-65): the words for a refused file or edit, and reading the text the way
 * the server does. No DOM here, so it can be unit-tested.
 */
import { parseTimestamp } from '@cg/core/media';

export const MAX_BYTES = 256 * 1024;

/** The words for a refusal; `where` says where caption n is. */
export function message(
  status: number,
  data: Record<string, unknown>,
  where: (n: number) => string = (n) => ` (caption ${n} in the file)`,
): string {
  if (status === 403) return 'Your session has expired. Reload the page to sign in again.';
  const reason = typeof data['reason'] === 'string' ? data['reason'] : '';
  const at = typeof data['block'] === 'number' ? where(data['block']) : '';
  switch (reason) {
    case 'captions_too_large':
      return 'That file is too big for captions (256 KB at most).';
    case 'captions_not_utf8':
      return 'That file isn’t plain UTF-8 text. Save it as UTF-8 and try again.';
    case 'captions_empty':
      return 'No captions were found in that file.';
    case 'captions_bad_block':
      return `Part of the file isn’t a caption${at}. Each caption needs a time line like 0:01 - 0:03, then its words, and an empty line between captions.`;
    case 'captions_bad_timing':
      return `A timing line can’t be read, or ends before it starts${at}. Use minutes:seconds, like 0:01 - 0:03.5.`;
    case 'captions_starts_after_end':
      return `A caption starts after the video ends${at}. Were these captions made for the untrimmed video?`;
    case 'captions_too_many_cues':
      return 'That file has too many captions (2,000 at most).';
    case 'captions_line_too_long':
      return `A caption line is too long${at} (500 characters at most).`;
    case 'not_a_video':
      return 'Captions can only be added to a video.';
    default:
      return 'The captions couldn’t be added. Nothing was changed.';
  }
}

/** The start of a time line (`0:01 - 0:03`, `00:00:01.000 --> …`), in seconds, or null. */
export function lineStart(line: string): number | null {
  const arrow = line.indexOf('-->');
  const cut = arrow >= 0 ? arrow : line.indexOf('-');
  if (cut <= 0) return null;
  return parseTimestamp(line.slice(0, cut).trim());
}

/**
 * Where caption `n` of a refusal is in `text`: blocks of lines with blank
 * (or blank-looking) lines between, counted from 1, a WEBVTT header block
 * not counted, as the server counts them (media/vtt.ts).
 */
export function blockSpan(text: string, n: number): { start: number; end: number } | null {
  const blocks: { start: number; end: number; first: string }[] = [];
  let offset = 0;
  let open: { start: number; end: number; first: string } | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '') {
      open = null;
    } else if (open) {
      open.end = offset + line.length;
    } else {
      open = { start: offset, end: offset + line.length, first: line };
      blocks.push(open);
    }
    offset += raw.length + 1;
  }
  const head = blocks[0]?.first ?? '';
  if (head === 'WEBVTT' || /^WEBVTT[ \t]/.test(head)) blocks.shift();
  const b = blocks[n - 1];
  return b ? { start: b.start, end: b.end } : null;
}
