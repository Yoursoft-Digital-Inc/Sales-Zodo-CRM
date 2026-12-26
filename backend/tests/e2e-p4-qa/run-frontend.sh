#!/bin/zsh
# The app's own screens, pointed at the end-to-end backend. usage: run-frontend.sh <work dir>   (process id in <work>/frontend.pid)
HERE=${0:A:h}; W=${1:?work directory}
cd ${HERE:h:h:h}/frontend
(VITE_API_URL=http://localhost:3420/api/v1 nohup node_modules/.bin/vite --port 5420 --strictPort > $W/frontend.log 2>&1 & echo $! > $W/frontend.pid)
for i in {1..60}; do curl -s -m 2 http://localhost:5420 >/dev/null && exit 0; sleep 2; done
tail -20 $W/frontend.log; exit 1
