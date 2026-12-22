import { pageBlocks } from '../indexing/pdf-passages';
import { mendHyphens } from './ocr-page';

const joined = (text: string) => pageBlocks(mendHyphens(text)).text;

describe('mendHyphens', () => {
  it.each(['choco-', 'choco- .', 'choco-,', 'choco- ‘', 'choco=', 'choco~', 'choco- |'])('joins a word cut as "%s"', (end) => {
    expect(joined(`Melt the ${end}\nlate slowly.`)).toBe('Melt the chocolate slowly.');
  });

  it('leaves dashes, sums and whole words alone', () => {
    expect(joined('the captain —\nstill asleep')).toBe('the captain — still asleep');
    expect(joined('weight =\ntwo pounds')).toBe('weight = two pounds');
    expect(joined('Jean-\nPaul, from 1914-\n1918 on')).toBe('Jean- Paul, from 1914- 1918 on');
    expect(joined('the end.\nthen more')).toBe('the end. then more');
  });

  it('does not reach into the next paragraph', () => {
    expect(mendHyphens('choco- .\n\nlate')).toBe('choco- .\n\nlate');
  });
});
