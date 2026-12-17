import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

export class CreateTopicDto {
  text!: string;
  minArticleScore?: number;
}

export function parseCreateTopic(value: unknown): CreateTopicDto {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => key !== 'text' && key !== 'minArticleScore',
    ) ||
    !Object.hasOwn(value, 'text') ||
    !('text' in value) ||
    typeof value.text !== 'string' ||
    !value.text.trim()
  ) {
    throw new BadRequestException(
      'Body must contain a non-empty text string and may include minArticleScore',
    );
  }
  const text = value.text.trim();
  return Object.hasOwn(value, 'minArticleScore') && 'minArticleScore' in value
    ? { text, minArticleScore: parseMinArticleScore(value.minArticleScore) }
    : { text };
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

@Injectable()
export class UpdateTopicScorePipe implements PipeTransform<unknown, number> {
  transform(value: unknown): number {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length !== 1 ||
      !Object.hasOwn(value, 'minArticleScore') ||
      !('minArticleScore' in value)
    ) {
      throw new BadRequestException('Body must contain only minArticleScore');
    }
    return parseMinArticleScore(value.minArticleScore);
  }
}
