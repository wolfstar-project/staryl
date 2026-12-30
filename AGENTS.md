# Agent Instructions

The authoritative agent guidance for this repository lives in
[.github/copilot-instructions.md](.github/copilot-instructions.md). All
planners, reviewers, and implementers must read that file first — it documents
the architecture, naming conventions, import aliases, command/listener patterns,
and the pre-commit checklist (`pnpm build`, `pnpm lint`, `pnpm prisma:generate`
when the schema changes).

## Quick reference

- Package manager: `pnpm`
- Build: `pnpm build` (`stars build`, using tsdown / rolldown)
- Lint + format: `pnpm lint` (oxlint + oxfmt --check); auto-fix with
  `pnpm lint:fix`
- Prisma 8. The data contract is `src/contract.prisma`; `pnpm prisma:generate`
  writes `contract.json` and `contract.d.ts` to `src/generated/prisma/`.
- `container.prisma` is the Prisma 8 client. Every query is a storage function
  in `src/lib/database/<domain>/storage.ts`, exported by `#lib/database`. Reads
  and single writes take `db.orm` or `tx.orm`; functions that open a transaction
  take `db`. Add one there before a caller needs it. A test that stubs the
  database mocks the storage modules with `tests/helpers/database.ts`.
- No `migrations/` directory exists; the schema is applied with
  `prisma db update`.
- `tests/database.test.ts` runs against a real Postgres when `DATABASE_TEST_URL`
  is set, and empties its tables. Without it, it is skipped.
