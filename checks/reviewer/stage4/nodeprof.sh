#!/bin/zsh
exec node --cpu-prof --cpu-prof-dir=/tmp/rev-prof-8125 "$@"
