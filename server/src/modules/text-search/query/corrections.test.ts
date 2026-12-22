import { isCorrectable, osaDistance, pickCorrections } from './corrections';

describe('osaDistance', () => {
  it('counts a swap of neighbouring letters as one edit', () => {
    expect(osaDistance('ltunick', 'lutnick')).toBe(1);
    expect(osaDistance('ltunick', 'tunic')).toBe(2);
    expect(osaDistance('froogs', 'frogs')).toBe(1);
    expect(osaDistance('same', 'same')).toBe(0);
  });
});

describe('pickCorrections', () => {
  // pg_trgm's candidates for "ltunick" over a 1,104-book library, with the passages each is in.
  const ltunick = [
    { word: 'lutnick', ndoc: 72 },
    { word: 'lemonick', ndoc: 4 },
    { word: 'latonick', ndoc: 1 },
    { word: 'lick', ndoc: 1059 },
    { word: 'nick', ndoc: 1505 },
    { word: 'snick', ndoc: 97 },
    { word: 'knick', ndoc: 56 },
    { word: 'tunic', ndoc: 1259 },
    { word: 'tunics', ndoc: 216 },
    { word: 'mitnick', ndoc: 14 },
    { word: 'remnick', ndoc: 59 },
  ];

  it('keeps only the nearest spelling, not commoner words further away', async () => {
    expect(await pickCorrections('ltunick', ltunick)).toEqual(['lutnick']);
  });

  it('offers up to three ties at the nearest distance, commonest first', async () => {
    expect(
      await pickCorrections('tunik', [
        { word: 'tunic', ndoc: 1259 },
        { word: 'tunis', ndoc: 9 },
        { word: 'tune', ndoc: 400 },
      ]),
    ).toEqual(['tunic', 'tunis']);
  });

  it('offers nothing when every candidate is too far', async () => {
    expect(await pickCorrections('zzzzzz', ltunick)).toEqual([]);
  });

  it('allows one edit for short words and two for longer ones', async () => {
    expect(await pickCorrections('frgs', [{ word: 'frogs', ndoc: 5 }])).toEqual(['frogs']);
    expect(await pickCorrections('fogz', [{ word: 'frogs', ndoc: 5 }])).toEqual([]);
  });
});

describe('pickCorrections for a user who cannot see every book', () => {
  const candidates = [
    { word: 'lutnick', ndoc: 72 },
    { word: 'tunic', ndoc: 1259 },
    { word: 'tunis', ndoc: 9 },
  ];

  it('passes over a word that is only in books the user cannot see, as if it were in none', async () => {
    const mayShow = vi.fn((word: string) => Promise.resolve(word !== 'lutnick'));
    expect(await pickCorrections('ltunick', candidates, mayShow)).toEqual(['tunic']);
    expect(await pickCorrections('ltunick', candidates, () => Promise.resolve(false))).toEqual([]);
  });

  it('looks up no more words than it needs', async () => {
    const mayShow = vi.fn(() => Promise.resolve(true));
    expect(await pickCorrections('ltunick', candidates, mayShow)).toEqual(['lutnick']);
    expect(mayShow).toHaveBeenCalledTimes(1);
  });
});

describe('isCorrectable', () => {
  it('skips short words and anything with digits or punctuation', () => {
    expect(isCorrectable('frogs')).toBe(true);
    expect(isCorrectable('café')).toBe(true);
    expect(isCorrectable('frg')).toBe(false);
    expect(isCorrectable('r2d2')).toBe(false);
  });
});
