FROM alpine:3.21
RUN apk add --no-cache postfix postfix-mysql ca-certificates tzdata
# Templates live outside /etc/postfix (Postfix warns about anything there
# it doesn't own); entrypoint.sh renders them into place.
COPY --chmod=0644 main.cf /usr/local/share/mailjustu/main.cf
COPY --chmod=0644 sql/ /usr/local/share/mailjustu/sql/
COPY master.sh /usr/local/bin/configure-master.sh
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/*.sh && /usr/local/bin/configure-master.sh
EXPOSE 25 465 587 10587
# Quiet check (postfix status writes a log line every run): is master alive?
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD kill -0 $(cat /var/spool/postfix/pid/master.pid) 2>/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
