import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service';
import { trackLlmCall } from '../../llm/llm-usage';
import { EmbeddingClient } from '../../llm/embedding-client';
import { readRouterAiEmbeddingConfig } from '../../llm/routerai.config';
import { RouterAiEmbeddingClient } from '../../llm/routerai-embedding.client';

export const ARTICLE_EMBEDDING_DIMENSIONS = 1024;

@Injectable()
export class ArticleSummaryEmbedder {
  private readonly logger = new Logger(ArticleSummaryEmbedder.name);
  readonly model: string;
  private readonly client: EmbeddingClient;

  constructor(
    config: ConfigService,
    @Optional() client?: EmbeddingClient,
    @Optional()
    @Inject(DatabaseService)
    private readonly database?: Pick<DatabaseService, 'db'>,
  ) {
    this.model = readRouterAiEmbeddingConfig({
      ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
      ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
      ROUTERAI_EMBEDDING_MODEL: config.get('ROUTERAI_EMBEDDING_MODEL'),
    }).embeddingModel;
    this.client = client ?? new RouterAiEmbeddingClient(config);
  }

  embed(summary: string) {
    return trackLlmCall(
      this.logger,
      this.database?.db,
      'embedding',
      (onCompletion) =>
        this.client.embed(
          {
            input: summary,
            model: this.model,
            dimensions: ARTICLE_EMBEDDING_DIMENSIONS,
          },
          onCompletion,
        ),
    );
  }
}
