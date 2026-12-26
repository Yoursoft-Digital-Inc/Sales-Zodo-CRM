#!/usr/bin/env bash
# Moves the calling service to a new build that can speak with an ElevenLabs voice. Goes back to the old build and settings if
# any step fails. It deletes only the passed-on key file and does not touch the Sales CRM or the web server. The log is public: never print setting values, names or numbers.
set -Eeuo pipefail
umask 077
R=${1:?release folder}; SHARED=/var/www/ai-agent-platform-shared; ENVF=$SHARED/.env; CONF=$SHARED/apps.config.cjs
CRM_ENV=/var/www/sales-zodo-crm/backend/.env; NODE=/usr/local/bin/node
B=$HOME/calling-before-update/$(date -u +%Y%m%dT%H%M%SZ); SWITCHED=; DONE=
clean_pm2() { env -i HOME="$HOME" USER="$(id -un)" PATH="$PATH" LANG=C.UTF-8 pm2 "$@"; }
filter() { sed -E 's/[[:alnum:]._%+-]+@[[:alnum:].-]+/<email>/g; s#[a-z]+://[^ "]+#<address>#g; s/\+?[0-9]{7,}/<number>/g; s/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g; s/(sk|AC|CA|SK)[-_A-Za-z0-9]{20,}/<key>/g' | cut -c1-240; }
healthy() { curl -fsS --retry 30 --retry-all-errors --retry-delay 2 --max-time 5 -o /dev/null http://127.0.0.1:4100/api/v1/health/live 2>/dev/null; }
undo() {
  local code=$?; [ -z "$DONE" ] || return 0; set +e
  echo "FAILED (code $code); going back"
  [ -f "$B/platform.env" ] && cat "$B/platform.env" > "$ENVF"
  if [ -n "$SWITCHED" ]; then
    pm2 logs zodo-calling-api --nostream --lines 40 --raw 2>/dev/null | filter | tail -25
    cp "$B/apps.config.cjs" "$CONF"; clean_pm2 delete zodo-calling-api >/dev/null 2>&1; clean_pm2 start "$CONF" >/dev/null; healthy && echo 'the old build answers again'; clean_pm2 save >/dev/null
  fi
  exit 1
}
trap undo EXIT
val() { sed -nE "s/^$1=//p" "$2" | tail -1 | tr -d '"\r' | tr -d "'"; }
put() { K="$2" V="$3" "$NODE" -e 'const fs=require("fs"),f=process.argv[1],k=process.env.K,v=process.env.V;const l=fs.readFileSync(f,"utf8").split("\n").filter(x=>!x.startsWith(k+"="));while(l.length&&l[l.length-1]==="")l.pop();l.push(k+"="+v,"");fs.writeFileSync(f,l.join("\n"))' "$1"; }
q() { sudo -n -u postgres psql -XAt -d ai_agent_platform -c "$1"; }

echo '== checks before starting'
[ -f "$R/apps/api/dist/main.js" ] || { echo 'the build is incomplete'; exit 1; }
[ "$(df -Pk / | awk 'NR==2{print $4}')" -gt 2000000 ] || { echo 'not enough disk'; exit 1; }
healthy; grep -q "cwd: '" "$CONF"
LIVE="select count(*) from call_sessions where \"disconnectedAt\" is null and \"createdAt\">now()-interval '1 hour'"
for i in $(seq 20); do [ "$(q "$LIVE")" = 0 ] && break; [ "$i" = 20 ] && { echo 'a call is still running; try again later'; exit 1; }; sleep 15; done
echo 'no call is running'
for i in $(seq 24); do [ "$(q "select count(*) from call_transcripts where status='PROCESSING' and \"updatedAt\">now()-interval '10 minutes'")" = 0 ] && break; sleep 10; done; echo 'no transcript is being written'
mkdir -p "$B"; cp -p "$ENVF" "$B/platform.env"; cp -p "$CONF" "$B/apps.config.cjs"

echo '== ElevenLabs voice'
KEYF=$HOME/.calling-install/voice.key; VOICEF=$B/voice.id
[ -s "$KEYF" ] || { echo 'the key did not arrive'; exit 1; }
KEY=$(tr -d ' \r\n' < "$KEYF"); rm -f "$KEYF"
ln -sfn "$ENVF" "$R/.env"
try() { (cd "$R/apps/api" && ELEVENLABS_API_KEY="$KEY" "$NODE" "$HOME/.calling-install/trace-voice.cjs" "$1" "$VOICEF"); }
try find; try speak
# Only the owner's own business gets this voice for now. An empty list would mean every business, so anything but one is refused.
OWN=$(q "select distinct o.id from \"Organization\" o join phone_numbers p on p.\"organizationId\"=o.id where o.\"externalTenantId\" is not null and p.status='ACTIVE' and p.\"deletedAt\" is null")
[ -n "$OWN" ] && [ "$(printf '%s\n' "$OWN" | wc -l)" = 1 ] || { echo 'expected exactly one business with a working number'; exit 1; }
put "$ENVF" ELEVENLABS_API_KEY "$KEY"; put "$ENVF" ELEVENLABS_ORGANIZATION_IDS "$OWN"
# Only the male voice is wanted, so both choices speak with it.
for k in MALE FEMALE; do put "$ENVF" "ELEVENLABS_VOICE_ID_$k" "$(cat "$VOICEF")"; done
echo 'voice settings ready, for one business'

echo '== switch to the new build'
(cd "$R" && "$NODE" node_modules/prisma/build/index.js migrate status --config prisma.config.ts > "$B/status.txt" 2>&1); grep -qi 'up to date' "$B/status.txt"; echo 'the database needs no change'
SWITCHED=1; sed -i -E "s#cwd: '[^']*'#cwd: '$R/apps/api'#" "$CONF"
clean_pm2 delete zodo-calling-api >/dev/null; clean_pm2 start "$CONF" >/dev/null; healthy; echo 'the new build answers'
X=https://agent-api.zodo.ca/api/v1/provisioning/crm/tenants/install-check/voice
v=$(curl -s -m 15 -X PUT -H 'Content-Type: application/json' -d '{"voice":"cedar"}' -H @<(echo "Authorization: Bearer $(val CRM_PROVISIONING_SECRET "$CRM_ENV")") "$X" | grep -oE 'TENANT_NOT_FOUND' | head -1 || true)
w=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -X PUT -H 'Content-Type: application/json' -d '{"voice":"cedar"}' -H 'Authorization: Bearer wrong' "$X")
echo "voice setting: the CRM key answers ${v:-nothing}, a wrong key $w"; [ "$v" = TENANT_NOT_FOUND ]; [ "$w" = 401 ]
a=$(curl -sk -m 8 -o /dev/null -w '%{http_code}' --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://agent-api.zodo.ca/ws/twilio-media || true); echo "live audio address answers $a"; [ "$a" = 403 ]
sleep 45
pm2 jlist | "$NODE" -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{let bad=0;for(const p of JSON.parse(s)){const e=p.pm2_env;console.log(p.name,e.status,"restarts",e.restart_time,Math.round(p.monit.memory/1048576)+" MB");if(p.name==="zodo-calling-api"&&(e.status!=="online"||e.restart_time>0))bad=1}process.exit(bad)})'
pm2 save >/dev/null; DONE=1; echo 'updated'

pm2 logs zodo-calling-api --nostream --lines 80 --raw 2>/dev/null | grep -E '"level":(40|50|60)' | grep -v Billing | filter | tail -10 || true
df -h / | tail -1; echo finished
