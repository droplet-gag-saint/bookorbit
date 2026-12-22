import type { TextSearchIndexRepository } from '../text-search-index.repository';
import type { TextSearchIndexerService } from '../text-search-indexer.service';
import { TextSearchOcrService } from './text-search-ocr.service';

function setup(options: { path?: string; missing?: number[]; loadPercent?: number } = {}) {
  const saved = new Map<number, string>();
  const file = { id: 7, absolutePath: options.path ?? __filename, sizeBytes: 100, pages: 3 };
  const repository = {
    nextScannedFile: vi.fn(() => Promise.resolve(file)),
    missingOcrPages: vi.fn(() => Promise.resolve((options.missing ?? [1, 2, 3]).filter((page) => !saved.has(page)))),
    saveOcrPage: vi.fn((_file: unknown, page: number, text: string) => Promise.resolve(void saved.set(page, text))),
  };
  const indexer = { idle: vi.fn(() => Promise.resolve()), indexFile: vi.fn(() => Promise.resolve('indexed')) };
  const service = new TextSearchOcrService(
    { languages: 'eng', loadPercent: options.loadPercent ?? 100 },
    repository as unknown as TextSearchIndexRepository,
    indexer as unknown as TextSearchIndexerService,
  );
  return { service, repository, indexer, saved };
}

describe('TextSearchOcrService', () => {
  it('reads the missing pages one at a time, then indexes the book', async () => {
    const { service, indexer, saved } = setup({ missing: [2, 3] });
    let running = 0;
    service.readPage = async (_path, page) => {
      expect(++running).toBe(1);
      await Promise.resolve();
      running -= 1;
      return `page ${page}`;
    };
    expect(await service.readNextBook()).toBe(true);
    expect([...saved]).toEqual([
      [2, 'page 2'],
      [3, 'page 3'],
    ]);
    expect(indexer.indexFile).toHaveBeenCalledWith(7);
  });

  it('keeps the pages read before a stop, and carries on from the next one', async () => {
    const { service, indexer, saved } = setup();
    service.readPage = (_path, page) => {
      if (page === 2) service.onModuleDestroy();
      return page === 2 ? Promise.reject(new Error('aborted')) : Promise.resolve(`page ${page}`);
    };
    await expect(service.readNextBook()).rejects.toThrow('aborted');
    expect([...saved.keys()]).toEqual([1]);
    expect(indexer.indexFile).not.toHaveBeenCalled();
  });

  it('leaves one bad page empty, but stops when the file itself is out of reach', async () => {
    const bad = setup();
    bad.service.readPage = (_path, page) => (page === 2 ? Promise.reject(new Error('bad page')) : Promise.resolve('text'));
    await bad.service.readNextBook();
    expect(bad.saved.get(2)).toBe('');

    const away = setup({ path: '/not/mounted/book.pdf' });
    away.service.readPage = () => Promise.reject(new Error('no such file'));
    await expect(away.service.readNextBook()).rejects.toThrow('ENOENT');
    expect(away.saved.size).toBe(0);
  });

  it('leaves a book the indexer put off for the next check, rather than trying it in a loop', async () => {
    const { service, indexer } = setup({ missing: [] });
    indexer.indexFile.mockResolvedValue('unreadable');
    expect(await service.readNextBook()).toBe(false);
  });

  it('rests between pages in proportion to the load asked for', async () => {
    const { service } = setup({ missing: [1], loadPercent: 25 });
    service.readPage = () => new Promise((resolve) => setTimeout(() => resolve('text'), 40));
    const started = Date.now();
    await service.readNextBook();
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });
});
