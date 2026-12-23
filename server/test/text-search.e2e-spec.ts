import { randomUUID } from 'crypto';
import { copyFile, stat } from 'fs/promises';
import { join } from 'path';

import { eq, inArray, sql } from 'drizzle-orm';

import type { TextSearchResponse, TextSearchStatus } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { TextSearchIndexRepository } from '../src/modules/text-search/text-search-index.repository';
import { TextSearchIndexerService } from '../src/modules/text-search/text-search-indexer.service';
import { TextSearchRepository } from '../src/modules/text-search/text-search.repository';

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
const FRENCH_TEXT =
  'Dans la cuisine, la capitaine préparait des gâteaux moelleux avec de la poudre d’amandes, un œuf et du thé fumé, puis les offrait à ses matelots d’Apollo-11.';

describe('Full-text search (e2e)', { timeout: 120_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let library!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
  let book!: LocatedBookFile;
  let frenchBook!: LocatedBookFile;
  let reader!: TestUserSession;
  let outsider!: TestUserSession;

  const search = async (token: string, q: string, params: Record<string, string | number> = {}): Promise<TextSearchResponse> => {
    const query = new URLSearchParams({ q, ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])) });
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/search/text?${query}`, headers: authHeader(token) });
    expect(response.statusCode).toBe(200);
    return response.json<TextSearchResponse>();
  };

  const reindex = async (): Promise<void> => {
    const indexer = ctx.app.get(TextSearchIndexerService);
    await indexer.reconcile();
    await indexer.idle();
  };

  /** Books with their passages put straight into the index, for the searches that need many of them. */
  const indexBooks = async (
    target: { libraryId: number; libraryFolderId: number },
    prefix: string,
    count: number,
    bodies: string[],
  ): Promise<number[]> => {
    const added = await ctx.db
      .insert(schema.books)
      .values(
        Array.from({ length: count }, (_, i) => ({
          libraryId: target.libraryId,
          libraryFolderId: target.libraryFolderId,
          folderPath: `${prefix}/${i}`,
        })),
      )
      .returning({ id: schema.books.id });
    const files = await ctx.db
      .insert(schema.bookFiles)
      .values(
        added.map(({ id }) => ({
          bookId: id,
          libraryFolderId: target.libraryFolderId,
          absolutePath: `${prefix}/${id}.epub`,
          ino: 0n,
          format: 'epub',
        })),
      )
      .returning({ id: schema.bookFiles.id, bookId: schema.bookFiles.bookId });
    const repository = ctx.app.get(TextSearchIndexRepository);
    for (const { id: fileId, bookId } of files) {
      await repository.replaceFile(
        { fileId, bookId, indexVersion: 1, outcome: 'indexed', passages: bodies.length, words: 1 },
        bodies.map((body, seq) => ({ fileId, bookId, seq, section: 0, startCp: seq, endCp: seq + 1, words: 1, body })),
      );
    }
    return added.map(({ id }) => id);
  };

  /** Words whose stored count differs from what the passages really hold. */
  const wrongCounts = async (): Promise<unknown[]> => {
    const result = await ctx.db.execute(sql`
      select coalesce(stored.word, held.word) as word, stored.ndoc as stored, held.ndoc as held from text_search_words stored
      full join ts_stat('select to_tsvector(''public.bookorbit_text'', body) from text_search_passages') held on held.word = stored.word
      where stored.ndoc is distinct from held.ndoc`);
    return result.rows;
  };

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `text-search-${randomUUID()}` });
    await ctx.db.update(schema.libraries).set({ fullTextSearch: true }).where(eq(schema.libraries.id, library.libraryId));
    const path = await createEpubFixture(library.folderPath, 'herring.epub', { title: `Herring ${randomUUID()}`, bodyText: TEXT });
    const frenchPath = await createEpubFixture(library.folderPath, 'capitaine.epub', { title: `Capitaine ${randomUUID()}`, bodyText: FRENCH_TEXT });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    book = await locateBookByAbsolutePath(ctx, path);
    frenchBook = await locateBookByAbsolutePath(ctx, frenchPath);
    await ctx.db.update(schema.bookMetadata).set({ language: 'English' }).where(eq(schema.bookMetadata.bookId, book.bookId));
    await ctx.db.update(schema.bookMetadata).set({ language: 'fre' }).where(eq(schema.bookMetadata.bookId, frenchBook.bookId));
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

  it.each([
    ['without its accents or capitals', 'GATEAUX MOELLEUX'],
    ['in the singular', 'gâteau moelleux'],
    ['with a ligature typed as two letters', 'oeufs fumé'],
    ['after an elision', "poudre d'amande"],
    ['with its stop words left to chance', 'le gâteau sur la capitaine'],
  ])('finds a word %s, in the language of its book', async (_, q) => {
    const result = await search(reader.accessToken, q);
    expect(result.hits.map((hit) => hit.bookId)).toEqual([frenchBook.bookId]);
    expect(result.corrections).toEqual({});
  });

  it('finds other forms of an English word in the same library', async () => {
    const result = await search(reader.accessToken, 'herrings barrel');
    expect(result.hits.map((hit) => hit.bookId)).toEqual([book.bookId]);
    expect(result.hits[0]?.snippet).toContain('<mark>barrels</mark>');
  });

  it('keeps a quoted phrase as typed, forms aside', async () => {
    expect((await search(reader.accessToken, '"gateaux moelleux"')).hits.map((hit) => hit.bookId)).toEqual([frenchBook.bookId]);
    expect((await search(reader.accessToken, '"gâteau moelleux"')).hits).toEqual([]);
  });

  it('finds a number after a hyphen or on its own', async () => {
    expect((await search(reader.accessToken, 'apollo-11')).hits.map((hit) => hit.bookId)).toEqual([frenchBook.bookId]);
    expect((await search(reader.accessToken, 'apollo 11')).hits.map((hit) => hit.bookId)).toEqual([frenchBook.bookId]);
  });

  it('honours quoted phrases and exclusions', async () => {
    expect((await search(reader.accessToken, '"barrels of pickled herring"')).hits.map((hit) => hit.bookId)).toContain(book.bookId);
    expect((await search(reader.accessToken, '"herring of pickled barrels"')).hits.map((hit) => hit.bookId)).not.toContain(book.bookId);
    expect((await search(reader.accessToken, 'pickled herring -quartermaster')).hits.map((hit) => hit.bookId)).not.toContain(book.bookId);
  });

  it('reads a phrase in curly quotes as a phrase', async () => {
    expect((await search(reader.accessToken, '“barrels of pickled herring”')).hits.map((hit) => hit.bookId)).toContain(book.bookId);
    expect((await search(reader.accessToken, '“herring of pickled barrels”')).hits.map((hit) => hit.bookId)).not.toContain(book.bookId);
  });

  it('finds nothing for a misspelled stop word beside an exclusion, rather than every other passage', async () => {
    // "thenn" is one edit from "then", which the fixture has and which is a stop word.
    expect(await search(reader.accessToken, 'thenn -zeppelin')).toMatchObject({ total: 0, hits: [] });
  });

  it('suggests a spelling only from books the user can see', async () => {
    const hidden = await createLibraryWithFolder(ctx, { name: `text-search-hidden-${randomUUID()}` });
    await ctx.db.update(schema.libraries).set({ fullTextSearch: true }).where(eq(schema.libraries.id, hidden.libraryId));
    await indexBooks(hidden, `/hidden/${randomUUID()}`, 1, [
      'The informant was called Vantongeren, and Vantongeren talked. She misspelled quartermastre.',
    ]);

    expect((await search(ctx.adminToken, 'Vantongerin')).corrections).toEqual({ Vantongerin: ['vantongeren'] });
    const restricted = await search(reader.accessToken, 'Vantongerin');
    expect(restricted).toMatchObject({ corrections: {}, hits: [], total: 0 });
    // Spelled right, the hidden word reads as one that is in no book.
    expect(await search(reader.accessToken, 'Vantongeren')).toMatchObject({ corrections: {}, hits: [], total: 0 });
    // A misspelling that only a hidden book has is corrected as if that book were not there.
    expect((await search(reader.accessToken, 'quartermastre herring')).corrections).toEqual({ quartermastre: ['quartermaster'] });
  });

  it('corrects a typo that only looks like a form of another word under the rules of another language', async () => {
    const mixed = await createLibraryWithFolder(ctx, { name: `text-search-mixed-${randomUUID()}` });
    await ctx.db.update(schema.libraries).set({ fullTextSearch: true }).where(eq(schema.libraries.id, mixed.libraryId));
    // French reads "sevant" as a form of "sever", which would pass it off as a word the books use.
    const [bookId] = await indexBooks(mixed, `/mixed/${randomUUID()}`, 1, ['The servant refused to sever the mooring rope.']);
    await ctx.db.insert(schema.bookMetadata).values({ bookId, language: 'en' });

    const result = await search(ctx.adminToken, 'sevant mooring');
    expect(result.corrections).toEqual({ sevant: ['servant'] });
    expect(result.hits.map((hit) => hit.bookId)).toEqual([bookId]);
    // A real word the books only have in another form is still no typo.
    expect((await search(ctx.adminToken, 'refusing mooring')).corrections).toEqual({});
  });

  it('looks for no forms of a single letter, such as the one an apostrophe leaves', async () => {
    const forms = await ctx.app.get(TextSearchRepository).read((tx) =>
      ctx.app.get(TextSearchRepository).wordForms(
        tx,
        [
          { raw: 'd', lexeme: 'd' },
          { raw: 'barrel', lexeme: 'barrel' },
        ],
        ['english_stem', 'french_stem'],
      ),
    );
    expect(forms.map((word) => word.forms)).toEqual([[], ['barrels']]);
  });

  it('fills every page of a long result list and reports one total on all of them', async () => {
    const ids = await indexBooks(library, `/many/${randomUUID()}`, 230, Array(4).fill('A kumquat, and another kumquat.') as string[]);
    const pages = await Promise.all([0, 100, 200].map((offset) => search(reader.accessToken, 'kumquat', { offset, limit: 20 })));
    expect(pages.map((page) => [page.total, page.hits.length])).toEqual([
      [230, 20],
      [230, 20],
      [230, 20],
    ]);
    expect(new Set(pages.flatMap((page) => page.hits.map((hit) => hit.bookId))).size).toBe(60);
    await ctx.db.delete(schema.books).where(inArray(schema.books.id, ids));
  });

  it('reports the same total whatever page or page size is asked for', async () => {
    const prefix = `/totals/${randomUUID()}`;
    const strict = await indexBooks(library, `${prefix}/strict`, 25, ['A marmalade zeppelin over Trondheim.']);
    const loose = await indexBooks(library, `${prefix}/loose`, 40, ['A marmalade zeppelin over the harbour.']);
    const asked: Record<string, number>[] = [{ limit: 1 }, { limit: 20 }, { limit: 20, offset: 20 }, { limit: 50 }];
    const answers = await Promise.all(asked.map((params) => search(reader.accessToken, 'marmalade zeppelin Trondheim', params)));
    expect(answers.map((answer) => answer.total)).toEqual([25, 25, 25, 25]);
    expect(answers.map((answer) => answer.hits.length)).toEqual([1, 20, 5, 25]);
    await ctx.db.delete(schema.books).where(inArray(schema.books.id, [...strict, ...loose]));
  });

  it("lists as many of a book's passages as its result says match", async () => {
    const [id] = await indexBooks(library, `/passages/${randomUUID()}`, 1, [
      ...(Array(2).fill('An ocelot stole the samovar.') as string[]),
      ...(Array(6).fill('An ocelot slept.') as string[]),
    ]);
    const hit = (await search(reader.accessToken, 'ocelot samovar')).hits.find((candidate) => candidate.bookId === id);
    expect(hit?.matchCount).toBe(2);
    const passages = await search(reader.accessToken, 'ocelot samovar', { group: 'passage', bookId: id!, limit: 50 });
    expect(passages).toMatchObject({ total: 2 });
    expect(passages.hits.every((passage) => passage.snippet.includes('<mark>samovar</mark>'))).toBe(true);
    expect(passages.hits).toHaveLength(2);
    await ctx.db.delete(schema.books).where(eq(schema.books.id, id!));
  });

  it('takes a deleted book out of the index at the next check, its word counts included', async () => {
    const [id] = await indexBooks(library, `/deleted/${randomUUID()}`, 1, ['A quokka met another quokka on the quay.']);
    expect((await search(reader.accessToken, 'quokka')).total).toBe(1);
    await ctx.db.delete(schema.books).where(eq(schema.books.id, id!));
    expect((await search(reader.accessToken, 'quokka')).total).toBe(0);
    await reindex();
    expect(await ctx.db.select().from(schema.textSearchPassages).where(eq(schema.textSearchPassages.bookId, id!))).toEqual([]);
    expect(await wrongCounts()).toEqual([]);
  });

  it('does not read a missing book, and leaves it out of the progress until it is back', async () => {
    const [id] = await indexBooks(library, `/missing/${randomUUID()}`, 1, ['Never mind.']);
    await ctx.db.delete(schema.textSearchFiles).where(eq(schema.textSearchFiles.bookId, id!));
    await ctx.db.update(schema.books).set({ status: 'missing' }).where(eq(schema.books.id, id!));
    const repository = ctx.app.get(TextSearchIndexRepository);
    const files = async () => (await repository.libraryCounts()).find((counts) => counts.libraryId === library.libraryId)!.files;
    const waiting = async () => (await repository.staleFiles(1, 0, 500)).length;
    const [filesWhileMissing, waitingWhileMissing] = [await files(), await waiting()];
    await ctx.db.update(schema.books).set({ status: 'present' }).where(eq(schema.books.id, id!));
    expect([await files(), await waiting()]).toEqual([filesWhileMissing + 1, waitingWhileMissing + 1]);
    await ctx.db.delete(schema.books).where(eq(schema.books.id, id!));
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
    expect(status.libraries.find((entry) => entry.libraryId === library.libraryId)).toMatchObject({ files: 2, indexed: 2, failed: 0, queued: 0 });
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
