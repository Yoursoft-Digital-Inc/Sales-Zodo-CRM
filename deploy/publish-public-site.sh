#!/usr/bin/env bash
set -euo pipefail
RELEASE_SHA="${1:?Missing release SHA}"
STAGING_DIR="${2:?Missing staging directory}"
[[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || exit 2
PUBLIC_DIR="/var/www/sales-zodo-public-releases/$RELEASE_SHA"
exec 9>/run/lock/sales-zodo-public.lock
flock -w 300 9
mkdir -p "$PUBLIC_DIR"
tar --no-same-owner -xzf "$STAGING_DIR/site.tgz" -C "$PUBLIC_DIR"
test -f "$PUBLIC_DIR/index.html"
test -f "$PUBLIC_DIR/assets/site-runtime.js"
node "$STAGING_DIR/deploy/install-public-site.mjs" "$PUBLIC_DIR"
# A reload returns before the new workers answer, so give the new homepage a moment to appear.
live_home_is_new() {
  local attempt
  for attempt in {1..15}; do
    if curl --fail --silent --show-error --resolve sales.zodo.ca:443:127.0.0.1 https://sales.zodo.ca/ -o "$STAGING_DIR/live-home.html" && cmp -s "$STAGING_DIR/live-home.html" "$PUBLIC_DIR/index.html"; then
      echo "Live Sales homepage verified"
      return 0
    fi
    sleep 2
  done
  return 1
}
if ! live_home_is_new; then
  echo "Public smoke check failed; restoring previous configuration."
  PREVIOUS="/var/backups/sales-zodo-public/$RELEASE_SHA/previous-public.conf"
  if test -f "$PREVIOUS"; then
    cp "$PREVIOUS" /etc/nginx/snippets/sales-zodo-public.conf
  else
    printf '# Public release rolled back\n' > /etc/nginx/snippets/sales-zodo-public.conf
  fi
  nginx -t
  systemctl reload nginx
  exit 1
fi
