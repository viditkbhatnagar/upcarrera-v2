#!/usr/bin/env bash
#
# Copy the LIVE CRM database into the TEST database, then mask personal data.
#
#  - Live is only READ: mariadb-dump --single-transaction, using the live app's own
#    login from /opt/upcarrera/apps/api/.env. Nothing is written to live.
#  - Everything happens on this droplet; no data leaves it.
#  - The test API is stopped until mask-pii.sql has finished, so nobody sees
#    unmasked data. If anything fails, it stays stopped.
#
#   /opt/upcarrera-staging/deploy/staging/refresh-db.sh
#
# Then run set-test-logins.sh (the copy resets every password).
set -euo pipefail

STAGING_DIR=/opt/upcarrera-staging
LIVE_ENV=/opt/upcarrera/apps/api/.env
DB_ENV="$STAGING_DIR/deploy/staging/.env.db"
MASK_SQL="$STAGING_DIR/deploy/staging/mask-pii.sql"
CONTAINER=upcarrera-staging-db
BCRYPTJS="$STAGING_DIR/apps/api/node_modules/bcryptjs"

[ -f "$DB_ENV" ] || { echo "Missing $DB_ENV" >&2; exit 1; }
[ -f "$MASK_SQL" ] || { echo "Missing $MASK_SQL" >&2; exit 1; }
[ -d "$BCRYPTJS" ] || { echo "Run deploy-staging.sh first (needs node_modules)" >&2; exit 1; }
set -a; . "$DB_ENV"; set +a
STAGING_DB="$MARIADB_DATABASE"
[ "$STAGING_DB" = "lms_upcarrera_staging" ] || { echo "Refusing: unexpected test DB '$STAGING_DB'" >&2; exit 1; }

# Live connection details, parsed from the live app's DATABASE_URL (never printed).
eval "$(python3 - "$LIVE_ENV" <<'PY'
import re, shlex, sys, urllib.parse
env = open(sys.argv[1]).read()
url = re.search(r'^DATABASE_URL="?([^"\n]+)"?', env, re.M).group(1)
u = urllib.parse.urlparse(url)
for key, val in (("LIVE_HOST", u.hostname), ("LIVE_PORT", str(u.port or 3306)),
                 ("LIVE_USER", urllib.parse.unquote(u.username or "")),
                 ("LIVE_PASS", urllib.parse.unquote(u.password or "")),
                 ("LIVE_DB", u.path.lstrip("/"))):
    print(f"{key}={shlex.quote(val)}")
PY
)"
[ "$LIVE_DB" != "$STAGING_DB" ] || { echo "Refusing: live and test DB names match" >&2; exit 1; }

health=$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || true)
[ "$health" = "healthy" ] || { echo "Test DB container '$CONTAINER' is not healthy ($health)" >&2; exit 1; }

root_sql()    { docker exec -i -e MYSQL_PWD="$MARIADB_ROOT_PASSWORD" "$CONTAINER" mariadb -uroot "$@"; }
staging_sql() { docker exec -i -e MYSQL_PWD="$MARIADB_PASSWORD" "$CONTAINER" mariadb -u"$MARIADB_USER" "$@"; }

if pm2 describe upcarrera-api-staging >/dev/null 2>&1; then
  pm2 stop upcarrera-api-staging >/dev/null
fi
trap 'echo "!! Refresh failed - the test API stays stopped (no unmasked data is served)." >&2' ERR

echo "==> [1/4] Recreate an empty $STAGING_DB"
root_sql -e "DROP DATABASE IF EXISTS \`$STAGING_DB\`;
  CREATE DATABASE \`$STAGING_DB\` CHARACTER SET utf8mb3 COLLATE utf8mb3_general_ci;
  GRANT ALL PRIVILEGES ON \`$STAGING_DB\`.* TO '$MARIADB_USER'@'%';"

echo "==> [2/4] Copy live $LIVE_DB -> $STAGING_DB (read-only on live)"
docker exec -e MYSQL_PWD="$LIVE_PASS" "$CONTAINER" \
  mariadb-dump -h"$LIVE_HOST" -P"$LIVE_PORT" -u"$LIVE_USER" \
    --single-transaction --quick --skip-lock-tables --no-tablespaces \
    --skip-triggers --skip-routines --skip-events --hex-blob "$LIVE_DB" \
  | root_sql "$STAGING_DB"
echo "    tables: $(root_sql -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$STAGING_DB'")"

echo "==> [3/4] Mask personal data"
SALT=$(openssl rand -hex 16)
UNUSABLE_HASH=$(node -e "process.stdout.write(require('$BCRYPTJS').hashSync(require('crypto').randomBytes(32).toString('base64'), 10))")
{ printf "SET @mask_salt = '%s';\nSET @unusable_hash = '%s';\n" "$SALT" "$UNUSABLE_HASH"; cat "$MASK_SQL"; } \
  | staging_sql "$STAGING_DB"

echo "==> [4/4] Check the masking"
leftover=$(staging_sql -N "$STAGING_DB" -e "SELECT
    (SELECT COUNT(*) FROM users WHERE email <> '' AND email NOT LIKE '%@example.invalid')
  + (SELECT COUNT(*) FROM applications WHERE email <> '' AND email NOT LIKE '%@example.invalid')
  + (SELECT COUNT(*) FROM leads WHERE email <> '' AND email NOT LIKE '%@example.invalid')
  + (SELECT COUNT(*) FROM external_referee WHERE email <> '' AND email NOT LIKE '%@example.invalid')
  + (SELECT COUNT(*) FROM applications WHERE name <> '' AND name NOT LIKE 'Applicant %')
  + (SELECT COUNT(*) FROM leads WHERE title <> '' AND title NOT LIKE 'Lead %')
  + (SELECT COUNT(DISTINCT password) - 1 FROM users)
  + (SELECT COUNT(*) FROM settings WHERE item IN ('razorpay_api_key','razorpay_api_secret_key') AND value <> '')
  + (SELECT COUNT(*) FROM live_settings WHERE api_client_secret IS NOT NULL)")
if [ "$leftover" != "0" ]; then
  echo "!! Masking check failed ($leftover rows still look real) - test API stays stopped." >&2
  exit 1
fi
echo "    masking check passed"

trap - ERR
if pm2 describe upcarrera-api-staging >/dev/null 2>&1; then
  pm2 start upcarrera-api-staging >/dev/null
  echo "==> Test API started again"
fi
echo "==> Done. Now run: $STAGING_DIR/deploy/staging/set-test-logins.sh"
