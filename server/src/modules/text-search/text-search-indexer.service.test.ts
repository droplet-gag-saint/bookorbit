import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { JobChangesService, type JobChange } from '../jobs/job-changes.service';
import { BookTextError } from '../story-guides/text/book-text.types';
import { BookTextTimeout } from '../story-guides/text/text-worker';
import type { BookPassage } from './indexing/book-passages';
import { ReaderUnavailableError } from './indexing/read-errors';
import type { TextSearchIndexRepository, TextSearchFile } from './text-search-index.repository';
import { TextSearchIndexerService, type PassageReaders } from './text-search-indexer.service';

const UNREADABLE = 13;

function file(id: number, libraryId: number): TextSearchFile {
  return {
    id,
    bookId: id * 10,
    libraryId,
    title: `Book ${id}`,
    absolutePath: `/books/${id}.epub`,
    sizeBytes: 100,
    mtime: null,
    format: 'epub',
    enabled: true,
  };
}

function setup(libraries: Record<number, number> = {}, formats: Record<number, string> = {}) {
  const repository = {
    findFile: vi.fn((id: number) => Promise.resolve({ ...file(id, libraries[id] ?? 1), format: formats[id] ?? 'epub' })),
    replaceFile: vi.fn(() => Promise.resolve()),
    removeFile: vi.fn(() => Promise.resolve()),
    ocrPages: vi.fn(() => Promise.resolve([] as string[])),
    unwantedFileIds: vi.fn(() => Promise.resolve([] as number[])),
    staleFiles: vi.fn(() => Promise.resolve([] as { id: number; libraryId: number }[])),
  };
  const empty = { passages: [], words: 0, full: false };
  const readers = {
    // An empty book reads fine; one file is broken.
    epub: vi.fn((path: string) => (path.endsWith(`/${UNREADABLE}.epub`) ? Promise.reject(new Error('FILE_ENDED')) : Promise.resolve(empty))),
    foliate: vi.fn(() => Promise.resolve(empty)),
    pdf: vi.fn(() => Promise.resolve(empty)),
    opens: vi.fn(() => Promise.resolve(true)),
  } satisfies PassageReaders;
  const jobChanges = new JobChangesService();
  const changes: JobChange[] = [];
  jobChanges.listen((change) => changes.push(change));
  const indexer = new TextSearchIndexerService(repository as unknown as TextSearchIndexRepository, new BookChangesService(), jobChanges);
  indexer.readers = readers;
  return { indexer, repository, changes, readers };
}

describe('TextSearchIndexerService runs', () => {
  it('counts a pass from the first file queued until the queue empties, unreadable files included', async () => {
    const { indexer, changes } = setup({ 1: 1, 2: 1, [UNREADABLE]: 2 });
    indexer.enqueue({ id: 1, libraryId: 1 });
    indexer.enqueue({ id: 2, libraryId: 1 });
    indexer.enqueue({ id: UNREADABLE, libraryId: 2 });

    expect(indexer.queuedByLibrary()).toEqual(
      new Map([
        [1, 2],
        [2, 1],
      ]),
    );
    expect(indexer.currentRun()).toMatchObject({ done: 0, total: 3, failed: 0 });

    await indexer.idle();

    expect(indexer.currentRun()).toBeNull();
    expect(indexer.queuedByLibrary().size).toBe(0);
    expect(indexer.lastRun()).toMatchObject({ done: 3, failed: 1 });
    // A status change to start and to finish, and progress after every file between.
    expect(changes.map((change) => change.state)).toEqual([true, false, false, false, true]);
    expect(changes.every((change) => change.type === 'text-index' && change.ownerId === null)).toBe(true);
  });

  it('names the book being read while the pass runs', async () => {
    const { indexer, repository } = setup({ 7: 4 });
    let seen: unknown = null;
    repository.replaceFile.mockImplementation(() => {
      seen = indexer.currentRun()?.current;
      return Promise.resolve();
    });
    indexer.enqueue({ id: 7, libraryId: 4 });
    await indexer.idle();
    expect(seen).toEqual({ libraryId: 4, bookId: 70, title: 'Book 7' });
  });

  it('reads a file queued just after the queue emptied, in a pass of its own', async () => {
    const { indexer, repository } = setup();
    indexer.enqueue({ id: 1, libraryId: 1 });
    await indexer.idle();
    indexer.enqueue({ id: 2, libraryId: 1 });
    expect(indexer.currentRun()).toMatchObject({ done: 0, total: 1 });
    await indexer.idle();
    expect(repository.replaceFile).toHaveBeenCalledTimes(2);
    expect(indexer.lastRun()).toMatchObject({ done: 1, failed: 0 });
  });

  it('checks again when asked while a check runs, so a library turned on partway through is not missed', async () => {
    const { indexer, repository } = setup();
    let release: () => void = () => undefined;
    repository.unwantedFileIds.mockImplementationOnce(
      () =>
        new Promise<number[]>((resolve) => {
          release = () => resolve([]);
        }),
    );
    const first = indexer.reconcile();
    const second = indexer.reconcile();
    release();
    await Promise.all([first, second]);
    expect(repository.unwantedFileIds).toHaveBeenCalledTimes(2);
  });
});

