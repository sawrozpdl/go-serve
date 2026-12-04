#!/usr/bin/env bash
# Give staging the SAME Google OAuth client as prod, and make prod's platform
# admins owners of the seeded "Sahan Cafe" on staging.
#
#   infra/staging/google-from-prod.sh                     # read them from prod's env over SSH
#   GOOGLE_CLIENT_JSON=~/Downloads/client_secret_….json ADMIN_EMAILS=you@gmail.com \
#     infra/staging/google-from-prod.sh                   # no prod access needed
#
# The JSON is GCP's "Download JSON" for the web client (or a new secret added to
# it — adding a second secret does not disturb prod's).
#
# Prereq (done once, in GCP → APIs & Services → Credentials → prod web client):
#   Authorized JavaScript origin:  https://goserve-staging.140-238-227-138.sslip.io
#   Authorized redirect URI:       https://goserve-staging.140-238-227-138.sslip.io/auth/google/callback
#
# Values flow over the pipe and are never printed. Re-runnable.
set -euo pipefail
PROD=${PROD_SSH:-ubuntu@202.51.83.57};      PROD_KEY=${PROD_SSH_KEY:-$HOME/.ssh/goserve.pem}
STG=${STAGING_SSH:-ubuntu@140.238.227.138}; STG_KEY=${STAGING_SSH_KEY:-$HOME/Downloads/ssh-key-2026-05-11.key}

stg() { ssh -i "$STG_KEY" -o IdentitiesOnly=yes "$STG" "$@"; }

# 1) upload the staging half; 2) pipe prod's three lines into it on stdin.
stg 'cat > /tmp/goserve-staging-google.sh' <<'REMOTE'
set -euo pipefail
D=/opt/goserve-staging
from_prod=$(cat)
# prod's env file quotes its values ('…'); strip one layer of ' or " quotes.
get() { printf '%s\n' "$from_prod" | sed -n "s/^$1=//p" | head -1 | sed -E "s/^(['\"])(.*)\\1\$/\\2/"; }
id=$(get GOOGLE_OAUTH_CLIENT_ID); secret=$(get GOOGLE_OAUTH_CLIENT_SECRET); admins=$(get PLATFORM_ADMIN_EMAILS)
[ -n "$id" ] && [ -n "$secret" ] || { echo "prod env has no Google client — nothing changed" >&2; exit 1; }
host=$(sed -n 's/^STAGING_HOST=//p' "$D/.env")
all_admins=$(printf '%s,admin@goserve.test' "$admins" | tr ',' '\n' | sed 's/^ *//;s/ *$//' | grep . | sort -fu | paste -sd, -)

tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
grep -vE '^#?(GOOGLE_OAUTH_CLIENT_ID|GOOGLE_OAUTH_CLIENT_SECRET|GOOGLE_OAUTH_REDIRECT_URL|PLATFORM_ADMIN_EMAILS)=' "$D/api.env" > "$tmp"
cat >> "$tmp" <<EOF
GOOGLE_OAUTH_CLIENT_ID=$id
GOOGLE_OAUTH_CLIENT_SECRET=$secret
GOOGLE_OAUTH_REDIRECT_URL=https://$host/auth/google/callback
PLATFORM_ADMIN_EMAILS=$all_admins
EOF
install -m 600 "$tmp" "$D/api.env"

cd "$D"
dc() { docker compose --env-file .env --env-file .release "$@"; }
dc up -d --no-deps --force-recreate api >/dev/null 2>&1

# Prod's platform admins → owners of the seeded café (users are matched by email
# at Google sign-in, so pre-creating the row is enough).
IFS=, read -ra emails <<<"$admins"
for e in "${emails[@]}"; do
  e=$(echo "$e" | xargs); [ -n "$e" ] || continue
  dc exec -T db psql -q -U postgres -d goserve -v ON_ERROR_STOP=1 -v email="$e" <<'SQL'
WITH t AS (SELECT id FROM tenants WHERE slug = 'sahan'),
u AS (INSERT INTO users (email, name) VALUES (:'email', split_part(:'email', '@', 1))
      ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id),
m AS (INSERT INTO tenant_members (tenant_id, user_id, status)
      SELECT t.id, u.id, 'active' FROM t, u
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET status = 'active' RETURNING tenant_id, user_id)
INSERT INTO tenant_member_roles (tenant_id, user_id, role_id)
SELECT m.tenant_id, m.user_id, r.id FROM m JOIN roles r ON r.tenant_id = m.tenant_id AND r.key = 'owner'
ON CONFLICT DO NOTHING;
SQL
done

for i in $(seq 1 20); do
  docker exec goserve-staging-goserve-edge-1 wget -qO- http://goserve-staging-api:8080/auth/config 2>/dev/null | grep -q '"google_enabled":true' \
    && { echo "google sign-in enabled; $(echo "$admins" | tr ',' '\n' | grep -c .) admin(s) are owners of Sahan Cafe"; exit 0; }
  sleep 1
done
echo "api did not come back with google_enabled — check: docker compose logs api" >&2; exit 1
REMOTE

# Produce the three KEY=value lines, or fail loudly before touching staging.
source_values() {
  if [ -n "${GOOGLE_CLIENT_JSON:-}" ]; then
    [ -n "${ADMIN_EMAILS:-}" ] || { echo "set ADMIN_EMAILS=you@gmail.com[,…] with GOOGLE_CLIENT_JSON" >&2; return 1; }
    python3 -I - "$GOOGLE_CLIENT_JSON" "$ADMIN_EMAILS" <<'PY'   # heredoc = its own stdin
import json, sys
c = json.load(open(sys.argv[1]))
c = c.get("web") or c.get("installed") or c
print("GOOGLE_OAUTH_CLIENT_ID=" + c["client_id"])
print("GOOGLE_OAUTH_CLIENT_SECRET=" + c["client_secret"])
print("PLATFORM_ADMIN_EMAILS=" + sys.argv[2])
PY
  else
    # -n: this script is often piped into bash, so stdin IS the rest of the
    # script — an ssh reading stdin would swallow it and bash would exit silently.
    ssh -n -o ConnectTimeout=10 -i "$PROD_KEY" -o IdentitiesOnly=yes "$PROD" \
      'sudo grep -E "^(GOOGLE_OAUTH_CLIENT_ID|GOOGLE_OAUTH_CLIENT_SECRET|PLATFORM_ADMIN_EMAILS)=" /opt/cafe/.env' \
      || { echo "could not read prod's env (DataHub only admits SSH from its allow-listed IP)." >&2
           echo "Use GOOGLE_CLIENT_JSON=… ADMIN_EMAILS=… instead — see the header." >&2; return 1; }
  fi
}
vals=$(source_values) || { stg 'rm -f /tmp/goserve-staging-google.sh' </dev/null; exit 1; }
printf '%s\n' "$vals" \
| stg 'sudo bash /tmp/goserve-staging-google.sh; rc=$?; rm -f /tmp/goserve-staging-google.sh; exit $rc'
