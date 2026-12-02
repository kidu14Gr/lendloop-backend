# LendLoop API — Architecture

## Product in one paragraph

LendLoop is a neighborhood lending platform with two flows:

- **Rentals**: tools and other items lent for a fee set by the owner (per hour, day or week) or for free. Formal workflow: request → approve → pick up → return, with the agreed total locked at approval.
- **Neighbor Share**: free, casual sharing of everyday household items (dishes, pots, chairs). It's a lightweight board of "I need…" and "I can lend…" posts with expiry and neighbor chat, and no pricing or approval.

The launch serves a single neighborhood community (admin-approved membership), but every community-owned record carries a `communityId`, so more communities can be added without a rewrite. The UI is bilingual (English and Amharic).

## Stack

| Concern        | Choice                                                    |
| -------------- | --------------------------------------------------------- |
| Runtime        | Node 24, TypeScript (strict), **ESM**                     |
| Framework      | NestJS 12, Express adapter (pinned explicitly)            |
| Validation     | Zod 4 through Nest's `StandardSchemaValidationPipe`       |
| Database       | PostgreSQL 17 + Prisma 7 (Phase 2)                        |
| Cache / queues | Redis 7 + BullMQ (Phase 2/9)                              |
| Auth           | Own: Argon2id passwords, JWT access + rotating refresh    |
| API docs       | OpenAPI via `@nestjs/swagger`, at `/docs`                 |
| Tests          | Vitest (unit next to code, e2e in `test/`)                |
| Lint / format  | oxlint (type-aware) + Prettier                            |
| Deploy         | Docker image → Ubuntu VPS behind Nginx (portable to AWS)  |

## Folder structure

`✅` exists now. The other folders are created in the phase that needs them, so empty placeholders never ship.

```
lendloop-backend/
├─ src/
│  ├─ main.ts                    ✅ bootstrap: logger, configureApp, listen
│  ├─ app.module.ts              ✅ root module: config, global filter/pipe, feature modules
│  ├─ app.setup.ts               ✅ HTTP setup shared by main.ts and e2e tests
│  │
│  ├─ config/                    ✅ env schema (Zod), validated once at startup
│  ├─ common/                    ✅ framework-level building blocks, no business logic
│  │  ├─ context/                ✅ AsyncLocalStorage request context (requestId, locale, userId)
│  │  ├─ errors/                 ✅ ErrorCode catalogue + AppException
│  │  ├─ i18n/                   ✅ locale resolution (?lang, Accept-Language), translations helpers
│  │  ├─ filters/                ✅ AllExceptionsFilter → one error shape
│  │  ├─ middleware/             ✅ request id, access log, request context
│  │  ├─ pipes/                  ✅ global Zod validation pipe
│  │  ├─ types/                  ✅ type augmentations (Express Request)
│  │  └─ utils/                  ✅ cursor pagination (money helpers in Phase 7)
│  │
│  ├─ infra/                     technical adapters, swappable without touching features
│  │  ├─ logger/                 ✅ ConsoleLogger factory (JSON in production)
│  │  ├─ prisma/                 ✅ PrismaService (pg adapter, pool, timeouts)
│  │  ├─ redis/                  ✅ shared Redis client
│  │  ├─ realtime/               ✅ per-user live events: Redis pub/sub + SSE stream (GET /events)
│  │  ├─ queue/                  ✅ BullMQ connection + queues (notifications, maintenance)
│  │  ├─ storage/                ✅ ObjectStorage (S3-compatible via @nestjs/storage), signed upload/download URLs
│  │
│  ├─ modules/                   one folder per business capability
│  │  ├─ health/                 ✅ /health/live, /health/ready (database, Redis, memory)
│  │  ├─ auth/                   ✅ sign-up/in, codes, sessions, Google, token guard, permissions catalog + guard
│  │  ├─ users/                  ✅ account sync, GET/PATCH /me (profile, saved language, permissions)
│  │  ├─ audit/                  ✅ AuditService: who changed what, written in the same transaction
│  │  ├─ communities/            ✅ communities, invite codes, membership applications and approval
│  │  ├─ catalog/                ✅ categories (global + per community, 2 levels) and item templates, EN/AM
│  │  ├─ listings/               ✅ Rentals tab: listings, photos, blocked dates, search and filters
│  │  ├─ loans/                  ✅ rental workflow (state machine), availability, disputes, overdue
│  │  ├─ payments/               ✅ manual (record-only) payments per loan
│  │  ├─ reviews/                ✅ ratings both ways after return, user rating summary
│  │  ├─ share-board/            ✅ Neighbor Share tab: NEED/OFFER posts, responses, lent/returned, expiry
│  │  ├─ chat/                   ✅ conversations (per share response / loan), messages, read receipts
│  │  ├─ notifications/          ✅ in-app + push (Web Push, Expo) + email, per-recipient language, devices
│  │  ├─ reports/                ✅ reports with content snapshots, moderation queue, resolve/dismiss
│  │  ├─ admin/                  ✅ platform + community dashboards: users, stats, audit log, platform settings
│  │
│  ├─ jobs/                      ✅ scheduled maintenance: overdue, reminders, expiry, cleanup
│  └─ generated/                 ✅ Prisma client output (git-ignored, `npm run db:generate`)
│
├─ prisma/                       ✅ schema.prisma, migrations/, seed.ts + seed/ (loader) + seed-data/ (JSON)
├─ prisma.config.ts              ✅ Prisma CLI config
├─ test/                         ✅ e2e specs + helpers (createTestApp, test DB setup/reset)
├─ docs/                         ✅ architecture and decisions
├─ .github/workflows/ci.yml      ✅ format, lint, typecheck, unit + e2e tests, build, docker build
├─ Dockerfile                    ✅ multi-stage, non-root, tini, healthcheck
└─ docker-compose.yml            ✅ local Postgres + Redis (+ migrate + API under `--profile app`)
```

