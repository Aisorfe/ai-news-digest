import {
  Controller,
  Get,
  ParseEnumPipe,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { EventsRepository, FeedSort } from './events.repository';

@Controller('users/me/feed')
@UseGuards(AuthGuard)
export class FeedController {
  constructor(private readonly events: EventsRepository) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query('topicId', new ParseUUIDPipe({ optional: true })) topicId?: string,
    @Query('sort', new ParseEnumPipe(FeedSort, { optional: true }))
    sort?: FeedSort,
  ) {
    return this.events.listFeed(user, topicId, sort);
  }
}
