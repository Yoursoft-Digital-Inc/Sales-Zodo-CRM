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
echo "calls running now: $(q "select count(*) from call_sessions where \"disconnectedAt\" is null and \"createdAt\">now()-interval '1 hour'")"
echo "chosen voices of agents of CRM businesses: $(q "select string_agg(v||' '||n, ', ') from (select a.voice v, count(*) n from \"Agent\" a join \"Organization\" o on o.id=a.\"organizationId\" where o.\"externalTenantId\" is not null group by 1) t")"
df -h / | tail -1; free -m | sed -n 2p; date -u; echo 'done: nothing was changed'
