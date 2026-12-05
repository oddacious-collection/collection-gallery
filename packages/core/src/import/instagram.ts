/**
 * Reading the owner's Instagram export (IMP-01, IMP-02, IMP-05; D-42, D-62,
 * D-70). Pure code (no DOM, no Worker APIs): the admin's browser runs it.
 *
 * Only post content is read: each post's caption, timestamp and media paths.
 * Location, device and camera data (`media_metadata`, EXIF) and everything
 * about other people (comments, messages, followers, likes) is never read.
 */

export interface IgMedia {
  /** Path inside the export zip, e.g. `media/posts/1234.jpg`. */
  path: string;
  kind: 'photo' | 'video';
}

export interface IgPost {
  /** Instagram's creation time, in seconds. Stable across exports. */
  timestamp: number;
  /** The caption, with Meta's mis-encoding repaired. */
  caption: string;
  media: IgMedia[];
  source: 'post' | 'reel';
}

const PHOTO = /\.(jpe?g|png|webp|heic|heif)$/i;
const VIDEO = /\.(mp4|mov|m4v)$/i;

/**
 * A post's media path, if it is inside the export's `media/` folder (IMP-02).
 * Anything else (another folder such as `your_instagram_activity/messages/`,
 * `..`, backslashes, empty parts) is refused, so a changed or tampered export
 * can't point the importer at a private message's attachment.
 */
export function safeMediaPath(uri: string): string | null {
  const path = uri.replace(/^\/+/, '');
  if (!/^media\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(path)) return null;
  if (path.split('/').some((part) => part === '.' || part === '..')) return null;
  return path;
}

/**
 * Whether a zip entry is one of the post lists, and which kind (IMP-02): only
 * `your_instagram_activity/media/posts_N.json` and `…/reels.json` (or the older
 * `content/` folder), optionally under one extra top folder. Other files with
 * those names, such as `logged_information/past_instagram_insights/reels.json`,
 * are not posts and are never read.
 */
export function postListKind(name: string): 'post' | 'reel' | null {
  const m =
    /^(?:[^/]+\/)?(?:your_instagram_activity\/media|content)\/(posts_\d+\.json|reels\.json)$/.exec(
      name,
    );
  if (!m) return null;
  return m[1] === 'reels.json' ? 'reel' : 'post';
}

/**
 * The zip entry for a media path: the exact name, or the name under one extra
 * top folder (a re-zipped export, IMP-05). Never a looser match.
 */
export function findEntry<T>(entries: Map<string, T>, path: string): T | undefined {
  const exact = entries.get(path);
  if (exact) return exact;
  for (const [name, e] of entries) {
    const slash = name.indexOf('/');
    if (slash > 0 && name.slice(slash + 1) === path) return e;
  }
  return undefined;
}

/**
 * The subtitle file for a reel's video (the export doesn't link them): the
 * `.srt` with the video's own name, or else the only `.srt` in the folder when
 * the folder has only that one video. Never a guess between several.
 */
export function subtitleNameFor(names: readonly string[], videoName: string): string | undefined {
  const dirOf = (n: string) => n.slice(0, n.lastIndexOf('/') + 1);
  const stem = (n: string) => n.slice(0, n.lastIndexOf('.'));
  const dir = dirOf(videoName);
  const here = names.filter((n) => dirOf(n) === dir);
  const srts = here.filter((n) => n.toLowerCase().endsWith('.srt'));
  const sameName = srts.find((n) => stem(n) === stem(videoName));
  if (sameName) return sameName;
  const videos = here.filter((n) => VIDEO.test(n));
  return srts.length === 1 && videos.length === 1 ? srts[0] : undefined;
}

/**
 * Meta's exports store text as UTF-8 bytes read as Latin-1 ("â€™" for "’").
 * Re-reads such text as UTF-8; text that isn't mis-encoded is left alone.
 */
export function fixMojibake(s: string): string {
  if (s === '' || ![...s].every((c) => (c.codePointAt(0) ?? 0) <= 0xff)) return s;
  if (![...s].some((c) => (c.codePointAt(0) ?? 0) >= 0x80)) return s;
  const bytes = Uint8Array.from([...s].map((c) => c.codePointAt(0) ?? 0));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return s;
  }
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The posts in one of the export's JSON files: `posts_N.json` (a list of
 * posts) or `reels.json` (`{ ig_reels_media: [...] }`). Tolerates layout
 * changes (IMP-05): anything unexpected is reported, never fatal.
 */
