# Free deployment (no card): Vercel + Render + Neon + Backblaze B2

```
Browser ──▶ Vercel (web, https://<project>.vercel.app)
              └─ /api/*  ── proxied ──▶ Render (API) ──▶ Neon (Postgres)
                                                    ├─▶ Render Key Value (Redis)
                                                    └─▶ Backblaze B2 (photos, signed URLs)
Live updates: browser ──▶ Render directly (Bearer token)
```

Because the browser only ever talks to the Vercel address, the sign-in cookie is first-party. That is why the setup avoids third-party-cookie problems in Safari and Chrome.

| Service | Free limits worth knowing                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel  | Hobby plan; never sleeps                                                                                                                  |
| Render  | API sleeps after 15 min with no visits; the next visit waits about 1 min. 750 h/month. Redis 25 MB with no persistence (lost on restart). |
| Neon    | 0.5 GB database; wakes in about 1 s after idle                                                                                            |
| B2      | 10 GB storage                                                                                                                             |
| Email   | `log` (codes in Render → **Logs**) or **Brevo**: 300 real emails a day, no domain needed (step 7)                                         |

The VPS setup in `deploy/` remains for later (see `deploy/README.md`).

## How changes go live

- **Frontend:** every push to `main` triggers a Vercel build and deploy.
- **Backend:** every push to `main` runs GitHub CI (tests, then the `migrate` job against Neon). When every check has passed, Render builds and deploys the API (`autoDeployTrigger: checksPass` in `render.yaml`).

## Step by step

### 1. Database: Neon

1. Sign up at https://console.neon.tech/signup (GitHub login works).
2. Create a project named `lendloop`, Postgres 17, region **AWS Europe Central 1 (Frankfurt)**.
3. On the Dashboard, click **Connect**, turn **Connection pooling off**, and copy the connection string.
4. Delete `&channel_binding=require` from the end. Keep `?sslmode=require`.
   - It looks like `postgresql://neondb_owner:xxxx@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`.
   - This string is your **DATABASE_URL**. Keep it secret.

### 2. Photos: Backblaze B2

1. Sign up at https://www.backblaze.com/sign-up/cloud-storage. Choose the **EU Central** region if it's offered.
2. Go to **Buckets → Create a Bucket**:
   - Name: something unique, e.g. `lendloop-photos-<random>`
   - Files: **Private**
   - Encryption and Object Lock: off
3. On the bucket, note the **Endpoint**, e.g. `s3.eu-central-003.backblazeb2.com`. The region is the middle part, `eu-central-003`.
4. Open **CORS Rules** on the bucket:
   - Choose "Share everything in this bucket with **one origin**" and enter your Vercel URL from step 5. Before you know it, use "every origin" and tighten it later.
   - Apply the rules to **both** APIs (B2 native and S3 compatible).
5. Go to **Application Keys → Add a New Application Key**:
   - Access: this bucket only
   - Type: **Read and Write**
   - Copy the **keyID** and **applicationKey**. The applicationKey is shown only once.

### 3. GitHub: database tables and migrations on every push

In https://github.com/kidu14Gr/lendloop-backend/settings/secrets/actions:

- **Secrets** → New repository secret: `DATABASE_URL` = the Neon string
- **Variables** → New repository variable: `RENDER_ENABLED` = `true`

Leave `DEPLOY_ENABLED` unset. That variable is for the VPS setup.

Then create the tables and load the catalog: go to https://github.com/kidu14Gr/lendloop-backend/actions/workflows/database.yml, click **Run workflow**, and pick `seed`. It migrates first, then seeds.

### 4. API: Render

1. Sign up at https://dashboard.render.com/register with GitHub.
2. Choose **New → Blueprint**, pick the `lendloop-backend` repo, then **Apply**. Render reads `render.yaml`, creates `lendloop-api` and `lendloop-redis`, and asks for these values:

| Key                         | Value                                                                          |
| --------------------------- | ------------------------------------------------------------------------------ |
| `DATABASE_URL`              | the Neon string from step 1                                                    |
| `APP_WEB_URL`               | `https://<project>.vercel.app`. Use a placeholder now and fix it after step 4. |
| `CORS_ORIGINS`              | the same Vercel URL                                                            |
| `STORAGE_ENDPOINT`          | `https://s3.eu-central-003.backblazeb2.com` (yours, with `https://`)           |
| `STORAGE_REGION`            | `eu-central-003` (yours)                                                       |
| `STORAGE_BUCKET`            | your bucket name                                                               |
| `STORAGE_ACCESS_KEY_ID`     | B2 keyID                                                                       |
| `STORAGE_SECRET_ACCESS_KEY` | B2 applicationKey                                                              |
| `GOOGLE_CLIENT_ID`          | leave empty for now                                                            |

