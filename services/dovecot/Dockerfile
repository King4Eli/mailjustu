FROM alpine:3.21
RUN apk add --no-cache dovecot dovecot-mysql dovecot-lmtpd dovecot-pigeonhole-plugin tzdata \
 && addgroup -g 5000 vmail && adduser -D -H -u 5000 -G vmail -s /sbin/nologin vmail \
 && rm -rf /etc/dovecot/conf.d /etc/dovecot/dovecot.conf
COPY dovecot.conf /etc/dovecot/dovecot.conf
COPY dovecot-sql.conf.ext /etc/dovecot/dovecot-sql.conf.ext.tmpl
COPY spam-to-junk.sieve /etc/dovecot/sieve/spam-to-junk.sieve
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
EXPOSE 24 143 993 4190 8080 12345
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD doveadm service status imap-login >/dev/null 2>&1 || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
