#!/bin/zsh
# usage: restart.sh <work dir>   (stops only the server this folder's run-server.sh started, by its recorded process id)
HERE=${0:A:h}; W=${1:?work directory}
[[ -f $W/backend.pid ]] && kill $(cat $W/backend.pid) 2>/dev/null && sleep 3
(nohup $HERE/run-server.sh $W > $W/backend.log 2>&1 & echo $! > $W/backend.pid)
for i in {1..60}; do curl -s -m 2 http://127.0.0.1:3420/health >/dev/null && exit 0; sleep 2; done
tail -20 $W/backend.log; exit 1
