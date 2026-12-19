# Development

```bash
cd app
npm install
docker run -d --name mj-db -e MARIADB_ROOT_PASSWORD=test -p 127.0.0.1:33306:3306 mariadb:11.4
npm test                 # unit + API tests (API tests use TEST_DB_URL, default mysql://root:test@127.0.0.1:33306)
npm run lint && npm run typecheck
```

## Tests

| Suite | Where | Needs |
| --- | --- | --- |
| unit | `tests/unit` | Nothing. Validators, passwords, Sieve generation, HTML sanitizing, MIME building, webmail helpers, mailctl decisions |
| api | `tests/api` | A MariaDB. Each file creates a throwaway database, applies the migrations and drives the real Hono app, with fakes for IMAP, Sieve and SMTP (`harness.ts`) |
| e2e | `tests/e2e` | The full stack. Real delivery, DKIM, Sieve, aliases, the worker, SMTP auth rules, spam rejection, closed internal ports |

Run e2e against a local stack, as CI does (`docker-compose.test.yml`
replaces the app's ports with `${HTTP_BIND:-127.0.0.1}:${HTTP_PORT:-9023}`):

```bash
export COMPOSE_FILE=docker-compose.yaml:docker-compose.test.yml
docker compose up -d --build --wait
cd app && E2E_ADMIN_PASSWORD=$(docker compose exec -T app cat /secrets/admin_password) \
  E2E_BASE_URL=http://127.0.0.1:9023 npm run test:e2e
```

Local changes to the stack (ports, extra volumes, …) go in
`docker-compose.override.yml`, which `docker compose` merges automatically
and git ignores, so CI and the server never see it. Lists such as `ports`
are appended to the base file's; prefix with `!override` to replace them:

```yaml
services:
  app:
    ports: !override
      - "10.50.0.1:9023:8080"
```

Point `E2E_BASE_URL` at that address when running e2e against it.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit and API tests,
then the e2e suite against a freshly built stack, then publishes images.

## Running the app outside Docker

Point it at a running stack's services, with secrets given as env vars
(`DB_PASSWORD`, `MASTER_PASSWORD`, `RELAY_PASSWORD`, …: any secret file
name, upper-cased):

```bash
npm run dev:server   # API on :8080
npm run dev:web      # Vite on :5173, proxies /api to :8080
```

## Conventions

- Schema changes: add `app/migrations/NNN_name.sql`. Never edit an
  applied one. Update the Postfix and Dovecot SQL queries if you touch
  `domains`, `mailboxes` or `aliases`.
- Route handlers take everything external from `c.get("deps")`, so they
  stay testable with fakes.
- Throw `HttpError` (`lib/errors.ts`) for expected failures. Anything else
  becomes a logged 500 with a generic message.
