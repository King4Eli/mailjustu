#!/bin/sh
set -eu

: "${MAIL_HOSTNAME:?MAIL_HOSTNAME must be set}"
MAIL_DOMAIN="${MAIL_DOMAIN:-${MAIL_HOSTNAME#*.}}"
MESSAGE_SIZE_LIMIT="${MESSAGE_SIZE_LIMIT:-52428800}"
DB_PASSWORD="$(cat /secrets/db_password)"

# Generated secrets are hex, so plain sed substitution is safe.
sed -e "s|@MAIL_HOSTNAME@|$MAIL_HOSTNAME|g" \
    -e "s|@MAIL_DOMAIN@|$MAIL_DOMAIN|g" \
    -e "s|@MESSAGE_SIZE_LIMIT@|$MESSAGE_SIZE_LIMIT|g" \
    /usr/local/share/mailjustu/main.cf > /etc/postfix/main.cf

mkdir -p /etc/postfix/sql
for f in /usr/local/share/mailjustu/sql/*.cf; do
  sed -e "s|@DB_PASSWORD@|$DB_PASSWORD|g" \
      -e "s|@DB_HOST@|${DB_HOST:-db}|g" \
      -e "s|@DB_NAME@|${DB_NAME:-mailjustu}|g" \
      -e "s|@DB_USER@|${DB_USER:-mailjustu}|g" \
      "$f" > "/etc/postfix/sql/$(basename "$f")"
done
chown root:postfix /etc/postfix/sql/*.cf
chmod 0640 /etc/postfix/sql/*.cf

# Container restarts leave a stale pid file behind.
rm -f /var/spool/postfix/pid/*.pid
postfix set-permissions >/dev/null 2>&1 || true
postfix check
exec postfix start-fg
