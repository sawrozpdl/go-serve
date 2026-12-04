#!/usr/bin/env bash
# One-time (idempotent) provisioning of GoServe staging on the shared Oracle box.
# Run from a checkout on your laptop:
#
#   infra/staging/install.sh [path/to/ci_deploy_key.pub]
#
# It copies infra/staging/* to the box and, as root there:
#   - creates /opt/goserve-staging/{data/pg,data/uploads,certs}
#   - generates .env + api.env + the mailpit TLS cert ONCE (never overwrites)
#   - installs goserve-staging-deploy{,-ssh} to /usr/local/bin
#   - creates the `goserve-staging` CI user, its forced-command key and a
#     sudoers drop-in that allows exactly goserve-staging-deploy
#
# It does NOT start the app — the first deploy (deploy.sh or CI) does that.
# Nothing outside /opt/goserve-staging, that user, /etc/sudoers.d/goserve-staging
# and the two /usr/local/bin scripts is touched.
set -euo pipefail
HOST=${STAGING_SSH:-ubuntu@140.238.227.138}
KEY=${STAGING_SSH_KEY:-$HOME/Downloads/ssh-key-2026-05-11.key}
STAGING_HOST=${STAGING_HOST:-goserve-staging.140-238-227-138.sslip.io}
pub=${1:-}
here=$(cd "$(dirname "$0")" && pwd)

ssh_() { ssh -i "$KEY" -o IdentitiesOnly=yes "$HOST" "$@"; }

ssh_ 'rm -rf /tmp/goserve-staging-src && mkdir -p /tmp/goserve-staging-src'
tar -C "$here" -cz docker-compose.yml Caddyfile initdb.sh goserve-staging-deploy goserve-staging-deploy-ssh \
  | ssh_ 'tar -xz -C /tmp/goserve-staging-src'
if [ -n "$pub" ]; then ssh_ 'cat > /tmp/goserve-staging-src/ci.pub' < "$pub"; fi

ssh_ "sudo STAGING_HOST='$STAGING_HOST' bash -s" <<'REMOTE'
set -euo pipefail
S=/tmp/goserve-staging-src
D=/opt/goserve-staging
rnd() { openssl rand -hex "${1:-24}"; }

install -d -m 755 "$D" "$D/data"
install -d -m 700 -o 70 -g 70 "$D/data/pg"           # postgres:alpine uid
install -d -m 755 -o 65532 -g 65532 "$D/data/uploads"   # distroless nonroot
install -d -m 755 "$D/certs"
install -m 644 "$S/docker-compose.yml" "$S/Caddyfile" "$D/"
install -m 755 "$S/initdb.sh" "$D/"
install -m 755 "$S/goserve-staging-deploy" "$S/goserve-staging-deploy-ssh" /usr/local/bin/

# --- mailpit TLS: a private staging CA + a leaf for "mailpit" -------------
if [ ! -f "$D/certs/ca.crt" ]; then
  cd "$D/certs"
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=goserve-staging-ca" \
    -keyout ca.key -out ca.crt 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=mailpit" -keyout mailpit.key -out mailpit.csr 2>/dev/null
  printf 'subjectAltName=DNS:mailpit\nextendedKeyUsage=serverAuth\n' > ext.cnf
  openssl x509 -req -in mailpit.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 3650 \
    -extfile ext.cnf -out mailpit.crt 2>/dev/null
  rm -f mailpit.csr ext.cnf ca.srl ca.key        # the CA signs exactly one leaf
  chmod 644 ca.crt mailpit.crt mailpit.key
  cd - >/dev/null
fi

# --- secrets (generated once) ---------------------------------------------
if [ ! -f "$D/.env" ]; then
  mail_pw=$(rnd 12)
  mail_hash=$(docker run --rm caddy:2-alpine caddy hash-password --plaintext "$mail_pw")
  umask 077
  cat > "$D/.env" <<EOF
