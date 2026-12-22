import { Inject, Injectable, Logger } from '@nestjs/common';
import { stat } from 'fs/promises';
import { eq } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as unzipper from 'unzipper';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookFiles } from '../../db/schema';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { loadChapterFromZip, readEpubSpine, type EpubSpine } from './epub-zip';
import type { ChapterDocument } from './position-converter.core';

export { loadChapterFromZip, readEpubSpine, type EpubSpine } from './epub-zip';

type Db = NodePgDatabase<typeof schema>;

const EVENT = 'position_converter.epub_dom';
const CHAPTER_CACHE_MAX = 12;
const SPINE_CACHE_MAX = 24;

interface SpineCacheEntry {
  absolutePath: string;
  format: string;
  mtimeMs: number;
  spine: EpubSpine;
}

function versionOf(entry: SpineCacheEntry): string {
  return `${entry.format}:${entry.mtimeMs}:${entry.absolutePath}`;
}

@Injectable()
export class EpubDomService {
  private readonly logger = new Logger(EpubDomService.name);
  private readonly spineCache = new Map<number, SpineCacheEntry>();
  private readonly chapterCache = new Map<string, ChapterDocument>();

  constructor(@Inject(DB) private readonly db: Db) {}

  async getChapterCount(bookFileId: number): Promise<number | null> {
    const entry = await this.getSpineEntry(bookFileId);
    return entry ? entry.spine.hrefs.length : null;
  }

  async getSpineHrefs(bookFileId: number): Promise<string[] | null> {
    const entry = await this.getSpineEntry(bookFileId);
    return entry ? entry.spine.hrefs : null;
  }

  /** Identifies the file's current contents, so a cache derived from them can tell when it is stale. */
  async getFileVersion(bookFileId: number): Promise<string | null> {
    const entry = await this.getSpineEntry(bookFileId);
    return entry ? versionOf(entry) : null;
  }

  /**
   * Reads the collapsed text of every spine document in one pass over the archive, in spine order.
   * Stops once `maxChars` have been read, so an enormous file cannot exhaust memory.
   */
  async readChapterTexts(
    bookFileId: number,
    maxChars = Number.POSITIVE_INFINITY,
  ): Promise<{ version: string; chapters: Array<{ chapterIndex: number; text: string }> } | null> {
    const entry = await this.getSpineEntry(bookFileId);
    if (!entry) return null;

    try {
      const zip = await unzipper.Open.file(entry.absolutePath);
      const chapters: Array<{ chapterIndex: number; text: string }> = [];
      let total = 0;
      for (const [chapterIndex, href] of entry.spine.hrefs.entries()) {
        if (total >= maxChars) break;
        const doc = await loadChapterFromZip(zip, href, entry.format === 'kepub');
        if (!doc) continue;
        chapters.push({ chapterIndex, text: doc.index.collapsed });
        total += doc.index.collapsed.length;
      }
      return { version: versionOf(entry), chapters };
    } catch (error) {
      this.logFail(bookFileId, error);
      return null;
    }
  }

  async getChapter(bookFileId: number, chapterIndex: number): Promise<ChapterDocument | null> {
    const entry = await this.getSpineEntry(bookFileId);
    if (!entry) return null;
    const href = entry.spine.hrefs[chapterIndex];
    if (href == null) return null;

    const cacheKey = `${bookFileId}:${entry.format}:${entry.mtimeMs}:${chapterIndex}`;
    const cached = this.chapterCache.get(cacheKey);
    if (cached) {
      this.chapterCache.delete(cacheKey);
      this.chapterCache.set(cacheKey, cached);
      return cached;
    }

    try {
      const zip = await unzipper.Open.file(entry.absolutePath);
      const doc = await loadChapterFromZip(zip, href, entry.format === 'kepub');
      if (!doc) return null;
      this.chapterCache.set(cacheKey, doc);
      while (this.chapterCache.size > CHAPTER_CACHE_MAX) {
        const oldest = this.chapterCache.keys().next().value as string;
        this.chapterCache.delete(oldest);
      }
      return doc;
    } catch (error) {
      this.logFail(bookFileId, error);
      return null;
    }
  }

  private async getSpineEntry(bookFileId: number): Promise<SpineCacheEntry | null> {
    const [file] = await this.db
      .select({ absolutePath: bookFiles.absolutePath, format: bookFiles.format })
      .from(bookFiles)
      .where(eq(bookFiles.id, bookFileId))
      .limit(1);
    if (!file || (file.format !== 'epub' && file.format !== 'kepub')) return null;

    let mtimeMs: number;
    try {
      mtimeMs = (await stat(file.absolutePath)).mtimeMs;
    } catch (error) {
      this.logFail(bookFileId, error);
      return null;
    }

    const cached = this.spineCache.get(bookFileId);
    if (cached && cached.absolutePath === file.absolutePath && cached.format === file.format && cached.mtimeMs === mtimeMs) return cached;

    try {
      const zip = await unzipper.Open.file(file.absolutePath);
      const spine = await readEpubSpine(zip);
      const entry: SpineCacheEntry = { absolutePath: file.absolutePath, format: file.format, mtimeMs, spine };
      this.spineCache.set(bookFileId, entry);
      while (this.spineCache.size > SPINE_CACHE_MAX) {
        const oldest = this.spineCache.keys().next().value as number;
        this.spineCache.delete(oldest);
      }
      return entry;
    } catch (error) {
      this.logFail(bookFileId, error);
      return null;
    }
  }

  private logFail(bookFileId: number, error: unknown): void {
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    this.logger.warn(
      `[${EVENT}] [fail] bookFileId=${bookFileId} errorClass=${errorClass} error="${sanitizeLogValue(
        error instanceof Error ? error.message : 'unknown error',
      )}" - epub chapter load failed`,
    );
  }
}
