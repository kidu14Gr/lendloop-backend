import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { ChatService } from './chat.service.js';

const uuid = z.uuid();
const limit = z.coerce.number().int().min(1).max(100).default(30);

const inboxQuerySchema = z.object({
  limit,
  /** `nextCursor` from the previous page. */
  cursor: z.string().max(100).optional(),
});

const messagesQuerySchema = z.object({
  limit,
  /** Message id: returns older messages. */
  before: z.uuid().optional(),
});

const sendSchema = z.strictObject({
  body: z.string().trim().min(1).max(4000),
});

@ApiTags('chat')
@ApiBearerAuth()
@Controller()
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get('conversations')
  @ApiOperation({ summary: 'My conversations (inbox), latest activity first' })
  list(
    @CurrentUser() user: User,
    @Query({ schema: inboxQuerySchema })
    query: z.infer<typeof inboxQuerySchema>,
  ) {
    return this.chat.listMine(user, query);
  }

  @Get('conversations/unread-count')
  @ApiOperation({ summary: 'Total unread messages (app badge)' })
  unread(@CurrentUser() user: User) {
    return this.chat.unreadTotal(user);
  }

  @Get('conversations/:conversationId')
  @ApiOperation({ summary: 'One conversation' })
  get(
    @CurrentUser() user: User,
    @Param('conversationId', { schema: uuid }) id: string,
  ) {
    return this.chat.get(user, id);
  }

  @Get('conversations/:conversationId/messages')
  @ApiOperation({
    summary: 'Messages, newest first (`before` for older pages)',
  })
  messages(
    @CurrentUser() user: User,
    @Param('conversationId', { schema: uuid }) id: string,
    @Query({ schema: messagesQuerySchema })
    query: z.infer<typeof messagesQuerySchema>,
  ) {
    return this.chat.messages(user, id, query);
  }

  @Post('conversations/:conversationId/messages')
  @ApiOperation({ summary: 'Send a message (pushed live to the other person)' })
  send(
    @CurrentUser() user: User,
    @Param('conversationId', { schema: uuid }) id: string,
    @Body({ schema: sendSchema }) body: z.infer<typeof sendSchema>,
  ) {
    return this.chat.send(user, id, body.body);
  }

  @Post('conversations/:conversationId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark as read (sends a "seen" receipt)' })
  read(
    @CurrentUser() user: User,
    @Param('conversationId', { schema: uuid }) id: string,
  ) {
    return this.chat.markRead(user, id);
  }

  @Delete('conversations/:conversationId/messages/:messageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete my message' })
  deleteMessage(
    @CurrentUser() user: User,
    @Param('conversationId', { schema: uuid }) id: string,
    @Param('messageId', { schema: uuid }) messageId: string,
  ): Promise<void> {
    return this.chat.deleteMessage(user, id, messageId);
  }

  @Post('loans/:loanId/conversation')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Open the chat for a rental loan (borrower ↔ owner)',
  })
  forLoan(
    @CurrentUser() user: User,
    @Param('loanId', { schema: uuid }) loanId: string,
  ) {
    return this.chat.getOrCreateForLoan(user, loanId);
  }
}
