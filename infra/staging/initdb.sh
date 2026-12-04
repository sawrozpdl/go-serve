#!/bin/sh
# First-boot only (docker-entrypoint-initdb.d). Mirrors prod's role layout:
# owner `goserve` = NOSUPERUSER BYPASSRLS (+CREATEROLE so migration 0001 can
# create app/app_user), runtime `app_user` is created by the migrations and
# gets its real password from goserve-staging-deploy.
set -eu
psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -v pw="$GOSERVE_DB_PASSWORD" <<'SQL'
CREATE ROLE goserve LOGIN NOSUPERUSER BYPASSRLS CREATEROLE PASSWORD :'pw';
CREATE DATABASE goserve OWNER goserve;
SQL
psql -v ON_ERROR_STOP=1 -U postgres -d goserve <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
SQL
