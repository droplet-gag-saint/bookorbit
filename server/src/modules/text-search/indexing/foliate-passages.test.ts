import { join } from 'path';

import { describe, expect, it } from 'vitest';

import { FOLIATE_DIR } from '../../story-guides/text/foliate-book-text';
import { BOOK_TEXT_LIMITS } from '../../story-guides/text/book-text-limits';
import { readFoliatePassages, readFoliatePassagesInWorker } from './foliate-passages';

const FIXTURES = join(__dirname, '..', '..', 'story-guides', 'test-fixtures');
const AFGHANISTAN = 'You have been in Afghanistan, I perceive';

describe('readFoliatePassages', { timeout: 60_000 }, () => {
  it.each(['mobi', 'azw3'])('reads a %s into passages that each carry a CFI into their section', async (format) => {
    const read = await readFoliatePassages(join(FIXTURES, `a-study-in-scarlet.${format}`));
    expect(read.full).toBe(false);
    expect(read.passages.length).toBeGreaterThan(100);
    expect(read.words).toBeGreaterThan(40_000);
    for (const passage of read.passages) expect(passage.cfi).toMatch(new RegExp(`^epubcfi\\(/6/${(passage.section + 1) * 2}!/4`));
    expect(read.passages.some((passage) => passage.body.includes(AFGHANISTAN))).toBe(true);
    expect(read.passages.map((passage) => passage.seq)).toEqual(read.passages.map((_, index) => index));
  });

  it('refuses a file past the size limit before reading it', async () => {
    await expect(
      readFoliatePassages(join(FIXTURES, 'a-study-in-scarlet.mobi'), FOLIATE_DIR, { ...BOOK_TEXT_LIMITS, maxFileBytes: 1000 }),
    ).rejects.toMatchObject({ reason: 'too-large' });
  });

  it('reads the same passages in a worker thread', async () => {
    const path = join(FIXTURES, 'a-study-in-scarlet.azw3');
    const [direct, inWorker] = await Promise.all([readFoliatePassages(path), readFoliatePassagesInWorker(path)]);
    expect(inWorker).toEqual(direct);
  });
});
