import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { ZipArchive } from 'archiver';

import { BOOK_TEXT_LIMITS } from '../../story-guides/text/book-text-limits';
import { readEpubPassages, readEpubPassagesInWorker } from './epub-passages';

const FIXTURE = join(__dirname, '../../story-guides/test-fixtures/a-study-in-scarlet.epub');
const CONTAINER = `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
  <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
const OPF = `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest>
  <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  <item id="intro" href="intro.xhtml" media-type="application/xhtml+xml"/>
  <item id="book" href="book.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="intro"/><itemref idref="book"/></spine></package>`;

const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`;
const nav = (entries: Array<[href: string, label: string]>) =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
  ${entries.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ol></nav></body></html>`;

describe('readEpubPassages', { timeout: 60_000 }, () => {
  let dir: string;
  beforeAll(async () => void (dir = await mkdtemp(join(tmpdir(), 'bookorbit-epub-passages-'))));
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  async function epub(name: string, files: Record<string, string>): Promise<string> {
    const archive = new ZipArchive({ zlib: { level: 9 } });
    const chunks: Buffer[] = [];
    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve, reject) => void archive.on('end', resolve).on('error', reject));
    const all = { 'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': OPF, 'OEBPS/intro.xhtml': page('<p>An opening word.</p>'), ...files };
    for (const [path, content] of Object.entries(all)) archive.append(content, { name: path });
    await archive.finalize();
    await done;
    const path = join(dir, name);
    await writeFile(path, Buffer.concat(chunks));
    return path;
  }

  const chapterOf = async (path: string) => {
    const { passages } = await readEpubPassages(path);
    return (text: string) => passages.find((passage) => passage.body.includes(text))?.chapterTitle;
  };

  it('reads the same passages in a worker thread', async () => {
    const [direct, inWorker] = await Promise.all([readEpubPassages(FIXTURE), readEpubPassagesInWorker(FIXTURE)]);
    expect(direct.passages.length).toBeGreaterThan(150);
    expect(inWorker).toEqual(direct);
  });

  it('names each chapter of a document that holds several, headings or not', async () => {
    const chapterIn = await chapterOf(
      await epub('one-document.epub', {
        'OEBPS/nav.xhtml': nav([
          ['intro.xhtml', 'Foreword'],
          ['book.xhtml#c1', 'The Quay'],
          ['book.xhtml#c2', 'The Barrels'],
          ['book.xhtml#c%203', 'The Voyage'],
        ]),
        'OEBPS/book.xhtml': page(`<p>Dedicated to gulls.</p><p id="c1" class="title">I</p><p>Dawn broke.</p>
          <a id="c2"></a><p class="title">II</p><p>Forty-two in all.</p><div id="c 3"><p>They sailed.</p></div>`),
      }),
    );
    expect(chapterIn('opening word')).toBe('Foreword');
    expect(chapterIn('Dedicated to gulls')).toBe('Foreword');
    expect(chapterIn('Dawn broke')).toBe('The Quay');
    expect(chapterIn('Forty-two')).toBe('The Barrels');
    expect(chapterIn('They sailed')).toBe('The Voyage');
  });

  it('goes by the headings when the contents entries point nowhere', async () => {
    const chapterIn = await chapterOf(
      await epub('lost-anchors.epub', {
        'OEBPS/nav.xhtml': nav([
          ['book.xhtml#gone', 'One'],
          ['book.xhtml#lost', 'Two'],
        ]),
        'OEBPS/book.xhtml': page('<h2>Chapter 1</h2><p>Dawn broke.</p><h2>Chapter 2</h2><p>They sailed.</p>'),
      }),
    );
    expect(chapterIn('Dawn broke')).toBe('Chapter 1');
    expect(chapterIn('They sailed')).toBe('Chapter 2');
  });

  it('refuses a document that unpacks past the limit before parsing any', async () => {
    const path = await epub('bomb.epub', { 'OEBPS/nav.xhtml': nav([]), 'OEBPS/book.xhtml': page(`<p>${'a '.repeat(200_000)}</p>`) });
    await expect(readEpubPassages(path, { ...BOOK_TEXT_LIMITS, maxDocumentBytes: 100_000 })).rejects.toMatchObject({ reason: 'too-large' });
    await expect(readEpubPassages(path, { ...BOOK_TEXT_LIMITS, maxTextBytes: 100_000 })).rejects.toMatchObject({ reason: 'too-large' });
    await expect(readEpubPassages(path, { ...BOOK_TEXT_LIMITS, maxEntries: 2 })).rejects.toMatchObject({ reason: 'too-large' });
  });

  it('refuses a copy-protected book but not one with obfuscated fonts', async () => {
    const encryption = (uri: string) =>
      `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
      <enc:EncryptedData><enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`;
    const files = { 'OEBPS/nav.xhtml': nav([]), 'OEBPS/book.xhtml': page('<p>They sailed.</p>') };
    const locked = await epub('locked.epub', { ...files, 'META-INF/encryption.xml': encryption('OEBPS/book.xhtml') });
    await expect(readEpubPassages(locked)).rejects.toMatchObject({ reason: 'unreadable', message: 'the book is copy-protected' });
    const fonts = await epub('fonts.epub', { ...files, 'META-INF/encryption.xml': encryption('OEBPS/fonts/serif.otf') });
    expect((await readEpubPassages(fonts)).passages).toHaveLength(2);
  });
});
