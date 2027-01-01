#!/usr/bin/env bash
#
# Give the TEST site one login per role, each with a fresh random password.
# For each role it takes the most active existing (masked) user, so the login
# comes with realistic data: leads, applications, payments.
#
# The logins are written to /root/upcarrera-staging-test-logins.txt (root only).
# Never commit or paste them anywhere public. Re-run after every refresh-db.sh.
#
#   /opt/upcarrera-staging/deploy/staging/set-test-logins.sh
set -euo pipefail

STAGING_DIR=/opt/upcarrera-staging
DB_ENV="$STAGING_DIR/deploy/staging/.env.db"
CONTAINER=upcarrera-staging-db
BCRYPTJS="$STAGING_DIR/apps/api/node_modules/bcryptjs"
OUT=/root/upcarrera-staging-test-logins.txt

[ -d "$BCRYPTJS" ] || { echo "Run deploy-staging.sh first (needs node_modules)" >&2; exit 1; }
set -a; . "$DB_ENV"; set +a
DB="$MARIADB_DATABASE"
[ "$DB" = "lms_upcarrera_staging" ] || { echo "Refusing: unexpected test DB '$DB'" >&2; exit 1; }
sql() { docker exec -i -e MYSQL_PWD="$MARIADB_PASSWORD" "$CONTAINER" mariadb -u"$MARIADB_USER" -N "$DB" "$@"; }

umask 077
TMP="$(mktemp)"
{
  echo "upCarrera CRM TEST site logins - created $(date '+%d %b %Y %H:%M %Z')"
  echo "Admin portal:      https://test-admin.upcarrera.com"
  echo "Counsellor portal: https://test-admissions.upcarrera.com"
  echo "Data on the test site is a masked copy of live. Nothing here affects the live CRM."
  echo
} > "$TMP"

# role_id:username  (1 Super Admin, 7 Admin, 6 Consultant = counsellor, 103 Accounts)
for spec in "1:test.superadmin" "7:test.admin" "6:test.counsellor" "103:test.accounts"; do
  role="${spec%%:*}"; login="${spec#*:}"
  uid=$(sql -e "SELECT u.id FROM users u WHERE u.role_id = $role AND u.deleted_at IS NULL
                ORDER BY (SELECT COUNT(*) FROM applications a
                          WHERE a.created_by = u.id OR a.pipeline_user = u.id) DESC, u.id
                LIMIT 1;")
  if [ -z "$uid" ]; then echo "$login: no active user with role $role, skipped" >> "$TMP"; continue; fi
  title=$(sql -e "SELECT title FROM user_role WHERE id = $role;")
  pw=$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 14)
  hash=$(PW="$pw" node -e "process.stdout.write(require('$BCRYPTJS').hashSync(process.env.PW, 10))")
  sql -e "UPDATE users SET username = '$login', email = '$login@example.invalid',
            name = CONCAT('Test ', '$title'), password = '$hash', status = 1
          WHERE id = $uid;"
  printf '%-18s username: %-17s password: %s   (%s, user id %s)\n' "$title" "$login" "$pw" "role $role" "$uid" >> "$TMP"
done

mv "$TMP" "$OUT"
chmod 600 "$OUT"
echo "==> Test logins written to $OUT (root only)."
