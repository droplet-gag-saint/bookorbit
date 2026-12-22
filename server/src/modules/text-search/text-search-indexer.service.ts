import { open } from 'fs/promises';

import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { TextSearchIndexRun } from '@bookorbit/types';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { NewTextSearchPassageRow } from '../../db/schema';
import { JobChangesService } from '../jobs/job-changes.service';
import { BookTextError } from '../story-guides/text/book-text.types';
import { BookTextTimeout } from '../story-guides/text/text-worker';
import { TEXT_SEARCH_INDEX_VERSION } from './indexing/book-passages';
import { readEpubPassagesInWorker } from './indexing/epub-passages';
import { readFoliatePassagesInWorker, type ReadPassages } from './indexing/foliate-passages';
import { pdfPassages, readPdfPassages } from './indexing/pdf-passages';
import { ReaderUnavailableError } from './indexing/read-errors';
import { FOLIATE_TEXT_FORMATS } from './text-search.constants';
import { TextSearchIndexRepository, type QueuedFile, type TextSearchFile } from './text-search-index.repository';

const EVENT = 'text_search.index';
/** The first check waits this long after boot, so it never competes with startup. */
const FIRST_RECONCILE_DELAY_MS = 60_000;
/** How often the index looks for files to add or drop, which also picks up a library just turned on. */
const RECONCILE_EVERY_MS = 2 * 60_000;
const RECONCILE_BATCH = 500;
/** A file that failed for a reason that may pass is read again after this long, doubling each time. */
const FIRST_RETRY_MS = 10 * 60_000;
const LONGEST_RETRY_MS = 24 * 60 * 60_000;
/** A slow disk can time a book out, but a book that times out this often is recorded as unreadable. */
const MAX_TIMEOUTS = 3;

type Outcome = 'indexed' | 'unreadable' | 'too-large' | 'scanned';

/** A pass through the queue: from the first file queued while idle until the queue is empty again. */
interface IndexRun {
  startedAt: Date;
  done: number;
  total: number;
  failed: number;
  current: TextSearchIndexRun['current'];
}

/** The last pass that finished, kept in memory for the Jobs area's History until the server restarts. */
export interface FinishedIndexRun {
  startedAt: Date;
  finishedAt: Date;
  done: number;
  failed: number;
}

/** A file waiting to be read again after a failure that says nothing about the book itself. */
interface Retry {
  libraryId: number;
  attempts: number;
  at: number;
}

/** How the index reads each kind of file; replaced in tests. */
export interface PassageReaders {
  epub(absolutePath: string): Promise<ReadPassages>;
  foliate(absolutePath: string): Promise<ReadPassages>;
  pdf(absolutePath: string): Promise<ReadPassages>;
  /** Whether the file can be read from its disk at all. */
  opens(absolutePath: string): Promise<boolean>;
}

async function fileOpens(absolutePath: string): Promise<boolean> {
  try {
    const file = await open(absolutePath, 'r');
    try {
      await file.read(Buffer.alloc(1), 0, 1, 0);
    } finally {
      await file.close();
    }
    return true;
  } catch {
    return false;
  }
}

/** Postgres refused the values themselves (class 22, data exception), so storing them again fails again. */
function refusedData(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('22')) return true;
  }
  return false;
}

function errorFields(error: unknown): string {
  const name = error instanceof Error ? error.name : 'Error';
  const message = error instanceof Error ? error.message : String(error);
  return `errorClass=${name} error="${sanitizeLogValue(message).slice(0, 200)}"`;
}

/**
 * Keeps the full-text index in step with the libraries that have it on. One file is read at a time,
 * at the lowest priority on the event loop. Files are queued when their books change and by a
 * reconcile every few minutes, which adds new and changed files and drops the ones whose library
 * turned full-text search off.
 */
