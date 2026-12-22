#!/bin/zsh
# Whole verification of one revision. Usage: verify.sh <full sha> functional|timing|quarters|harness
set -u
rev=$1; s=${rev[1,7]}; here=${0:A:h}; root=$here/../../..; repo=$here/../repo; I=reviewer-s1:$s
cd $root/../starfield-buildathon-2026 && . .venv/bin/activate && cd $here; mkdir -p out-$s
case $2 in
build) git -C $repo fetch -q; git -C $repo checkout -q $rev; test "$(git -C $repo rev-parse HEAD)" = $rev || exit 1
  docker build -q --no-cache -t $I $repo/stage-1
  mkdir -p src-$s quick-$s; git -C $repo archive $rev | tar x -C src-$s; git -C $repo archive $rev | tar x -C quick-$s
  sed -i '' 's/new Planning(plan, quickPlan)/new Planning(quickPlan)/' quick-$s/stage-1/src/main.ts; grep -c 'Planning(quickPlan)' quick-$s/stage-1/src/main.ts;;
functional) rm -f /tmp/rev-812?.log
  (python edges.py $I 8121 > out-$s/edges 2>&1; python races.py $I 8122 > out-$s/races 2>&1)&
  (python fuzz.py $I 8124 $3 2000 > out-$s/fuzz 2>&1)&
  (python fuzz.py "host:$here/quick-$s/stage-1" 8125 $((3+$3)) 3000 > out-$s/fuzzquick 2>&1)&
  (python stale.py $I 8126 quarter 81 > out-$s/stale 2>&1; python stale.py $I 8126 fuzz 31 > out-$s/stalefuzz 2>&1)& wait
  for f in edges races stale stalefuzz; do echo "$f: $(tail -1 out-$s/$f)"; done; grep -c "ok [23]000" out-$s/fuzz out-$s/fuzzquick; grep -hE "FAIL|STEP|Error|DIFFERS" -A2 out-$s/{edges,races,fuzz,fuzzquick,stale,stalefuzz} | cut -c1-400; grep -h "starting policy" /tmp/rev-812?.log | head -3;;
timing) python heavy.py $I 8127 180 | cut -c1-260; sleep 10; python quarters.py $I 8128 volume 901;;
quarters) for a in "8121 5001 5002" "8122 5003 5004" "8123 5005 5006" "8124 5007 5008"; do b=(${=a}); (python quarters.py $I $b[1] loss $b[2] $b[3] > out-$s/loss-$b[1] 2>&1)& done; wait; cat out-$s/loss-*;;
harness) cd $root/../starfield-buildathon-2026; python -m harness run --track exposure --repo $repo --stage 1 --out "$here/../h-$s-$3" ${=4:-} 2>&1 | tail -6;;
esac
