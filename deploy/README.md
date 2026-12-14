# LendLoop production runbook

One Ubuntu server runs everything with Docker Compose behind Caddy, which handles HTTPS automatically.

The free setup is an Oracle Cloud **Always Free** ARM VM (Ampere A1), a free `<ip>.sslip.io` domain, and GitHub Actions + GHCR (free for public repos). Images are built for **arm64** by default. On an x86 server, set the repository variable `SERVER_ARCH=amd64` in both repos.

```
Internet ──443──▶ Caddy ─┬─ /api/*, /health/*  → api      (NestJS)
                         ├─ /lendloop/*         → storage  (SeaweedFS, S3 API: photos & proofs)
                         └─ everything else     → web      (Next.js)
                 api ──▶ postgres, redis
```

The web app and the API share one domain, so CORS and cookie-domain settings aren't needed.

## How a deploy happens

Push to `main` in either repo and GitHub Actions does the following:

1. Runs lint, typecheck, tests and build.
2. Builds the Docker image and pushes it to GHCR (`ghcr.io/<owner>/lendloop-api`, `-api-migrate`, `-web`), tagged `main` and with the commit SHA.
3. Only when the repository variable `DEPLOY_ENABLED=true` is set, connects to the server over SSH and runs `scripts/deploy.sh api|web <sha>`.
   - For the API, it first copies this `deploy/` folder to `/opt/lendloop`, then runs the database migrations, then restarts the API.

## Files on the server (`/opt/lendloop`)

| File                      | What it is                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `.env`                    | Secrets and settings. **Only on the server**, never in git. Template: `.env.production.example` |
| `docker-compose.prod.yml` | The stack                                                                                       |
| `Caddyfile`               | Routing and HTTPS                                                                               |
| `scripts/deploy.sh`       | Pulls an image and restarts the service (migrates first for the API)                            |
| `scripts/backup.sh`       | Nightly `pg_dump` into `backups/`, keeping the newest 14                                        |
| `scripts/setup-server.sh` | One-time server preparation (`sudo bash setup-server.sh`)                                       |

## Everyday commands (as `deploy` on the server)

```bash
cd /opt/lendloop
docker compose -f docker-compose.prod.yml ps                 # what's running
docker compose -f docker-compose.prod.yml logs -f api        # live API logs (codes appear here while EMAIL_PROVIDER=log)
docker compose -f docker-compose.prod.yml logs -f caddy      # HTTPS / routing problems
docker compose -f docker-compose.prod.yml restart web
scripts/deploy.sh all                                        # pull latest images and restart both
scripts/deploy.sh api 3f2c1ab...                             # roll the API back to a commit SHA
```

Tip: run `echo 'alias dc="docker compose -f /opt/lendloop/docker-compose.prod.yml"' >> ~/.bashrc` so you can type `dc logs -f api`.

### Changing a setting

1. Edit `.env`.
2. Run `docker compose -f docker-compose.prod.yml up -d api`.

`up -d` recreates the container with the new values. `restart` does **not** reread `.env`.

### Catalog seed (once, after the first deploy)

```bash
docker compose -f docker-compose.prod.yml run --rm migrate npx prisma db seed
```

### Make yourself platform super admin

1. Sign up on the site and verify your email.
2. Run:

```bash
docker compose -f docker-compose.prod.yml exec postgres \
  psql -U lendloop -d lendloop -c "UPDATE users SET platform_role='SUPER_ADMIN' WHERE email='YOUR_EMAIL';"
```

3. Sign out and sign in again. The "Platform admin" link then appears in the account menu.

## Backups and restore

Backups run nightly at 03:15 UTC into `/opt/lendloop/backups`.

To take one by hand, run `scripts/backup.sh`.

Copy backups off the server now and then, for example `scp deploy@SERVER:/opt/lendloop/backups/*.sql.gz .`. A backup that exists only on the same disk does not protect you from losing that disk.

Restore (this **replaces** the current data):

```bash
cd /opt/lendloop
docker compose -f docker-compose.prod.yml stop api
gunzip -c backups/lendloop-YYYYMMDD-HHMMSS.sql.gz | \
  docker compose -f docker-compose.prod.yml exec -T postgres psql -U lendloop -d lendloop
docker compose -f docker-compose.prod.yml start api
```

Uploaded photos live in the `lendloop_storage-data` Docker volume. Back that up as well with `docker run --rm -v lendloop_storage-data:/d -v $PWD/backups:/b alpine tar czf /b/storage-$(date +%F).tgz -C /d .`.

## Moving to a real domain later

1. At your DNS provider, add an **A record** for `@` (and `www` if you want it) pointing to the server IP.
2. On the server, set `DOMAIN=yourdomain.com` in `.env`, then run `docker compose -f docker-compose.prod.yml up -d`. Caddy gets the new certificate by itself.
3. In both GitHub repos, set the variable `PUBLIC_URL=https://yourdomain.com`. In the frontend repo, re-run the latest workflow (the URL is built into the web image).
4. In Google Cloud OAuth, add `https://yourdomain.com` to the authorized JavaScript origins.

## Troubleshooting

| Symptom                                     | Check                                                                                                                                                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site doesn't load, or a certificate error   | `logs caddy`. Ports 80/443 must be open on the server **and** in the cloud firewall. On Oracle that is the subnet's Security List: add ingress rules for TCP 80 and 443 from `0.0.0.0/0`. DNS must point at the server. |
| 502 Bad Gateway                             | `ps`: is api/web running? Then `logs api`. The usual cause is a bad `.env` value; the API prints which variable is wrong.                                                                                               |
| Photos fail to upload                       | `logs storage`. Check that `STORAGE_BUCKET` in `.env` matches the path in the Caddyfile (default `lendloop`).                                                                                                           |
| Deploy job fails at SSH                     | Check the secrets `SSH_HOST`, `SSH_USER` (`deploy`) and `SSH_PRIVATE_KEY` (the whole private key, including the BEGIN/END lines).                                                                                       |
| `denied` when pulling an image by hand      | Run `docker login ghcr.io -u <github-user>` with a token that has `read:packages`, or make the packages public on GitHub.                                                                                               |
| `exec format error` when a container starts | The image was built for the wrong CPU. Set `SERVER_ARCH` (`arm64` or `amd64`) to match `uname -m` on the server, then re-run both workflows.                                                                            |
| Disk filling up                             | `docker system df`, then `docker image prune -a`.                                                                                                                                                                       |
