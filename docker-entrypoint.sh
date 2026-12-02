#!/bin/sh
set -e

# .env.local points DATABASE_URL at the host port (127.0.0.1:55432); inside
# compose the database is reachable by service name instead.
if [ -n "$DATABASE_HOST_OVERRIDE" ]; then
  DATABASE_URL=$(printf '%s' "$DATABASE_URL" | sed -E "s#@[^@/]+/#@${DATABASE_HOST_OVERRIDE}/#")
  export DATABASE_URL
fi

node scripts/migrate.mjs
exec node_modules/.bin/next start
