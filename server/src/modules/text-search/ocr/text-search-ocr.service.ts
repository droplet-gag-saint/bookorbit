import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { access } from 'fs/promises';
import { setTimeout as sleep } from 'timers/promises';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { textSearchOcrConfig } from '../../../config/config';
import { TextSearchIndexRepository, type ScannedFile } from '../text-search-index.repository';
import { TextSearchIndexerService } from '../text-search-indexer.service';
import { installedOcrLanguages, readPageByOcr } from './ocr-page';

const EVENT = 'text_search.ocr';
const FIRST_CHECK_DELAY_MS = 2 * 60_000;
const CHECK_EVERY_MS = 5 * 60_000;

/**
 * Reads scanned PDFs with Tesseract when `TEXT_SEARCH_OCR_LANGUAGES` is set: one page at a time, resting
 * between pages. Every page is stored as soon as it is read, so a restart carries on from the next one,
 * and the book is indexed once it has them all.
 */
@Injectable()
export class TextSearchOcrService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TextSearchOcrService.name);
  private readonly stop = new AbortController();
  readPage = readPageByOcr;

  constructor(
    @Inject(textSearchOcrConfig.KEY) private readonly config: ConfigType<typeof textSearchOcrConfig>,
    private readonly repository: TextSearchIndexRepository,
    private readonly indexer: TextSearchIndexerService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test' || !this.config.languages) return;
    void this.loop();
  }

  onModuleDestroy(): void {
    this.stop.abort();
  }

  /** Reads every page still missing from the next scanned book. False when there is none. */
  async readNextBook(): Promise<boolean> {
    // Books that already have text come first.
    await this.indexer.idle();
    const file = await this.repository.nextScannedFile();
    if (!file) return false;
    const started = Date.now();
    const missing = await this.repository.missingOcrPages(file);
    this.logger.log(`[${EVENT}] [start] fileId=${file.id} pages=${file.pages} missing=${missing.length} - reading a scanned book`);
    for (const page of missing) {
      const pageStarted = Date.now();
      await this.repository.saveOcrPage(file, page, await this.pageText(file, page));
      const worked = Date.now() - pageStarted;
      await this.rest((worked * (100 - this.config.loadPercent)) / this.config.loadPercent);
    }
    this.logger.log(`[${EVENT}] [end] fileId=${file.id} durationMs=${Date.now() - started} pages=${missing.length} - scanned book read`);
    // Still a scan, or put off by the indexer: left for the next check rather than tried in a loop.
    return (await this.indexer.indexFile(file.id)) === 'indexed';
  }

  /** A page that cannot be read counts as empty, so one bad page never holds up the rest. */
  private async pageText(file: ScannedFile, page: number): Promise<string> {
    try {
      return await this.readPage(file.absolutePath, page, this.config.languages, this.stop.signal);
    } catch (error) {
      if (this.stop.signal.aborted) throw error;
      // A disk that is away is not a bad page: stop here, and carry on from this page later.
      await access(file.absolutePath);
      this.logger.warn(`[${EVENT}] [fail] fileId=${file.id} page=${page} ${describe(error)} - page left empty`);
      return '';
    }
  }

  private async loop(): Promise<void> {
    const installed = await installedOcrLanguages(this.stop.signal);
    const lacking = this.config.languages.split('+').filter((language) => !installed.includes(language));
    if (lacking.length > 0) {
      this.logger.warn(
        `[${EVENT}] [fail] missing="${lacking.join(',')}" - Tesseract or its language data is not installed, scanned books stay unread`,
      );
      return;
    }
    let wait = FIRST_CHECK_DELAY_MS;
    while (!this.stop.signal.aborted) {
      try {
        await this.rest(wait);
        while (await this.readNextBook());
      } catch (error) {
        if (this.stop.signal.aborted) return;
        this.logger.warn(`[${EVENT}] [fail] ${describe(error)} - reading scanned books stopped until the next check`);
      }
      wait = CHECK_EVERY_MS;
    }
  }

  private async rest(ms: number): Promise<void> {
    await sleep(ms, undefined, { signal: this.stop.signal, ref: false });
  }
}

function describe(error: unknown): string {
  const name = error instanceof Error ? error.name : 'Error';
  return `errorClass=${name} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error)).slice(0, 200)}"`;
}
