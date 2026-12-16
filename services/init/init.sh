#!/bin/sh
# One-shot, idempotent first-run setup (compose `init` service):
#  - generates any missing secret into the secrets volume
#  - creates a self-signed TLS certificate if ./certs has none
#  - prepares ownership of the app-writable volumes
# Existing files are never overwritten.
set -eu

APP_UID=1000   # the "node" user in the app image
umask 077

mkdir -p /secrets
for name in db_password db_root_password master_password relay_password doveadm_password rspamd_password admin_password; do
  f="/secrets/$name"
  if [ ! -s "$f" ]; then
    if [ "$name" = admin_password ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
      printf '%s' "$ADMIN_PASSWORD" > "$f"
    else
      # hex: safe to substitute into config files without escaping
      openssl rand -hex 24 | tr -d '\n' > "$f"
    fi
    echo "generated secret: $name"
  fi
done
# Readable by root (service entrypoints) and the app's group only.
chown -R "0:$APP_UID" /secrets
chmod 0750 /secrets
chmod 0640 /secrets/*

if [ ! -s /certs/fullchain.pem ] || [ ! -s /certs/privkey.pem ]; then
  host="${MAIL_HOSTNAME:-mail.localhost}"
  echo "no certificate in ./certs: creating a self-signed one for $host"
  echo "(replace certs/fullchain.pem + certs/privkey.pem with real ones, then restart postfix and dovecot)"
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -subj "/CN=$host" -addext "subjectAltName=DNS:$host" \
    -keyout /certs/privkey.pem -out /certs/fullchain.pem 2>/dev/null
  chmod 0644 /certs/fullchain.pem
  chmod 0600 /certs/privkey.pem
fi

mkdir -p /dkim /appdata /rspamd-dynamic
chown "$APP_UID:$APP_UID" /dkim /appdata
chmod 0755 /dkim /rspamd-dynamic
echo "init complete"
