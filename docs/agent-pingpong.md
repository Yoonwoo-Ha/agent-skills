# Agent Ping-Pong

[Installation](../README.md) · [한국어](agent-pingpong.ko.md) · [Full operating instructions](../skills/agent-pingpong/SKILL.md)

The initiating session can take part as A with `--a local`. The relay uses `hc` to contact B and records each turn. Name the tab you want to use. Multiple tabs can share the same working directory.

## Debate

> Use Agent Ping-Pong with the Review tab to debate the default for this feature. Consider existing users and report only the agreed proposal.

```mermaid
flowchart LR
    A[Proposal] --> B[Independent review]
    B -->|Changes| A
    B -->|Accept unchanged| C[Agreed draft]
```

Either side may propose a complete draft under `## Final proposal` ending in `[FINAL]`. The other side accepts it by replying with only `[ACCEPT]`. When arguments repeat, ask what evidence would change the decision.

## Direct

> Use Agent Ping-Pong with the Work tab. Have it check the project README and fix only broken internal links. Review the changes and test results yourself.

```mermaid
flowchart LR
    A[Director sets criteria] --> B[Executor works and reports]
    B --> C[Director checks evidence]
    C -->|More work| B
    C -->|Criteria met| D[Completion report]
```

The director checks the actual output. If a failure keeps recurring, use a minimal test to distinguish likely causes. For existing projects, specify the authorized directory with `--work-dir`. The default is a new run's `work/` folder. The agent still runs with its own filesystem permissions.

## Handoff

> Use Agent Ping-Pong to agree on a fix with the Review tab and wait for my approval. After approval, have the Work tab make only the agreed changes and review them yourself.

The initiating agent coordinates two separate runs. Agreement alone does not authorize edits. Record the approved work, exclusions and verification criteria. Pass only the authorized tasks to the executor.

## Background relay

> Use Agent Ping-Pong in the background: have the Review tab direct the Work tab and review its results. I will keep talking with the Review tab meanwhile.

When both tabs are already open, the relay can run as its own process. It never creates a tab. Use `pingpong-bg.sh` from the skill directory.

```sh
L=~/.agents/skills/agent-pingpong/pingpong-bg.sh
"$L" start --dir ~/runs/review-1 direct --a <Review tab address> --b <Work tab address> --goal @goal.md --turn-timeout 86400
"$L" status --dir ~/runs/review-1   # running or not, last progress lines, record files
"$L" stop --dir ~/runs/review-1     # stops the relay only; the tabs are not touched
```

Add `--tmux` to run it in a tmux session you can watch with `tmux attach -t <session>`. `start` first checks that `bun`, `hc` and `setsid` (or `tmux`) are available, that the run folder is new and writable, and that both addresses are running agent tabs.

- **While you talk with the review tab:** the executor's report is delivered only when the review tab is not `working`. The relay waits for your conversation turn to end, then sends the full reply. The wait counts against `--turn-timeout` (default 3600 s), so give a background run a longer one.
- **No interruption:** a tab that reports `idle` gets the text through `hc send --if idle`. If a new turn starts just before, nothing is typed and the relay waits again. `hc` 0.1.23 offers no such check for a tab that rests at another word, such as `done` (Codex): it refuses `--if idle` there, so the relay checks the tab again right before sending and sends without the check. A turn that starts in the few seconds `hc` waits before typing can then still meet the text; the record marks it. While you type a draft, `hc` holds delivery for up to 60 s after your last key, so send or clear drafts.
- **Stops:** an approval or question (`blocked`), a closed tab or a plain shell stops the run as in a foreground run. `stop` writes `stopped` to `relay.exit` and leaves no `unfinished.md`.
- **Resume:** runs cannot be resumed. Read the last delivery state in `transcript.md` or `unfinished.md`, check the tabs with `hc get --json` and `hc read`, then start again in a new folder. Do not resend a message marked `sent` or `result unknown` before checking the tab.
- **Failure records:** see the `status` output, `relay.log` (it ends with the result JSON) and `unfinished.md` (delivery state, expected reply path, how to check the tab).

## Records and limits

| File | Contents |
| --- | --- |
| `transcript.md` | Relay messages, complete replies and delivery states |
| `final.md` | Accepted draft or completion report on success |
| `unfinished.md` | Last known state and outstanding work after a run starts and stops early |
| `relay.log`, `relay.exit` | Output and exit code of a background run (`stopped`: stopped on request) |

A run may fail before it creates records. Treat a round limit as unresolved. If delivery is uncertain, check the target tab before retrying. A timeout can leave the other agent working. Only a person should answer an approval dialog.

Use trusted tabs and share only the context needed for the task. Long replies are passed by file path. Both agents need access to that path. Keep run folders outside shared source control or add them to your project's ignore rules.

## Compatibility

Development used Linux, Bun 1.4.4 and herdr-core CLI 0.1.23. Ovis sessions included Codex with OmO and Codex with Antigravity. Other versions and agent combinations may behave differently. The automated suite uses a mock CLI.
