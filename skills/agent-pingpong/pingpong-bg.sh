#!/usr/bin/env bash
# Runs pingpong.ts in the background between two existing agent tabs, so the session that starts it can go on
# talking with the person. It never creates a tab: --a and --b must be addresses (or names) of running agent tabs.
#   pingpong-bg.sh start [--tmux] --dir DIR <direct|debate> --a <tab> --b <tab> [pingpong options]
#   pingpong-bg.sh status --dir DIR
#   pingpong-bg.sh stop --dir DIR
# Files in DIR: relay.log (relay output, ends with the result JSON), relay.pid or relay.tmux, relay.exit (exit code,
# or "stopped"), plus the run records of pingpong.ts.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
relay="$here/pingpong.ts"
die() { echo "pingpong-bg: $*" >&2; exit 64; }

cmd=${1:-}
[ $# -gt 0 ] && shift
use_tmux=0
dir=""
while [ $# -gt 0 ]; do
  case $1 in
    --tmux) use_tmux=1; shift ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a folder"; dir=$2; shift 2 ;;
    --dir=*) dir=${1#--dir=}; shift ;;
    *) break ;;
  esac
done
[ -n "$dir" ] || die "usage: pingpong-bg.sh start [--tmux] --dir DIR <direct|debate> --a <tab> --b <tab> [options] | status --dir DIR | stop --dir DIR"
dir=$(realpath -m -- "$dir")

running() {
  if [ -f "$dir/relay.tmux" ]; then
    tmux has-session -t "=$(cat "$dir/relay.tmux")" 2>/dev/null
  elif [ -f "$dir/relay.pid" ]; then
    kill -0 "$(cat "$dir/relay.pid")" 2>/dev/null
  else
    return 1
  fi
}

case $cmd in
  start)
    mode=${1:-}
    [ "$mode" = direct ] || [ "$mode" = debate ] || die "the mode must be direct or debate"
    a="" b=""
    args=("$@")
    for ((i = 0; i < ${#args[@]}; i++)); do
      case ${args[i]} in
        --a) a=${args[i + 1]:-} ;; --a=*) a=${args[i]#--a=} ;;
        --b) b=${args[i + 1]:-} ;; --b=*) b=${args[i]#--b=} ;;
        --dir|--dir=*) die "give --dir before the mode, once" ;;
      esac
    done
    [ -n "$a" ] && [ -n "$b" ] || die "give both --a and --b as tab addresses"
    for t in "$a" "$b"; do
      case $t in new:*|local) die "$t: the background relay only links existing tabs; give a tab address" ;; esac
    done
    for tool in bun hc; do command -v "$tool" >/dev/null || die "$tool is not on PATH"; done
    if [ $use_tmux = 1 ]; then command -v tmux >/dev/null || die "tmux is not on PATH"; else command -v setsid >/dev/null || die "setsid is not on PATH"; fi
    [ -r "$relay" ] || die "cannot read $relay"
    parent=$(dirname "$dir")
    [ -d "$parent" ] && [ -w "$parent" ] || die "$parent must be an existing writable folder"
    [ ! -e "$dir" ] || [ -z "$(ls -A "$dir")" ] || die "$dir is not empty; give a new folder"
    for t in "$a" "$b"; do
      hc get --json -- "$t" 2>/dev/null | bun -e 'const j = JSON.parse(await Bun.stdin.text()); process.exit(j.state === "live" && j.status?.app ? 0 : 1)' 2>/dev/null \
        || die "$t is not a running agent tab (check it with: hc get --json $t)"
    done
    mkdir -p "$dir"
    [ -w "$dir" ] || die "$dir is not writable"
    if [ $use_tmux = 1 ]; then
      session="pp-$(basename "$dir" | tr -c 'A-Za-z0-9_-' '-' | cut -c1-40)-$$"
      envs=(-e "PATH=$PATH")
      while IFS= read -r v; do envs+=(-e "$v=${!v}"); done < <(compgen -e | grep '^HC_' | grep -vx HC_TERMINAL_ID || true)
      echo "$session" > "$dir/relay.tmux"
      tmux new-session -d -s "$session" -c "$dir" "${envs[@]}" bash -c \
        'set -o pipefail; env -u HC_TERMINAL_ID bun "$1" "${@:3}" --dir "$2" 2>&1 | tee "$2/relay.log"; echo $? > "$2/relay.exit"' \
        _ "$relay" "$dir" "$@"
      echo "started in tmux session $session (watch: tmux attach -t $session, detach with Ctrl-b d)"
    else
      setsid bash -c 'echo $$ > "$2/relay.pid"; env -u HC_TERMINAL_ID bun "$1" "${@:3}" --dir "$2" > "$2/relay.log" 2>&1; echo $? > "$2/relay.exit"' \
        _ "$relay" "$dir" "$@" < /dev/null > /dev/null 2>&1 &
      echo $! > "$dir/relay.pid"
      echo "started as a background process (log: $dir/relay.log)"
    fi
    echo "status: $0 status --dir $dir"
    ;;
  status)
    [ -d "$dir" ] || die "$dir does not exist"
    if running; then echo "state: running"
    elif [ -f "$dir/relay.exit" ]; then echo "state: ended (exit $(cat "$dir/relay.exit"))"
    else echo "state: not running and no exit record (killed or never started)"; fi
    [ -f "$dir/relay.log" ] && { echo "last relay lines:"; tail -n 5 "$dir/relay.log"; }
    for f in final.md unfinished.md transcript.md; do [ -f "$dir/$f" ] && echo "record: $dir/$f"; done
    true
    ;;
  stop)
    [ -d "$dir" ] || die "$dir does not exist"
    running || { echo "not running"; exit 0; }
    if [ -f "$dir/relay.tmux" ]; then
      tmux kill-session -t "=$(cat "$dir/relay.tmux")"
    else
      pgid=$(cat "$dir/relay.pid")
      kill -TERM -- "-$pgid" 2>/dev/null || true
      for _ in $(seq 50); do kill -0 -- "-$pgid" 2>/dev/null || break; sleep 0.1; done
      kill -KILL -- "-$pgid" 2>/dev/null || true
    fi
    echo stopped > "$dir/relay.exit"
    echo "[pingpong-bg] stopped by request at $(date -Is); no unfinished.md is written, see transcript.md" >> "$dir/relay.log"
    echo "stopped; the tabs were not touched. Records: $dir/transcript.md"
    ;;
  *) die "unknown command '$cmd' (start, status or stop)" ;;
esac