export function parseInstagramJson(
  json: unknown,
  source: 'post' | 'reel',
): { posts: IgPost[]; problems: string[] } {
  const problems: string[] = [];
  const list: unknown[] = Array.isArray(json)
    ? json
    : isObj(json) && Array.isArray(json['ig_reels_media'])
      ? (json['ig_reels_media'] as unknown[])
      : [];
  if (list.length === 0) problems.push('no posts found in this file');
  const posts: IgPost[] = [];
  list.forEach((raw, i) => {
    if (!isObj(raw) || !Array.isArray(raw['media'])) {
      problems.push(`entry ${i}: not a post`);
      return;
    }
    const media = (raw['media'] as unknown[]).filter(isObj);
    const first = media[0];
    const timestamp = num(raw['creation_timestamp']) ?? num(first?.['creation_timestamp']);
    if (timestamp === null) {
      problems.push(`entry ${i}: no timestamp`);
      return;
    }
    const caption = fixMojibake(str(raw['title']) || str(first?.['title']));
    const files: IgMedia[] = [];
    for (const m of media) {
      const uri = str(m['uri']);
      const path = safeMediaPath(uri);
      if (!path) {
        if (uri) problems.push(`entry ${i}: skipped a file outside the export's media folder`);
      } else if (PHOTO.test(path)) files.push({ path, kind: 'photo' });
      else if (VIDEO.test(path)) files.push({ path, kind: 'video' });
      else problems.push(`entry ${i}: skipped ${path.split('/').pop()} (not a photo or video)`);
    }
    if (files.length === 0) {
      problems.push(`entry ${i}: no photos or videos`);
      return;
    }
    posts.push({ timestamp: Math.trunc(timestamp), caption, media: files, source });
  });
  return { posts, problems };
}

// ------------------------------------------------------------------ captions (D-42, D-62)

export interface CleanedCaption {
  /** For the item's description: cleaned, Markdown-escaped. */
  description: string;
  /** Every hashtag (lower case, no '#', no digit-only numbering), for suggestions. */
  hashtags: string[];
  /** How many @handles were removed (the review flags the post to reread). */
  mentionsRemoved: number;
  /**
   * How many of the plan's caption edits matched nothing. Edits remove private
   * details such as names, so one that didn't apply is flagged for review.
   */
  editsUnmatched: number;
}

const TAG_MAX = 50;
/**
 * A character a hashtag can contain, as Instagram's are: letters with their
 * combining marks (so Hindi or decomposed accents aren't cut short), digits,
 * `_`, and emoji with their skin tones, joiners and variation selectors.
 * Takes one code point (emoji are two UTF-16 units).
 */
const TAG_CHAR = /^(?:[\p{L}\p{M}\p{N}_\p{Extended_Pictographic}\p{Emoji_Modifier}]|‍|️)$/u;
const isTagChar = (c: string) => TAG_CHAR.test(c);
/** A hashtag needs at least one letter, digit or emoji (not just marks, as in a keycap #️⃣). */
const TAG_CORE = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;
const isDigits = (s: string) => /^\d+$/.test(s);
const isHashtagWord = (w: string) => w !== '' && !isDigits(w) && TAG_CORE.test(w);
/** A whitespace-separated token that is only a hashtag (plus trailing punctuation). */
const tagToken = (t: string) => /^#[^\s#]*[.,!]*$/.test(t) && !/^#\d+[.,!]*$/.test(t);
const fillerToken = (t: string) => t === '' || /^[.•·\-_]+$/.test(t);

/** The whole code point that ends just before UTF-16 index `i` ('' at the start). */
function charBefore(text: string, i: number): string {
  if (i <= 0) return '';
  const low = text.charCodeAt(i - 1);
  return low >= 0xdc00 && low <= 0xdfff && i >= 2 ? text.slice(i - 2, i) : (text[i - 1] ?? '');
}

/** A letter, mark, digit or `_`: a `#` or `@` right after one is inside a word (C#, a@b.com). */
const isWordChar = (c: string) => /^[\p{L}\p{M}\p{N}_]$/u.test(c);

/** A `#` at `i` that starts a hashtag (not inside a word): its word, and where it ends. */
function hashtagAt(text: string, i: number): { word: string; end: number } | null {
  if (text[i] !== '#' || isWordChar(charBefore(text, i))) return null;
  let j = i + 1;
  while (j < text.length) {
    const c = String.fromCodePoint(text.codePointAt(j) ?? 0);
    if (!isTagChar(c)) break;
    j += c.length;
  }
  const word = text.slice(i + 1, j);
  return isHashtagWord(word) ? { word, end: j } : null;
}

/** Hashtags anywhere in the text, in order, lower case, without duplicates. */
export function hashtagsIn(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < text.length; i++) {
    const tag = hashtagAt(text, i);
    if (!tag) continue;
    const word = tag.word.toLowerCase();
    if (word.length <= TAG_MAX && !seen.has(word)) {
      seen.add(word);
      out.push(word);
    }
    i = tag.end - 1;
  }
  return out;
}

