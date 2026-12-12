import { describe, expect, it } from 'vitest';
import { findSimilar, splitHighlight } from './similar';

type Acct = { id: string; name: string; phone?: string };
const get = { name: (a: Acct) => a.name, phone: (a: Acct) => a.phone };
const ids = (r: { item: Acct }[]) => r.map((m) => m.item.id);

const books: Acct[] = [
  { id: 'ram', name: 'Ram Bahadur', phone: '9812345678' },
  { id: 'sita', name: 'Sita Thapa', phone: '9800000001' },
  { id: 'kamal', name: 'Kamal' },
  { id: 'anil', name: 'Ánil Shrestha' },
  { id: 'shyam', name: 'Shyam' },
];

describe('findSimilar', () => {
  it('matches a partial name, case-insensitively', () => {
    expect(ids(findSimilar({ name: 'ram' }, books, get))).toEqual(['ram']);
  });

  it('needs two characters before it suggests anything', () => {
    expect(findSimilar({ name: 'r' }, books, get)).toEqual([]);
    expect(findSimilar({ name: '   ' }, books, get)).toEqual([]);
  });

  it('ignores accents both ways', () => {
    expect(ids(findSimilar({ name: 'anil' }, books, get))).toEqual(['anil']);
    expect(ids(findSimilar({ name: 'Ánil' }, [{ id: 'x', name: 'Anil' }], get))).toEqual(['x']);
  });

  it('keeps Devanagari vowel signs significant', () => {
    const list = [{ id: 'ram', name: 'राम' }];
    expect(ids(findSimilar({ name: 'राम' }, list, get))).toEqual(['ram']);
    expect(findSimilar({ name: 'रम' }, list, get)).toEqual([]);
  });

  it('matches on a later word ("thapa" → Sita Thapa) and on several typed words', () => {
    expect(ids(findSimilar({ name: 'thapa' }, books, get))).toEqual(['sita']);
    expect(ids(findSimilar({ name: 'ram bah' }, books, get))).toEqual(['ram']);
    expect(findSimilar({ name: 'ram thapa' }, books, get)).toEqual([]);
  });

  it('finds the existing name inside a longer one being typed', () => {
    expect(ids(findSimilar({ name: 'Ram Bahadur Karki' }, books, get))).toEqual(['ram']);
  });

  it('holds mid-word matches to three characters', () => {
    // "am" is inside Kamal, Shyam and Ram — too noisy to suggest.
    expect(findSimilar({ name: 'am' }, books, get)).toEqual([]);
    expect(ids(findSimilar({ name: 'yam' }, books, get))).toEqual(['shyam']);
  });

  it('ranks exact over prefix over word over contains', () => {
    const list: Acct[] = [
      { id: 'contains', name: 'Abhiram' },
      { id: 'word', name: 'Hari Ram' },
      { id: 'prefix', name: 'Ramesh' },
      { id: 'exact', name: 'Ram' },
    ];
    expect(ids(findSimilar({ name: 'Ram' }, list, get))).toEqual(['exact', 'prefix', 'word', 'contains']);
  });

  it('puts a same-phone match first even with a different name', () => {
    const r = findSimilar({ name: 'Sita', phone: '+977 981-234-5678' }, books, get);
    expect(ids(r)).toEqual(['ram', 'sita']);
    expect(r[0].reason).toBe('phone');
  });

  it('ignores a half-typed phone', () => {
    expect(findSimilar({ name: 'zz', phone: '98123' }, books, get)).toEqual([]);
  });

  it('caps the list', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `${i}`, name: `Ram ${i}` }));
    expect(findSimilar({ name: 'ram' }, many, get)).toHaveLength(5);
    expect(findSimilar({ name: 'ram' }, many, get, 3)).toHaveLength(3);
  });

  it('highlights the matched run in the original text', () => {
    const [m] = findSimilar({ name: 'thapa' }, books, get);
    expect(splitHighlight(m.item.name, m.highlight)).toEqual(['Sita ', 'Thapa', '']);
    const [a] = findSimilar({ name: 'ani' }, books, get);
    expect(splitHighlight(a.item.name, a.highlight)).toEqual(['', 'Áni', 'l Shrestha']);
  });
});
