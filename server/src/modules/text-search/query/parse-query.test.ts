import { isEmptyTextQuery, parseTextQuery } from './parse-query';

describe('parseTextQuery', () => {
  it('splits plain words, quoted phrases and exclusions', () => {
    expect(parseTextQuery('petrova line "it was a bright cold day" -astrophage -"rocky road"')).toEqual({
      terms: ['petrova', 'line'],
      phrases: ['it was a bright cold day'],
      excludedTerms: ['astrophage'],
      excludedPhrases: ['rocky road'],
    });
  });

  it('strips punctuation at the ends of words', () => {
    expect(parseTextQuery('Sherlock, doesn’t (Watson)').terms).toEqual(['Sherlock', 'doesn', 't', 'Watson']);
  });

  it('splits an elided or compound word into its parts, except when it is left out', () => {
    expect(parseTextQuery("poudre d'amande -l’orange")).toMatchObject({ terms: ['poudre', 'd', 'amande'], excludedTerms: ['l’orange'] });
    expect(parseTextQuery('petit-beurre apollo-11 10-12').terms).toEqual(['petit', 'beurre', 'apollo', '11', '10-12']);
  });

  it('splits a run of words written without spaces', () => {
    expect(parseTextQuery('船长苹果').terms).toEqual(['船长', '苹果']);
    expect(parseTextQuery('กัปตันนับปลา').terms).toEqual(['กัปตัน', 'นับ', 'ปลา']);
  });

  it('reads an unclosed quote to the end, and a lone minus as nothing', () => {
    expect(parseTextQuery('"the clocks were striking - ').phrases).toEqual(['the clocks were striking -']);
    expect(parseTextQuery('babel - fish')).toMatchObject({ terms: ['babel', 'fish'], excludedTerms: [] });
  });

  it('reads curly quotes, as phones and word processors type them, like straight ones', () => {
    const straight = parseTextQuery('"barrels of pickled herring" -"rocky road" quay');
    expect(parseTextQuery('“barrels of pickled herring” -“rocky road” quay')).toEqual(straight);
    expect(parseTextQuery('„barrels of pickled herring“ -„rocky road‟ quay')).toEqual(straight);
  });

  it('is empty when nothing is left to look for', () => {
    expect(isEmptyTextQuery(parseTextQuery('-frogs ""'))).toBe(true);
    expect(isEmptyTextQuery(parseTextQuery('frogs'))).toBe(false);
  });
});
