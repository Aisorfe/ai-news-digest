import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { UpdateUserDto, UpdateUserPipe } from './update-user.dto';
import { CurrentUser, AuthGuard } from '../auth/auth';
import { UsersService } from './users.service';
import type { AuthenticatedIdentity } from './users.types';

@Controller('users')
@UseGuards(AuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  getMe(@CurrentUser() identity: AuthenticatedIdentity) {
    return this.users.getMe(identity);
  }

  @Post('me')
  @HttpCode(200)
  ensureMe(@CurrentUser() identity: AuthenticatedIdentity) {
    return this.users.getMe(identity);
  }

  @Patch('me')
  updateMe(
    @CurrentUser() identity: AuthenticatedIdentity,
    @Body(UpdateUserPipe) body: UpdateUserDto,
  ) {
    return this.users.updateMe(identity, body);
  }
}
