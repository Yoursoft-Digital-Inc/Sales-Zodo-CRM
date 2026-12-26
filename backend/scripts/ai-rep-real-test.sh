#!/bin/zsh
# Tests the AI Sales Rep with the real Claude and ChatGPT, at the same time, on the same made-up leads.
# usage: scripts/ai-rep-real-test.sh <file with the keys>     (ANTHROPIC_API_KEY=, OPENAI_API_KEY=, ELEVENLABS_API_KEY=)
# No email, text or call goes out. It uses its own throwaway databases and removes them at the end. Keys are never printed.
KEYS=${1:?file with the keys}; KEYS=${KEYS:A}; cd ${0:A:h:h}
key() { sed -n "s/^$1=//p" $KEYS | tail -1 | tr -d ' "'"'"'\r'; }
CLAUDE=$(key ANTHROPIC_API_KEY); GPT=$(key OPENAI_API_KEY); VOICE=$(key ELEVENLABS_API_KEY)
[[ -z $CLAUDE && -z $GPT && -z $VOICE ]] && { echo "No key in the file yet."; exit 1; }
OUT=${KEYS:h}/real-test; mkdir -p $OUT; BAD=0
if [[ -n $VOICE ]]; then
  # The key goes in through a file handle, not on the command line where other programs could see it.
  FOUND=$(curl -s -m 20 -H @<(echo "xi-api-key: $VOICE") "https://api.elevenlabs.io/v2/voices?search=Dan&page_size=20")
  echo $FOUND | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{let v;try{v=JSON.parse(s).voices}catch{}if(!v){console.log("ElevenLabs: the key was not accepted");process.exit(1)}console.log("ElevenLabs: the key works. Voices found for Dan: "+(v.map(x=>x.name).join(", ")||"none, add Dan to My Voices first"))})' || BAD=1
fi
if [[ -n $CLAUDE || -n $GPT ]]; then
  DB=zodo_real_ai_$$; createdb $DB || exit 1
  trap "dropdb --if-exists $DB; dropdb --if-exists ${DB}_openai" EXIT
  DATABASE_URL="postgresql://$USER@localhost:5432/$DB" npx prisma migrate deploy > $OUT/database.log 2>&1 || { tail -5 $OUT/database.log; exit 1; }
  createdb ${DB}_openai -T $DB || exit 1
  one() { # name, database, Claude key, OpenAI key. The other key is empty on purpose, so neither can stand in for the other.
    DATABASE_URL="postgresql://$USER@localhost:5432/$2" AI_REP_QA_DATABASE_URL="postgresql://$USER@localhost:5432/$2" AI_REP_REAL_AI=1 \
      ANTHROPIC_API_KEY=$3 OPENAI_API_KEY=$4 AI_REP_PROVIDER=$1 AI_REP_REAL_OUT=$OUT/$1.md \
      npx jest --runInBand --silent --verbose tests/integration/ai-rep-real-ai.db.test.ts > $OUT/$1.log 2>&1
  }
  # Both at the same time, each in its own database.
  P1=; P2=
  [[ -n $CLAUDE ]] && { one claude $DB "$CLAUDE" "" & P1=$!; }
  [[ -n $GPT ]] && { one openai ${DB}_openai "" "$GPT" & P2=$!; }
  [[ -n $P1 ]] && { wait $P1 || BAD=1; echo "\n== claude"; grep -E "✓|✕|^Tests:" $OUT/claude.log; }
  [[ -n $P2 ]] && { wait $P2 || BAD=1; echo "\n== openai"; grep -E "✓|✕|^Tests:" $OUT/openai.log; }
  echo "\nWhat each one wrote: $OUT"
fi
exit $BAD
