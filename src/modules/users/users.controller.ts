import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { type UpdateMeInput, updateMeSchema } from './users.schemas.js';
import { UsersService } from './users.service.js';

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({
    summary: 'Current user',
    description:
      'Profile, memberships and permissions (platform-wide and per community). ' +
      'The first call after sign-up creates the account.',
  })
  me(@CurrentUser() user: User) {
    return this.users.getMe(user.id);
  }

  @Patch()
  @ApiOperation({ summary: 'Update display name, bio or saved language' })
  async update(
    @CurrentUser() user: User,
    @Body({ schema: updateMeSchema }) body: UpdateMeInput,
  ) {
    await this.users.updateProfile(user.id, body);
    return this.users.getMe(user.id);
  }
}
