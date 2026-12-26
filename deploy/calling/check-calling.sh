#!/usr/bin/env bash
# Read only. Is the server ready for the ElevenLabs voice? The log is public: counts only, no names, numbers, ids or setting values.
set -uo pipefail
ENVF=/var/www/ai-agent-platform-shared/.env; CONF=/var/www/ai-agent-platform-shared/apps.config.cjs
q() { sudo -n -u postgres psql -XAt -d ai_agent_platform -c "set default_transaction_read_only=on" -c "$1" 2>&1 | grep -v '^SET$' | cut -c1-200; }
echo "running build: $(sed -nE "s#.*cwd: '/var/www/ai-agent-platform-releases/([^/]+)/.*#\1#p" "$CONF")"
curl -sS -m 10 -o /dev/null -w 'calling service answers %{http_code}\n' http://127.0.0.1:4100/api/v1/health/live
for k in ELEVENLABS_API_KEY ELEVENLABS_VOICE_ID_MALE ELEVENLABS_VOICE_ID_FEMALE ELEVENLABS_ORGANIZATION_IDS OPENAI_API_KEY S3_BUCKET CRM_PROVISIONING_SECRET; do if grep -qE "^$k=[\"']?[^\"' ]" "$ENVF"; then echo "$k set"; else echo "$k empty"; fi; done
echo "businesses from the CRM: $(q "select count(*) from \"Organization\" where \"externalTenantId\" is not null")"
echo "of these with a working number: $(q "select count(distinct o.id) from \"Organization\" o join phone_numbers p on p.\"organizationId\"=o.id where o.\"externalTenantId\" is not null and p.status='ACTIVE' and p.\"deletedAt\" is null")"
echo "of these that ever made a call: $(q "select count(distinct o.id) from \"Organization\" o join outbound_calls c on c.\"organizationId\"=o.id where o.\"externalTenantId\" is not null")"
echo "calls in the last 7 days: $(q "select count(*) from outbound_calls where \"createdAt\">now()-interval '7 days'")"
echo "calls made in the last 10 minutes: $(q "select count(*) from outbound_calls where \"createdAt\">now()-interval '10 minutes'")"
SW=$(date -u -r "$CONF" '+%Y-%m-%d %H:%M:%S')
echo "since the last build switch ($SW UTC): outbound calls $(q "select count(*) from outbound_calls where \"createdAt\">'$SW'"), call sessions $(q "select count(*) from call_sessions where \"createdAt\">'$SW'"), last session at $(q "select coalesce(to_char(max(\"createdAt\"),'HH24:MI'),'-') from call_sessions where \"createdAt\">'$SW'") UTC"
echo "ElevenLabs problems in the calling log: $(pm2 logs zodo-calling-api --nostream --lines 3000 --raw 2>/dev/null | grep -c 'ElevenLabs')"
echo "calling metrics: $(curl -s -m 5 http://127.0.0.1:4100/api/v1/metrics 2>/dev/null | grep -oE 'elevenlabs_[a-z_]+"?[: ]+[0-9.]+' | head -8 | tr '\n' ';')"
echo "calls running now: $(q "select count(*) from call_sessions where \"disconnectedAt\" is null and \"createdAt\">now()-interval '1 hour'")"
echo '== Sales CRM after Phase 4 (read only, counts only)'
CRM=/var/www/sales-zodo-crm/backend; DB=$(sed -nE 's/^DATABASE_URL=//p' "$CRM/.env" | tail -1 | tr -d "\"'\r" | sed -E 's#^.*/([^/?]+)(\?.*)?$#\1#')
c() { sudo -n -u postgres psql -XAt -d "$DB" -c "set default_transaction_read_only=on" -c "$1" 2>&1 | grep -v '^SET$' | grep -xE '[0-9|]+' || echo 'query failed'; }
echo "AiRepSettings rows | best time | thread match | knowledge gaps | re-engage | intro test | any: $(c 'select count(*), count(*) filter (where "bestCallTimeEnabled"), count(*) filter (where "threadMatchEnabled"), count(*) filter (where "knowledgeGapsEnabled"), count(*) filter (where "reengageEnabled"), count(*) filter (where "introTest" is not null and "introTest"::text <> $$null$$), count(*) filter (where "bestCallTimeEnabled" or "threadMatchEnabled" or "knowledgeGapsEnabled" or "reengageEnabled" or ("introTest" is not null and "introTest"::text <> $$null$$)) from "AiRepSettings"')"
SINCE=$(date -d '2026-12-26 19:28:00 UTC' '+%Y-%m-%d %H:%M:%S'); L=$(sed -nE 's/^LOG_FILE_PATH=//p' "$CRM/.env" | tail -1 | tr -d "\"'\r"); L=${L:-logs}; case "$L" in /*) ;; *) L="$CRM/$L";; esac
for f in error combined; do F="$L/$f.log"; if [ -r "$F" ]; then echo "$f.log: last written $(date -u -r "$F" +%H:%M) UTC; since 19:28 UTC: $(awk -v s="$SINCE" '/^[0-9]{4}-[0-9]{2}-[0-9]{2} /{on=(substr($0,1,19)>=s); if(on){n++; if($0~/\[error\]/)e++; if($0~/\[warn\]/)w++}} END{printf "%d lines, %d errors, %d warnings",n,e,w}' "$F")"; else echo "$f.log not readable"; fi; done
# The kind of each error only: the fixed start of its message, the error class or code, and the code files in its stack.
awk -v s="$SINCE" '/^[0-9]{4}-[0-9]{2}-[0-9]{2} /{on=(substr($0,1,19)>=s)} on' "$L/error.log" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const safe=t=>t.replace(/\S*[@\d]\S*/g,"#");for(const b of s.split(/\n(?=\d{4}-\d\d-\d\d )/).filter(Boolean)){const m=b.slice(20).split("\n")[0];console.log("error at",b.slice(11,16),"server time:",safe(m.split(/[{"\x27`]/)[0]).split(/\s+/).slice(0,9).join(" "),"| class",[...new Set(b.match(/\b(?:[A-Z][A-Za-z]*Error|P\d{4}|E[A-Z]{4,})\b/g)||[])].slice(0,4).join(",")||"-","| code",[...new Set((b.match(/[\w.-]+\.(?:service|worker|controller|middleware|routes|util|utils|job|client)\.js/g)||[]))].slice(0,4).join(",")||"-")}})'
pm2 jlist | /usr/local/bin/node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{for(const p of JSON.parse(s))if(p.name==="sales-zodo-crm-api"){const e=p.pm2_env;console.log("CRM API",e.status,"restarts",e.restart_time,"unstable",e.unstable_restarts,"started",new Date(e.pm_uptime).toISOString().slice(0,16))}})'
df -h / | tail -1; free -m | sed -n 2p; date -u; echo 'done: nothing was changed'
