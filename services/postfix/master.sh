#!/bin/sh
# Adds the submission services to Alpine's stock master.cf (build time).
set -eu

client_only="permit_sasl_authenticated,reject"

# 587 (STARTTLS) and 465 (implicit TLS): mail clients. Authenticated
# users may only send as their own address or one of their aliases.
for svc in submission submissions; do
  postconf -M "$svc/inet=$svc inet n - n - - smtpd"
  postconf -P "$svc/inet/syslog_name=postfix/$svc"
  postconf -P "$svc/inet/smtpd_tls_security_level=encrypt"
  postconf -P "$svc/inet/smtpd_sasl_auth_enable=yes"
  postconf -P "$svc/inet/smtpd_client_restrictions=$client_only"
  postconf -P "$svc/inet/smtpd_sender_restrictions=reject_sender_login_mismatch,$client_only"
  postconf -P "$svc/inet/smtpd_relay_restrictions=$client_only"
  postconf -P "$svc/inet/smtpd_recipient_restrictions=reject_non_fqdn_recipient,$client_only"
  postconf -P "$svc/inet/milter_macro_daemon_name=ORIGINATING"
done
postconf -P "submissions/inet/smtpd_tls_wrappermode=yes"

# 10587: the web app and worker only. Not published to the host. Accepts
# only the "relay" SASL account; the app has already checked that the
# signed-in user owns the From address.
postconf -M "internal/inet=10587 inet n - n - - smtpd"
postconf -P "10587/inet/syslog_name=postfix/internal"
postconf -P "10587/inet/smtpd_tls_security_level=none"
postconf -P "10587/inet/smtpd_tls_auth_only=no"
postconf -P "10587/inet/smtpd_sasl_auth_enable=yes"
postconf -P "10587/inet/smtpd_client_restrictions=permit_sasl_authenticated,reject"
postconf -P "10587/inet/smtpd_sender_restrictions="
postconf -P "10587/inet/smtpd_relay_restrictions=check_sasl_access,inline:{relay=OK},reject"
postconf -P "10587/inet/smtpd_recipient_restrictions=check_sasl_access,inline:{relay=OK},reject"
postconf -P "10587/inet/milter_macro_daemon_name=ORIGINATING"