### Inside a feature module

```
modules/listings/
├─ listings.module.ts
├─ listings.controller.ts      HTTP only: parse input, call service, shape output
├─ listings.service.ts         business rules, transactions, authorization checks on resources
├─ listings.schemas.ts         Zod schemas for request/response (one source for validation and Swagger)
├─ listings.service.spec.ts    unit tests next to the code
└─ (policies, events, mappers as needed)
```

Rules:

- Controllers never touch Prisma. Services do.
- Modules talk to each other through exported services, never through each other's tables.
- Each module's code lives inside its own folder. `common/` and `infra/` hold only cross-cutting code.

## Data model

The source of truth is [prisma/schema.prisma](../prisma/schema.prisma), which documents each table. In short:

| Area                 | Tables                                                                          |
| -------------------- | ------------------------------------------------------------------------------- |
| Identity & community | `users`, `communities`, `memberships` (role + status), `invite_codes`           |
| Catalog              | `categories` (tree, scope RENTAL/SHARE/BOTH), `catalog_items` (templates)       |
| Rentals tab          | `listings`, `listing_photos`, `listing_blocked_periods`                         |
| Loans                | `loans` (price snapshot, locked total), `loan_events` (history), `payments`, `reviews` |
| Neighbor Share tab   | `share_posts` (NEED/OFFER, expiring), `share_post_responses`                    |
| Chat                 | `conversations` (per share response or loan), `conversation_participants`, `messages` |
| Notifications        | `notifications`, `device_tokens`                                                |
| Moderation & admin   | `reports`, `audit_logs`, `platform_settings`                                    |

Roles:

- **Platform role** on `users.platform_role`: `USER` or `SUPER_ADMIN`.
- **Community role** on `memberships.role`: `MEMBER`, `MODERATOR` or `ADMIN`.

