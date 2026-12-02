import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth';
import { EventsRepository } from './events.repository';

@Controller('events')
@UseGuards(AuthGuard)
export class EventsController {
  constructor(private readonly events: EventsRepository) {}

  @Get()
  list() {
    return this.events.list();
  }
}
