#!/bin/zsh
# Verification of one stage-4 revision. Usage: verify4.sh <full sha> build|functional|quarters|upgrade|load|volume|rules|harness
set -u
rev=$1; s=${rev[1,7]}; here=${0:A:h}; pack=$here/../../../../starfield-buildathon-2026; repo=$here/../repo; I=reviewer-s4:$s; ONE=reviewer-s1:028caac; TWO=reviewer-s2:f403534; THREE=reviewer-s3:45fb1bf
cd $pack && . .venv/bin/activate && cd $here; mkdir -p out-$s; Q="host:$here/quick-$s/stage-4"
show() { for f in $@; do echo "== $f"; grep -vE "^answers" out-$s/$f | tail -n 6 | cut -c1-800; done }
case $2 in
build) git -C $repo fetch -q; git -C $repo checkout -q $rev; test "$(git -C $repo rev-parse HEAD)" = $rev || exit 1
  git -C $repo diff --quiet 45fb1bf $rev -- stage-1 stage-2 stage-3 && echo "stages 1 to 3 unchanged"; docker build -q --no-cache -t $I $repo/stage-4
  for d in src quick cut; do mkdir -p $d-$s; git -C $repo archive $rev stage-4 | tar x -C $d-$s; done
  sed -i '' 's/new Planning(plan, quickPlan)/new Planning(quickPlan)/' quick-$s/stage-4/src/main.ts; grep -c 'Planning(quickPlan)' quick-$s/stage-4/src/main.ts
  sed -i '' 's/return { spent, expired: .*/const most = Math.exp(Math.random() * 12); let asked = 0; return { spent, expired: () => ++asked > most };/; s/^const PLAN_MS.*//' cut-$s/stage-4/src/domain/planning-budget.ts; grep -c 'asked > most' cut-$s/stage-4/src/domain/planning-budget.ts;;
cut) C="host:$here/cut-$s/stage-4"; rm -f /tmp/rev-812{1,2,3}.log
  (python rule44.py "$C" 8121 ${3:-71} 600 > out-$s/cut-rules 2>&1)& (python fuzz4.py "$C" 8122 ${3:-71}0 900 seeds=3 > out-$s/cut-fuzz 2>&1)& (python stale4.py "$C" 8123 fuzz ${3:-71} > out-$s/cut-stale 2>&1)& wait; show cut-rules cut-fuzz cut-stale
  grep -h -o 'the full one had no answer\|starting policy, because.*' /tmp/rev-812{1,2,3}.log | sort | uniq -c;;
functional) n=${3:-1000}; st=${4:-900}
  (python fuzz4.py $I 8121 $n $st seeds=3 > out-$s/fuzz 2>&1; python fuzz4.py $I 8121 $((n+40)) $st from=$ONE old=1 seeds=2 > out-$s/from1 2>&1)&
  (python fuzz4.py $I 8122 $((n+10)) $st starting seeds=3 > out-$s/start 2>&1; python fuzz4.py $I 8122 $((n+50)) $st from=$TWO old=2 seeds=2 > out-$s/from2 2>&1)&
  (python fuzz4.py $Q 8123 $((n+30)) $st seeds=3 > out-$s/quick 2>&1; python fuzz4.py $I 8123 $((n+20)) $st from=$THREE old=3 seeds=3 > out-$s/from3 2>&1)& wait; show fuzz start quick from1 from2 from3;;
quarters) i=8120; for p in standard shared staggered interrupted; do i=$((i+1)); python quarters4.py $I $i loss $p ${=3:-8101} > out-$s/loss-$p 2>&1 & [ $((i%2)) = 0 ] && wait; done; wait; cut -c1-230 out-$s/loss-*;;
upgrade) (python quarters4.py $I 8121 upgrade 3 61 $THREE > out-$s/up3 2>&1; python quarters4.py $I 8121 upgrade 1 63 $ONE > out-$s/up1 2>&1)& (python quarters4.py $I 8122 upgrade 2 62 $TWO > out-$s/up2 2>&1; python quarters4.py $I 8122 upgrade 3 64 $THREE largest > out-$s/up4 2>&1)& wait; tail -n 11 out-$s/up3 out-$s/up1 out-$s/up2 out-$s/up4 | cut -c1-420;;
load) python heavy4.py $I 8126 ${3:-180} | cut -c1-260;;
volume) python quarters4.py $I 8127 volume ${=3:-951 standard};;
rules) ../stage3/starve_all.sh $I $Q 2>/dev/null | cut -c1-210; python ../stage3/lastslot.py $I 8121 | cut -c1-5 | sort | uniq -c; python ../stage3/hard.py $I 8125 60 | cut -c1-230; python ../stage3/rule4.py $I 8121 41 500 | tail -1 | cut -c1-300; python ../stage3/rule4.py "$Q" 8122 42 500 | tail -1 | cut -c1-300; python ../stage3/rule4.py $I 8123 43 300 starting | tail -1 | cut -c1-300;;
harness) cd $pack; python -m harness run --track exposure --repo $repo --stage 4 --out "$here/../h4-$s-$3" ${=4:-} 2>&1 | grep -E "stage|claimed";;
esac
