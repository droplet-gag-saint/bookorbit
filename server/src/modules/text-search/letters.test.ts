import { joinLetters, LETTER_SEPARATOR, separateLetters, splitWords, WORD } from './letters';

const separated = (text: string) => separateLetters(text).split(LETTER_SEPARATOR);

describe('letters', () => {
  it('separates the letters of scripts without spaces, and nothing else', () => {
    expect(separated('スープ和abc 42')).toEqual(['ス', 'ー', 'プ', '和', 'abc 42']);
    expect(separateLetters('Crème brûlée, русский текст')).toBe('Crème brûlée, русский текст');
  });

  it('counts a letter of these scripts as a word', () => {
    expect('船长 said ok'.match(WORD)).toEqual(['船', '长', 'said', 'ok']);
  });

  it('marks whole words in a snippet, tone signs included, and no stray letter', () => {
    const marked = separateLetters('ก่อนนอน abc').replaceAll(/[กอน]/g, '[$&]').replace('abc', '[abc]');
    expect(joinLetters(marked, [['ก', 'อ', 'น']], '\\[', '\\]').replaceAll('\\', '')).toBe('[ก่อน]นอน [abc]');
  });

  it('splits a typed run into words, and leaves other text whole', () => {
    expect(splitWords('船长苹果')).toEqual(['船长', '苹果']);
    expect(splitWords('forty_two')).toEqual(['forty_two']);
  });
});
