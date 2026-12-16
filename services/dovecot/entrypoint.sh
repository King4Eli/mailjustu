#!/bin/sh
set -eu

: "${MAIL_HOSTNAME:?MAIL_HOSTNAME must be set}"
MAIL_DOMAIN="${MAIL_DOMAIN:-${MAIL_HOSTNAME#*.}}"
secret() { cat "/secrets/$1"; }

mkdir -p /etc/dovecot/local
umask 027

sed -e "s|@DB_PASSWORD@|$(secret db_password)|g" \
    -e "s|@DB_HOST@|${DB_HOST:-db}|g" \
    -e "s|@DB_NAME@|${DB_NAME:-mailjustu}|g" \
    -e "s|@DB_USER@|${DB_USER:-mailjustu}|g" \
    -e "s|@DEFAULT_QUOTA_MB@|$(printf '%d' "${DEFAULT_MAILBOX_QUOTA_MB:-1024}")|g" \
    /etc/dovecot/dovecot-sql.conf.ext.tmpl > /etc/dovecot/local/dovecot-sql.conf.ext

hash() { doveadm pw -s BLF-CRYPT -p "$1"; }
echo "${DOVECOT_MASTER_USER:-mailjustu}:$(hash "$(secret master_password)")" > /etc/dovecot/local/master-users
echo "relay:$(hash "$(secret relay_password)")" > /etc/dovecot/local/service-users

cat > /etc/dovecot/local/site.conf <<CONF
postmaster_address = postmaster@$MAIL_DOMAIN
hostname = $MAIL_HOSTNAME
doveadm_password = $(secret doveadm_password)
CONF

chown -R root:dovecot /etc/dovecot/local
mkdir -p /var/vmail && chown vmail:vmail /var/vmail
sievec /etc/dovecot/sieve/spam-to-junk.sieve

exec dovecot -F