- Plans produced by **prometheus** are stored under `.atlas/plans/`.
- Conventional Commits are required.
- Translations: [Tolgee](https://tolgee.io) (migrated from Crowdin). Config in
  `.tolgeerc.cjs`; `src/locales/en-US` is push-only (`pnpm tolgee:push`).
  `pnpm tolgee:pull` pulls into `.tolgee-pull/` and
  `scripts/tolgee-pull-remap.ts` merges it onto `src/locales/{locale}` (drops
  untranslated values, rejects placeholder mismatches, lowercases command names,
  keeps the committed key order). `.github/workflows/tolgee-sync.yml` runs it
  nightly through the reusable workflow in `wolfstar-project/.github`; don't
  hand-edit non-`en-US` locale files. Needs `TOLGEE_API_KEY` for push/pull. The
  sync only pulls; `.github/workflows/tolgee-push.yml` sends `en-US` to Tolgee
  (language `en-US` of the project, `--force-mode OVERRIDE`, no
  `--remove-other-keys`) on every push to `main` that touches
  `src/locales/en-US`, so a new or reworded key reaches translators without a
  manual `pnpm tolgee:push`. The project's base language was `en` until
  `pnpm tolgee:rename-languages` renamed it to `en-US` (needs a personal access
  token from `tolgee login <token>`, or `TOLGEE_API_KEY`; a dry run unless
  `--apply`).
- Unit tests use **Vitest**; run with `pnpm test` (or `pnpm test:watch`). CI
  runs `pnpm lint`, `pnpm build`, and `pnpm test`.

- Experiments: Ring decides for which guilds a feature is on. `#utils/ring`'s
  `startExperiments()` (called from `main.ts`) reads Ring's snapshot with
  `@wolfstar/experiments` from `INTERNAL_RING_URL`'s origin
  (`/experiments/snapshot`, `INTERNAL_RING_TOKEN`, bot id `staryl`), keeps it in
  memory and reads it again every minute; `isExperimentEligible(key, guildId)`
  resolves with no request and is false without Ring, before its first answer or
  for an experiment Ring does not know. Nothing is behind an experiment yet. A
  feature that is will name its key (`{YYYYMMDD}-staryl-{category}-{name}`, as
  Ring made it) and have it created in Ring first.

## Cursor Cloud specific instructions

### Node.js

`package.json` requires **Node >= 24**. The VM default at `/exec-daemon/node` is
Node 22 — activate Node 24 before any `pnpm` command:

```bash
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use 24
export PATH="$NVM_DIR/versions/node/v24.16.0/bin:$PATH"
```

### Infrastructure (PostgreSQL)

PostgreSQL is provided via Docker Compose. Docker is installed in the cloud VM
but requires `sudo` for socket access. Start the database (once per VM session):

```bash
sudo dockerd > /tmp/dockerd.log 2>&1 &   # only if docker daemon is not running
sudo docker compose -f compose.dev.yaml up postgres -d
```

The compose file runs **PostgreSQL 18** (`postgres:18-alpine`, volume
`staryl-postgres-18-data` at `/var/lib/postgresql`, the image's own data root —
not the PostgreSQL 15 volume). Upgrading an existing checkout from before the
PostgreSQL 18 switch needs an explicit dump/restore migration; see
[`docs/postgresql-18-compose.md`](docs/postgresql-18-compose.md). The compose
file creates database **`staryl`** (not `starly` from the template `src/.env`).
Override in `src/.env.local` (gitignored):

```bash
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/staryl?schema=public"
```

Apply the schema after Postgres is healthy:

```bash
pnpm prisma:generate
pnpm exec prisma db update
```

`compose.dev.yaml` defines no Redis service, and the unused `ioredis` dependency
has been removed. Postgres is the only required backing service for local dev.
Its ports are bound to `127.0.0.1`, and
`docker compose -f compose.dev.yaml up --build` also builds and starts the bot
in a container, with `DATABASE_URL` pointing at the `postgres` service.

The `pnpm` image tag in the `Dockerfile` follows `packageManager` in
`package.json`. The runtime image has no pnpm: run scripts there with `node` or
`node_modules/.bin/*`.

The Docker image carries the data contract and the Prisma CLI. Production runs
`node_modules/.bin/prisma db update --no-advance-ref` as Railway's pre-deploy
command, against `DATABASE_DIRECT_URL` (Postgres without PgBouncer), so a
deployment only goes live once its schema is applied. `db update` refuses a
change that would lose data: the deployment then fails and the previous one
keeps running, and the change has to be applied by hand. Anywhere else, run
`pnpm exec prisma db update` yourself after a change to `src/contract.prisma`:
without the tables the bot still boots, but the social poller logs an error on
every tick.

### Environment variables

Copy `src/.env` values into `src/.env.local` for local overrides. The HTTP
framework requires non-empty `DISCORD_PUBLIC_KEY` and `DISCORD_TOKEN` to boot.
`DATABASE_URL` has no default either (`src/lib/setup/prisma.ts`) — the boot
stops immediately without it, so set it in `.env.local` before running
`pnpm start` or `pnpm dev`. Without real Discord credentials, use placeholder
values in `.env.local` and start with:

```bash
NODE_OPTIONS='--unhandled-rejections=warn' pnpm start
```

`registerCommands()` will log a 401 from Discord but the process stays up in
warn mode. Real Discord/Twitch keys are needed for slash-command registration
and EventSub webhooks.

RSS, Bluesky and Mastodon subscriptions need no credentials at all. Reddit stays
off without `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` and `REDDIT_USERNAME`,
and `YOUTUBE_*` is optional. X, Instagram and TikTok also need credentials:
`X_API_KEY`/`X_API_SECRET`/`X_ACCESS_TOKEN`/`X_ACCESS_SECRET` for X's official
API, and an approved OAuth app plus a stable 32-byte-hex `SOCIAL_TOKEN_KEY`
(encrypts stored owner tokens, see `docs/social-oauth.md`) for Instagram
(`INSTAGRAM_APP_ID`/`INSTAGRAM_APP_SECRET`/ `INSTAGRAM_REDIRECT_URI`) and TikTok
(`TIKTOK_CLIENT_KEY`/
`TIKTOK_CLIENT_SECRET`/`TIKTOK_REDIRECT_URI`/`TIKTOK_APP_APPROVED`).

### Running the app

| Service                             | Port | Purpose                                                      |
| ----------------------------------- | ---- | ------------------------------------------------------------ |
| Discord HTTP interactions           | 3000 | Slash commands (`HTTP_PORT`)                                 |
| Plugin API (`@wolfstar/plugin-api`) | 3001 | Twitch EventSub, health route and the guild API (`API_PORT`) |

```bash
pnpm dev          # build, watch and restart via stars CLI
pnpm lint         # oxlint + oxfmt
pnpm build        # tsdown build (CI also runs prisma:generate first)
pnpm test         # vitest run (CI also runs prisma:generate first)
```

The guild API (`/guilds/:guild/...`) is what the WolfStar.rocks dashboard calls
to read and change a server's subscriptions. It needs `GUILD_API_SECRET` and
answers 503 without it. Its routes, payloads and error codes are in
`docs/guild-api.md`.

A route piece is stored under its file name, and a second piece with the same
name unloads the first. Two routes whose files share a name (the OAuth
`callback.get.ts` of Instagram and TikTok) each set `name`, `route` and
`methods` with `@ApplyOptions`.

Quick smoke test once running:

```bash
curl http://localhost:3001/          # {"data":"Hello world"}
curl -X POST http://localhost:3001/twitch/event_sub_verify  # 400 without Twitch headers
```

Automated tests live under `tests/` (Vitest) and use
`@wolfstar/http-framework-test-utils` to dispatch fake Discord interactions
through real commands; `container.prisma` and `@wolfstar/twitch-helpers` are
stubbed per test. CI runs `pnpm lint`, `pnpm build`, and `pnpm test`.
