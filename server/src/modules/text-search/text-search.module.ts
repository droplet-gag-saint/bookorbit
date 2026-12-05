import { Module } from '@nestjs/common';

import { BookModule } from '../book/book.module';
import { JobsModule } from '../jobs/jobs.module';
import { LibraryModule } from '../library/library.module';
import { PositionConverterModule } from '../position-converter/position-converter.module';
import { TextIndexJobSource } from './text-index-job-source';
import { TextSearchIndexRepository } from './text-search-index.repository';
import { TextSearchIndexerService } from './text-search-indexer.service';
import { TextSearchController } from './text-search.controller';
import { TextSearchRepository } from './text-search.repository';
import { TextSearchService } from './text-search.service';

@Module({
  imports: [BookModule, JobsModule, LibraryModule, PositionConverterModule],
  controllers: [TextSearchController],
  providers: [TextSearchRepository, TextSearchIndexRepository, TextSearchIndexerService, TextSearchService, TextIndexJobSource],
})
export class TextSearchModule {}
