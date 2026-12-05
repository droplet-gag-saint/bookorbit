import { describe, expect, it, vi } from 'vitest';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { JobChangesService, type JobChange } from '../jobs/job-changes.service';
import type { EpubDomService } from '../position-converter/epub-dom.service';
import type { TextSearchIndexRepository, TextSearchFile } from './text-search-index.repository';
import { TextSearchIndexerService } from './text-search-indexer.service';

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

function setup(libraries: Record<number, number> = {}) {
  const repository = {
    findFile: vi.fn((id: number) => Promise.resolve(file(id, libraries[id] ?? 1))),
    replaceFile: vi.fn(() => Promise.resolve()),
    removeFile: vi.fn(() => Promise.resolve()),
    unwantedFileIds: vi.fn(() => Promise.resolve([] as number[])),
    staleFiles: vi.fn(() => Promise.resolve([] as { id: number; libraryId: number }[])),
  };
  const epubDom = {
    // An empty book reads fine; one file cannot be read at all.
    forEachChapter: vi.fn((path: string) => (path.endsWith(`/${UNREADABLE}.epub`) ? Promise.reject(new Error('FILE_ENDED')) : Promise.resolve())),
  };
  const jobChanges = new JobChangesService();
  const changes: JobChange[] = [];
  jobChanges.listen((change) => changes.push(change));
  const indexer = new TextSearchIndexerService(
    repository as unknown as TextSearchIndexRepository,
    epubDom as unknown as EpubDomService,
    new BookChangesService(),
    jobChanges,
  );
  return { indexer, repository, changes };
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