describe('TextSearchIndexerService formats', () => {
  const passage = (section: number, cfi: string | null): BookPassage => ({
    seq: 0,
    section,
    startCp: 0,
    endCp: 5,
    words: 1,
    chapterTitle: null,
    cfi,
    body: 'words',
  });

  it('reads each format its own way: EPUB by its spine, MOBI and AZW3 through foliate, PDF through poppler', async () => {
    const { indexer, repository, readers } = setup({}, { 1: 'epub', 2: 'mobi', 3: 'azw3', 4: 'pdf' });
    const foliate = vi.fn(() => Promise.resolve({ passages: [passage(2, 'epubcfi(/6/6!/4,/2/1:0,/2/1:5)')], words: 1, full: false }));
    const pdf = vi.fn(() => Promise.resolve({ passages: [passage(41, null)], words: 1, full: false }));
    indexer.readers = { ...readers, foliate, pdf };
    for (const id of [1, 2, 3, 4]) indexer.enqueue({ id, libraryId: 1 });
    await indexer.idle();

    expect(readers.epub.mock.calls).toEqual([['/books/1.epub']]);
    expect(foliate.mock.calls).toEqual([['/books/2.epub'], ['/books/3.epub']]);
    expect(pdf.mock.calls).toEqual([['/books/4.epub']]);
    const stored = new Map(repository.replaceFile.mock.calls.map(([row, passages]) => [(row as { fileId: number }).fileId, passages]));
    expect(stored.get(1)).toEqual([]);
    expect(stored.get(4)).toEqual([{ ...passage(41, null), fileId: 4, bookId: 40 }]);
  });

  it('records a file past the reading limits as too large, with nothing indexed', async () => {
    const { indexer, repository, readers } = setup({}, { 5: 'azw3' });
    indexer.readers = { ...readers, foliate: () => Promise.reject(new BookTextError('too-large', 'file is 600 MB')) };
    indexer.enqueue({ id: 5, libraryId: 1 });
    await indexer.idle();
    expect(repository.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ fileId: 5, outcome: 'too-large', passages: 0 }), []);
    expect(indexer.lastRun()).toMatchObject({ done: 1, failed: 0 });
  });
});

