# PostgreSQL 18 local compose migration

`compose.dev.yaml` now starts PostgreSQL 18 with `staryl-postgres-18-data` at
the PostgreSQL 18 image data root, `/var/lib/postgresql`. It does not mount the
PostgreSQL 15 volume. Docker keeps the old named volume until you remove it
yourself.

Before updating this checkout, export the PostgreSQL 15 database:

```bash
docker compose -f compose.dev.yaml up -d postgres
docker compose -f compose.dev.yaml exec -T postgres \
  pg_dump -U postgres -d staryl > staryl-pg15.sql
docker compose -f compose.dev.yaml down
```

After updating the checkout, start PostgreSQL 18 and restore the export:

```bash
docker compose -f compose.dev.yaml up -d postgres
docker compose -f compose.dev.yaml exec -T postgres \
  psql -U postgres -d staryl < staryl-pg15.sql
```

Check the restored database before removing the old volume:

```bash
docker compose -f compose.dev.yaml exec -T postgres \
  psql -U postgres -d staryl -c '\\dt'
```

`docker compose down` keeps named volumes. Do not use `docker compose down -v`
until the restored PostgreSQL 18 database is verified.
