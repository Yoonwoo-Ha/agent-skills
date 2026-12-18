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

## Records and limits

| File | Contents |
| --- | --- |
| `transcript.md` | Relay messages, complete replies and delivery states |
| `final.md` | Accepted draft or completion report on success |
| `unfinished.md` | Last known state and outstanding work after a run starts and stops early |

A run may fail before it creates records. Treat a round limit as unresolved. If delivery is uncertain, check the target tab before retrying. A timeout can leave the other agent working. Only a person should answer an approval dialog.

Use trusted tabs and share only the context needed for the task. Long replies are passed by file path. Both agents need access to that path. Keep run folders outside shared source control or add them to your project's ignore rules.

## Compatibility

Development used Linux, Bun 1.4.4 and herdr-core CLI 0.1.23. Ovis sessions included Codex with OmO and Codex with Antigravity. Other versions and agent combinations may behave differently. The automated suite uses a mock CLI.
