import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

export class CreateTopicDto {
  text!: string;
}

export function parseCreateTopic(value: unknown): CreateTopicDto {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, 'text') ||
    !('text' in value) ||
    typeof value.text !== 'string' ||
    !value.text.trim()
  ) {
    throw new BadRequestException(
      'Body must contain only a non-empty text string',
    );
  }
  return { text: value.text.trim() };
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
