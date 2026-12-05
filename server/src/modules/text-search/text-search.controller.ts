import { Controller, Get, Query } from '@nestjs/common';
import { Permission, type TextSearchResponse, type TextSearchStatus } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { TextSearchQueryDto } from './dto/text-search-query.dto';
import { TextSearchService } from './text-search.service';

@Controller('search/text')
export class TextSearchController {
  constructor(private readonly textSearch: TextSearchService) {}

  @Get()
  search(@Query() dto: TextSearchQueryDto, @CurrentUser() user: RequestUser): Promise<TextSearchResponse> {
    return this.textSearch.search(user, dto);
  }

  @Get('status')
  @RequirePermission(Permission.ManageLibraries)
  status(@CurrentUser() user: RequestUser): Promise<TextSearchStatus> {
    return this.textSearch.status(user);
  }
}
