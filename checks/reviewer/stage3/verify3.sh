#!/bin/zsh
# Verification of one stage-3 revision. Usage: verify3.sh <full sha> build|functional|quarters|upgrade|load|volume|hard|harness
set -u
rev=$1; s=${rev[1,7]}; here=${0:A:h}; pack=$here/../../../../starfield-buildathon-2026; repo=$here/../repo; I=reviewer-s3:$s; ONE=reviewer-s1:028caac; TWO=reviewer-s2:f403534
cd $pack && . .venv/bin/activate && cd $here; mkdir -p out-$s
show() { for f in $@; do echo "== $f"; grep -vE "^answers" out-$s/$f | tail -n 9 | cut -c1-700; done }
case $2 in
build) git -C $repo fetch -q; git -C $repo checkout -q $rev; test "$(git -C $repo rev-parse HEAD)" = $rev || exit 1
  git -C $repo diff --quiet f403534 $rev -- stage-1 stage-2 && echo "stage-1 and stage-2 unchanged"; docker build -q --no-cache -t $I $repo/stage-3
  for d in src quick; do mkdir -p $d-$s; git -C $repo archive $rev stage-3 | tar x -C $d-$s; done
  sed -i '' 's/new Planning(plan, quickPlan)/new Planning(quickPlan)/' quick-$s/stage-3/src/main.ts; grep -c 'Planning(quickPlan)' quick-$s/stage-3/src/main.ts;;
functional) rm -f /tmp/rev-81*.log /tmp/rev-82*.log; n=${3:-1000}
  (python fuzz3.py $I 8121 $n 1500 > out-$s/fuzz 2>&1; python fuzz3.py $I 8121 $((n+40)) 1500 from=$ONE old=1 > out-$s/from1 2>&1)&
  (python fuzz3.py $I 8122 $((n+10)) 1500 starting > out-$s/start 2>&1)&
  (python fuzz3.py $I 8123 $((n+20)) 1500 from=$TWO old=2 > out-$s/from2 2>&1)&
  (python fuzz3.py "host:$here/quick-$s/stage-3" 8124 $((n+30)) 1500 > out-$s/quick 2>&1)& wait; show fuzz start from1 from2 quick;;
quarters) i=8120; for p in standard shared staggered; do i=$((i+1)); (python quarters3.py $I $i loss $p ${=3:-8101 8102} > out-$s/loss-$p 2>&1)& done; wait; cut -c1-220 out-$s/loss-*;;
upgrade) (python quarters3.py $I 8121 upgrade 1 61 $ONE > out-$s/up1 2>&1)& (python quarters3.py $I 8122 upgrade 2 62 $TWO > out-$s/up2 2>&1)& (python quarters3.py $I 8123 upgrade 2 63 $TWO largest > out-$s/up3 2>&1)& wait; tail -n 8 out-$s/up1 out-$s/up2 out-$s/up3 | cut -c1-500;;
load) python heavy3.py $I 8126 ${3:-180} | cut -c1-260;;
volume) python quarters3.py $I 8127 volume ${=3:-951 standard};;
hard) python hard.py $I 8125 ${3:-300};;
harness) cd $pack; python -m harness run --track exposure --repo $repo --stage 3 --out "$here/../h3-$s-$3" ${=4:-} 2>&1 | grep -E "stage|claimed";;
esac