Roles map to fine-grained permissions in code (see *Authentication and permissions*).

### Migrations

- `npm run db:migrate -- --name <change>` creates and applies a migration in development. Then run `npm run db:generate`, because Prisma 7 no longer generates the client automatically.
- `npm run db:deploy` applies pending migrations without prompting. That's what production runs, through the Docker `migrate` target, before the API starts.
- Hand-written SQL (extensions, CHECK constraints) lives in the same migration files. Never edit a migration that has already been applied anywhere. Add a new one instead.

## Authentication and permissions

**Who you are: our own sign-in** (`src/modules/auth`).
- **Sign-up** with email *or* phone (Ethiopian formats are normalized to E.164) plus a password. A 6-digit code is sent by email or SMS; the account is usable once the code is confirmed.
- **Passwords:** Argon2id (OWASP parameters), rehashed when parameters change. Weak passwords (common, repetitive, containing the email/phone) are refused with `PASSWORD_TOO_WEAK`. Unknown accounts still run a dummy verification, so timing doesn't reveal which accounts exist.
- **Codes** (`verification_codes`): stored as HMAC-SHA256, expire after 10 minutes, 5 attempts, single use. Sending is limited per destination (60 s between codes of the same kind, 5 per hour).
- **Tokens:**
  - The access token is a 15-minute JWT (HS256, `AUTH_JWT_SECRET`) with the user and session ids. The web app keeps it in memory only.
  - The refresh token is a random 32-byte value, stored hashed in `auth_sessions`, sent as an httpOnly cookie scoped to `/api/v1/auth` (mobile apps ask for it in the body with `x-auth-transport: body`). It rotates on every use; replaying an old one revokes the session (theft detection).
  - A readable `ll_session=1` cookie only tells the web app's server that someone is signed in (for redirects); it grants nothing.
- `AuthGuard` is global. Every route requires a valid token unless it's marked `@Public()`. Besides the signature it checks that the session is still active, so signing out or "sign out other devices" takes effect immediately.
- **Google:** the web app gets an ID token from Google Identity Services; the API verifies it against Google's keys (`GOOGLE_CLIENT_ID` audience) and links accounts by verified email.
- **Abuse limits** (Redis, per environment): sign-up 10/h per IP, sign-in lockout after 10 failures per account in 15 min, 50 attempts per IP in 15 min, password reset 10/h per IP. Forgot-password answers the same way whether or not the account exists.
- Suspended, banned and deleted accounts get 403 with `ACCOUNT_SUSPENDED`, `ACCOUNT_BANNED` or `ACCOUNT_DELETED`. Deleted users are anonymized, not removed, because loans and reviews still reference them.
- Account endpoints: `GET /me/sessions` (devices), `DELETE /me/sessions/:id`, `POST /me/sessions/revoke-others`, `POST /me/password`.

**What you can do: permissions.** `src/modules/auth/permissions.ts` is the single catalog.
- Routes declare what they need with `@RequirePermissions(Permission.X)`, and the global `PermissionsGuard` enforces it.
  - `platform.*` permissions belong to `SUPER_ADMIN`.
  - All other permissions are community-scoped. They're checked against the route's `:communityId` and need an **ACTIVE** membership: `MEMBER` ⊂ `MODERATOR` ⊂ `ADMIN`.
- `SUPER_ADMIN` can act in any community.
- `GET /api/v1/me` returns the user's platform permissions and each membership's permissions, so the apps can show or hide UI. The API still enforces every check.

## Communities and membership

```
apply ──► PENDING ──approve──► ACTIVE ──suspend──► SUSPENDED
             │                   │  ▲                  │
           reject              leave └────reinstate─────┘
             ▼                   ▼
         REJECTED              LEFT        (a PENDING application can also be withdrawn)
```

