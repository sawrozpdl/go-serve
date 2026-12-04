#!/usr/bin/env bash
# Manual staging deploy from a laptop (CI does the same on push to `qa`).
#
#   infra/staging/deploy.sh            # deploys HEAD with the admin (ubuntu) key
#   STAGING_CI_KEY=~/.ssh/goserve-staging-ci infra/staging/deploy.sh
#                                      # same, through the restricted CI user
#
# Builds linux/arm64 server+migrate and the web bundle from a CLEAN export of
# HEAD (so untracked local .env files can't leak into the bundle), then pipes
# them to goserve-staging-deploy-ssh on the box.
set -euo pipefail
HOST=${STAGING_SSH:-ubuntu@140.238.227.138}
KEY=${STAGING_SSH_KEY:-$HOME/Downloads/ssh-key-2026-05-11.key}
STAGING_HOST=${STAGING_HOST:-goserve-staging.140-238-227-138.sslip.io}
root=$(git rev-parse --show-toplevel)
sha=$(git -C "$root" rev-parse --short=7 HEAD)
rel=$(date -u +%Y%m%d%H%M%S)-$sha
git -C "$root" diff --quiet HEAD || echo "note: uncommitted changes are NOT deployed (building $sha)"

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
git -C "$root" archive HEAD | tar -x -C "$work/" && mkdir -p "$work/rel"

echo "==> api (linux/arm64)"
(cd "$work/apps/api" && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "$work/rel/server" ./cmd/server \
  && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "$work/rel/migrate" ./cmd/migrate)

echo "==> web"
(cd "$work" && pnpm install --frozen-lockfile --filter @cafe-mgmt/web... >/dev/null \
  && VITE_API_BASE_URL="https://$STAGING_HOST" VITE_WS_BASE_URL="wss://$STAGING_HOST" \
     pnpm --filter @cafe-mgmt/web build >/dev/null)
cp -R "$work/apps/web/dist" "$work/rel/web"

echo "==> deploy $rel"
if [ -n "${STAGING_CI_KEY:-}" ]; then
  tar -C "$work/rel" -cz server migrate web \
    | ssh -i "$STAGING_CI_KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
        -o UserKnownHostsFile="$root/infra/staging/known_hosts" "goserve-staging@${HOST#*@}" "deploy $rel"
else
  tar -C "$work/rel" -cz server migrate web \
    | ssh -i "$KEY" -o IdentitiesOnly=yes "$HOST" \
        "sudo env SSH_ORIGINAL_COMMAND='deploy $rel' /usr/local/bin/goserve-staging-deploy-ssh"
fi
echo "https://$STAGING_HOST"
