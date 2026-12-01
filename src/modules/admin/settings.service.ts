import { HttpStatus, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { translationsSchema } from '../../common/i18n/translations.js';
import type { Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';

const semver = z.string().regex(/^\d+\.\d+\.\d+$/, 'Use x.y.z');

/**
 * Platform-wide settings, edited by super admins. Every key is declared here
 * with its schema and default, so values are always valid and new settings
 * need no migration. `public` ones are served without sign-in (the apps read
 * them at start-up).
 */
const SETTINGS = {
  /** Banner shown in the apps (e.g. planned downtime). */
  maintenance: {
    public: true,
    schema: z.strictObject({
      enabled: z.boolean(),
      message: translationsSchema(z.string().trim().min(1).max(300)).nullable(),
    }),
    default: { enabled: false, message: null },
  },
  /** How members reach the LendLoop team. */
  supportContact: {
    public: true,
    schema: z.strictObject({
      email: z.email().nullable(),
      phone: z
        .string()
        .regex(/^\+[1-9][0-9]{6,14}$/, 'E.164, e.g. +251911234567')
        .nullable(),
    }),
    default: { email: null, phone: null },
  },
  /** Mobile apps older than this ask the user to update. */
  minAppVersion: {
    public: true,
    schema: z.strictObject({
      ios: semver.nullable(),
      android: semver.nullable(),
    }),
    default: { ios: null, android: null },
  },
} as const;

export type SettingKey = keyof typeof SETTINGS;

function isSettingKey(key: string): key is SettingKey {
  return key in SETTINGS;
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Every setting with its current value (or default) — admin view. */
  async all() {
    const rows = await this.prisma.platformSetting.findMany({
      include: { updatedBy: { select: { id: true, displayName: true } } },
    });
    return Object.entries(SETTINGS).map(([key, definition]) => {
      const row = rows.find((r) => r.key === key);
      const parsed = definition.schema.safeParse(row?.value);
      return {
        key,
        public: definition.public,
        value: parsed.success ? parsed.data : definition.default,
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.updatedBy ?? null,
      };
    });
  }

  /** Public settings as `{ key: value }` (no sign-in needed). */
  async publicValues(): Promise<Record<string, unknown>> {
    const all = await this.all();
    return Object.fromEntries(
      all.filter((s) => s.public).map((s) => [s.key, s.value]),
    );
  }

  async update(actor: User, key: string, value: unknown) {
    if (!isSettingKey(key)) {
      throw new AppException(ErrorCode.SETTING_UNKNOWN, HttpStatus.NOT_FOUND, {
        params: { key, known: Object.keys(SETTINGS) },
      });
    }
    const result = (SETTINGS[key].schema as z.ZodType).safeParse(value);
    if (!result.success) {
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        HttpStatus.BAD_REQUEST,
        {
          message: 'Request validation failed',
          details: result.error.issues.map((issue) => ({
            field: ['value', ...issue.path].join('.'),
            message: issue.message,
          })),
        },
      );
    }
    const json = result.data as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      await tx.platformSetting.upsert({
        where: { key },
        create: { key, value: json, updatedById: actor.id },
        update: { value: json, updatedById: actor.id },
      });
      await this.audit.record(
        {
          action: 'setting.updated',
          entityType: 'platform_setting',
          entityId: key,
          metadata: { value: json },
        },
        tx,
      );
    });
    return (await this.all()).find((s) => s.key === key);
  }
}