- **Applying:** any signed-in user can apply with an address (seen only by admins), an optional note, and an invite code. A REJECTED or LEFT user may apply again.
- **Invite-only communities:** set `settings.requireInviteCode`. A code is consumed by one conditional `UPDATE`, so concurrent applications can never exceed `max_uses`.
- **Permissions:**
  - Admins approve and reject (`members.approve`), and suspend, reinstate and change roles (`members.manage`).
  - Moderators can view the member list (`members.read`), but contact details and addresses are hidden from them.
- **Safety rules:**
  - Two admins acting at once can't both succeed: the update only applies if the status is unchanged, and the loser gets 409.
  - A community always keeps at least one active admin (`LAST_ADMIN`). The community row is locked to serialize demotions.
  - Admins can't suspend themselves or change their own role.
- **First community:** a platform super admin creates it (`POST /communities`), approves the first applicant, and promotes them to `ADMIN`.
- **Audit:** every change writes an `audit_logs` row (actor, request id, IP) in the same transaction.
- **Proof of residence:** the file upload arrives with object storage in Phase 6 (`memberships.proof_file_key`).

## Categories and catalog

- **Categories** form a tree at most **two levels** deep: a top level such as "Tools", and children such as "Power tools".
  - `scope` decides the tab: `RENTAL` shows on Rentals, `SHARE` on Neighbor Share, and `BOTH` on both.
  - A child's scope must fit its parent's (a BOTH parent can have children of any scope).
  - **Global** categories (`community_id` NULL) are managed by platform admins under `/admin/categories`.
  - **Community** categories are added by community admins (`categories.manage`), optionally under a global parent. Only that community sees them.
  - Categories are never deleted, only deactivated (`isActive=false`), because listings reference them. Deactivating a parent hides its children.
- **Catalog items** are templates under global categories ("Electric drill", with a suggested price per day). When creating a listing, a member can start from one to pre-fill the name, category and price.
- **Language:** read endpoints return `name` and `description` in the request language, falling back to English field by field. Admin endpoints return the raw `translations` (`{ en, am }`), and English is required.
- **Search** (`GET /catalog-items?q=`) matches English and Amharic names in two ways:
  - Substring match, which also catches partly typed Amharic words.
  - pg_trgm word similarity above 0.45, which catches typos.
  - The threshold was measured: unrelated Amharic words that share a syllable score 0.40, while English typos score about 0.8.
- `CategoriesService.assertUsable(categoryId, communityId, tab)` is the single check that Rentals listings and Neighbor Share posts use for their category.
- **Seed data** is in `prisma/seed-data/*.json`, loaded by `npm run db:seed` (`prisma/seed/catalog-seed.ts`). It's idempotent and matched by slug. The seed owns names, scopes, icons, order and prices; admins own `isActive`.

## Rentals listings and files

- **Listings** belong to a community and need an active membership to view or create.
  - The price is `FREE` or `PAID` (amount in minor units per `HOUR`/`DAY`/`WEEK`) and defaults to the community currency, with an optional deposit. Borrowers see the price before requesting.
  - Statuses: `DRAFT`, `ACTIVE`, `PAUSED`, `ARCHIVED`. Only the owner and moderators see anything that isn't ACTIVE.
  - Deleting is soft (`deleted_at`), because loans and reviews keep pointing at the listing.
- **Who can change what:**
  - Owners edit everything.
  - Moderators (`listings.moderate`) can only pause, archive or remove a listing, and every such action is audited.
- **Browse** (`GET /communities/:id/listings`) shows ACTIVE listings, newest first, with cursor pagination.
  - Filters: `q` (title and description, substring or pg_trgm > 0.45, English or Amharic), `categoryId` (a parent includes its children), `pricing`, `maxPriceMinor`, `condition`, `availableFrom`+`availableTo` (hides listings blocked in that window; Phase 7 adds booked loans).
  - `owner=me` shows my own listings in every status.
