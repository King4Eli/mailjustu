# Architecture

## Containers

```
                 internet
     25/465/587 │      │ 143/993          127.0.0.1:8080 (put HTTPS in front)
           ┌────▼───┐ ┌▼────────┐          ┌──────────────┐
           │postfix │ │ dovecot │◄─────────┤ app  (Hono)  │── SPA: /webmail, /admin
           └─┬──┬───┘ └──▲──▲───┘ IMAP +   └──────┬───────┘
     milter  │  │ LMTP   │  │     ManageSieve     │      ┌────────┐
           ┌─▼──┴──┐     │  │    as master user   ├──────┤ worker │ scheduled sends
           │rspamd │     │  │                     │      └────────┘
           └───────┘  SASL  │SQL auth             │ SQL
                       ┌────┴────┐◄───────────────┘
                       │ mariadb │◄── mailctl ── docker.sock (optional services only)
                       └─────────┘
  one-shot: init (secrets, cert)  ->  migrate (schema, first domain/admin)
  optional: redis, clamav (compose profiles, switched by mailctl)
```

All of it is `compose.yaml`. Only the mail ports and the web port are
published. MariaDB, LMTP, Dovecot SASL, ManageSieve, rspamd and the app's
relay port stay on the private compose network.

## The database is the source of truth

The app owns the schema (`app/migrations/*.sql`, applied by the `migrate`
service). Postfix (`services/postfix/sql/*.cf`) and Dovecot
(`services/dovecot/dovecot-sql.conf.ext`) query it directly. So a mailbox
created in the admin can receive mail and log in over IMAP at once, with
nothing else to provision. If you change the schema, update those queries.

| Table | Purpose |
| --- | --- |
| `domains` | Hosted domains, limits, DKIM selector and public key |
| `mailboxes` | Accounts: Dovecot `{BLF-CRYPT}` hash, role, active, quota |
| `aliases` | Address → owning mailbox |
| `sessions` | Web sessions, keyed by SHA-256 of the cookie token |
| `mail_filters` | Rules compiled into each mailbox's Sieve script |
| `user_settings` | Signature |
| `scheduled_sends` (+ `_attachments`) | Undo Send and Send later queue. Attachment bytes live on disk |
| `settings` | Server-wide limits and options edited in admin > Settings (definitions in `app/src/server/lib/settings.ts`; Dovecot reads `default_quota_mb`) |
| `optional_services`, `heartbeats` | Desired state for optional services; liveness of worker and mailctl |

Everything a mailbox owns references `mailboxes.id` with `ON DELETE CASCADE`.

## Authentication and sessions

- **Web login** checks the password against `mailboxes.password_hash`, the
  same column Dovecot uses. On success the server stores a random token's
  SHA-256 in `sessions` and sends the token as an `HttpOnly; SameSite=Lax`
  cookie. Sessions expire on a sliding window (the `session_ttl_hours` setting).
  Password resets and disabling a mailbox delete its sessions.
- **CSRF**: every non-GET API request must carry
  `X-Requested-With: mailjustu`, and any `Origin` header must match the host.
- **Mailbox access** goes through a Dovecot master user: the app logs in as
  `<mailbox>*mailjustu` with the master password, for both IMAP and
  ManageSieve. Sessions never hold user passwords.
- **Sending**: the app and worker submit to Postfix's internal port 10587
  as the `relay` SASL account, after checking that the signed-in user owns
  the From address (their own address or an alias). Mail clients use
  587/465, where Postfix checks the same ownership rule itself
  (`smtpd_sender_login_maps`). Port 25 accepts only inbound mail for local
  domains, and rejects envelope senders in our own domains.
- **Roles**: `user` (webmail), `domain_admin` (manages their own domain's
  mailboxes) and `super_admin` (everything, including domains and
  services). On first start `migrate` creates
  `postmaster@<MAIL_DOMAIN>` as super admin, with the generated `admin_password` secret.

## Secrets

The `init` service writes random secrets into the `secrets` volume on
first start and never overwrites them: `db_password`, `db_root_password`,
`master_password`, `relay_password`, `doveadm_password`, `rspamd_password`
and `admin_password`. Each service reads them from files at start. They
are never env vars, so they don't show up in `docker inspect`. The files
are readable by root (service entrypoints) and the app's group.

## Mail flow

- **Inbound**: postfix:25 → rspamd milter (spam score; GTUBE or score ≥ 15
  is rejected, ≥ 6 gets `X-Spam: Yes`) → LMTP to Dovecot → a Sieve
  `sieve_before` script files spam into Junk → the user's own filters.
- **Outbound**: app or client → postfix (10587 / 587 / 465) → rspamd
  signs DKIM and ARC with `/dkim/<domain>.<selector>.key` → delivery.
  The app files a copy in Sent itself.

## DKIM

Creating a domain generates an RSA-2048 key. The private key is written
only to the `dkim` volume, shared with rspamd. The DB keeps the selector
and public key, so the Domains page can show the DNS record.
`selectors.map` tells rspamd which domains sign, and rspamd re-reads it
when it changes. If the volume is ever lost, `migrate` issues new keys and
logs that the DNS records need updating.

## The web app (`app/`)

- `src/server`: Hono API (`app.ts` mounts the `routes/`), `main.ts`
  (server + static SPA), `worker.ts`, `migrate.ts`. Routes get everything
  external through a `Deps` object (`deps.ts`), so tests can swap IMAP,
  Sieve and SMTP for fakes.
- `src/web`: one Vite SPA. `/webmail` and `/admin` are lazily loaded apps,
  each with its own CSS. Mail HTML is sanitized on the server
  (`mail/html.ts`) and rendered in a sandboxed iframe with no scripts and
  no same-origin access. The page's CSP also applies inside it.
- Built with esbuild into self-contained bundles: the runtime image has no
  `node_modules`.

## Optional services

`redis` and `clamav` are compose services behind profiles, so `docker
compose up` doesn't start them. The super admin flips a switch, and the
app stores `optional_services.enabled`. `mailctl` (the only container
with the Docker socket) polls that table every 5 s and then:

1. runs `docker compose --profile <svc> up -d <svc>` against the
   project's own `compose.yaml`, mounted read-only;
2. once the container is healthy, writes its rspamd snippet into the
   `rspamd_dynamic` volume (`redis.conf` or `antivirus.conf`) and reloads
   rspamd with SIGHUP;
3. when switched off, removes the snippet first, then the container.

`mailctl` can only act on the allowlist in `services/mailctl/reconcile.mjs`.