@Injectable()
export class TextSearchIndexerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TextSearchIndexerService.name);
  private readonly queue: QueuedFile[] = [];
  /** File id to library id, for every file queued or being read. */
  private readonly queued = new Map<number, number>();
  private draining: Promise<void> | null = null;
  private reconciling: Promise<void> | null = null;
  private reconcileAgain = false;
  private run: IndexRun | null = null;
  private finished: FinishedIndexRun | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopListening: (() => void) | null = null;
  private stopped = false;
  /** Kept in memory: a restart tries every one of them again. */
  private readonly retries = new Map<number, Retry>();
  readers: PassageReaders = { epub: readEpubPassagesInWorker, foliate: readFoliatePassagesInWorker, pdf: readPdfPassages, opens: fileOpens };

  constructor(
    private readonly repository: TextSearchIndexRepository,
    private readonly bookChanges: BookChangesService,
    private readonly jobChanges: JobChangesService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.stopListening = this.bookChanges.listen((change) => {
      if ('bookIds' in change) void this.queueBooks(change.bookIds);
      // A library turned full-text search on or off, or books moved between libraries.
      else if ('libraryIds' in change) void this.reconcile();
    });
    this.schedule(FIRST_RECONCILE_DELAY_MS);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.stopListening?.();
    if (this.timer) clearTimeout(this.timer);
  }

  /** Files waiting to be read, counting the one being read. */
  get pending(): number {
    return this.queued.size;
  }

  /** Files waiting in each library, counting the one being read. */
  queuedByLibrary(): Map<number, number> {
    const counts = new Map<number, number>();
    for (const libraryId of this.queued.values()) counts.set(libraryId, (counts.get(libraryId) ?? 0) + 1);
    return counts;
  }

  /** Files in each library that could not be read for now and will be tried again. */
  retryingByLibrary(): Map<number, number> {
    const counts = new Map<number, number>();
    for (const { libraryId } of this.retries.values()) counts.set(libraryId, (counts.get(libraryId) ?? 0) + 1);
    return counts;
  }

  /** The pass running now; null while idle. */
  currentRun(): TextSearchIndexRun | null {
    const run = this.run;
    if (!run) return null;
    return { startedAt: run.startedAt.toISOString(), done: run.done, total: run.total, failed: run.failed, current: run.current };
  }

  /** The last pass that finished since the server started. */
  lastRun(): FinishedIndexRun | null {
    return this.finished;
  }

  enqueue(file: QueuedFile): void {
    if (this.stopped || this.queued.has(file.id)) return;
    this.queued.set(file.id, file.libraryId);
    this.queue.push(file);
    if (this.run) {
      this.run.total += 1;
    } else {
      this.run = { startedAt: new Date(), done: 0, total: 1, failed: 0, current: null };
      this.logger.log(`[${EVENT}.run] [start] - full-text indexing started`);
      this.jobChanges.notify({ type: 'text-index', ownerId: null, state: true });
    }
    this.draining ??= this.drain();
  }

  /** Resolves when nothing is queued or being read. */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  /**
   * Drops files that no longer belong and queues every new or changed one. Asked again while it runs,
   * it runs once more after, so a library turned on partway through a check is not missed.
   */
  reconcile(): Promise<void> {
    if (this.reconciling) {
      this.reconcileAgain = true;
      return this.reconciling;
    }
    const loop = async (): Promise<void> => {
      do {
        this.reconcileAgain = false;
        await this.runReconcile();
      } while (this.reconcileAgain && !this.stopped);
    };
    this.reconciling = loop().finally(() => {
      this.reconciling = null;
    });
    return this.reconciling;
  }

  /**
   * Reads one file and replaces its passages, or removes it from the index when it no longer belongs.
   * Says what became of it; null when it was removed rather than read. A failure that may pass leaves
   * what was indexed as it is and is tried again later.
   */
  async indexFile(fileId: number): Promise<Outcome | null> {
    const file = await this.repository.findFile(fileId);
    if (!file?.enabled) {
      await this.repository.removeFile(fileId);
      this.retries.delete(fileId);
      return null;
    }
    if (this.run) this.run.current = { libraryId: file.libraryId, bookId: file.bookId, title: file.title };
    const started = Date.now();
    let read: ReadPassages = { passages: [], words: 0, full: false };
    let outcome: Outcome = 'indexed';
    try {
      read = await this.readPassages(file);
      if (read.full) outcome = 'too-large';
      else if (read.scanned) outcome = 'scanned';
    } catch (error) {
      // A file past the reading limits is refused before any of it is read.
      outcome = error instanceof BookTextError && error.reason === 'too-large' ? 'too-large' : 'unreadable';
      const retry = outcome === 'unreadable' && (await this.mayPass(file, error));
      this.logger.warn(
        `[${EVENT}] [fail] fileId=${fileId} durationMs=${Date.now() - started} retry=${retry} ${errorFields(error)} - reading the book failed`,
      );
      if (retry) return this.retryLater(file);
    }
    const passages: NewTextSearchPassageRow[] = read.passages.map((passage) => ({ fileId, bookId: file.bookId, ...passage }));
    try {
      await this.repository.replaceFile(this.fileRow(file, outcome, passages.length, read), passages);
    } catch (error) {
      const refused = refusedData(error);
      this.logger.error(
        `[${EVENT}] [fail] fileId=${fileId} durationMs=${Date.now() - started} retry=${!refused} ${errorFields(error)} - storing the passages failed`,
      );
      if (!refused) return this.retryLater(file);
      outcome = 'unreadable';
      await this.repository.replaceFile(this.fileRow(file, outcome, 0), []);
    }
    this.retries.delete(fileId);
    this.logger.debug(
      `[${EVENT}] [end] fileId=${fileId} bookId=${file.bookId} durationMs=${Date.now() - started} outcome=${outcome} passages=${passages.length} - book indexed`,
    );
    return outcome;
  }

  /** One file's passages, read the way its format needs. */
  private async readPassages(file: TextSearchFile): Promise<ReadPassages> {
    if (file.format === 'pdf') {
      const read = await this.readers.pdf(file.absolutePath);
      const recognised = read.scanned ? await this.repository.ocrPages(file) : [];
      return recognised.length > 0 && recognised.length === read.pages ? { ...pdfPassages(recognised, false), pages: read.pages } : read;
    }
    if (file.format && FOLIATE_TEXT_FORMATS.has(file.format)) return await this.readers.foliate(file.absolutePath);
    return await this.readers.epub(file.absolutePath);
  }

  /** Whether a failed read may work later: the disk or the reader was at fault rather than the book. */
  private async mayPass(file: TextSearchFile, error: unknown): Promise<boolean> {
    if (error instanceof ReaderUnavailableError) return true;
    if (error instanceof BookTextTimeout && (this.retries.get(file.id)?.attempts ?? 0) + 1 < MAX_TIMEOUTS) return true;
    return !(await this.readers.opens(file.absolutePath));
  }

  private retryLater(file: TextSearchFile): Outcome {
    const attempts = (this.retries.get(file.id)?.attempts ?? 0) + 1;
    const wait = Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), LONGEST_RETRY_MS);
    this.retries.set(file.id, { libraryId: file.libraryId, attempts, at: Date.now() + wait });
    return 'unreadable';
  }

  private fileRow(file: TextSearchFile, outcome: Outcome, passages: number, read?: ReadPassages) {
    return {
      fileId: file.id,
      bookId: file.bookId,
      sizeBytes: file.sizeBytes,
      mtime: file.mtime,
      indexVersion: TEXT_SEARCH_INDEX_VERSION,
      outcome,
      pages: read?.pages ?? null,
      passages,
      words: outcome === 'unreadable' ? 0 : (read?.words ?? 0),
    };
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.reconcile().finally(() => this.schedule(RECONCILE_EVERY_MS));
    }, delayMs);
    this.timer.unref?.();
  }

  private async queueBooks(bookIds: readonly number[]): Promise<void> {
    try {
      // A metadata edit names its book too, so only files that actually changed are read again.
      const fileIds = await this.repository.fileIdsOfBooks(bookIds);
      for (const file of await this.repository.staleFiles(TEXT_SEARCH_INDEX_VERSION, 0, fileIds.length, fileIds)) this.enqueue(file);
    } catch (error) {
      this.logger.warn(`[${EVENT}] [fail] books=${bookIds.length} ${errorFields(error)} - queueing changed books failed`);
    }
  }

  private async runReconcile(): Promise<void> {
    const started = Date.now();
    try {
      let removed = 0;
      for (let after = 0; ;) {
        const ids = await this.repository.unwantedFileIds(after, RECONCILE_BATCH);
        if (ids.length === 0 || this.stopped) break;
        for (const id of ids) await this.repository.removeFile(id);
        removed += ids.length;
        after = ids[ids.length - 1];
      }
      let queued = 0;
      const forgotten = new Set(this.retries.keys());
      for (let after = 0; ;) {
        const files = await this.repository.staleFiles(TEXT_SEARCH_INDEX_VERSION, after, RECONCILE_BATCH);
        if (files.length === 0 || this.stopped) break;
        for (const file of files) {
          forgotten.delete(file.id);
          if ((this.retries.get(file.id)?.at ?? 0) > Date.now()) continue;
          this.enqueue(file);
          queued += 1;
        }
        after = files[files.length - 1]!.id;
      }
      // No longer waiting to be read: deleted, missing, or in a library that turned search off.
      if (!this.stopped) for (const id of forgotten) this.retries.delete(id);
      if (removed + queued > 0)
        this.logger.log(
          `[${EVENT}.reconcile] [end] durationMs=${Date.now() - started} removed=${removed} queued=${queued} - full-text index reconciled`,
        );
    } catch (error) {
      this.logger.warn(`[${EVENT}.reconcile] [fail] durationMs=${Date.now() - started} ${errorFields(error)} - reconcile stopped`);
    }
  }

  /**
   * Reads the queue until it is empty. Clears `draining` in the same turn as the last check of the
   * queue, so a file queued a moment later always starts a new drain instead of waiting behind one
   * that has already finished.
   */
  private async drain(): Promise<void> {
    // Lets `enqueue` store this promise before the loop can finish.
    await Promise.resolve();
    while (this.queue.length > 0 && !this.stopped) {
      const { id: fileId } = this.queue.shift()!;
      let outcome: Outcome | null;
      try {
        outcome = await this.indexFile(fileId);
      } catch (error) {
        outcome = 'unreadable';
        this.logger.error(`[${EVENT}] [fail] fileId=${fileId} ${errorFields(error)} - indexing failed`);
      } finally {
        this.queued.delete(fileId);
      }
      if (this.run) {
        this.run.done += 1;
        if (outcome === 'unreadable') this.run.failed += 1;
        this.jobChanges.notify({ type: 'text-index', ownerId: null, state: false });
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    this.draining = null;
    this.finishRun();
  }

  private finishRun(): void {
    const run = this.run;
    if (!run) return;
    this.run = null;
    const finishedAt = new Date();
    this.finished = { startedAt: run.startedAt, finishedAt, done: run.done, failed: run.failed };
    this.logger.log(
      `[${EVENT}.run] [end] files=${run.done} failed=${run.failed} durationMs=${finishedAt.getTime() - run.startedAt.getTime()} - full-text indexing finished`,
    );
    this.jobChanges.notify({ type: 'text-index', ownerId: null, state: true });
  }
}
