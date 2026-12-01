// Prisma CLI configuration (Prisma 7). The app itself does not read this file;
// it builds its client in src/infra/prisma/prisma.service.ts.
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Not needed by `prisma generate` (e.g. during the Docker build), so a
    // missing value must not crash the CLI; migrate/studio fail clearly instead.
    url: process.env.DATABASE_URL ?? '',
  },
});
