import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import {
  EventsRepository,
  FeedSort,
  type FeedCursor,
} from './events.repository';

@Controller('users/me/feed')
@UseGuards(AuthGuard)
export class FeedController {
  constructor(private readonly events: EventsRepository) {}

  @Post('read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { eventIds?: unknown } | undefined,
  ) {
    const eventIds = body?.eventIds;
    if (
      !Array.isArray(eventIds) ||
      eventIds.length < 1 ||
      eventIds.length > 50 ||
      !eventIds.every(
        (id) =>
          typeof id === 'string' &&
          /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
      )
    ) {
      throw new BadRequestException('eventIds must contain 1 to 50 UUIDs');
    }

    await this.events.markRead(user, {
      eventIds: [...new Set<string>(eventIds)],
    });
  }

  @Post('topics/:topicId/read')
  @HttpCode(HttpStatus.OK)
  async markTopicRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('topicId', ParseUUIDPipe) topicId: string,
  ) {
    const eventIds = await this.events.markRead(user, { topicId });
    return { eventIds };
  }

  @Post('read/all')
  @HttpCode(HttpStatus.OK)
  async markAllRead(@CurrentUser() user: AuthenticatedUser) {
    const eventIds = await this.events.markRead(user, { all: true });
    return { eventIds };
  }

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query('topicId', new ParseUUIDPipe({ optional: true })) topicId?: string,
    @Query('sort', new ParseEnumPipe(FeedSort, { optional: true }))
    sort?: FeedSort,
  ) {
    return this.events.listFeed(user, topicId, sort);
  }

  @Get('sidebar')
  sidebar(@CurrentUser() user: AuthenticatedUser) {
    return this.events.listFeed(user, undefined, undefined, { sidebar: true });
  }

  @Get('page')
  page(
    @CurrentUser() user: AuthenticatedUser,
    @Query('topicId', new ParseUUIDPipe({ optional: true })) topicId?: string,
    @Query('sort', new ParseEnumPipe(FeedSort, { optional: true }))
    sort?: FeedSort,
    @Query('cursor') token?: string,
    @Query('hotOnly') hotOnly?: string,
    @Query('limit') size?: string,
  ) {
    const limit = size === undefined ? 30 : Number(size);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new BadRequestException('limit must be between 1 and 100');
    let cursor: FeedCursor | undefined;
    if (token !== undefined) {
      try {
        if (
          typeof token !== 'string' ||
          token.length > 512 ||
          !/^[\w-]+$/.test(token)
        )
          throw new Error();
        const value = JSON.parse(
          Buffer.from(token, 'base64url').toString('utf8'),
        );
        const numeric = (item: unknown) =>
          typeof item === 'string' && /^-?\d+(?:\.\d+)?$/.test(item);
        if (
          !numeric(value.rank) ||
          !numeric(value.updated) ||
          typeof value.id !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.id)
        )
          throw new Error();
        cursor = value;
      } catch {
        throw new BadRequestException('Invalid feed cursor');
      }
    }
    return this.events.listFeed(user, topicId, sort, {
      limit,
      cursor,
      hotOnly: hotOnly === 'true',
    });
  }
}