/** Escapes what the site's restricted Markdown would format (`* _ [ \`). */
export function escapeMarkdown(s: string): string {
  let out = '';
  for (const ch of s) out += '\\*_['.includes(ch) ? `\\${ch}` : ch;
  return out;
}

/**
 * The caption as a description: the trailing hashtag block and hashtags
 * ending the last line removed, inline hashtags kept as words (`#Orpiment` →
 * `Orpiment`), digit-only "hashtags" kept as numbering (`#1`), @handles
 * removed, the plan's owner-approved edits applied, then escaped.
 */
export function cleanCaption(raw: string, edits: Array<{ remove: string }> = []): CleanedCaption {
  let text = fixMojibake(raw).replace(/\r\n?/g, '\n');
  const hashtags = hashtagsIn(text);

  // 1. The trailing block: whole lines of hashtags, dots and bullets.
  const lines = text.split('\n');
  while (lines.length > 0) {
    const tokens = (lines[lines.length - 1] ?? '').trim().split(/\s+/);
    if (tokens.every((t) => fillerToken(t) || tagToken(t))) lines.pop();
    else break;
  }
  // 2. Hashtags (and a lone '#') ending the last text line.
  if (lines.length > 0) {
    const tokens = (lines[lines.length - 1] ?? '').trimEnd().split(' ');
    while (tokens.length > 1 && tagToken(tokens[tokens.length - 1] ?? '')) tokens.pop();
    lines[lines.length - 1] = tokens.join(' ');
  }
  text = lines.join('\n');

  // 3. The plan's edits (owner-approved), every occurrence. One that matches
  // nothing is counted, never silently dropped.
  let editsUnmatched = 0;
  for (const e of edits) {
    const remove = fixMojibake(e.remove).replace(/\r\n?/g, '\n');
    const parts = remove ? text.split(remove) : [text];
    if (parts.length === 1) editsUnmatched++;
    text = parts.join('');
  }

  // 4. Inline hashtags become words; numbering stays.
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (hashtagAt(text, i)) continue; // drop the '#', keep the word
    out += text[i] ?? '';
  }

  // 5. @handles removed.
  let mentionsRemoved = 0;
  let cleaned = '';
  for (let i = 0; i < out.length; i++) {
    const ch = out[i] ?? '';
    // Not after a letter or digit (an email address); an emoji right before
    // a handle doesn't protect it.
    if (ch === '@' && !isWordChar(charBefore(out, i))) {
      let j = i + 1;
      while (j < out.length && /[A-Za-z0-9._]/.test(out[j] ?? '')) j++;
      // A handle can't end with a dot: that's the sentence's full stop.
      while (j > i + 1 && out[j - 1] === '.') j--;
      if (j > i + 1) {
        mentionsRemoved++;
        i = j - 1;
        continue;
      }
    }
    cleaned += ch;
  }

  // 6. Tidy: spaces left by removals, trailing spaces, extra blank lines.
  const tidy = cleaned
    .split('\n')
    .map((l) =>
      l
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/ ([,.;:!?])/g, '$1')
        .trimEnd(),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { description: escapeMarkdown(tidy), hashtags, mentionsRemoved, editsUnmatched };
}

/**
 * A title from the caption when the plan has none: its first sentence if
 * that's short, otherwise its first ten words.
 */
export function fallbackTitle(caption: string, timestamp: number): string {
  const words = fixMojibake(caption)
    // Invisible characters (Instagram uses some as line breaks) become spaces:
    // titles can't contain them. The emoji joiner stays.
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '‍' ? c : ' '))
    .replace(/#[^\s#]*/g, '')
    .replace(/@[A-Za-z0-9._]+/g, '')
    .split(/\s+/)
    .filter(Boolean);
  let title = '';
  for (const w of words) {
    const next = title ? `${title} ${w}` : w;
    if (next.length > 80) break;
    title = next;
    if (/[.!?]$/.test(w)) break; // end of the first sentence
  }
  if (!title && words[0]) title = words[0].slice(0, 80);
  if (title && !/[.!?]$/.test(title) && title.split(' ').length > 10) {
    title = title.split(' ').slice(0, 10).join(' ');
  }
  title = title.replace(/[.,;:!?]+$/, '');
  return title || `Instagram post ${new Date(timestamp * 1000).toISOString().slice(0, 10)}`;
}

/** The item's import key (D-70): post time plus the first file's SHA-256 as stored. */
export function importKey(timestamp: number, firstFileSha256: string): string {
  return `ig:${timestamp}:${firstFileSha256}`;
}

export const IMPORT_KEY_PATTERN = /^ig:\d{9,11}:[0-9a-f]{64}$/;
