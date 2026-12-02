# LendLoop API

Backend for **LendLoop**, a neighborhood platform for renting tools and sharing everyday household items between neighbors. One API serves the Next.js web app and the Expo mobile app.

The stack, structure, conventions and decisions are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Requirements

- Node.js 24 (`nvm use`)
- Docker with Docker Compose

## Getting started

```bash
cp .env.example .env          # adjust if needed; validated at startup
npm ci                        # also generates the Prisma client
docker compose up -d          # Postgres + Redis + object storage (SeaweedFS)
npm run db:deploy             # apply database migrations
npm run db:seed               # load categories and catalog templates
npm run start:dev             # API on http://localhost:3000 (watch mode)
```

| URL                                  | What                         |
| ------------------------------------ | ---------------------------- |
| http://localhost:3000/health/live    | Liveness probe               |
| http://localhost:3000/health/ready   | Readiness probe              |
| http://localhost:3000/docs           | Swagger UI (dev only)        |
| http://localhost:3000/docs/openapi.json | OpenAPI spec for client generation |
| http://localhost:3000/api/v1/...     | Feature endpoints            |

## Scripts

| Command               | Purpose                                           |
| --------------------- | ------------------------------------------------- |
| `npm run start:dev`   | Run with watch mode                               |
| `npm run build`       | Compile to `dist/`                                |
| `npm run start:prod`  | Run the compiled build                            |
| `npm test`            | Unit tests (`src/**/*.spec.ts`)                   |
| `npm run test:e2e`    | End-to-end HTTP tests (`test/**/*.e2e-spec.ts`)   |
| `npm run test:cov`    | Unit tests with coverage                          |
| `npm run lint`        | oxlint (type-aware)                               |
| `npm run typecheck`   | TypeScript without emitting                       |
| `npm run format`      | Prettier write                                    |
| `npm run verify`      | Everything CI runs, locally                       |

## Database

| Command                                 | Purpose                                                 |
| --------------------------------------- | ------------------------------------------------------- |
| `npm run db:migrate -- --name <change>` | Create and apply a migration after editing the schema   |
| `npm run db:generate`                   | Regenerate the Prisma client (run after schema changes) |
| `npm run db:deploy`                     | Apply pending migrations (CI/production)                |
| `npm run db:status`                     | Show which migrations are applied                       |
| `npm run db:studio`                     | Browse data in Prisma Studio                            |
| `npm run db:seed`                       | Load reference data (categories, catalog). Safe to re-run |
| `npm run db:reset`                      | Drop and recreate the dev database (destroys data)      |

E2E tests use a separate `lendloop_test` database, which is created and migrated automatically. They refuse to run against any database whose name doesn't end with `_test`.

## Seed data

Reference data lives in `prisma/seed-data/` as JSON, and `npm run db:seed` loads it:

- `categories.json`: global categories, two levels. `scope` is `RENTAL`, `SHARE` or `BOTH`, plus an optional Lucide `icon`.
- `catalog-items.json`: item templates. `category` is a category slug. `suggestedPrice.amountMinor` is in santim (15000 = 150.00 ETB).

The first round has 12 top-level categories, 41 subcategories and 112 item templates, all in English and Amharic.

How re-running behaves:
- Entries are matched by `slug`, so re-running updates them instead of duplicating them.
- To add entries, append them to the files and run `npm run db:seed` again.
- Deleting an entry from a file does **not** delete it from the database, because listings may reference it. To retire one, deactivate it through the admin API. The seed never re-activates something an admin hid.
- The files are validated with the same rules as the admin API before anything is written, and the whole load is one transaction.
- `test/seed.e2e-spec.ts` loads the real files into the test database on every CI run.

In production, run the seed after migrations with the migrate image:
```bash
docker compose --profile app run --rm migrate npx prisma db seed
```

## Authentication

LendLoop runs its own sign-in (no third-party identity service). Locally it works out of the box:

- `AUTH_JWT_SECRET` signs access tokens. Generate one with `openssl rand -base64 48` (at least 32 characters; different per environment).
- Verification codes for email **and** SMS are printed to the API log while `EMAIL_PROVIDER=log` / `SMS_PROVIDER=log`.
- **Google sign-in** (optional): create an OAuth client ID (type *Web application*) in Google Cloud Console → APIs & Services → Credentials, add `http://localhost:3001` (and later your production web origin) under *Authorized JavaScript origins*, and put the client ID in `GOOGLE_CLIENT_ID` here and `NEXT_PUBLIC_GOOGLE_CLIENT_ID` in the web app. The Google button stays hidden until it is set.
- Make yourself a platform super admin after signing up:
  ```bash
  docker compose exec postgres psql -U lendloop -c "UPDATE users SET platform_role='SUPER_ADMIN' WHERE email='you@example.com';"
  ```

## Before launch (checklist)

Nothing here is needed for local development:

- **Email:** create a Resend (or similar) account, verify your sending domain (DNS records), then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` and `EMAIL_FROM`.
- **Browser push:** run `npx web-push generate-vapid-keys` once, and set `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` and `WEB_PUSH_SUBJECT` (`mailto:` your support address).
- **Mobile push** (when the Expo app ships):
  - Create a Firebase project and upload its FCM V1 service-account key to Expo (EAS), for Android.
  - Add an Apple Developer account, for iOS; Expo manages the keys.
  - Optionally set `EXPO_ACCESS_TOKEN`.
- **Storage:** create the production bucket (R2 or S3), keep it private, allow the web origin in its CORS settings for `PUT`, and set the `STORAGE_*` variables.
- **SMS (Ethiopia):** pick a provider that delivers to Ethio Telecom and Safaricom numbers (e.g. AfroMessage, GeezSMS, or Twilio with a registered sender), implement `SmsSender` in `src/modules/notifications/channels/sms-sender.ts`, and add it to the `SMS_PROVIDER` enum.
- **Auth:** a fresh `AUTH_JWT_SECRET`, `COOKIE_DOMAIN` set to the shared parent domain of the web and API hosts (e.g. `.lendloop.et`), HTTPS everywhere (refresh cookies are `Secure` in production), and the production origin on the Google OAuth client.

## Running the production image locally

```bash
docker compose --profile app up -d --build   # runs migrations first, then the API
curl localhost:3000/health/ready
```

The image is multi-stage, runs as a non-root user under `tini`, and logs JSON lines to stdout. Migrations run as a separate one-off container (`--target migrate`), so the runtime image doesn't need the Prisma CLI.

## Project status

The project is built phase by phase. Each phase is reviewed before the next one starts.

1. ✅ Project foundation (structure, config, errors, logging, health, Docker, CI)
2. ✅ Database (Prisma schema, migrations) and i18n base
3. ✅ Identity (own sign-in: email/phone + codes, Google) and roles and permissions
4. ✅ Communities and membership approval
5. ✅ Categories and catalog (EN/AM), with seed data
6. ✅ Listings (Rentals tab), photos, search
7. ✅ Rental loans, manual payments, reviews
8. ✅ Neighbor Share board and chat
9. ✅ Notifications and background jobs
10. ✅ Admin and moderation
11. Hardening and production deployment — deferred until the web and mobile apps are built and tested
