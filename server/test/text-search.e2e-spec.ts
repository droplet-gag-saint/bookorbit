import { randomUUID } from 'crypto';
import { copyFile, stat } from 'fs/promises';
import { join } from 'path';

import { eq } from 'drizzle-orm';

import type { TextSearchResponse, TextSearchStatus } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { TextSearchIndexerService } from '../src/modules/text-search/text-search-indexer.service';

import { createEpubFixture } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type LocatedBookFile,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

const AZW3 = join(__dirname, '..', 'src', 'modules', 'story-guides', 'test-fixtures', 'a-study-in-scarlet.azw3');
const TEXT = 'The quartermaster counted forty-two barrels of pickled herring on the quay before dawn, and then counted them again.';

describe('Full-text search (e2e)', { timeout: 120_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let library!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
  let book!: LocatedBookFile;
  let reader!: TestUserSession;
  let outsider!: TestUserSession;

  const search = async (token: string, q: string): Promise<TextSearchResponse> => {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/search/text?q=${encodeURIComponent(q)}`, headers: authHeader(token) });
    expect(response.statusCode).toBe(200);
    return response.json<TextSearchResponse>();
  };

  const reindex = async (): Promise<void> => {
    const indexer = ctx.app.get(TextSearchIndexerService);
    await indexer.reconcile();
    await indexer.idle();
  };

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `text-search-${randomUUID()}` });
    await ctx.db.update(schema.libraries).set({ fullTextSearch: true }).where(eq(schema.libraries.id, library.libraryId));
    const path = await createEpubFixture(library.folderPath, 'herring.epub', { title: `Herring ${randomUUID()}`, bodyText: TEXT });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    book = await locateBookByAbsolutePath(ctx, path);
    await reindex();

    reader = await createUserAndLogin(ctx);
    outsider = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
  });

  afterAll(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
  });

  it('finds a passage for a user who can see the library, with a CFI to open it at', async () => {
    const result = await search(reader.accessToken, 'pickled herring quay');
    expect(result.available).toBe(true);
    const hit = result.hits.find((candidate) => candidate.bookId === book.bookId);
    expect(hit).toMatchObject({ fileId: book.bookFileId, format: 'epub', matchCount: 1, section: 0 });
    expect(hit?.snippet).toContain('<mark>pickled</mark> <mark>herring</mark>');
    expect(hit?.cfi).toMatch(/^epubcfi\(\/6\/2!/);
    expect(hit?.book.id).toBe(book.bookId);
  });

  it('never shows the book to a user without access to its library', async () => {
    const result = await search(outsider.accessToken, 'pickled herring quay');
    expect(result.hits.some((hit) => hit.bookId === book.bookId)).toBe(false);
  });

  it('searches near spellings for a word in no book and says which', async () => {
    const result = await search(reader.accessToken, 'quartermastr herring');
    expect(result.corrections).toEqual({ quartermastr: ['quartermaster'] });
    expect(result.hits.some((hit) => hit.bookId === book.bookId)).toBe(true);
  });

  it('honours quoted phrases and exclusions', async () => {
    expect((await search(reader.accessToken, '"barrels of pickled herring"')).hits.map((hit) => hit.bookId)).toContain(book.bookId);
    expect((await search(reader.accessToken, '"herring of pickled barrels"')).hits.map((hit) => hit.bookId)).not.toContain(book.bookId);
    expect((await search(reader.accessToken, 'pickled herring -quartermaster')).hits.map((hit) => hit.bookId)).not.toContain(book.bookId);
  });

  it('tells a user who is not a superuser that the library has full-text search on', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/libraries', headers: authHeader(reader.accessToken) });
    expect(response.statusCode).toBe(200);
    const listed = response.json<{ id: number; fullTextSearch?: boolean }[]>().find((entry) => entry.id === library.libraryId);
    expect(listed?.fullTextSearch).toBe(true);
  });

  it('reports progress only to library managers', async () => {
    const forbidden = await ctx.app.inject({ method: 'GET', url: '/api/v1/search/text/status', headers: authHeader(reader.accessToken) });
    expect(forbidden.statusCode).toBe(403);
    const allowed = await ctx.app.inject({ method: 'GET', url: '/api/v1/search/text/status', headers: authHeader(ctx.adminToken) });
    const status = allowed.json<TextSearchStatus>();
    expect(status.libraries.find((entry) => entry.libraryId === library.libraryId)).toMatchObject({ files: 1, indexed: 1, failed: 0, queued: 0 });
    expect(status.libraries.find((entry) => entry.libraryId === library.libraryId)?.lastIndexedAt).toEqual(expect.any(String));
    expect(status.bytes).toBeGreaterThan(0);
    expect(status.run).toBeNull();
  });

  it('hides a book whose file went missing, and keeps its passages for when it comes back', async () => {
    const setStatus = (status: 'present' | 'missing') => ctx.db.update(schema.books).set({ status }).where(eq(schema.books.id, book.bookId));
    try {
      await setStatus('missing');
      await reindex();
      expect((await search(reader.accessToken, 'pickled herring quay')).hits.some((hit) => hit.bookId === book.bookId)).toBe(false);
      const passages = await ctx.db.select().from(schema.textSearchPassages).where(eq(schema.textSearchPassages.bookId, book.bookId));
      expect(passages.length).toBeGreaterThan(0);
    } finally {
      await setStatus('present');
    }
    expect((await search(reader.accessToken, 'pickled herring quay')).hits.some((hit) => hit.bookId === book.bookId)).toBe(true);
  });

  it('indexes one file a book, in the best format it has, and reads an AZW3 when that is the best', async () => {
    const [epub] = await ctx.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.id, book.bookFileId));
    const path = join(library.folderPath, 'herring.azw3');
    await copyFile(AZW3, path);
    const [azw3] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId: book.bookId,
        libraryFolderId: epub!.libraryFolderId,
        absolutePath: path,
        ino: 0n,
        sizeBytes: (await stat(path)).size,
        format: 'azw3',
      })
      .returning({ id: schema.bookFiles.id });
    const indexedFiles = async () =>
      (
        await ctx.db
          .select({ fileId: schema.textSearchFiles.fileId })
          .from(schema.textSearchFiles)
          .where(eq(schema.textSearchFiles.bookId, book.bookId))
      ).map((row) => row.fileId);
    const setEpubRole = (role: 'content' | 'supplement') =>
      ctx.db.update(schema.bookFiles).set({ role }).where(eq(schema.bookFiles.id, book.bookFileId));
    try {
      await reindex();
      expect(await indexedFiles()).toEqual([book.bookFileId]);

      await setEpubRole('supplement');
      await reindex();
      expect(await indexedFiles()).toEqual([azw3!.id]);
      const hit = (await search(reader.accessToken, 'Afghanistan perceive')).hits.find((candidate) => candidate.bookId === book.bookId);
      expect(hit).toMatchObject({ fileId: azw3!.id, format: 'azw3' });
      expect(hit?.cfi).toMatch(/^epubcfi\(\/6\/\d+!\/4/);
    } finally {
      await setEpubRole('content');
      await ctx.db.delete(schema.bookFiles).where(eq(schema.bookFiles.id, azw3!.id));
      await reindex();
    }
    expect(await indexedFiles()).toEqual([book.bookFileId]);
  });

  it('drops the library from the index when full-text search is turned off', async () => {
    await ctx.db.update(schema.libraries).set({ fullTextSearch: false }).where(eq(schema.libraries.id, library.libraryId));
    await reindex();
    const passages = await ctx.db.select().from(schema.textSearchPassages).where(eq(schema.textSearchPassages.bookId, book.bookId));
    expect(passages).toHaveLength(0);
    const result = await search(reader.accessToken, 'pickled herring');
    expect(result.hits.some((hit) => hit.bookId === book.bookId)).toBe(false);
  });
});
