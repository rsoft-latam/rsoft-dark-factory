#!/bin/zsh
# fuzz on the host, no container: hostrun.sh <short sha> <seed> <steps>
H=$1; n=$2; st=$3; here=${0:A:h}; cd $here; P=$here/../../../../starfield-buildathon-2026/.venv/bin/python; I="host:$here/src-$H/stage-3"; rm -f /tmp/rev-8*.log; mkdir -p out-$H
($P fuzz3.py "$I" 8121 $n $st seeds=3 > out-$H/a 2>&1)& ($P fuzz3.py "$I" 8122 $((n+10)) $st starting seeds=3 > out-$H/b 2>&1)& ($P fuzz3.py "$I" 8123 $((n+20)) $st "from=host:$here/old1/stage-1" old=1 seeds=2 > out-$H/c 2>&1)& ($P fuzz3.py "host:$here/quick-$H/stage-3" 8124 $((n+30)) $st seeds=3 > out-$H/d 2>&1)& wait
for f in a b c d; do echo "== $f"; grep -v "^answers" out-$H/$f | tail -n 5 | cut -c1-1500; done; grep -h "plan for day" /tmp/rev-8*.log | cut -c1-260 | sort | uniq -c | sort -rn | head -5
