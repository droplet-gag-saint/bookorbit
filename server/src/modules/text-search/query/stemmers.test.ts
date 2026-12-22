import { stemmerNames } from './stemmers';

describe('stemmerNames', () => {
  it('reads codes, tags and names as one language each', () => {
    expect(stemmerNames(['fr', 'French', 'fre', 'fr-CA', 'eng', 'Deutsch'])).toEqual(['french_stem', 'english_stem', 'german_stem']);
  });

  it('skips what is not a language, however odd', () => {
    expect(stemmerNames(['und', '', '??', 'рус', 'éé', 'not a language'])).toEqual([]);
  });
});
