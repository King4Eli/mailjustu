# Operations

## Install

Requirements: a host with Docker (Compose v2.23+) and ports 25, 465, 587,
143 and 993 reachable. Port 25 must be allowed **outbound** too, which
many cloud providers block by default.

```bash
git clone … && cd mailjustu
cp .env.example .env     # set MAIL_HOSTNAME and MAIL_DOMAIN
docker compose up -d     # first start builds images; or: docker compose pull && docker compose up -d
docker compose exec app cat /secrets/admin_password
```

On the first start, `init` generates secrets and a self-signed
certificate, then `migrate` creates the schema, the `MAIL_DOMAIN` domain
and the super admin. Both exit; everything else keeps running. Check with
`docker compose ps`.

## Settings

`.env` only holds what has to be known before the containers start:
names, ports and images. Everything an admin may want to
change while running (default quota, per-domain mailbox and alias limits,
folder and attachment limits, sign-in length, login throttling, the public
IP shown in DNS hints) is in the database: admin > Settings, super admin
only. Defaults are seeded on first start, and new settings are added on
upgrade without touching edited values.

## DNS

Admin > Domains > (click a domain) lists the exact records. In short:

- `A` for `MAIL_HOSTNAME` → your public IP
- `MX` for each domain → `MAIL_HOSTNAME`
- `TXT` SPF and DMARC for each domain
- `TXT` `mail._domainkey.<domain>`: the DKIM key
- **PTR** (reverse DNS) for your IP → `MAIL_HOSTNAME`, set at your hosting
  provider. Without it, much of your outbound mail lands in spam.

## TLS

- **Mail (Postfix/Dovecot)** read `./certs/fullchain.pem` and
  `./certs/privkey.pem`. `init` puts a self-signed pair there if it's
  empty. Replace them with a real certificate for `MAIL_HOSTNAME` (e.g.
  certbot on the host), then run `docker compose restart postfix dovecot`.
  Do the same after every renewal (a certbot deploy hook works well).
- **Web UI** listens on `127.0.0.1:8080` over plain HTTP. Put a reverse
  proxy with HTTPS in front, and set `TRUST_PROXY=1` in `.env` so the
  real client IP (login throttling) and HTTPS (secure cookies) are
  detected. Caddy example:

  ```
  mail.example.com {
      reverse_proxy 127.0.0.1:8080
  }
  ```

## Optional services

Admin > Services (super admin). They start within seconds; ClamAV needs
about 1.5 GB of RAM and several minutes on first start to download
signatures. `docker compose ps` shows them once they're on. To stop
everything, including them: `docker compose --profile "*" down`.

## Backups

Stateful volumes: `db_data`, `vmail` (all mail), `dkim` (signing keys),
`secrets`, `app_data` (queued attachments), plus `./certs` and `.env`.

```bash
# database
docker compose exec -T db sh -c 'mariadb-dump -uroot -p"$(cat /secrets/db_root_password)" mailjustu' > db.sql
# mail, keys, secrets
for v in vmail dkim secrets; do
  docker run --rm -v mailjustu_$v:/v -v "$PWD":/backup alpine tar czf /backup/$v.tgz -C /v .
done
```

Restore by loading `db.sql` into a fresh stack and extracting the
tarballs into the same volumes before starting postfix and dovecot. Test
a restore before you need one.

## Upgrades

```bash
git pull
docker compose pull          # or: docker compose build
docker compose up -d         # migrate runs pending migrations first
```

`compose.yaml` defaults to the images CI publishes
(`ghcr.io/king4eli/mailjustu-*:latest`). To pin a release, add
`APP_VERSION=1.2.0` (or `sha-<commit>`) to `.env`; to use a fork's images,
add `IMAGE_PREFIX=ghcr.io/<owner>/mailjustu`.

## Automatic deploys (CI)

Every push to `main` that passes CI (`ci.yml`: lint, tests, e2e, image
publishing) triggers `deploy.yml`, which SSHes into the server and runs, in the
stack's directory, `docker compose pull` and `docker compose up -d` pinned
to that commit's images (`sha-<commit>`). It sends only the commit hash:
there is no git on the server, so the compose file there is not updated by
deploys; copy a changed `docker-compose.yaml` over yourself. It fails the run
if the app isn't healthy within two minutes.

One-time setup:

1. On the server: a directory (e.g. `/opt/mailjustu`) with
   `docker-compose.yaml`, its `.env` and `certs/`, and a deploy user in the
   `docker` group.
2. If the repository is private, its images are too: on the server run
   `docker login ghcr.io` once as the deploy user, with a token that has
   `read:packages`.
3. In GitHub: Settings > Environments > New environment `production`, and
   add these secrets there:

   | Secret | Value |
   | --- | --- |
   | `SSH_HOST` | server address |
   | `SSH_USER` | the deploy user |
   | `SSH_PRIVATE_KEY` | a private key whose public half is in that user's `~/.ssh/authorized_keys` (make a dedicated one: `ssh-keygen -t ed25519 -f deploy_key`) |
   | `DEPLOY_PATH` | that directory |
   | `SSH_PORT` | optional, if SSH isn't on 22 |

   Docker commands run with `--context mailjustu_nvdio2i` on the server,
   so that context must exist for the deploy user (`docker context ls`).

   The server's host key is fetched with `ssh-keyscan` at the start of
   each deploy, so there is no known-hosts secret to keep up to date.

   Optionally add required reviewers to the environment, so each deploy
   waits for approval.

You can also run it by hand: Actions > Deploy > Run workflow (deploys
main's current head). Until `SSH_HOST` is set the job just skips. Running `docker compose up
-d` by hand later uses `latest` (or `APP_VERSION` from `.env`), which is the
same build as long as nothing newer has been published.

## Day-to-day

- Logs: `docker compose logs -f postfix dovecot rspamd app worker mailctl`
- Mail queue: `docker compose exec postfix postqueue -p`, flush with `postqueue -f`
- rspamd web UI (spam history): `docker compose exec rspamd cat /secrets/rspamd_password`,
  then `ssh -L 11334:…` or temporarily publish port 11334
- Deleting a mailbox removes the account, its aliases, filters and queued
  mail. Its stored messages stay in the `vmail` volume under
  `/var/vmail/<domain>/<user>`. Remove them with
  `docker compose exec dovecot rm -rf /var/vmail/<domain>/<user>`.
- rspamd queries DNS blocklists through Docker's resolver. Some lists
  (Spamhaus) refuse queries from big public resolvers, which shows up in
  rspamd logs as "DNS spoofing or BL internal issues". Using a local
  recursive resolver on the host fixes it.

## Migrating from the old stack (setup.sh, bigapp)

The new stack has its own database and schema. The old env files, with
their secrets, are kept untracked in `env.legacy/`. To carry over
accounts: export `virtual_domains`, `virtual_users` and `virtual_aliases`
from the old MySQL and insert them into `domains`, `mailboxes` (the
`password` column is already `{BLF-CRYPT}`, so it maps straight to
`password_hash`) and `aliases` (`mailbox_id` = the destination mailbox).
Then copy the old maildirs into the `vmail` volume as
`/var/vmail/<domain>/<user>/Maildir` and `chown -R 5000:5000`.
