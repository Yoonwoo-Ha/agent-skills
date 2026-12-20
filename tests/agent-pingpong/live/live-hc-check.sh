#!/usr/bin/env bash
# Manual check against a real hc (not part of bun test). Everything runs in an isolated core with its own HOME, XDG
# folders, HC_SOCKET and HC_SESSION, and tmux in its own TMUX_TMPDIR: the user's core, tabs and tmux are never reached.
#   1. what `hc send` answers for a program reporting idle, done or working, with and without --if, and whether text went in
#   2. pingpong-bg.sh runs (setsid with an idle and a done review tab, tmux with the Korean skill): the review tab plays a
#      person's conversation turn while the executor reports; the report must wait for it and never go in during it
#   3. pingpong-bg.sh status and stop on a run that waits for a busy tab
#   4. self-launch: the launcher started with the review tab's HC_TERMINAL_ID (as when run from that tab) keeps it as remote A
# usage: bash tests/agent-pingpong/live/live-hc-check.sh   (from the repository root; needs bun, hc, python3, tmux)
set -uo pipefail
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
fake="$repo/tests/agent-pingpong/live/fake-agent.py"
root=$(mktemp -d /tmp/pphc.XXXXXX)
mkdir -m 700 "$root"/{home,state,config,run,tmux}
iso=(env -i "PATH=$PATH" "HOME=$root/home" "HC_SESSION=pp$$" "XDG_STATE_HOME=$root/state" "XDG_CONFIG_HOME=$root/config"
  "XDG_RUNTIME_DIR=$root/run" "HC_SOCKET=$root/run/hc.sock" "TMUX_TMPDIR=$root/tmux")
hc() { "${iso[@]}" hc "$@"; }
finish() { "${iso[@]}" tmux kill-server >/dev/null 2>&1; hc server stop >/dev/null 2>&1; rm -rf "$root"; }
trap finish EXIT
hc server start >/dev/null || { echo "could not start an isolated core"; exit 1; }
address() { sed -n 's/.*"address":"\([^"]*\)".*/\1/p'; }
term() { hc run --json --bg --no-parent --no-notify -- "$@" | address; }
until_file() { for _ in $(seq 240); do [ -s "$1" ] && return 0; sleep 0.5; done; return 1; }
until_reported() { for _ in $(seq 40); do hc get --json -- "$1" | grep -q '"app":"pptest"' && return 0; sleep 0.25; done; return 1; }

echo "== 1. hc send by status"
for st in idle done working; do
  for guard in "--if idle" "--if working" ""; do
    log="$root/typed-$st-${guard// /_}"
    t=$(term sh -c "printf '\\033]7501;state=$st:app=pptest\\033\\\\'; while IFS= read -r l; do printf '%s\\n' \"\$l\" >> '$log'; done")
    # shellcheck disable=SC2086
    out=$(hc send --json $guard -- "$t" "hello-$st" 2>&1); code=$?
    hc wait --json --timeout 2 --output never-printed -- "$t" >/dev/null 2>&1
    printf 'status=%-7s guard=%-12s exit=%-3s typed=%-3s answer=%s\n' "$st" "${guard:-none}" "$code" \
      "$([ -s "$log" ] && echo yes || echo no)" "$(echo "$out" | tr -d '\n' | cut -c1-120)"
    hc kill --json -- "$t" >/dev/null 2>&1
  done
done

relay_case() {
  local name=$1 skill=$2 rest=$3 tmux_flag=$4 waited=$5 self=${6:-}
  local run="$root/run-$name" rlog="$root/review-$name.log" elog="$root/exec-$name.log"
  local review exec
  review=$(term python3 "$fake" review "$rest" "$rlog" 4)
  exec=$(term python3 "$fake" executor idle "$elog")
  until_reported "$review" && until_reported "$exec" || { echo "$name: the fake agents never reported a status"; return; }
  local launch=("${iso[@]}")
  [ -n "$self" ] && launch+=("HC_TERMINAL_ID=$review")
  "${launch[@]}" bash "$repo/skills/$skill/pingpong-bg.sh" start $tmux_flag --dir "$run" direct --a "$review" --b "$exec" --goal g --turn-timeout 60 >/dev/null \
    || { echo "$name: start failed"; return; }
  until_file "$run/relay.exit" || echo "$name: no relay.exit within 120 s"
  local interjected
  interjected=$(grep -c 'IN during_turn=True' "$rlog")
  printf '%s: exit=%s final=%s outcome=%s waited_for_turn=%s inputs_during_person_turn=%s\n' "$name" "$(cat "$run/relay.exit")" \
    "$([ -f "$run/final.md" ] && echo yes || echo no)" "$(sed -n 's/.*"outcome": "\([a-z_]*\)".*/\1/p' "$run/relay.log")" \
    "$(grep -c "$waited" "$run/relay.log")" "$interjected"
  "${iso[@]}" bash "$repo/skills/$skill/pingpong-bg.sh" status --dir "$run" | head -1
  grep -E '^## r0[0-9] → ' "$run/transcript.md" | sed "s/^/  $name transcript: /"
  [ -n "$self" ] && echo "  $name: launched with HC_TERMINAL_ID=$review; agents=$(sed -n 's/.*"address": "\([^"]*\)".*/\1/p' "$run/relay.log" | tr '\n' ' '); --a local files (request, local-pending)=$(ls "$run" | grep -c -E 'request|local-pending')"
  hc kill --json -- "$review" >/dev/null 2>&1; hc kill --json -- "$exec" >/dev/null 2>&1
}
echo "== 2. background runs"
relay_case setsid-idle agent-pingpong idle "" "current work wait segment ended (status: working)"
relay_case setsid-done agent-pingpong done "" "current work wait segment ended (status: working)"
relay_case tmux-ko agent-pingpong-ko idle --tmux "기존 작업 대기 구간 끝(상태: working)"

echo "== 3. status and stop while waiting for a busy tab"
busy=$(term sh -c "printf '\\033]7501;state=working:app=pptest\\033\\\\'; sleep 600")
idle=$(term sh -c "printf '\\033]7501;state=idle:app=pptest\\033\\\\'; sleep 600")
run="$root/run-stop"
"${iso[@]}" bash "$repo/skills/agent-pingpong/pingpong-bg.sh" start --dir "$run" direct --a "$idle" --b "$busy" --goal g >/dev/null
until_file "$run/relay.log"
pid=$(cat "$run/relay.pid")
"${iso[@]}" bash "$repo/skills/agent-pingpong/pingpong-bg.sh" status --dir "$run" | head -1
"${iso[@]}" bash "$repo/skills/agent-pingpong/pingpong-bg.sh" stop --dir "$run"
echo "relay.exit=$(cat "$run/relay.exit") group_alive=$(kill -0 -- "-$pid" 2>/dev/null && echo yes || echo no) busy_tab=$(hc get --json -- "$busy" | sed -n 's/.*"state":"\([a-z]*\)","status".*/\1/p')"
"${iso[@]}" bash "$repo/skills/agent-pingpong/pingpong-bg.sh" status --dir "$run" | head -1
tail -n 1 "$run/relay.log"

echo "== 4. self-launch from the review tab (HC_TERMINAL_ID set to tab A)"
relay_case self-setsid agent-pingpong idle "" "current work wait segment ended (status: working)" self
relay_case self-tmux-ko agent-pingpong-ko idle --tmux "기존 작업 대기 구간 끝(상태: working)" self
