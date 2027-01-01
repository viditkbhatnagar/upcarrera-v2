# upCarrera CRM — test site (staging)

A full copy of the CRM where every change is checked before it goes live.

| | Test site | Live site |
|---|---|---|
| Admin portal | https://test-admin.upcarrera.com | https://admin.upcarrera.com |
| Counsellor portal | https://test-admissions.upcarrera.com | https://admissions.upcarrera.com |
| Code | `/opt/upcarrera-staging`, branch `staging` | `/opt/upcarrera`, branch `main` |
| API (PM2) | `upcarrera-api-staging` on `127.0.0.1:3001` | `upcarrera-api` on `127.0.0.1:3000` |
| Database | `lms_upcarrera_staging` in Docker (`upcarrera-staging-db`, MariaDB 10.11, `127.0.0.1:3307`) | `lms_upcarrera` on the CyberPanel droplet (`10.122.0.2`) |
| Uploads | `/opt/upcarrera-staging/apps/api/uploads` (starts empty) | `/opt/upcarrera/apps/api/uploads` |

Both run on the `upcarrera-prod` droplet. The test site never talks to the live
database: its API only knows the Docker database.

## How changes flow

1. Build on a feature branch, open a PR **into `staging`**.
2. Merge it, then deploy the test site: `/opt/upcarrera-staging/deploy/staging/deploy-staging.sh`
3. The team tests on the test site with the test logins (admin, counsellor, accounts).
4. Once they give the OK, merge `staging` into `main` and deploy live as before
   (`cd /opt/upcarrera && git pull && ./deploy/deploy.sh && sudo systemctl reload nginx`).

Database changes (`database/migrations/*.sql`) are run on the test database first, the
same way they will be run live.

## What is switched off on the test site

The test site's `apps/api/.env` has **no** keys for Microsoft Graph email, Ainvox calls,
2factor SMS, Zoom or Razorpay, so those integrations stay "dark" (`isConfigured = false`).
The database copy also blanks the Razorpay keys, the UPI QR and the Zoom secrets that
live in the `settings` / `live_settings` tables. So nothing on the test site can email,
SMS, call or charge a real person.

## Test data

`refresh-db.sh` copies the live database into the test database (live is only read,
with `mariadb-dump --single-transaction`), then runs `mask-pii.sql`:

- names become "Applicant 123", "Lead 45", "Consultant 67", …
- phone numbers, emails, ABC IDs and enrollment numbers are replaced by fakes. The fakes
  are consistent across tables, so a lead and its application still match.
- addresses, notes, remarks, audit-log values and IP addresses are blanked
- every password is replaced by an unusable one; magic links and reset codes are voided
- uploaded files are not copied (document links on the test site point nowhere)

The API is stopped while this runs, so nobody sees unmasked data.

## Test logins

`set-test-logins.sh` gives one existing user per role a test username and a fresh random
password: `test.superadmin`, `test.admin`, `test.counsellor`, `test.accounts`.
They are written to `/root/upcarrera-staging-test-logins.txt` on the droplet (root only).
**Never commit them.** Re-run it after every `refresh-db.sh` (the copy resets passwords).

## One-time setup (per server)

```bash
# code
git clone -b staging https://github.com/viditkbhatnagar/upcarrera-v2.git /opt/upcarrera-staging

# secrets (git-ignored). Alphanumeric values only.
cat > /opt/upcarrera-staging/deploy/staging/.env.db <<EOF
MARIADB_ROOT_PASSWORD=$(openssl rand -hex 24)
MARIADB_DATABASE=lms_upcarrera_staging
MARIADB_USER=upc_staging
MARIADB_PASSWORD=$(openssl rand -hex 24)
EOF
chmod 600 /opt/upcarrera-staging/deploy/staging/.env.db
# apps/api/.env from deploy/staging/env.staging.example (DATABASE_URL uses MARIADB_PASSWORD above)

# database container
docker compose -p upcarrera-staging -f /opt/upcarrera-staging/deploy/staging/docker-compose.db.yml up -d

# build + start, copy + mask the data, test logins
/opt/upcarrera-staging/deploy/staging/deploy-staging.sh
/opt/upcarrera-staging/deploy/staging/refresh-db.sh
/opt/upcarrera-staging/deploy/staging/set-test-logins.sh

# nginx
cp deploy/staging/nginx/upcarrera-staging-zone.conf /etc/nginx/conf.d/
cp deploy/staging/nginx/test.upcarrera.conf /etc/nginx/sites-available/
ln -sf /etc/nginx/sites-available/test.upcarrera.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
# after DNS A records for test-admin / test-admissions point at the droplet:
certbot --nginx -d test-admin.upcarrera.com -d test-admissions.upcarrera.com
```

## Checks

```bash
curl -fsS http://127.0.0.1:3001/api/health          # test API + test DB
curl -fsS http://127.0.0.1:3000/api/health          # live API, untouched
pm2 status                                          # upcarrera-api and upcarrera-api-staging
docker ps --filter name=upcarrera-staging-db
```
