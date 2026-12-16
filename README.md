# mailjustu

A self-hosted mail server you start with one command: Postfix, Dovecot,
rspamd and MariaDB, plus a web app with webmail (`/webmail`) and an admin
dashboard (`/admin`).

```bash
cp .env.example .env        # set MAIL_HOSTNAME and MAIL_DOMAIN
docker compose up -d
docker compose exec app cat /secrets/admin_password
```

Then open http://127.0.0.1:8080/admin and sign in as `postmaster@<MAIL_DOMAIN>`
(or the `ADMIN_EMAIL` you set). The Domains page lists the DNS records to
add. For a public server, put HTTPS in front of the web UI and install a
real certificate: see [docs/OPERATIONS.md](docs/OPERATIONS.md).

## What you get

- **Real mail accounts.** Mailboxes created in the admin work right away
  over IMAP (143/993) and SMTP submission (587/465), and in webmail.
- **Webmail**: threads, search, drafts, Undo Send and Send later,
  aliases, Sieve filters and block lists, signatures, attachments.
  Remote images stay hidden until the reader asks for them.
- **Admin**: domains with DNS records (MX, SPF, DMARC, DKIM), mailboxes
  with roles, quotas and disable/reset, service health, on/off switches
  for optional services, and server-wide settings (quotas, limits,
  sign-in rules) stored in the database rather than in `.env`.
- **Deliverability**: DKIM and ARC signing for every domain, spam
  filtering (spam lands in Junk), and moving mail to or from Junk trains
  the filter.
- **Optional services** the super admin turns on from admin > Services:
  Redis (spam learning) and ClamAV (virus scanning).

## Repository

| Path | What |
| --- | --- |
| `compose.yaml` | The whole stack |
| `.env.example` | Every setting, documented. No secrets: those are generated |
| `app/` | Web app: Hono API + worker + React SPA (webmail and admin) |
| `services/` | Small images for postfix, dovecot, rspamd, init and mailctl |
| `docs/` | [Architecture](docs/ARCHITECTURE.md), [operations](docs/OPERATIONS.md), [API](docs/API.md), [development](docs/DEVELOPMENT.md) |
