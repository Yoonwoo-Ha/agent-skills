#!/usr/bin/env python3
# A stand-in agent for the live check: it reports its status over OSC 7501 the way agents do, reads the relay's
# message from its terminal, writes the reply file the message names and logs when each input line arrived and
# whether it was in a turn then.
#   fake-agent.py review|executor <resting word: idle|done> <log> [busy seconds]
# review: replies [INSTRUCT] first and [DONE] after a report; after its first reply it plays a person's conversation
# turn (working for <busy seconds>), so a report that arrives then must wait. executor: works 2 s, replies [REPORT].
import re
import sys
import threading
import time

role, rest, log = sys.argv[1], sys.argv[2], sys.argv[3]
busy_seconds = float(sys.argv[4]) if len(sys.argv) > 4 else 0
state = {"turn": False, "replies": 0}
lock = threading.Lock()


def report(word):
    sys.stdout.write(f"\x1b]7501;state={word}:app=pptest\x1b\\")
    sys.stdout.flush()


def note(text):
    with open(log, "a") as f:
        f.write(f"{time.time():.3f} {text}\n")


def person_turn():
    time.sleep(0.5)
    with lock:
        state["turn"] = True
        report("working")
    note("person turn start")
    time.sleep(busy_seconds)
    with lock:
        state["turn"] = False
        report(rest)
    note("person turn end")


report(rest)
path = None
korean = False
while True:
    line = sys.stdin.readline()
    if not line:
        break
    with lock:
        note(f"IN during_turn={state['turn']} {line.strip()[:50]}")
    found = re.search(r"(Save your full reply to|저장해 줘): (\S+)", line)
    if found:
        korean, path = found.group(1) != "Save your full reply to", found.group(2)
    if not line.lstrip().startswith(("- Full conversation so far", "- 지금까지의 전체 대화 기록")) or path is None:
        continue
    instruct, report_mark, done = ("[지시]", "[보고]", "[완료]") if korean else ("[INSTRUCT]", "[REPORT]", "[DONE]")
    report("working")
    if role == "executor":
        time.sleep(2)
        body = f"did the work\nresult: ok\n{report_mark}\n"
    else:
        body = f"do the work\n{instruct}\n" if state["replies"] == 0 else f"checked the report\n{done}\n"
    with open(path, "w") as f:
        f.write(body)
    state["replies"] += 1
    note(f"wrote {path}")
    path = None
    report(rest)
    if role == "review" and state["replies"] == 1 and busy_seconds > 0:
        threading.Thread(target=person_turn, daemon=True).start()
