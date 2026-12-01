import { Body, Controller, Post, Res, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { CreateTopicDto, CreateTopicPipe } from './create-topic.dto';
import { TopicsService } from './topics.service';

@Controller('users/me/topics')
@UseGuards(AuthGuard)
export class TopicsController {
  constructor(private readonly topics: TopicsService) {}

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
}
