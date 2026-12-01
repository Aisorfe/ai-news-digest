require('reflect-metadata');
const { Module } = require('@nestjs/common');
const { ConfigModule } = require('@nestjs/config');
const { NestFactory } = require('@nestjs/core');
const { AuthModule } = require('../dist/auth/auth.module');
const { TopicsController } = require('../dist/topics/topics.controller');
const { TopicsService } = require('../dist/topics/topics.service');
const { TopicsRepository } = require('../dist/topics/topics.repository');
const {
  TopicQueryGenerator,
  MockTopicQueryGenerator,
} = require('../dist/topics/topic-query.generator');
const { request } = require('./users.helpers.cjs');

const configValues = {
  NODE_ENV: 'test',
  AUTH_MODE: 'mock',
  TOPIC_GENERATOR_MODE: 'mock',
  SEARCH_SOURCE: 'google_news_rss',
  SEARCH_SOURCE_PARAMS: '{}',
};

async function createTopicsApp(
  repository,
  generator = new MockTopicQueryGenerator(),
) {
  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        skipProcessEnv: true,
        load: [() => configValues],
      }),
      AuthModule,
    ],
    controllers: [TopicsController],
    providers: [
      TopicsService,
      { provide: TopicsRepository, useValue: repository },
      { provide: TopicQueryGenerator, useValue: generator },
    ],
  })(TestModule);
  const app = await NestFactory.create(TestModule, {
    logger: false,
    abortOnError: false,
  });
  await app.init();
  return app;
}
module.exports = { createTopicsApp, request, configValues };
