#!/bin/sh
# Start one harness in a throwaway tmux server and print how it shows in the process table.
# The server uses its own socket directory, the harness runs in an empty temp folder, and no
# prompt is sent. Both are removed at the end.
#
# usage: probe.sh <binary> [seconds] [pid-record]
#   seconds     how long to let the harness start (default 8)
#   pid-record  a file the harness may keep per process, as a path under the home directory
#               with {pid} for the process id, such as '.claude/sessions/{pid}.json'. Only its
#               key names are printed.
bin="$1"
wait="${2:-8}"
record="${3:-}"
tmpdir="${TMPDIR:-/tmp}"
tmpdir="${tmpdir%/}"
# The home directory as ~ and the machine's temp folder as <tmpdir>.
tilde() { sed "s|/private$tmpdir|<tmpdir>|g;s|$tmpdir|<tmpdir>|g;s|$HOME|~|g"; }

echo "## version"
"$bin" --version 2>&1 | head -1

root=$(mktemp -d /tmp/hp-XXXXXX)
work="$root/work"
mkdir -p "$work"
export TMUX_TMPDIR="$root"
unset TMUX
tmux new-session -d -s probe -x 120 -y 40 -c "$work" -- "$bin" || {
  echo "could not start $bin"
  rm -rf "$root"
  exit 1
}
sleep "$wait"
tty=$(tmux display-message -p -t '=probe:' '#{pane_tty}')
tty="${tty#/dev/}"

echo "## processes on the pane's tty: pid ppid args"
ps -t "$tty" -o pid=,ppid=,args= | cut -c1-220 | sed "s|$root|<tmp>|g" | tilde
echo "## the same processes: pid comm"
ps -t "$tty" -o pid=,comm= | cut -c1-120 | tilde
pids=$(ps -t "$tty" -o pid= | tr -s ' \n' ',' | sed 's/^,//;s/,$//')

echo "## cwd of each: pid path"
lsof -a -d cwd -p "$pids" -Fpn 2>/dev/null |
  awk '/^p/{pid=substr($0,2)} /^n/{print pid, substr($0,2)}' |
  sed "s|/private$root|<tmp>|g;s|$root|<tmp>|g"

echo "## open files that look like a session store"
lsof -p "$pids" -Fn 2>/dev/null | grep -E '^n/' | sed 's/^n//' |
  grep -iE 'session|rollout|\.jsonl|\.sqlite|\.db$|/storage/' | sort -u | head -12 | tilde

if [ -n "$record" ]; then
  echo "## per-process record: ~/$record"
  for pid in $(echo "$pids" | tr ',' ' '); do
    file="$HOME/$(echo "$record" | sed "s|{pid}|$pid|")"
    if [ -f "$file" ]; then
      echo "pid $pid: present, keys:"
      node -e 'console.log(Object.keys(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))).join(" "))' "$file"
      seen="$file"
    else
      echo "pid $pid: absent"
    fi
  done
fi

echo "## screen (first lines)"
tmux capture-pane -p -t '=probe:' | grep -v '^ *$' | head -4 | cut -c1-100 | sed "s|/private$root|<tmp>|g;s|$root|<tmp>|g" | tilde

tmux kill-server
sleep 2
if [ -n "${seen:-}" ]; then
  echo "## per-process record after the process ended"
  [ -f "$seen" ] && echo present || echo absent
fi
rm -rf "$root"
