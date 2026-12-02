#!/bin/sh
set -eu

: "${APP_KEY:?Configure a persistent Laravel APP_KEY in Vercel}"
: "${APP_URL:?Configure the public HTTPS application URL}"
: "${DB_URL:?Configure the Supabase Postgres connection URL}"
: "${SUPABASE_S3_ACCESS_KEY_ID:?Configure server-only Supabase S3 credentials}"
: "${SUPABASE_S3_SECRET_ACCESS_KEY:?Configure server-only Supabase S3 credentials}"
: "${SUPABASE_STORAGE_REGION:?Configure the Supabase Storage region}"
: "${SUPABASE_S3_ENDPOINT:?Configure the Supabase S3 endpoint}"

mkdir -p /tmp/ebaryo/bootstrap /tmp/ebaryo/views \
    /tmp/ebaryo/storage/framework/cache/data \
    /tmp/ebaryo/storage/framework/sessions /tmp/ebaryo/storage/logs

# Migrations and seeding are explicit release operations, never cold-start actions.
exec frankenphp run --config /etc/caddy/Caddyfile --adapter caddyfile
