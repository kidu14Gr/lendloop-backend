import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { communityPermissionsFor, Permission } from '../auth/permissions.js';
import { communityIdParam } from './communities.schemas.js';
import {
  type ApplyInput,
  applySchema,
  type ChangeRoleInput,
  changeRoleSchema,
  confirmUploadSchema,
  type ListMembershipsQuery,
  listMembershipsQuerySchema,
  proofUploadRequestSchema,
  type ReasonInput,
  reasonSchema,
} from './memberships.schemas.js';
import { MembershipsService } from './memberships.service.js';

const membershipIdParam = z.uuid();

@ApiTags('memberships')
@ApiBearerAuth()
@Controller('communities/:communityId/memberships')
export class MembershipsController {
  constructor(private readonly memberships: MembershipsService) {}

  // ── Applicant (any signed-in user) ──

  @Post()
  @ApiOperation({
    summary: 'Apply to join',
    description:
      'Creates a PENDING membership for admin review. Re-applying is allowed after REJECTED or LEFT.',
  })
  apply(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Body({ schema: applySchema }) body: ApplyInput,
  ) {
    return this.memberships.apply(user.id, communityId, body);
  }

  @Get('me')
  @ApiOperation({ summary: 'My membership / application status' })
  mine(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
  ) {
    return this.memberships.getMine(user.id, communityId);
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Leave the community or withdraw my application' })
  leave(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
  ): Promise<void> {
    return this.memberships.leave(user.id, communityId);
  }

  @Post('me/proof/upload-url')
  @ApiOperation({
    summary: 'Proof of residence, step 1: get a signed upload URL',
    description:
      'Optional document (photo or PDF, max 10 MB) shown only to community admins. PUT the file to `url` with the returned `headers`, then confirm.',
  })
  requestProofUpload(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Body({ schema: proofUploadRequestSchema })
    body: z.infer<typeof proofUploadRequestSchema>,
  ) {
    return this.memberships.requestProofUpload(user.id, communityId, body);
  }

  @Post('me/proof')
  @ApiOperation({
    summary: 'Proof of residence, step 2: attach the uploaded file',
  })
  confirmProof(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Body({ schema: confirmUploadSchema })
    body: z.infer<typeof confirmUploadSchema>,
  ) {
    return this.memberships.confirmProof(user.id, communityId, body.key);
  }

  // ── Moderators / admins ──

  @Get()
  @RequirePermissions(Permission.MEMBERS_READ)
  @ApiOperation({
    summary: 'List members and applications',
    description:
      'Filter with `status=PENDING` for the approval queue. Contact details and address are included only for admins.',
  })
  list(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Query({ schema: listMembershipsQuerySchema }) query: ListMembershipsQuery,
  ) {
    const canApprove = communityPermissionsFor(
      user.platformRole,
      req.membership ?? null,
    ).includes(Permission.MEMBERS_APPROVE);
    return this.memberships.list(communityId, query, canApprove);
  }

  @Post(':membershipId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MEMBERS_APPROVE)
  @ApiOperation({ summary: 'Approve an application' })
  approve(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Param('membershipId', { schema: membershipIdParam }) id: string,
  ) {
    return this.memberships.review(user.id, communityId, id, 'approve');
  }

  @Post(':membershipId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MEMBERS_APPROVE)
  @ApiOperation({
    summary: 'Reject an application (optional reason shown to the applicant)',
  })
  reject(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Param('membershipId', { schema: membershipIdParam }) id: string,
    @Body({ schema: reasonSchema }) body: ReasonInput,
  ) {
    return this.memberships.review(
      user.id,
      communityId,
      id,
      'reject',
      body.reason,
    );
  }

  @Post(':membershipId/suspend')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MEMBERS_MANAGE)
  @ApiOperation({ summary: 'Suspend an active member' })
  suspend(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Param('membershipId', { schema: membershipIdParam }) id: string,
    @Body({ schema: reasonSchema }) body: ReasonInput,
  ) {
    return this.memberships.review(
      user.id,
      communityId,
      id,
      'suspend',
      body.reason,
    );
  }

  @Post(':membershipId/reinstate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MEMBERS_MANAGE)
  @ApiOperation({ summary: 'Reinstate a suspended member' })
  reinstate(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Param('membershipId', { schema: membershipIdParam }) id: string,
  ) {
    return this.memberships.review(user.id, communityId, id, 'reinstate');
  }

  @Patch(':membershipId/role')
  @RequirePermissions(Permission.MEMBERS_MANAGE)
  @ApiOperation({ summary: "Change an active member's role" })
  changeRole(
    @CurrentUser() user: User,
    @Param('communityId', { schema: communityIdParam }) communityId: string,
    @Param('membershipId', { schema: membershipIdParam }) id: string,
    @Body({ schema: changeRoleSchema }) body: ChangeRoleInput,
  ) {
    return this.memberships.changeRole(user.id, communityId, id, body.role);
  }
}
