# Agent Ping-Pong · 에이전트 핑퐁

[Installation](../README.md) · [설치 안내](../README.ko.md) · [Full operating instructions](../skills/agent-pingpong/SKILL.md)

The initiating session can take part as A with `--a local`. The relay uses `hc` to contact B and records each turn. Name the tab you want to use. Multiple tabs can share the same working directory.

## Debate · 토론과 합의

> ‘검토’ 탭과 새 기능의 기본값을 논의해 줘. 기존 사용자에게 미칠 영향을 확인하고 합의안만 보고해 줘.

```mermaid
flowchart LR
    A[Proposal] --> B[Independent review]
    B -->|Changes| A
    B -->|Accept unchanged| C[Agreed draft]
```

Either side may propose a complete draft under `## 최종안` ending in `[최종안]`. The other side accepts it by replying with only `[수락]`. When arguments repeat, ask what evidence would change the decision.

## Direct · 지시와 실행

> ‘작업’ 탭이 지정한 프로젝트의 README 링크를 점검하고 깨진 내부 링크만 수정하게 해 줘. 네가 수정 내역과 검사 결과를 확인해 줘.

```mermaid
flowchart LR
    A[Director sets criteria] --> B[Executor works and reports]
    B --> C[Director checks evidence]
    C -->|More work| B
    C -->|Criteria met| D[Completion report]
```

The director checks the actual output. If a failure keeps recurring, use a minimal test to distinguish likely causes. For existing projects, specify the authorized directory with `--work-dir`. The default is a new run's `work/` folder. The agent still runs with its own filesystem permissions.

## Handoff · 토론 후 실행

> ‘검토’ 탭과 수정 방향을 합의하고 내 승인을 기다려 줘. 승인 후 ‘작업’ 탭에 합의한 변경만 맡기고 네가 검토해 줘.

The initiating agent coordinates two separate runs. Agreement alone does not authorize edits. Record the approved work, exclusions and verification criteria. Pass only the authorized tasks to the executor.

## Records and limits · 실행 기록과 한계

| File | Contents |
| --- | --- |
| `transcript.md` | Relay messages, complete replies and delivery states |
| `final.md` | Accepted draft or completion report on success |
| `unfinished.md` | Last known state and outstanding work after a run starts and stops early |

A run may fail before it creates records. Treat a round limit as unresolved. If delivery is uncertain, check the target tab before retrying. A timeout can leave the other agent working. Only a person should answer an approval dialog.

Use trusted tabs and share only the context needed for the task. Long replies are passed by file path. Both agents need access to that path. Keep run folders outside shared source control or add them to your project's ignore rules.

## Compatibility · 검증 범위

Development used Linux, Bun 1.4.4 and herdr-core CLI 0.1.23. Ovis sessions included Codex with OmO and Codex with Antigravity. Other versions and agent combinations may behave differently. The automated suite uses a mock CLI.
