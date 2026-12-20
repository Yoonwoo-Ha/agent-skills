#!/usr/bin/env bash
# 기존 에이전트 탭 두 개 사이에서 pingpong.ts를 백그라운드로 실행해, 시작한 세션이 사람과 계속 대화할 수 있게 한다.
# 탭을 새로 만들지 않는다: --a와 --b는 실행 중인 에이전트 탭의 주소(또는 이름)여야 한다.
#   pingpong-bg.sh start [--tmux] --dir DIR <direct|debate> --a <tab> --b <tab> [pingpong options]
#   pingpong-bg.sh status --dir DIR
#   pingpong-bg.sh stop --dir DIR
# DIR의 파일: relay.log(중계 출력, 마지막은 결과 JSON), relay.pid 또는 relay.tmux, relay.exit(종료 코드 또는
# "stopped"), 그리고 pingpong.ts의 실행 기록.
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
    --dir) [ $# -ge 2 ] || die "--dir 뒤에 폴더를 주세요"; dir=$2; shift 2 ;;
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
    [ "$mode" = direct ] || [ "$mode" = debate ] || die "모드는 direct 또는 debate여야 합니다"
    a="" b=""
    args=("$@")
    for ((i = 0; i < ${#args[@]}; i++)); do
      case ${args[i]} in
        --a) a=${args[i + 1]:-} ;; --a=*) a=${args[i]#--a=} ;;
        --b) b=${args[i + 1]:-} ;; --b=*) b=${args[i]#--b=} ;;
        --dir|--dir=*) die "--dir는 모드 앞에 한 번만 주세요" ;;
      esac
    done
    [ -n "$a" ] && [ -n "$b" ] || die "--a와 --b를 모두 탭 주소로 주세요"
    for t in "$a" "$b"; do
      case $t in new:*|local) die "$t: 백그라운드 중계는 기존 탭만 연결합니다. 탭 주소를 주세요" ;; esac
    done
    for tool in bun hc; do command -v "$tool" >/dev/null || die "$tool이 PATH에 없습니다"; done
    if [ $use_tmux = 1 ]; then command -v tmux >/dev/null || die "tmux가 PATH에 없습니다"; else command -v setsid >/dev/null || die "setsid가 PATH에 없습니다"; fi
    [ -r "$relay" ] || die "$relay를 읽을 수 없습니다"
    parent=$(dirname "$dir")
    [ -d "$parent" ] && [ -w "$parent" ] || die "$parent는 쓰기 가능한 기존 폴더여야 합니다"
    [ ! -e "$dir" ] || [ -z "$(ls -A "$dir")" ] || die "$dir가 비어 있지 않습니다. 새 폴더를 주세요"
    for t in "$a" "$b"; do
      hc get --json -- "$t" 2>/dev/null | bun -e 'const j = JSON.parse(await Bun.stdin.text()); process.exit(j.state === "live" && j.status?.app ? 0 : 1)' 2>/dev/null \
        || die "$t는 실행 중인 에이전트 탭이 아닙니다(확인: hc get --json $t)"
    done
    mkdir -p "$dir"
    [ -w "$dir" ] || die "$dir에 쓸 수 없습니다"
    if [ $use_tmux = 1 ]; then
      session="pp-$(basename "$dir" | tr -c 'A-Za-z0-9_-' '-' | cut -c1-40)-$$"
      envs=(-e "PATH=$PATH")
      while IFS= read -r v; do envs+=(-e "$v=${!v}"); done < <(compgen -e | grep '^HC_' | grep -vx HC_TERMINAL_ID || true)
      echo "$session" > "$dir/relay.tmux"
      tmux new-session -d -s "$session" -c "$dir" "${envs[@]}" bash -c \
        'set -o pipefail; env -u HC_TERMINAL_ID bun "$1" "${@:3}" --dir "$2" 2>&1 | tee "$2/relay.log"; echo $? > "$2/relay.exit"' \
        _ "$relay" "$dir" "$@"
      echo "tmux 세션 $session에서 시작했습니다(보기: tmux attach -t $session, 빠져나오기: Ctrl-b d)"
    else
      setsid bash -c 'echo $$ > "$2/relay.pid"; env -u HC_TERMINAL_ID bun "$1" "${@:3}" --dir "$2" > "$2/relay.log" 2>&1; echo $? > "$2/relay.exit"' \
        _ "$relay" "$dir" "$@" < /dev/null > /dev/null 2>&1 &
      echo $! > "$dir/relay.pid"
      echo "백그라운드 프로세스로 시작했습니다(로그: $dir/relay.log)"
    fi
    echo "상태 확인: $0 status --dir $dir"
    ;;
  status)
    [ -d "$dir" ] || die "$dir가 없습니다"
    if running; then echo "상태: 실행 중"
    elif [ -f "$dir/relay.exit" ]; then echo "상태: 끝남(종료 $(cat "$dir/relay.exit"))"
    else echo "상태: 실행 중이 아니고 종료 기록도 없음(강제 종료됐거나 시작되지 않음)"; fi
    [ -f "$dir/relay.log" ] && { echo "중계 마지막 줄:"; tail -n 5 "$dir/relay.log"; }
    for f in final.md unfinished.md transcript.md; do [ -f "$dir/$f" ] && echo "기록: $dir/$f"; done
    true
    ;;
  stop)
    [ -d "$dir" ] || die "$dir가 없습니다"
    running || { echo "실행 중이 아닙니다"; exit 0; }
    if [ -f "$dir/relay.tmux" ]; then
      tmux kill-session -t "=$(cat "$dir/relay.tmux")"
    else
      pgid=$(cat "$dir/relay.pid")
      kill -TERM -- "-$pgid" 2>/dev/null || true
      for _ in $(seq 50); do kill -0 -- "-$pgid" 2>/dev/null || break; sleep 0.1; done
      kill -KILL -- "-$pgid" 2>/dev/null || true
    fi
    echo stopped > "$dir/relay.exit"
    echo "[pingpong-bg] 요청으로 중단함 $(date -Is). unfinished.md는 만들지 않으니 transcript.md를 보세요" >> "$dir/relay.log"
    echo "중단했습니다. 탭은 건드리지 않았습니다. 기록: $dir/transcript.md"
    ;;
  *) die "알 수 없는 명령 '$cmd'(start, status, stop 중 하나)" ;;
esac
