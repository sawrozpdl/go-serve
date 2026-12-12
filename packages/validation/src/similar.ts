/**
 * "Is this already on your books?" — find existing records that look like the
 * one being created, so the person typing can open the real one instead of
 * starting a duplicate.
 *
 * Built for credit accounts: staff opened a second "Ram" because nothing told
 * them the first existed, and the debt split across two ledgers nobody
 * reconciled. It only ever SUGGESTS. Two customers really can share a name, so
 * a match must never block creation.
 *
 * Pure and dependency-free so web and mobile show the same suggestions.
 */

import { normalizeName } from './name';
import { isValidPhone, normalizePhone } from './phone';

/** Why a record was suggested, strongest first. */
export type SimilarReason = 'phone' | 'exact' | 'prefix' | 'word' | 'contains';

export type SimilarMatch<T> = {
  item: T;
  reason: SimilarReason;
  /** [start, end) of the matched run in the item's ORIGINAL name, for bolding.
   *  null when nothing contiguous matched (a phone-only match). */
  highlight: [number, number] | null;
};

const RANK: Record<SimilarReason, number> = { phone: 0, exact: 1, prefix: 2, word: 3, contains: 4 };

/** Below this a query matches far too much to be a useful hint ("R"). */
export const SIMILAR_MIN_QUERY = 2;
/** "contains" is the loosest rule; hold it to a longer run so "am" does not
 *  surface every Kamal, Shyam and Pramila. */
const CONTAINS_MIN = 3;

/**
 * Fold for comparison: lower-case, Latin accents dropped ("Ánil" ≡ "anil"). Keeps a
 * map from each folded code unit back to its [start, end) in the original, so a
 * match found in the folded text can be highlighted in the text the user sees.
 */
function fold(raw: string): { text: string; spans: [number, number][] } {
  let text = '';
  const spans: [number, number][] = [];
  let i = 0;
  for (const ch of raw) {
    // Only the Latin combining accents (U+0300–036F). Stripping every \p{M}
    // would also drop Devanagari vowel signs, so राम would match रम.
    const f = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (let k = 0; k < f.length; k++) spans.push([i, i + ch.length]);
    text += f;
    i += ch.length;
  }
  return { text, spans };
}

function toOriginal(spans: [number, number][], start: number, end: number): [number, number] | null {
  const first = spans[start];
  const last = spans[Math.min(end, spans.length) - 1];
  if (end <= start || !first || !last) return null;
  return [first[0], last[1]];
}

/** National form, so "+977 9812345678" and "9812345678" are the same phone. */
function nationalPhone(raw: string): string {
  const v = normalizePhone(raw).replace(/^\+/, '');
  return v.startsWith('977') && v.length > 10 ? v.slice(3) : v;
}

function matchName(query: string, name: string): Omit<SimilarMatch<never>, 'item'> | null {
  const q = fold(normalizeName(query)).text;
  if (q.length < SIMILAR_MIN_QUERY) return null;
  const n = fold(name);
  if (!n.text) return null;

  if (n.text === q) return { reason: 'exact', highlight: toOriginal(n.spans, 0, n.text.length) };
  if (n.text.startsWith(q)) return { reason: 'prefix', highlight: toOriginal(n.spans, 0, q.length) };

  // Every word typed starts some word of the name: "ram bah" → "Ram Bahadur",
  // "thapa" → "Sita Thapa". Highlight the first word's hit.
  const [q0 = '', ...qRest] = q.split(' ').filter(Boolean);
  const nWords: { w: string; at: number }[] = [];
  for (const m of n.text.matchAll(/\S+/g)) nWords.push({ w: m[0], at: m.index ?? 0 });
  const firstHit = nWords.find((nw) => nw.w.startsWith(q0));
  if (q0 && firstHit && qRest.every((qw) => nWords.some((nw) => nw.w.startsWith(qw)))) {
    return { reason: 'word', highlight: toOriginal(n.spans, firstHit.at, firstHit.at + q0.length) };
  }

  if (q.length >= CONTAINS_MIN) {
    const at = n.text.indexOf(q);
    if (at >= 0) return { reason: 'contains', highlight: toOriginal(n.spans, at, at + q.length) };
  }
  // The other way round: typed "Ram Bahadur Thapa", "Ram Bahadur" exists.
  if (n.text.length >= CONTAINS_MIN && q.includes(n.text)) {
    return { reason: 'contains', highlight: toOriginal(n.spans, 0, n.text.length) };
  }
  return null;
}

/**
 * Records that look like `{ name, phone }`, strongest first, at most `limit`.
 *
 * A matching phone outranks any name match — the same number is the same person
 * whatever they were called the first time. The phone is only compared once it
 * is a complete, valid number; a half-typed one matches nothing.
 */
export function findSimilar<T>(
  input: { name: string; phone?: string },
  items: readonly T[],
  get: { name: (item: T) => string; phone?: (item: T) => string | null | undefined },
  limit = 5,
): SimilarMatch<T>[] {
  const phone = input.phone && isValidPhone(input.phone) ? nationalPhone(input.phone) : '';
  const out: (SimilarMatch<T> & { order: number })[] = [];

  items.forEach((item, order) => {
    const name = get.name(item);
    const byName = matchName(input.name, name);
    const theirs = get.phone?.(item);
    if (phone && theirs && nationalPhone(theirs) === phone) {
      out.push({ item, reason: 'phone', highlight: byName?.highlight ?? null, order });
    } else if (byName) {
      out.push({ item, ...byName, order });
    }
  });

  out.sort(
    (a, b) =>
      RANK[a.reason] - RANK[b.reason] ||
      get.name(a.item).localeCompare(get.name(b.item), undefined, { sensitivity: 'base' }) ||
      a.order - b.order,
  );
  return out.slice(0, limit).map(({ item, reason, highlight }) => ({ item, reason, highlight }));
}

/** Split `name` around a highlight for rendering: [before, match, after]. */
export function splitHighlight(name: string, highlight: [number, number] | null): [string, string, string] {
  if (!highlight) return [name, '', ''];
  const [s, e] = highlight;
  return [name.slice(0, s), name.slice(s, e), name.slice(e)];
}
