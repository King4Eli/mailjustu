# Only loopback counts as "local". rspamd's default also trusts private
# ranges, which in Docker would include the compose network (and, behind
# a userland proxy, every inbound connection) and skip spam checks.
local_addrs = ["127.0.0.0/8", "::1"];
