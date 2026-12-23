---
name: agent-handoff
license: MIT
description: Two existing agent tabs in Ovis hand complete replies to each other directly. The sender saves its final reply and runs one push command, which waits while the other tab is busy, delivers the round and the file path, and exits. Use Agent Handoff for debate until agreement or for directed work with independent review between two tabs the person names, without a long-running relay.
---

# Agent Handoff

Tested on Linux with Bun and herdr-core (`hc`) on PATH, both tabs on one shared, writable filesystem. Prompts and
last-line marks are in English (the Korean version is `agent-handoff-ko`).

`handoff.ts` (next to this file) is a short helper, not a relay. Each side runs it itself when its reply is final:

```sh
H="$HOME/.agents/skills/agent-handoff/handoff.ts"  # adjust for the actual skill directory
bun "$H" init --dir <new folder> --mode direct|debate --a <tab A> --b <tab B> [--max-rounds N]
bun "$H" push --dir <folder> --from a|b --file <reply file>
bun "$H" status --dir <folder>
```

Exit codes: 0 delivered (or the run ended), 1 not delivered or delivery unknown, 64 usage, 65 refused.

## What it does not use

No `hc send --wait`, no long-running relay or daemon, no local mode (`local-pending.json`, `submit`), no third agent,
and no new tabs. `local` and `new:<command>` are refused as addresses.

## Start

1. **Get both addresses from the person.** A and B are two existing agent tabs: in `direct`, A is the Director and B
   the Executor; in `debate`, A speaks first. A may be this session's own tab (`$HC_TERMINAL_ID`). `init` accepts an
   address, an hc name or an Ovis tab name and resolves it the same way you would by hand:
   - `hc get --json -- <name>` first (an address or an hc name);
   - only if that finds nothing, `hc ls --json` and `hc get --json` for each live tab, matching `labels["ovis.tab"]`
     exactly; check `status.app` and `cwd` of the match.
   - No match or several matches: `init` refuses (exit 65). Do not guess and do not create a tab; ask for the address.
2. **Create the run** in a new, unique run folder: `bun "$H" init --dir <workspace>/.handoff/<run-id> ...`
   is the recommended place (`--dir` is always given explicitly; the helper never picks a path). It checks that both
   are running agent tabs and different, records each tab's address, role, `status.app`, `labels["ovis.tab"]`,
   `labels["ovis.workspace"]`, `cwd` and `created_ms` in `run.json`, the `transcript.md` header and its output,
   writes `brief-a.md` and `replies/`, and never overwrites an existing run (exit 65). It warns, without refusing,
   when the tabs work in different folders or Ovis workspaces, and when the run folder is inside a git work tree and
   not ignored (`git check-ignore`): keep it outside the repository or add `.handoff/` to `.gitignore`. It changes
   nothing in the repository.
3. **A starts:** the A tab reads `brief-a.md` (also printed by `init`): its rules, the first task, where to save the
   reply and the push command.

## Push flow (each side, every round)

1. Finish all work, checks and background runs within the turn. Then save the final reply to a file once, in one go;
   never write a draft or an unverified report to it first. Its last line must be exactly one allowed mark.
2. Run `bun "$H" push --dir <folder> --from <a|b> --file <reply file>`, then end the turn.
3. The helper checks the file (exists, not empty, the mark for this mode and side, the turn order and the round
   limit), takes the lock for this round and side, and copies the reply unchanged to `rNN-<side>.md`.
4. It reads the other address from `run.json` and checks the tab with `hc get`. If that tab's `created_ms` or
   `status.app` differs from `run.json`, the address now belongs to another terminal or agent: it sends nothing and
   stops (exit 1, logged as not sent). A changed Ovis tab name alone is logged as a warning and the send goes on. Runs
   without this metadata keep the checks below only.
   - `working`: it waits with `hc wait` in 600-second segments, as long as it takes (no overall limit), then checks
     again. A tab busy again right after the wait is logged as a race and waited for again.
   - `idle`: it sends with `hc send --if idle`. If a turn started just before, `hc` types nothing (exit 10); the race
     is logged and it waits again.
   - `done` (Codex rests there): `hc` has no `--if done`, so the status just read is the last check, and it sends
     without a guard.
   - `blocked`, `error`, not running, or a plain shell: it stops at once (exit 1), types nothing, removes the record
     and the lock and logs why, so the same push can be run again once the tab is fixed.
5. The message holds the round, the path of the reply (read it whole; nothing is edited or shortened), the other
   side's marks, a suggested reply path and its push command; the first message to B also holds B's rules. Then the
   helper exits.

