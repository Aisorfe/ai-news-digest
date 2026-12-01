import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import type { SummaryLength } from './users.types';

export class UpdateUserDto {
  summaryLength!: SummaryLength;
}

export function parseUpdateUser(value: unknown): UpdateUserDto {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, 'summaryLength') ||
    !('summaryLength' in value) ||
    !['short', 'standard'].includes(value.summaryLength as string)
  ) {
    throw new BadRequestException(
      'Body must contain only summaryLength with value short or standard',
    );
  }

  return { summaryLength: value.summaryLength as SummaryLength };
}

@Injectable()
export class UpdateUserPipe implements PipeTransform<unknown, UpdateUserDto> {
  transform(value: unknown): UpdateUserDto {
    return parseUpdateUser(value);
  }
}
