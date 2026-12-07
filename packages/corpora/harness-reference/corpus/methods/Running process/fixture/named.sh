#!/bin/sh
# List every running process whose first argument's basename is <name>: its tty and its
# arguments. Read-only. `??` is a process with no tty.
#
# usage: named.sh <name>
ps -axww -o tty=,args= |
  awk -v name="$1" '{n=split($2,a,"/"); if (a[n]==name) print}' |
  cut -c1-200 | sed "s|$HOME|~|g"
