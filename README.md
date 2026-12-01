# LendLoop API

Backend for **LendLoop**, a neighborhood platform for renting tools and sharing everyday household items between neighbors. One API serves the Next.js web app and the Expo mobile app.

The stack, structure, conventions and decisions are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Requirements

- Node.js 24 (`nvm use`)
- Docker with Docker Compose

## Getting started

```bash
cp .env.example .env          # adjust if needed; validated at startup
npm ci
docker compose up -d          # Postgres + Redis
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

## Running the production image locally

```bash
docker compose --profile app up -d --build
curl localhost:3000/health/ready
```

The image is multi-stage, runs as a non-root user under `tini`, and logs JSON lines to stdout.

## Project status

The project is built phase by phase. Each phase is reviewed before the next one starts.

1. ✅ Project foundation (structure, config, errors, logging, health, Docker, CI)
2. Database (Prisma schema, migrations) and i18n base
3. Identity (Clerk) and roles and permissions
4. Communities and membership approval
5. Categories and catalog (EN/AM)
6. Listings (rental and share), photos, search
7. Rental loans, manual payments, reviews
8. Neighbor Share board and chat
9. Notifications and background jobs
10. Admin and moderation
11. Hardening and production deployment
