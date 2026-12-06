#!/bin/sh
# Start one harness with a session id given on the command line, send it one command that
# starts a new conversation (such as /clear), and say whether the per-process record still
# names the id it was started with. Only yes or no is printed, never an id.
#
# The harness runs in the folder this script is called from, which must be one the harness
# already trusts: the record is not written while the folder-trust question is on screen. No
# prompt is sent, so no model is called. The tmux server is the script's own and is removed.
#
# usage: clear.sh <binary> <pid-record> <id-field> <id-flag> <command> [seconds]
#   pid-record  a path under the home directory with {pid}, such as '.claude/sessions/{pid}.json'
#   id-flag     the flag that takes the session id, such as --session-id
#   command     what to type, such as /clear
bin="$1"
record="$2"
field="$3"
flag="$4"
command="$5"
wait="${6:-12}"
id=$(uuidgen | tr 'A-Z' 'a-z')

echo "## version"
"$bin" --version 2>&1 | head -1

root=$(mktemp -d /tmp/hp-XXXXXX)
export TMUX_TMPDIR="$root"
unset TMUX
tmux new-session -d -s probe -x 120 -y 40 -c "$PWD" -- "$bin" "$flag" "$id" || {
  echo "could not start $bin"
  rm -rf "$root"
  exit 1
}
sleep "$wait"
tty=$(tmux display-message -p -t '=probe:' '#{pane_tty}')
tty="${tty#/dev/}"
pid=$(ps -t "$tty" -o pid=,args= | awk -v b="$bin" '$2 ~ b"$" {print $1; exit}')
file="$HOME/$(echo "$record" | sed "s|{pid}|$pid|")"
names() {
  if [ -f "$file" ]; then
    node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log("present, "+process.argv[3]+" is the id given on the command line: "+(r[process.argv[3]]===process.argv[2]?"yes":"no"))' "$file" "$id" "$field"
  else
    echo absent
  fi
}

echo "## per-process record once started"
names
echo "## sent: $command"
tmux send-keys -t '=probe:' "$command"
sleep 1
tmux send-keys -t '=probe:' Enter
sleep 4
echo "## per-process record after it"
names
echo "## the same process is still running"
ps -p "$pid" -o pid= >/dev/null 2>&1 && echo yes || echo no

tmux kill-server
sleep 2
echo "## per-process record after the process ended"
[ -f "$file" ] && echo present || echo absent
rm -rf "$root"
