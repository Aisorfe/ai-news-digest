import {
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

export abstract class TopicQueryGenerator {
  abstract generate(text: string, signal?: AbortSignal): Promise<unknown>;
}

export const MOCK_TOPIC_TEXT = 'Crime news in Utah';
export const MOCK_TOPIC_PLAN = {
  matchCriteria: {
    description:
      'News about specific crimes, criminal investigations, arrests, prosecutions and criminal court decisions in Utah, United States.',
    required: [
      'The event concerns a crime, criminal investigation or criminal justice proceeding.',
      'The crime or proceeding took place in Utah or directly concerns a crime committed in Utah.',
    ],
    significance: [
      'Serious crimes or incidents affecting public safety.',
      'Arrests, charges, and other substantive developments in criminal investigations.',
      'Verdicts, sentences, and significant criminal court decisions.',
    ],
    exclude: [
      'Events outside Utah without a direct connection to a crime in Utah.',
      'Fictional crime, entertainment, general politics and opinion without a specific criminal event.',
    ],
  },
  queries: [
    { text: 'Utah crime news' },
    { text: 'Utah criminal investigations' },
    { text: 'Salt Lake City crime reports' },
    { text: 'Utah homicide investigation' },
    { text: 'Utah federal criminal prosecution' },
  ],
};

export class MockTopicQueryGenerator extends TopicQueryGenerator {
  async generate(text: string): Promise<unknown> {
    if (text.toLowerCase() !== MOCK_TOPIC_TEXT.toLowerCase()) {
      throw new UnprocessableEntityException(
        `Mock generator supports only: ${MOCK_TOPIC_TEXT}`,
      );
    }
    return structuredClone(MOCK_TOPIC_PLAN);
  }
}

export class UnconfiguredTopicQueryGenerator extends TopicQueryGenerator {
  async generate(): Promise<unknown> {
    throw new ServiceUnavailableException(
      'Topic query generator is not configured',
    );
  }
}