- **Blocked periods:** the owner marks dates as unavailable. Overlapping periods are refused, and a row lock prevents races.
- **Files** (listing photos, proof of residence) are uploaded in three steps, so file bytes never pass through the API:
  1. `POST …/upload-url` returns `{ key, url, method: PUT, headers, expiresAt }`. The signature covers the content type and exact size, so the storage refuses anything else.
  2. The client sends `PUT url` straight to storage.
  3. `POST …` with `{ key }` makes the API check that the key belongs to this record, `stat`s the object and its size, then saves it.
- **Storage rules:**
  - Keys look like `listings/<listingId>/<uuid>.<ext>` and `memberships/<membershipId>/<uuid>.<ext>`.
  - The bucket is private. Responses carry signed GET URLs that are valid for 1 hour.
  - Limits: 8 photos per listing, 10 MB per file. Photos may be JPEG, PNG, WebP or HEIC; proof may also be a PDF.
  - Unconfirmed uploads and thumbnails come with background jobs (Phase 9).
- Proof of residence can be uploaded only while the application is PENDING, and its link is shown only to admins.

## Rental loans, payments and reviews

```
REQUESTED ──approve──► APPROVED ──pickup──► PICKED_UP ──return──► RETURNED
   │ │                    │                    │  ▲                  │
   │ reject             cancel      (job) overdue│return          dispute (7 days)
   │ ▼                    ▼                    ▼  │                  ▼
   │ REJECTED          CANCELLED              OVERDUE ──dispute──► DISPUTED
   └──cancel (borrower)──►                       moderator resolves → RETURNED | CANCELLED
```

- **The rules** live in one pure table (`loan-rules.ts`): which **role** may take which action from which status.
  - The lender approves, rejects, confirms pickup and confirms the return, because the lender carries the risk.
  - The borrower can cancel before pickup. Either side can dispute.
  - Detail responses include `allowedActions` for the viewer, so the apps can show exactly the right buttons.