If the send's result is unclear (an `hc` error or an unreadable answer after the send), the helper logs `result
unknown`, keeps the record and the lock, exits 1 and never resends: check the other tab with `hc read`. Stopping a
push while it waits (Ctrl-C, SIGTERM) types nothing and frees the round; stopping it during the send is logged as
unknown.

## Modes and marks

**direct (Director and Executor).** A writes instructions with completion criteria from the person's goal; B works
and reports what it did, where the results are, how it verified them (commands and results) and what is left,
reporting unfinished or unconfirmed checks as such. A reviews the actual results and gives feedback.
- A: `[INSTRUCT]`, `[DONE]` (completion report; not in A's first reply, and not while anything is in progress,
  unconfirmed or contradicted by the results), `[NEEDS USER]`.
- B: `[REPORT]`, `[NEEDS USER]`.

**debate (Discussion and Consensus).** Equal sides review each other critically and change position when a better idea
comes. `[CONTINUE]` more to discuss; `[FINAL]` a proposal under a `## Final proposal` heading outside code blocks;
`[ACCEPT]` alone, as the whole reply, accepts the other side's last `[FINAL]` unchanged; `[NEEDS USER]`.

`--max-rounds N` (default 10) limits direct instruction rounds and debate replies per side; a closing mark is still
allowed after the limit.

## Ending

`[DONE]`, `[ACCEPT]` and `[NEEDS USER]` end the run. The push first fixes the result: the reply is kept in
`rNN-<side>.md` and the transcript, `result.json` records the outcome (`done`, `agreed`, `needs_user`), and `final.md`
holds the completion report or the accepted proposal. Only then does it send one end notice to the other tab, with the
same checks as any send (state, `created_ms` and app, waiting while busy, `--if idle` or the `done` re-check). The notice
names the mode, round, outcome, the closing reply, `result.json`, `final.md` (if any) and the transcript, and carries no
push command: the other side does not reply with push. It reads the result and reports to the person or goes on with
the next step; on `needs_user` it asks the person instead of continuing. Every later push is refused, so the notice is
never sent twice.

If the notice cannot be delivered (blocked, exited, another terminal or agent, an `hc` error), the result, `final.md`,
the reply and the lock stay; `delivery.log` and the transcript record `end notice not sent`, the helper exits 1 and
says so: tell the person that the other tab was not notified. An unclear result is logged as `end notice result
unknown` and never resent. `status` shows the ended outcome together with the notice failure.

## Records

`run.json` (mode, limit, and per tab: address, role, app, Ovis tab, workspace, cwd, created_ms), `transcript.md` (every reply in full and its delivery state), `delivery.log`
(time, round and side, waits, races, sends and failures), `rNN-a.md` / `rNN-b.md` (the replies as pushed),
`rNN-*.lock` (pid and time), `replies/` (suggested reply files), `brief-a.md`, `result.json`, `final.md`.
`status` shows, as its state line, a push in progress, an interrupted push or an unknown delivery before the next side
and round; for an ended run it shows the outcome and any end notice that was not delivered, in progress or unknown;
then the last log lines.

## Limits

- The helper checks only files, tab states and the last-line format; it cannot judge whether the work is really done
  or a report is true. The answering side saves once after all its work; the reviewing side checks the actual
  results before it ends the run.
- While the person talks with the other tab, the sender's push waits (its own turn stays open until delivery).
- A tab resting at `done` can start a turn in the instant between the last check and the send; `hc` cannot prevent
  that, and `delivery.log` records the status the text met.
- `blocked`, `error`, an exited tab or a shell stop the push; nothing retries on its own.
- A side that does not push leaves the run waiting (a missed send): `status` shows whose turn it is; ask that tab.
- A push killed hard (SIGKILL) leaves its lock: `status` shows it as interrupted. Check the other tab before anything
  else.
- The end notice comes after the result is fixed, so a failed notice cannot undo the result: the run is over even if
  the other tab never heard of it, and only the person can pass that on.
- Runs created before tab metadata was recorded (or by an older helper) have no `created_ms` or app in `run.json`, so a
  reused address or replaced agent is not detected for them.
- Run folders must stay out of shared source control: keep them outside the repository, or at the recommended
  `<workspace>/.handoff/<run-id>/` with `.handoff/` in `.gitignore`. `init` only warns when a run folder inside a
  git work tree is not ignored; the helper never picks, ignores or cleans a path itself.
- Use trusted tabs. Only a person should answer an approval dialog.
