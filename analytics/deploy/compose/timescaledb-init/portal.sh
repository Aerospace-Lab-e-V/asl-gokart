#!/bin/sh
# Role of the portal (ADR-0005): owns the schema `portal`, which its migrations create, and
# reads the telemetry tables, also those created later by ingest's migrations.
# Runs once, on an empty volume; on an existing one, run these statements by hand.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	CREATE ROLE portal LOGIN PASSWORD '${PORTAL_DB_PASSWORD}';
	GRANT CONNECT, CREATE ON DATABASE "${POSTGRES_DB}" TO portal;
	GRANT USAGE ON SCHEMA public TO portal;
	ALTER DEFAULT PRIVILEGES FOR ROLE "${POSTGRES_USER}" IN SCHEMA public GRANT SELECT ON TABLES TO portal;
EOSQL
