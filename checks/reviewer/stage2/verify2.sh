#!/bin/zsh
# Verification of one stage-2 revision. Usage: verify2.sh <full sha> build|functional|dash|quarters|upgrade|load|volume|harness
set -u
rev=$1; s=${rev[1,7]}; here=${0:A:h}; pack=$here/../../../../starfield-buildathon-2026; repo=$here/../repo; I=reviewer-s2:$s; ONE=reviewer-s1:028caac
cd $pack && . .venv/bin/activate && cd $here; mkdir -p out-$s
case $2 in
build) git -C $repo fetch -q; git -C $repo checkout -q $rev; test "$(git -C $repo rev-parse HEAD)" = $rev || exit 1
  git -C $repo diff --quiet 028caac $rev -- stage-1 && echo "stage-1 unchanged"; docker build -q --no-cache -t $I $repo/stage-2
  for d in src quick; do mkdir -p $d-$s; git -C $repo archive $rev stage-2 | tar x -C $d-$s; done
  sed -i '' 's/new Planning(plan, quickPlan)/new Planning(quickPlan)/' quick-$s/stage-2/src/main.ts; grep -c 'Planning(quickPlan)' quick-$s/stage-2/src/main.ts
  python test_order.py src-$s/stage-2/src/versions/index.ts 9 | tail -2;;
functional) rm -f /tmp/rev-81*.log; n=${3:-1000}
  (python fuzz2.py $I 8121 $n 1800 > out-$s/fuzz 2>&1)&
  (python fuzz2.py $I 8122 $((n+10)) 1800 starting > out-$s/fuzzstart 2>&1)&
  (python fuzz2.py $I 8123 $((n+20)) 1800 from=$ONE > out-$s/fuzzfrom 2>&1)&
  (python fuzz2.py "host:$here/quick-$s/stage-2" 8124 $((n+30)) 1800 > out-$s/fuzzquick 2>&1)& wait
  for f in fuzz fuzzstart fuzzfrom fuzzquick; do echo "== $f"; grep -E "seed|STEP|Error|want|have|request|log:" out-$s/$f | cut -c1-600; done;;
dash) python dash.py $I 8125 out-$s/shots;;
quarters) for a in "8121 660101 660102" "8122 660103 660104" "8123 660105 660106"; do b=(${=a}); (python quarters2.py $I $b[1] loss $b[2] $b[3] > out-$s/loss-$b[1] 2>&1)& done; wait; cat out-$s/loss-*;;
upgrade) (python quarters2.py $I 8121 upgrade 61 $ONE > out-$s/up1 2>&1)& (python quarters2.py $I 8122 upgrade 62 $ONE largest > out-$s/up2 2>&1)& wait; tail -n 8 out-$s/up1 out-$s/up2;;
load) python heavy2.py $I 8126 ${3:-30} | cut -c1-260;;
volume) python quarters2.py $I 8127 volume ${3:-951};;
harness) cd $pack; python -m harness run --track exposure --repo $repo --stage 2 --out "$here/../h2-$s-$3" ${=4:-} 2>&1 | grep -E "stage|claimed";;
esac
