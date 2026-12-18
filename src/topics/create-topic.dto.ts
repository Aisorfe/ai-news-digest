import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

export class CreateTopicDto {
  text!: string;
  minArticleScore?: number;
  notificationsEnabled?: boolean;
}

export function parseCreateTopic(value: unknown): CreateTopicDto {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        !['text', 'minArticleScore', 'notificationsEnabled'].includes(key),
    ) ||
    !Object.hasOwn(value, 'text') ||
    !('text' in value) ||
    typeof value.text !== 'string' ||
    !value.text.trim()
  ) {
    throw new BadRequestException(
      'Body must contain a non-empty text string and may include minArticleScore and notificationsEnabled',
    );
  }
  return { text: value.text.trim(), ...parseTopicSettings(value) };
}

@Injectable()
export class CreateTopicPipe implements PipeTransform<unknown, CreateTopicDto> {
  transform(value: unknown): CreateTopicDto {
    return parseCreateTopic(value);
  }
}

@Injectable()
export class CreateTopicsPipe implements PipeTransform<
  unknown,
  CreateTopicDto[]
> {
  transform(value: unknown): CreateTopicDto[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 10) {
      throw new BadRequestException('Body must be an array of 1 to 10 topics');
    }
    return value.map(parseCreateTopic);
  }
}

function parseMinArticleScore(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 10
  ) {
    throw new BadRequestException(
      'minArticleScore must be an integer from 1 to 10',
    );
  }
  return value;
}

export type TopicSettings = Omit<CreateTopicDto, 'text'>;

function parseTopicSettings(value: object): TopicSettings {
  const settings: TopicSettings = {};
  if ('minArticleScore' in value) {
    settings.minArticleScore = parseMinArticleScore(value.minArticleScore);
  }
  if ('notificationsEnabled' in value) {
    if (typeof value.notificationsEnabled !== 'boolean') {
      throw new BadRequestException('notificationsEnabled must be a boolean');
    }
    settings.notificationsEnabled = value.notificationsEnabled;
  }
  return settings;
}

@Injectable()
export class UpdateTopicSettingsPipe implements PipeTransform<
  unknown,
  TopicSettings
> {
  transform(value: unknown): TopicSettings {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length === 0 ||
      Object.keys(value).some(
        (key) => !['minArticleScore', 'notificationsEnabled'].includes(key),
      )
    ) {
      throw new BadRequestException(
        'Body must contain minArticleScore or notificationsEnabled',
      );
    }
    return parseTopicSettings(value);
  }
}
