import {
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { validateIdentity } from '../auth/auth';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import {
  parseCreateTopic,
  type CreateTopicDto,
  type TopicSettings,
} from './create-topic.dto';
import { TopicsRepository } from './topics.repository';
import { validateTopicsConfig } from './topics.config';
import type { TopicResponse } from './topics.types';

@Injectable()
export class TopicsService {
  private readonly logger = new Logger(TopicsService.name);
  private readonly mode: string;
  constructor(
    private readonly repository: TopicsRepository,
    config: ConfigService,
  ) {
    const settings = validateTopicsConfig({
      NODE_ENV: config.get('NODE_ENV'),
      TOPIC_GENERATOR_MODE: config.get('TOPIC_GENERATOR_MODE'),
      SEARCH_SOURCE: config.get('SEARCH_SOURCE'),
      SEARCH_SOURCE_PARAMS: config.get('SEARCH_SOURCE_PARAMS'),
      ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
      ROUTERAI_MODEL: config.get('ROUTERAI_MODEL'),
      ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
    });
    this.mode = settings.TOPIC_GENERATOR_MODE;
  }

  async list(identity: AuthenticatedUser): Promise<TopicResponse[]> {
    const topics = await this.repository.list(validateIdentity(identity));
    return topics.map((topic) => this.topicResponse(topic));
  }

  async remove(identity: AuthenticatedUser, topicId: string): Promise<void> {
    await this.repository.removeSubscription(
      validateIdentity(identity),
      topicId,
    );
  }

  async updateSettings(
    identity: AuthenticatedUser,
    topicId: string,
    settings: TopicSettings,
  ): Promise<TopicResponse> {
    const topic = await this.repository.updateSettings(
      validateIdentity(identity),
      topicId,
      settings,
    );
    if (!topic) throw new NotFoundException('Topic not found');
    return this.topicResponse(topic);
  }

  async create(identity: AuthenticatedUser, body: unknown) {
    const current = validateIdentity(identity);
    const { text, minArticleScore, notificationsEnabled } =
      parseCreateTopic(body);
    const user = await this.repository.findUser(current);
    if (!user) throw new NotFoundException('Local user profile not found');
    const existing = await this.repository.findExisting(user.id, text);
    if (existing) return this.response(existing, false);

    if (this.mode === 'disabled')
      throw new ServiceUnavailableException(
        'Topic query generator is not configured',
      );
    const result = await this.repository.create(
      user.id,
      text,
      minArticleScore,
      notificationsEnabled,
    );
    return this.response(result.topic, result.created);
  }

  async retry(identity: AuthenticatedUser, topicId: string) {
    const topic = await this.repository.retry(
      validateIdentity(identity),
      topicId,
    );
    if (!topic) throw new NotFoundException('Topic not found');
    return this.topicResponse(topic);
  }

  async createBatch(identity: AuthenticatedUser, topics: CreateTopicDto[]) {
    const results = [];
    for (const body of topics) {
      try {
        const result = await this.create(identity, body);
        results.push({ status: result.created ? 201 : 200, ...result });
      } catch (error) {
        if (!(error instanceof HttpException)) {
          this.logger.error('Batch topic creation failed', error);
        }
        results.push({
          status: error instanceof HttpException ? error.getStatus() : 500,
          text: body.text,
          error:
            error instanceof HttpException
              ? error.message
              : 'Topic creation failed',
        });
      }
    }
    return results;
  }

  private response(
    topic: Omit<TopicResponse, 'createdAt'> & { createdAt: Date },
    created: boolean,
  ): { created: boolean; topic: TopicResponse } {
    return {
      created,
      topic: this.topicResponse(topic),
    };
  }

  private topicResponse(
    topic: Omit<TopicResponse, 'createdAt'> & { createdAt: Date },
  ): TopicResponse {
    return { ...topic, createdAt: topic.createdAt.toISOString() };
  }
}
