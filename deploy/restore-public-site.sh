#!/usr/bin/env bash
# Puts back the public website that was live before the given release.
# The CRM, the API and the uploaded releases are not touched.
set -euo pipefail
RELEASE_SHA="${1:?Missing the release to undo}"
[[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || exit 2
PREVIOUS="/var/backups/sales-zodo-public/$RELEASE_SHA/previous-public.conf"
CURRENT="/etc/nginx/snippets/sales-zodo-public.conf"
test -s "$PREVIOUS" || { echo "No saved website from before $RELEASE_SHA"; exit 1; }
exec 9>/run/lock/sales-zodo-public.lock
flock -w 300 9
UNDONE="$(mktemp)"
cp "$CURRENT" "$UNDONE"
cp "$PREVIOUS" "$CURRENT"
if ! nginx -t; then
  cp "$UNDONE" "$CURRENT"
  echo "The saved configuration was refused; nothing changed."
  exit 1
fi
systemctl reload nginx
curl --fail --silent --show-error --retry 4 --retry-delay 2 --retry-all-errors --resolve sales.zodo.ca:443:127.0.0.1 https://sales.zodo.ca/ -o /dev/null
echo "The website from before $RELEASE_SHA is live again."