describe('TextSearchIndexerService failures', () => {
  const MINUTE = 60_000;
  const queued = [{ id: 1, libraryId: 4 }];

  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: 0 }));
  afterEach(() => void vi.useRealTimers());

  /** Runs the check that comes every few minutes, with file 1 still not indexed, and says how often it was read. */
  async function check({ indexer, repository, readers }: ReturnType<typeof setup>, atMinute: number): Promise<number> {
    vi.setSystemTime(atMinute * MINUTE);
    repository.staleFiles.mockResolvedValueOnce(queued).mockResolvedValue([]);
    await indexer.reconcile();
    await indexer.idle();
    return readers.epub.mock.calls.length;
  }

  it('records a broken book as unreadable, so it is not read again until it changes', async () => {
    const { indexer, repository } = setup();
    indexer.enqueue({ id: UNREADABLE, libraryId: 1 });
    await indexer.idle();
    expect(repository.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ fileId: UNREADABLE, outcome: 'unreadable' }), []);
    expect(indexer.retryingByLibrary().size).toBe(0);
  });

  it('tries a file again, less and less often, while its disk cannot be read, and records nothing', async () => {
    const context = setup({ 1: 4 });
    const { indexer, repository, readers } = context;
    readers.epub.mockRejectedValue(new Error('file is missing'));
    readers.opens.mockResolvedValue(false);

    expect(await check(context, 0)).toBe(1);
    expect(indexer.retryingByLibrary()).toEqual(new Map([[4, 1]]));
    expect(await check(context, 2)).toBe(1);
    expect(await check(context, 10)).toBe(2);
    expect(await check(context, 20)).toBe(2);
    expect(await check(context, 30)).toBe(3);
    expect(repository.replaceFile).not.toHaveBeenCalled();

    readers.epub.mockResolvedValue({ passages: [], words: 0, full: false });
    readers.opens.mockResolvedValue(true);
    expect(await check(context, 70)).toBe(4);
    expect(repository.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ fileId: 1, outcome: 'indexed' }), []);
    expect(indexer.retryingByLibrary().size).toBe(0);
  });

  it('forgets a retry once the file no longer waits to be read', async () => {
    const context = setup({ 1: 4 });
    context.readers.epub.mockRejectedValue(new Error('file is missing'));
    context.readers.opens.mockResolvedValue(false);
    await check(context, 0);
    await context.indexer.reconcile();
    expect(context.indexer.retryingByLibrary().size).toBe(0);
  });

  it('never blames the book when the reader itself cannot start', async () => {
    const { indexer, repository, readers } = setup({}, { 1: 'pdf' });
    readers.pdf.mockRejectedValue(new ReaderUnavailableError('spawn pdftotext ENOENT'));
    indexer.enqueue({ id: 1, libraryId: 1 });
    await indexer.idle();
    expect(repository.replaceFile).not.toHaveBeenCalled();
    expect(indexer.retryingByLibrary()).toEqual(new Map([[1, 1]]));
  });

  it('gives a book that times out two more tries before recording it as unreadable', async () => {
    const context = setup({ 1: 4 });
    context.readers.epub.mockRejectedValue(new BookTextTimeout());
    await check(context, 0);
    await check(context, 10);
    expect(context.repository.replaceFile).not.toHaveBeenCalled();
    expect(await check(context, 30)).toBe(3);
    expect(context.repository.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'unreadable' }), []);
  });

  it('records a book whose text Postgres refuses, instead of reading it at every check', async () => {
    const { indexer, repository } = setup();
    const refused = new Error('Failed query', {
      cause: Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), { code: '22021' }),
    });
    repository.replaceFile.mockRejectedValueOnce(refused);
    indexer.enqueue({ id: 1, libraryId: 1 });
    await indexer.idle();
    expect(repository.replaceFile).toHaveBeenLastCalledWith(expect.objectContaining({ fileId: 1, outcome: 'unreadable', passages: 0 }), []);
    expect(indexer.lastRun()).toMatchObject({ done: 1, failed: 1 });
  });

  it('tries again later when the passages could not be stored for another reason', async () => {
    const { indexer, repository } = setup();
    repository.replaceFile.mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
    indexer.enqueue({ id: 1, libraryId: 1 });
    await indexer.idle();
    expect(repository.replaceFile).toHaveBeenCalledTimes(1);
    expect(indexer.retryingByLibrary()).toEqual(new Map([[1, 1]]));
  });
});

describe('TextSearchIndexerService with a scanned PDF', () => {
  const scan = () => {
    const made = setup({}, { 1: 'pdf' });
    made.indexer.readers = { ...made.indexer.readers, pdf: () => Promise.resolve({ passages: [], words: 0, full: false, pages: 2, scanned: true }) };
    return made;
  };

  it('waits as scanned until every page is recognised', async () => {
    const { indexer, repository } = scan();
    repository.ocrPages.mockResolvedValue(['Tarte aux pommes']);
    expect(await indexer.indexFile(1)).toBe('scanned');
    expect(repository.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'scanned', pages: 2, passages: 0 }), []);
  });

  it('indexes the recognised pages, each at its own page', async () => {
    const { indexer, repository } = scan();
    repository.ocrPages.mockResolvedValue(['', 'Tarte aux pommes']);
    expect(await indexer.indexFile(1)).toBe('indexed');
    expect(repository.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'indexed', passages: 1 }), [
      expect.objectContaining({ section: 1, body: 'Tarte aux pommes' }),
    ]);
  });
});
