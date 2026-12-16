FROM rspamd/rspamd:3.11
USER root
COPY local.d/ /etc/rspamd/local.d/
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh && mkdir -p /etc/rspamd/dynamic
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD bash -c '</dev/tcp/127.0.0.1/11334' || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
