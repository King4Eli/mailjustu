# Milter for Postfix. self_scan: the proxy scans messages itself.
bind_socket = "*:11332";
milter = yes;
timeout = 120s;
spam_header = "X-Spam";
upstream "local" {
  default = yes;
  self_scan = yes;
}
