# Staging — shared Oracle box

**URL:** https://goserve-staging.140-238-227-138.sslip.io  (sslip.io resolves the
name to the IP; Let's Encrypt cert via the box's Traefik; no domain needed)

**Deploys:** push/merge to `qa` → `.github/workflows/deploy-staging.yml`. API + web only;
mobile OTA and landing are never deployed from `qa`.

```
GitHub runner: go build linux/arm64 + vite build (staging origin baked in)
  ──ssh──► goserve-staging@140.238.227.138   key pinned to command=goserve-staging-deploy-ssh,restrict
             └─ sudo goserve-staging-deploy: docker build local images → migrate up
                  → recreate api + goserve-edge → /healthz in 40 s, else roll back

Internet ─► coolify-proxy (Traefik :443, LE cert) ─► goserve-edge (Caddy :80)
                                                       ├─ SPA (/srv)
                                                       ├─ /v1 /auth /public /ws /mcp /uploads /healthz ─► api:8080
                                                       └─ /mail/ (basic auth) ─► mailpit
                                    api ─► db (Postgres 18)   api ─SMTP/STARTTLS─► mailpit
```

## The box is SHARED — rules

`ubuntu@140.238.227.138` (key `~/Downloads/ssh-key-2026-05-11.key`, arm64, Ubuntu 24.04)
also runs a production replica of an unrelated project, Coolify, Plane, etc.

- Everything of ours is the `goserve-staging` compose project in `/opt/goserve-staging`.
  Never run compose commands without `--project-directory /opt/goserve-staging`.
- No host ports are published. Only `goserve-edge` joins the shared `coolify` network
  (that's how Traefik reaches it).
- On the shared network, bare service names collide with other projects (someone
  else's container already answers to `mailpit`). The edge only dials the
  project-unique aliases `goserve-staging-api` / `goserve-staging-mailpit`.
  Keep it that way for anything new.
- Resource limits on every service (db 1 GB, api 512 MB, mailpit 256 MB, edge 128 MB).
- Footprint outside `/opt/goserve-staging`: user `goserve-staging`,
  `/etc/sudoers.d/goserve-staging`, `/usr/local/bin/goserve-staging-deploy{,-ssh}`,
  `/var/lib/goserve-staging-incoming`.

## Logging in

Staging runs `APP_ENV=prod` (same headers, error sanitising, secret checks as prod),
so there is no dev-login. Use **email OTP**: every email staging sends lands in
Mailpit at **/mail/** (user `qa`, password in `/opt/goserve-staging/.mail-ui-password`).
Nothing reaches a real inbox, so any address works.

- **Google sign-in** uses prod's OAuth client (staging origin + `/auth/google/callback` are
  registered on it). `infra/staging/google-from-prod.sh` copies the client id/secret and
  `PLATFORM_ADMIN_EMAILS` from prod into `api.env` without printing them, and makes each
  prod platform admin an **owner of Sahan Cafe**. Re-run it after rotating the client.
- `admin@goserve.test` is also a platform admin (email OTP via Mailpit — the web login
  hides OTP behind `OTP_COMING_SOON` in `apps/web/src/pages/Login.tsx`, so on web this is
  API/mobile only for now).
- **Seed data:** "Sahan Cafe" (`sahan`) from `apps/api/cmd/seed` — 90 days of synthetic
  trading, exclusive VAT 13% + 10% service, Enterprise plan, an open shift; no prod data.
  Seed users `owner|manager|waiter|kitchen@sahan.test` log in via OTP. Re-seed:
  build `GOOS=linux GOARCH=arm64 go build ./cmd/seed`, copy to the box, and
  `docker run --rm --network goserve-staging -v /path/seed:/seed:ro -e DATABASE_URL=postgres://goserve:…@db:5432/goserve?sslmode=disable gcr.io/distroless/static-debian12:nonroot /seed --only sahan --reset`
- CBMS (IRD) runs in `mock` mode.

## Files on the box (`/opt/goserve-staging`)

| | |
|---|---|
| `docker-compose.yml`, `Caddyfile`, `initdb.sh` | copied from this directory by `install.sh` |
| `.env` (600) | compose secrets: DB passwords, host, mail-UI hash. Generated once |
| `api.env` (600) | the API's env. Generated once; edit by hand, then redeploy |
| `.release` | `REL=<live tag>` |
| `data/pg`, `data/uploads` | Postgres data, local-storage uploads (no backups — it's staging) |
| `certs/` | private CA + Mailpit leaf (the API trusts it via `SSL_CERT_DIR`) |

## Operations

```bash
infra/staging/install.sh ~/.ssh/goserve-staging-ci.pub   # (re)install files; never touches secrets/data
infra/staging/deploy.sh                                   # manual deploy of HEAD (admin key)
STAGING_CI_KEY=~/.ssh/goserve-staging-ci infra/staging/deploy.sh   # same, via the CI user

ssh -i ~/Downloads/ssh-key-2026-05-11.key ubuntu@140.238.227.138 'sudo goserve-staging-deploy status'

# logs / psql
ssh … 'cd /opt/goserve-staging && sudo docker compose --env-file .env --env-file .release logs -f api'
ssh … 'cd /opt/goserve-staging && sudo docker compose --env-file .env --env-file .release exec db psql -U postgres goserve'
```

- Migrations are forward-only; a failed health check rolls back the images, not the schema.
- Reset the DB: `docker compose … down db && rm -rf data/pg/* && ` redeploy (initdb reruns).
- The 5 newest image tags are kept; roll back by hand with
  `REL=<old tag> docker compose … up -d --no-deps api goserve-edge` and update `.release`.
- CI key rotation: new ed25519 pair → `install.sh new.pub` → `gh secret set STAGING_SSH_KEY < new`.
- Host key is pinned in `known_hosts` here.
