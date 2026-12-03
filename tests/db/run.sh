#!/usr/bin/env bash
# Runs the migrations and the security tests against a throwaway PostgreSQL database.
# Needs a local PostgreSQL 15+ server. Defaults match the test container; override
# PGHOST / PGPORT / PGUSER as needed.
set -euo pipefail
cd "$(dirname "$0")/../.."

export PGHOST="${PGHOST:-/tmp/pgdb}" PGPORT="${PGPORT:-5433}" PGUSER="${PGUSER:-postgres}"
DB="flattum_admin_test"

psql -q -d postgres -c "drop database if exists $DB" -c "create database $DB"
run() { psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$1"; }

run tests/db/00_supabase_mock.sql
for m in supabase/migrations/*.sql; do run "$m"; done
run tests/db/seed_test_superusers.sql
run tests/db/helpers.sql
psql -v ON_ERROR_STOP=1 -d "$DB" -f tests/db/test_security.sql 2>&1 | sed -n 's/^psql:[^:]*:[0-9]*: NOTICE:  //p; /PASSED/p; /ERROR/p'
