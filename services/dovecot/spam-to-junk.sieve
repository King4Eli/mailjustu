require ["fileinto", "mailbox"];
# rspamd adds "X-Spam: Yes" above its add_header score (services/rspamd).
if header :contains "X-Spam" "Yes" {
  fileinto :create "Junk";
  stop;
}
