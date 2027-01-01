#!/usr/bin/env bash
#
# Build + (re)start the upCarrera CRM TEST site from the `staging` branch.
# Runs only in /opt/upcarrera-staging and only touches the PM2 process
# 'upcarrera-api-staging'. The live app (/opt/upcarrera, 'upcarrera-api') is never touched.
#
#   /opt/upcarrera-staging/deploy/staging/deploy-staging.sh
#
# Builds run at low CPU priority (nice) so the live CRM stays responsive.
set -euo pipefail

STAGING_DIR=/opt/upcarrera-staging
BRANCH="${STAGING_BRANCH:-staging}"

cd "$STAGING_DIR"
[ "$(pwd -P)" = "$STAGING_DIR" ] || { echo "Refusing: not in $STAGING_DIR" >&2; exit 1; }
[ -f apps/api/.env ] || { echo "Missing apps/api/.env (see deploy/staging/README.md)" >&2; exit 1; }
grep -q '^PORT=3001$' apps/api/.env || { echo "Refusing: apps/api/.env must set PORT=3001" >&2; exit 1; }
if grep -q '10\.122\.0\.2' apps/api/.env; then
  echo "Refusing: apps/api/.env points at the LIVE database server" >&2; exit 1
fi

echo "==> [1/5] Update code to origin/$BRANCH"
git fetch --prune origin
git checkout -q "$BRANCH"
git reset -q --hard "origin/$BRANCH"
echo "    at $(git log -1 --format='%h %s')"

# Relative API base: both test hostnames call their own /api (same as live).
export VITE_API_URL=/api

echo "==> [2/5] Install dependencies"
nice -n 10 pnpm install --frozen-lockfile

echo "==> [3/5] Generate Prisma client"
nice -n 10 pnpm --filter @upcarrera/api exec prisma generate

echo "==> [4/5] Build api + web"
nice -n 10 pnpm build
test -f apps/web/dist/index.html || { echo "ERROR: web build missing" >&2; exit 1; }
if grep -rqs "localhost:3000" apps/web/dist; then
  echo "ERROR: 'localhost:3000' leaked into the web bundle" >&2; exit 1
fi

echo "==> [5/5] (Re)start the test API"
if pm2 describe upcarrera-api-staging >/dev/null 2>&1; then
  pm2 reload deploy/staging/ecosystem.staging.config.js --update-env
else
  pm2 start deploy/staging/ecosystem.staging.config.js
fi
pm2 save

echo "==> Test site deployed. Check: curl -fsS http://127.0.0.1:3001/api/health"