# compose-level secrets for goserve-staging (root 600). Generated $(date -u +%F).
STAGING_HOST=$STAGING_HOST
POSTGRES_SUPERUSER_PASSWORD=$(rnd)
GOSERVE_DB_PASSWORD=$(rnd)
APP_USER_DB_PASSWORD=$(rnd)
MAIL_UI_USER=qa
MAIL_UI_HASH='$mail_hash'
EOF
  echo "$mail_pw" > "$D/.mail-ui-password"
  umask 022
fi
envval() { sed -n "s/^$1=//p" "$D/.env" | head -1; }

if [ ! -f "$D/api.env" ]; then
  h=$(envval STAGING_HOST)
  umask 077
  cat > "$D/api.env" <<EOF
# goserve-staging API env (root 600). Prod-mode on purpose: same security
# headers, sanitized errors, JSON logs and secret checks as production.
APP_ENV=prod
LOG_FORMAT=json
DATABASE_URL=postgres://goserve:$(envval GOSERVE_DB_PASSWORD)@db:5432/goserve?sslmode=disable
APP_DATABASE_URL=postgres://app_user:$(envval APP_USER_DB_PASSWORD)@db:5432/goserve?sslmode=disable
ROOT_DOMAIN=$h
PUBLIC_API_URL=https://$h
APP_URL=https://$h
CORS_ORIGINS=https://$h
POST_LOGIN_REDIRECT_URL=https://$h/login/callback
STORAGE_LOCAL_PUBLIC_BASE=https://$h/uploads
SESSION_SECRET=$(rnd 32)
FISCAL_ENCRYPTION_KEY=$(openssl rand -base64 32)
CBMS_MODE=mock
PLATFORM_JOBS_ENABLED=false

# All mail goes to mailpit (https://$h/mail/) — nothing leaves the box.
MAIL_SMTP_HOST=mailpit
MAIL_SMTP_PORT=1025
MAIL_SMTP_USERNAME=staging
MAIL_SMTP_PASSWORD=staging
MAIL_FROM=no-reply@goserve-staging.test
MAIL_FROM_NAME=GoServe Staging
OTP_EMAIL_HOURLY_CAP=50

# Log in with this address via email OTP (code shows up in mailpit) to get /super.
PLATFORM_ADMIN_EMAILS=admin@goserve.test

# Optional: Google sign-in. Add https://$h/auth/google/callback as an
# authorized redirect URI on an OAuth client, then fill these in.
#GOOGLE_OAUTH_CLIENT_ID=
#GOOGLE_OAUTH_CLIENT_SECRET=
#GOOGLE_OAUTH_REDIRECT_URL=https://$h/auth/google/callback
EOF
  umask 022
fi
chmod 600 "$D/.env" "$D/api.env"

# --- CI deploy user ---------------------------------------------------------
id goserve-staging >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash goserve-staging
install -d -m 750 -o goserve-staging -g goserve-staging /var/lib/goserve-staging-incoming
install -d -m 700 -o goserve-staging -g goserve-staging /home/goserve-staging/.ssh
if [ -f "$S/ci.pub" ]; then
  printf 'command="/usr/local/bin/goserve-staging-deploy-ssh",restrict %s\n' "$(cat "$S/ci.pub")" \
    > /home/goserve-staging/.ssh/authorized_keys
  chown goserve-staging:goserve-staging /home/goserve-staging/.ssh/authorized_keys
  chmod 600 /home/goserve-staging/.ssh/authorized_keys
fi
printf 'goserve-staging ALL=(root) NOPASSWD: /usr/local/bin/goserve-staging-deploy\n' > /tmp/gs-sudoers
visudo -cf /tmp/gs-sudoers >/dev/null && install -m 440 /tmp/gs-sudoers /etc/sudoers.d/goserve-staging
rm -f /tmp/gs-sudoers

rm -rf "$S"
echo "installed. mail UI login: qa / $(cat "$D/.mail-ui-password")"
REMOTE
