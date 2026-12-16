#!/bin/sh
set -eu
# Controller password from the generated secret; rspamd wants it hashed.
HASH="$(rspamadm pw -p "$(cat /secrets/rspamd_password)")"
cat > /etc/rspamd/override.d/worker-controller.inc <<CONF
bind_socket = "*:11334";
password = "$HASH";
enable_password = "$HASH";
CONF
# Root only long enough to write that; rspamd drops to _rspamd itself.
exec rspamd -f -u _rspamd -g _rspamd
