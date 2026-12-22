#!/bin/zsh
# every variant: starve_all.sh <image or host:folder> [host:folder with the quick planner forced on]
P=${0:A:h}/../../../../starfield-buildathon-2026/.venv/bin/python; cd ${0:A:h}
for v in "290 80" "60 80 trap" "290 0 trap" "290 80 pair" "60 80 pair trap" "290 80 starting" "290 80 pair starting"; do rm -f /tmp/rev-812*.log; $P starve.py "$1" 8121 ${=v}; done
[ -n "${2:-}" ] && for v in "60 80 trap" "290 80 pair"; do rm -f /tmp/rev-812*.log; echo -n "quick: "; $P starve.py "$2" 8121 ${=v}; done
