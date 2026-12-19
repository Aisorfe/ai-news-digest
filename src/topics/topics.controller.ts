import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import {
  CreateTopicDto,
  CreateTopicPipe,
  CreateTopicsPipe,
  UpdateTopicSettingsPipe,
  type TopicSettings,
} from './create-topic.dto';
import { TopicsService } from './topics.service';

@Controller('users/me/topics')
@UseGuards(AuthGuard)
export class TopicsController {
  constructor(private readonly topics: TopicsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.topics.list(user);
  }

  @Patch(':topicId')
  updateSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Param('topicId', ParseUUIDPipe) topicId: string,
    @Body(UpdateTopicSettingsPipe) settings: TopicSettings,
  ) {
    return this.topics.updateSettings(user, topicId, settings);
  }

  @Delete(':topicId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('topicId', ParseUUIDPipe) topicId: string,
  ): Promise<void> {
    await this.topics.remove(user, topicId);
  }

  @Post()
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(CreateTopicPipe) body: CreateTopicDto,
    @Res({ passthrough: true }) response: { status(code: number): unknown },
  ) {
    const result = await this.topics.create(user, body);
    response.status(result.created ? 201 : 200);
    return result.topic;
  }

  @Post(':topicId/retry')
  @HttpCode(200)
  retry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('topicId', ParseUUIDPipe) topicId: string,
  ) {
    return this.topics.retry(user, topicId);
  }

  @Post('batch')
  @HttpCode(200)
  createBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body(CreateTopicsPipe) body: CreateTopicDto[],
  ) {
    return this.topics.createBatch(user, body);
  }
}