- **Price** is snapshotted from the listing when the request is made.
  - Total = price × billable periods (rounded up, with 15 minutes' grace, minimum one) × quantity. Deposit = deposit × quantity.
  - The total is shown immediately and is **fixed from approval**. Later listing edits never change an existing loan.
- **No double-booking:**
  - Approval locks the listing row and checks blocked dates.
  - It also checks that the units held by APPROVED or PICKED_UP loans overlapping the window, plus OVERDUE loans (which hold units until returned), leave room for this request's quantity.
  - The same check runs when a request is made, so it fails fast. Duplicate open requests by the same borrower are refused.
- **Concurrency:** every transition updates only if the status is unchanged, so of two simultaneous actions the second gets 409. Each transition writes a `loan_events` row (actor and note), which is the loan's history.
- **Privacy:** only the borrower, the lender and community moderators can see a loan. Phone numbers are shared between the two parties only from approval until the loan ends.
- **Overdue:** `LoansService.markOverdue()` moves PICKED_UP loans past their end date to OVERDUE (system event). Phase 9 schedules it.
- **Disputes:** moderators (`loans.resolve_disputes`) see the queue at `GET /communities/:id/loans?status=DISPUTED` and resolve each dispute to RETURNED or CANCELLED. Resolutions are audited.
- **Listings** can't be deleted while they have approved, active or disputed loans (`LISTING_HAS_ACTIVE_LOANS`).
- **Payments are record-only.**
  - The lender records money received (cash, telebirr, bank transfer). Partial payments are allowed, up to what's still owed.
  - The lender can also waive the fee or mark a payment refunded.
  - `loans.payment_status` is derived from the payments: PAID, PENDING, WAIVED or REFUNDED.
  - Deposits are agreed between neighbors and shown on the loan, but not tracked as payments.
  - Online providers plug in later through `PaymentProvider` (only MANUAL exists today).
- **Reviews:** after RETURNED, each party rates the other once (1–5, optional comment) within 30 days. `GET /users/:id/reviews` returns the average and the list, visible to people who share an active community.

## Neighbor Share and chat

- **Posts** come in two types: `NEED` ("I need a big pot for Saturday") and `OFFER` ("I can lend 10 chairs").
  - They're free: no price and no approval workflow. A category is optional, and it must be SHARE or BOTH scope.
  - Posts expire after the community's `sharePostLifetimeHours` setting (72 h by default), or a per-post `expiresInHours`. Reads treat an OPEN post past its expiry as EXPIRED immediately, and `ShareBoardService.expireDue()` (scheduled in Phase 9) updates the rows.
  - The author can edit a post, extend it (which also re-opens an expired post), close it, mark it fulfilled, or delete it.
  - Moderators (`share_posts.moderate`) can only close or remove a post, and those actions are audited.
- **Responses:** one per neighbor per post. A response creates a chat with the author, and its optional message becomes the first chat message.
  ```
  PENDING ──accept (author)──► ACCEPTED ──"lent" (either side)──► ──"returned" (either side)──►
     └── decline (author) / withdraw (responder), allowed until something was lent
  ```
  - Accepting can also mark the post FULFILLED.
  - Responding again after withdrawing re-opens the same thread.
  - The author sees every response. A responder sees only their own; others see only the count.
- **Conversations** are always one-to-one and always attached to something:
  - a share response (created with the response), or
  - a rental loan (created the first time either party opens it, at `POST /loans/:id/conversation`).
  - Only participants can read them. There's no moderator access; reports (Phase 10) will carry excerpts.
- **Inbox, messages and read state:**
  - The inbox (`GET /conversations`) is ordered by last activity and shows the last message and an unread count. `GET /conversations/unread-count` gives the app badge.
  - Messages are paged newest first. Senders can delete their own messages (the text is removed for both sides).
  - `POST …/read` stores `last_read_at`, which drives unread counts and "seen" ticks (`otherLastReadAt`).
- **Live updates:**
  - The apps keep one Server-Sent Events stream open at `GET /api/v1/events`, authenticated with the access token in the `Authorization` header.
    - Web clients use `@microsoft/fetch-event-source`. Expo uses `react-native-sse`.
  - Event types: `message.created`, `message.deleted`, `conversation.read`, `conversation.created` and `share.response.updated`, plus `ready` on connect and a `ping` every 25 s.
  - `RealtimeService` publishes to Redis channel `rt:user:<id>`. Each API instance holds one subscriber connection and forwards events to its local streams, so it works with several instances.
  - Phase 9 notifications use the same channel.

## Notifications and background jobs

- **One call from feature code:** `NotificationsService.notify(userIds, type, data)`. The actor is excluded, and notifying never fails the action that caused it.
- **One catalog:** `notification-types.ts` lists every type, which channels it uses, and its English and Amharic text.
  - Rows store only `type` and `data`. Text is rendered per recipient (push, email) or per request (bell list), so switching language also translates past notifications.
- **Channels:**
  - **In-app:** a `notifications` row plus a live `notification.created` event on the user's stream. Endpoints: list, unread count, read, read all.
  - **Push** to every registered device (`POST /me/devices`):
    - **Browsers** use standard Web Push with our VAPID keys (`web-push`; no Firebase). The frontend gets the public key from `GET /notifications/web-push/public-key`.
    - **Phones** use Expo's push API (Expo forwards to Apple and Google). Firebase exists only on Expo's side, at mobile launch.
    - Unsubscribed devices are deleted automatically.
    - Chat pushes are skipped while the recipient has a live stream open. Presence is a Redis hash of connection → expiry, refreshed by the heartbeat.
  - **Email:** `EMAIL_PROVIDER=log` prints emails in development; `resend` sends through Resend. Users can opt out with `emailNotifications`.
- **Delivery:** push and email are queued (BullMQ queue `notifications`, 3 attempts with exponential backoff) and sent by `NotificationsProcessor`, so a slow provider never slows a request. Tests use an inline dispatcher and fake senders.
- **Scheduled jobs** use BullMQ job schedulers, so each run happens once across all instances, and every task is idempotent:

  | Job | Every | What it does |
  | --- | --- | --- |
  | `loans.mark-overdue` | 15 min | PICKED_UP past the end date → OVERDUE, notifies both parties |
  | `loans.return-reminders` | 30 min | One "return due" reminder within 24 h of the end (`return_reminder_sent_at`) |
  | `loans.expire-requests` | 1 h | REQUESTED past the start time → CANCELLED (system), notifies the borrower |
  | `share.expire-posts` | 1 h | OPEN posts past `expires_at` → EXPIRED, notifies the author |
  | `notifications.cleanup` | 1 day | Deletes read notifications older than 90 days |

  `JOBS_ENABLED=false` turns the schedules off (tests call the task functions directly). Queue keys are prefixed per environment (`lendloop:<NODE_ENV>`).

## Moderation and admin

- **Reports:**
  - Members (`reports.create`) can report a USER, LISTING, SHARE_POST, MESSAGE (participants only), LOAN (the parties) or REVIEW.
  - The target must belong to the community. Self-reports and duplicate open reports are refused.
  - Each report stores a **snapshot** of the content (title/text and author id), so moderators can judge content that was later edited or deleted, and never need access to private chats.
  - Moderators and admins of the community are notified.
- **Queue** (`reports.manage`): OPEN and REVIEWING reports, oldest first, each with `openReportsOnTarget`.
  - `review` claims a report.
  - `resolve` takes a resolution text and, optionally, `removeContent`, which soft-deletes the listing (through `ListingsService`, which refuses listings with open loans), removes the share post, deletes the message text, or deletes the review.
  - `dismiss` closes a report with nothing wrong found.
  - Closing a report closes **every** open report on the same item, notifies all their reporters, and is audited.
- **Platform admin** (`/admin/*`, SUPER_ADMIN):
  - Stats: users, active and new users, members, listings, loans by status and per day, share posts, reports, top categories.
  - User search and detail: memberships, loans, listings, reports against, rating.
  - Suspend, ban, reactivate or change role. This takes effect immediately through AuthGuard, needs a reason, and is audited. You can't change your own account, and the last active super admin is protected under concurrency by a row lock.
  - Communities overview, audit log (filters: community, actor, entity, action prefix, time range), and platform settings.
- **Community admin** (`community.insights.read`, ADMINs): the community's stats and audit log.
- **Platform settings** are typed keys declared in code with a schema and default: `maintenance` (bilingual banner), `supportContact`, `minAppVersion`. The public ones are served without sign-in at `GET /settings/public`, for the apps to read at start-up.

## Request pipeline

```
request
  → requestIdMiddleware       assign/accept x-request-id
  → httpLoggerMiddleware      one access-log line on finish
  → security headers, CORS
  → body parser (1 MB limit)
  → RequestContextMiddleware  AsyncLocalStorage store + locale (after body parsing on purpose)
  → AuthGuard                 access token + live session → user (+ saved language if none requested)
  → PermissionsGuard          @RequirePermissions (platform or :communityId scope)
  → validation pipe (Zod)     → 400 VALIDATION_FAILED with per-field details
  → controller → service
  ↳ any throw → AllExceptionsFilter → standard error body
```

## API conventions

- **Routes:** features are under `/api/v1/...`. Probes are under `/health/live` and `/health/ready`, outside the prefix so load balancers don't depend on the API version.
- **Errors:** always this shape:
  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_FAILED",
    "message": "Request validation failed",
    "details": [{ "field": "title", "message": "Too small" }],
    "params": {},
    "requestId": "…",
    "path": "/api/v1/listings",
    "timestamp": "…"
  }
  ```
  `code` is the contract. Clients translate it into English or Amharic, and `message` is for developers only. Codes may be added, but never renamed. 5xx responses never include internal details.
- **i18n:**
  - The language is resolved per request: first `?lang=am`, then `Accept-Language` (set by the header toggle), then the signed-in user's saved preference, then `en`. It's echoed in `Content-Language`.
  - The API returns codes, not translated sentences.
  - Admin-managed content (categories, catalog) stores translations in the database.
  - User-generated content is stored as written.
- **Money:** integer minor units plus an ISO currency code. Never floats.
- **Time:** stored and returned in UTC (ISO 8601). Clients localize.
- **Pagination:** cursor-based.

## Configuration

- Every variable is declared once in `src/config/env.schema.ts`.
- The app refuses to start if any variable is invalid, and lists all problems at once.
- Code reads configuration through `ConfigService<Env, true>`, never `process.env`.

## Observability

- **Logs:** production writes one JSON line per event to stdout. Each request gets one access-log line with `requestId`. Sensitive keys (authorization, password, token, …) are redacted.
- **Correlation:** `x-request-id` is accepted from Nginx when safe and always echoed back. It appears in every error body, so a user report maps to a log line.
- **Health:** `/health/live` checks only that the process is up. `/health/ready` checks dependencies: memory now, plus database and Redis from Phase 2.
- **Planned (Phase 11):** Sentry for errors, and OpenTelemetry hooks.

## Decisions log

| Decision                                     | Why                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Express adapter, pinned                      | Most compatible with cookie and upload middleware. Nest 13 changes the default.                  |
| Zod over class-validator                     | One schema for validation, types and Swagger. Schemas can be shared with web and mobile.          |
| Prisma 7, pinned to `^7`                     | v8 is still a release candidate, and `npm i prisma` already pulls it.                             |
| Built-in `ConsoleLogger` JSON over pino      | Nest 12 has native JSON + redaction, so there's one fewer dependency. Docker collects stdout.     |
| Removed `@nestjs/observe`                    | Third-party telemetry SaaS added by the scaffold. We'll pick observability deliberately later.   |
| Object storage: `@nestjs/storage` S3 disk; SeaweedFS locally | First-party, no AWS SDK, and the signed PUT locks content type and size. Works with R2 or S3 in production, so changing provider means editing `.env`. MinIO stopped publishing images in 2025. |
| `Listing` (Rentals) and `SharePost` (Share) are separate models | They behave differently: listings persist, have prices and a loan workflow. Share posts are free, casual and expire. One model with a `kind` flag would duplicate "offer" posts and mix two rule sets. `Category.scope` decides which tab a category shows in. |
| Data rules as Postgres CHECK constraints     | Pricing consistency, ratings 1–5, periods, lower-case email and so on hold even if a code path has a bug. |
| UUIDv7 primary keys                          | Time-ordered (good index locality), safe to expose in URLs, generated without a round-trip.      |
| pg_trgm trigram search                       | Postgres has no Amharic dictionary. Trigrams give typo-tolerant search for Ge'ez script and English alike. |
| Translations as JSONB (`{ en, am }`)         | Simple, one row per entity, English required as fallback, and new languages don't need schema changes. |
| Own auth module, not `@nestjs/authentication` | We needed SMS codes for Ethiopian numbers, configurable password rules and phone-first sign-up; a small, fully tested module keeps every rule visible. |
| Account created on first request *and* by webhook | Sign-up works locally without exposing a webhook tunnel. The webhook keeps later profile changes in sync. |
| Permissions in code, roles in the database   | Permission changes ship with code review and tests. Admins only assign roles.                     |
| Live updates over SSE + Redis pub/sub, not WebSockets | Chat needs server→client push only (sending is a normal POST). SSE is plain HTTP: no new packages, works through Nginx, and scales across instances via Redis. Typing indicators would need WebSockets later. |
| `communityId` on all community-owned rows    | Launch with one community, add more without a rewrite.                                            |
