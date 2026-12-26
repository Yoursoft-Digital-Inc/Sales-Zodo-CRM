#!/bin/zsh
# QA end-to-end backend: a throwaway database, stand-ins, no outbound network and no reading of backend/.env.
# usage: run-server.sh <work dir for logs and uploads>     (stop it by the process id it writes to <work>/backend.pid)
set -e
HERE=${0:A:h}; BACKEND=${HERE:h:h}; WORK=${1:?work directory}; DB=${E2E_DB:-zodo_qa2_e2e}
mkdir -p $WORK/uploads $WORK/logs
cat > $WORK/no-outbound.sb <<SB
(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(deny file-read* (literal "$BACKEND/.env"))
SB
cd $BACKEND
fake() { printf 'e2e-only-%s-0123456789abcdef0123456789' $1; }
exec sandbox-exec -f $WORK/no-outbound.sb env -i PATH="$PATH" HOME="$HOME" \
  NODE_ENV=development PORT=3420 API_BASE_URL=http://localhost:3420 FRONTEND_URL=http://localhost:5420 \
  DATABASE_URL="postgresql://abhishek@localhost:5432/$DB" REDIS_URL= AI_REP_WORKER=off BACKGROUND_JOBS=none \
  JWT_ACCESS_SECRET=$(fake access) JWT_REFRESH_SECRET=$(fake refresh) ADMIN_JWT_SECRET=$(fake admin) SETTINGS_ENCRYPTION_KEY=$(fake settings) \
  BCRYPT_ROUNDS=4 RATE_LIMIT_MAX_REQUESTS=100000 LOG_FILE_PATH=$WORK/logs UPLOAD_PATH=$WORK/uploads \
  OPENAI_API_KEY=stand-in-key OPENAI_BASE_URL=http://127.0.0.1:3429/openai/v1 META_GRAPH_BASE_URL=http://127.0.0.1:3429/ext/graph \
  PUBLIC_API_URL=https://api.e2e.invalid \
  SMTP_HOST=127.0.0.1 SMTP_PORT=3428 SMTP_USER=system@e2e.invalid SMTP_PASS=stand-in SMTP_FROM=system@e2e.invalid \
  STANDIN_PORT=3429 STANDIN_SMTP_PORT=3428 STANDIN_CONTROL_PORT=3427 \
  node -r ts-node/register/transpile-only -r tsconfig-paths/register -r $HERE/standins.js src/server.ts
