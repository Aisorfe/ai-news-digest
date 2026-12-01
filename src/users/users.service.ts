import { Injectable } from '@nestjs/common';
import { parseUpdateUser } from './update-user.dto';
import { validateIdentity } from '../auth/auth';
import { UsersRepository } from './users.repository';
import type {
  AuthenticatedIdentity,
  UserProfile,
  SummaryLength,
} from './users.types';

@Injectable()
export class UsersService {
  constructor(private readonly repository: UsersRepository) {}

  getMe(identity: AuthenticatedIdentity): Promise<UserProfile> {
    return this.save(validateIdentity(identity));
  }

  updateMe(
    identity: AuthenticatedIdentity,
    body: unknown,
  ): Promise<UserProfile> {
    const current = validateIdentity(identity);
    const { summaryLength } = parseUpdateUser(body);
    return this.save(current, summaryLength);
  }

  private async save(
    identity: AuthenticatedIdentity,
    summaryLength?: SummaryLength,
  ): Promise<UserProfile> {
    const user = await this.repository.upsert(identity, summaryLength);
    return {
      id: user.id,
      email: user.email,
      summaryLength: user.summaryLength as SummaryLength,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
