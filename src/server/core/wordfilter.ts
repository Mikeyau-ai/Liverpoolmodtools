/**
 * Banned-word matching. Pure (no Devvit imports) so it can be unit-tested.
 *
 * List syntax, one entry per line (or comma-separated):
 *   word        whole word, case-insensitive ("rat" won't hit "pirate")
 *   two words   phrase, any whitespace between the words
 *   word*       prefix wildcard ("scam*" hits scam, scammer, scamming)
 *   *word*      appears anywhere, even inside other words
 */

/** Splits the textarea value into clean, de-duplicated entries. */
export function parseWordList(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[\n,]/)) {
    const w = part.trim().toLowerCase();
    if (w) seen.add(w);
  }
  return [...seen];
}

/** Escapes regex metacharacters (except we handle `*` ourselves). */
const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** Turns one list entry into a case-insensitive regex. */
export function entryToRegex(entry: string): RegExp {
  const anywhere = entry.startsWith('*') && entry.endsWith('*') && entry.length > 2;
  const core = anywhere ? entry.slice(1, -1) : entry;
  const prefix = !anywhere && core.endsWith('*');
  const body = escape(prefix ? core.slice(0, -1) : core)
    .replace(/\*/g, '\\w*') // a stray * mid-entry: any word chars
    .replace(/\s+/g, '\\s+'); // phrases tolerate extra spaces/newlines
  if (anywhere) return new RegExp(body, 'iu');
  // \b fails next to non-word chars (e.g. "c#"), so use letter/number lookarounds.
  const start = '(?<![\\p{L}\\p{N}_])';
  const end = prefix ? '' : '(?![\\p{L}\\p{N}_])';
  return new RegExp(`${start}${body}${prefix ? '[\\p{L}\\p{N}_]*' : ''}${end}`, 'iu');
}

/** Pre-compiled matcher for a word list. */
export function compileMatcher(entries: string[]): (text: string) => string | null {
  const compiled = entries.map((e) => [e, entryToRegex(e)] as const);
  /** Returns the first matching list entry, or null. */
  return (text: string) => {
    for (const [entry, re] of compiled) if (re.test(text)) return entry;
    return null;
  };
}
