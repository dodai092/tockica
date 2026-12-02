#!/usr/bin/env bash
# Restores a nightly backup into an EMPTY database, to prove the backup works or to rebuild after a loss
# (plan 2026-12-02, Task 5). Never into the live database: it refuses that before it touches anything.
#
#   DATABASE_URL=<the LIVE database, only to refuse it> app/scripts/restore.sh PREFIX IDENTITY TARGET_URL
#
#   PREFIX     the downloaded files without their ending: ./2026-12-02 for ./2026-12-02.public.pgc.age
#              and ./2026-12-02.auth.pgc.age
#   IDENTITY   the age private key file (Antun's or Dunia's), kept outside the repo
#   TARGET_URL an empty Supabase project's connection string, session pooler, port 5432
#
# Order: the login users first (auth.users, auth.identities, into the tables a new Supabase project already has),
# then the public schema. Afterwards compare row counts with the dump's manifest (app/scripts/backup-manifest.js).
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: restore.sh PREFIX IDENTITY TARGET_URL" >&2
  exit 2
fi
prefix=$1
identity=$2
target=$3

if [ -z "${DATABASE_URL:-}" ]; then
  echo "Set DATABASE_URL to the LIVE database. It is only used to refuse restoring into it." >&2
  exit 1
fi

# user@host:port/db, without password or options. Supabase poolers share one host across projects, so the user
# (postgres.<project ref>) has to be part of the comparison.
norm() { printf '%s' "$1" | sed -E 's#^[a-zA-Z]+://##; s#^([^:@/]+)(:[^@/]*)?@#\1@#; s#[?#].*$##; s#/$##'; }
if [ "$(norm "$target")" = "$(norm "$DATABASE_URL")" ]; then
  echo "Refusing: the target is the live database." >&2
  exit 1
fi

for tool in age pg_restore psql mktemp; do
  command -v "$tool" >/dev/null || { echo "Needs $tool on PATH." >&2; exit 1; }
done
for f in "$prefix.public.pgc.age" "$prefix.auth.pgc.age" "$identity"; do
  [ -f "$f" ] || { echo "Missing file: $f" >&2; exit 1; }
done

# A table that does not exist yet counts as empty. A connection that fails shows in the restore below.
rows=$(psql "$target" -tAc "select count(*) from public.accounts" 2>/dev/null || echo 0)
if [ "${rows:-0}" != "0" ]; then
  echo "Refusing: the target already has accounts. Restore only into an empty database." >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
age -d -i "$identity" -o "$work/auth.pgc" "$prefix.auth.pgc.age"
age -d -i "$identity" -o "$work/public.pgc" "$prefix.public.pgc.age"

pg_restore --data-only --no-owner --exit-on-error -d "$target" "$work/auth.pgc"
pg_restore --no-owner --no-privileges --exit-on-error -d "$target" "$work/public.pgc"
echo "Restored. Now run the manifest on the target and compare it with the backup's manifest."
