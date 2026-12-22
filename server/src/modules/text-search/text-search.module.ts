import { Module } from '@nestjs/common';

import { BookModule } from '../book/book.module';
import { JobsModule } from '../jobs/jobs.module';
import { LibraryModule } from '../library/library.module';
import { TextSearchOcrService } from './ocr/text-search-ocr.service';
import { TextIndexJobSource } from './text-index-job-source';
import { TextSearchIndexRepository } from './text-search-index.repository';
import { TextSearchIndexerService } from './text-search-indexer.service';
import { TextSearchController } from './text-search.controller';
import { TextSearchRepository } from './text-search.repository';
import { TextSearchService } from './text-search.service';

@Module({
  imports: [BookModule, JobsModule, LibraryModule],
  controllers: [TextSearchController],
  providers: [TextSearchRepository, TextSearchIndexRepository, TextSearchIndexerService, TextSearchOcrService, TextSearchService, TextIndexJobSource],
})
export class TextSearchModule {}