3. Wait until the service is **Live**. Open `https://lendloop-api.onrender.com/health/live` (your URL is on the service page). It should show `{"status":"ok",...}`.

### 5. Web app: Vercel

1. Sign up at https://vercel.com/signup with GitHub.
2. Choose **Add New → Project** and import `lendloop-frontend`. The framework is detected as Next.js.
3. Under **Environment Variables**, add:

| Key                            | Value                                                         |
| ------------------------------ | ------------------------------------------------------------- |
| `API_PROXY_TARGET`             | `https://lendloop-api.onrender.com` (your Render URL)         |
| `NEXT_PUBLIC_REALTIME_URL`     | the same Render URL                                           |
| `NEXT_PUBLIC_API_URL`          | leave it **out** (empty means "this site", through the proxy) |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | optional                                                      |

4. Click **Deploy**. Your address appears as `https://<project>.vercel.app`.
5. Put that exact address into Render. Go to lendloop-api → **Environment**, set `APP_WEB_URL` and `CORS_ORIGINS`, then **Save, rebuild and deploy**. Also put it in the B2 CORS rule.

### 6. Your admin account

1. Sign up on your Vercel site. The code is in Render → lendloop-api → **Logs**; search for your email.
2. Make yourself platform super admin. Open Neon → your project → **SQL Editor** and run:
   ```sql
   UPDATE users SET platform_role = 'SUPER_ADMIN' WHERE email = 'you@example.com';
   ```
3. Sign out and back in.

### 7. Optional

- **Google sign-in:**
  1. Go to https://console.cloud.google.com/apis/credentials → Create credentials → OAuth client ID → Web application.
  2. Under Authorized JavaScript origins, add your Vercel URL.
  3. Put the client ID in Render as `GOOGLE_CLIENT_ID` and in Vercel as `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.
  4. Redeploy both.
- **Keep the API awake:** a free monitor at https://uptimerobot.com that opens `/health/live` every 5 minutes stops Render from sleeping. 750 free hours cover a whole month for one service.
- **Real emails with Brevo** (free, 300 a day, no domain needed):
  1. Sign up at https://www.brevo.com.
  2. Go to **Senders, Domains & Dedicated IPs → Senders → Add a sender**, enter your Gmail address, and click the confirmation link Brevo emails you.
  3. Go to **SMTP & API → API Keys → Generate a new API key** and copy it.
  4. In Render → lendloop-api → **Environment**, set:
     - `EMAIL_PROVIDER` = `brevo`
     - `BREVO_API_KEY` = the key
     - `EMAIL_FROM` = `LendLoop <your-verified@gmail.com>` (exactly the verified sender)
     - `EMAIL_LOG_COPY` = `true` (optional: codes also stay in the Logs while you test)
  5. **Save, rebuild and deploy**, then sign up with a new address and check that inbox, including the spam folder.

  Once email arrives reliably, set `EMAIL_LOG_COPY` = `false` so verification codes stop appearing in the logs. If emails don't arrive, Render's Logs show `Brevo failed with HTTP <status>`: 401 means a wrong key; 400 usually means `EMAIL_FROM` isn't the verified sender. Mail from a Gmail address may land in spam; a domain you own (verified in Brevo or Resend) fixes that later.

## Troubleshooting

| Symptom                                    | Check                                                                                                                                                 |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site works but every action fails          | Vercel `API_PROXY_TARGET` must be the Render URL with no trailing slash. Redeploy Vercel after changing it, because rewrites are fixed at build time. |
| First action after a while takes ~1 min    | Render waking up. Normal on the free plan, or add the UptimeRobot monitor.                                                                            |
| Render deploy fails: environment error     | Render → Logs shows which variable is wrong.                                                                                                          |
| `relation ... does not exist`              | Migrations didn't run. Check the GitHub `migrate` job, or run the **Database** workflow with `migrate`.                                               |
| Photo upload fails (CORS error in console) | The B2 CORS rule must include your Vercel URL and apply to the S3 API.                                                                                |
| Live updates don't arrive                  | Vercel `NEXT_PUBLIC_REALTIME_URL` is the Render URL, and Render `CORS_ORIGINS` is the exact Vercel URL.                                               |
| Rate limits or audit IPs look wrong        | `TRUST_PROXY=2` assumes browser → Vercel → Render. Check the IPs in the platform audit log, and tell the developer if they all look the same.         |
