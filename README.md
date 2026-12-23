# Agent Skills

[한국어](README.ko.md)

Unofficial [Ovis](https://ovis.sh) community skills that let agent tabs you already have open work with each other. Each directory under `skills/` is one installable skill.

| Skill | Tabs | Use it to |
| --- | --- | --- |
| [Agent Handoff](#agent-handoff) | 2 | have one tab direct and review another's work, or have two tabs debate until they agree |
| [Agent Council](#agent-council) | 3 to 6 | have two to five tabs review one question independently, with a chair tab that sums it up |
| [Agent Colosseum](skills/agent-colosseum-ko/SKILL.md) (Korean only) | 4 | have two tabs fight one question out until every issue is settled, with a moderator tab; the requesting tab gets the result |
| [Agent Ping-Pong](#agent-ping-pong) | 2 | run the earlier, relay-based version of Agent Handoff |

Every skill except Agent Colosseum has an English and a Korean version (`-ko`). The Korean versions are described in [README.ko.md](README.ko.md).

## Requirements

- Ovis on Linux, with [Bun](https://bun.sh/) and the herdr-core CLI (`hc`) on PATH in every tab that takes part.
- One shared filesystem that all tabs can read and write. Agent Council, Agent Colosseum and Agent Ping-Pong also need it to support hard links.
- Agent tabs that are already open. You name them by address, hc name or Ovis tab name; an unknown or ambiguous name is refused instead of guessed.

## Install

With Node.js and Git available, this installs Agent Handoff and Agent Council for every project in Codex. Back up any copy you have changed first.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-handoff --skill agent-council -a codex -g
```

To install by hand, copy the whole skill directory to `~/.agents/skills/<skill name>/`. Install it for the agent that starts the run. The other tabs get their instructions, including the full command path, in the messages they receive, so they must be able to run that path.

## Agent Handoff

Two tabs pass complete replies to each other directly. Each side saves its final reply to a file and runs one `push` command. The command waits while the other tab is busy, delivers the file path, and exits. Nothing keeps running in the background, and replies are never shortened or edited.

```mermaid
sequenceDiagram
    participant A as Review tab
    participant B as Work tab
    A->>B: instructions with completion criteria
    B->>A: report with evidence
    A->>B: feedback, if something is missing
    B->>A: new report
    A->>B: end notice with the result
```

### Modes

| Mode | How it goes | How it ends |
| --- | --- | --- |
| `direct` | One tab writes instructions and reviews the actual results; the other does the work and reports. | The directing tab judges that all criteria are met. |
| `debate` | Two equal tabs critique each other's proposals and change position when a better idea comes. | One tab accepts the other's final proposal unchanged. |

In both modes, either tab can stop and ask you when only you can decide. The default limit is 10 rounds (`--max-rounds`).

### Try it

Ask the tab that should direct or speak first:

> Use Agent Handoff: you direct and review, and the Work tab does the work. Have it fix the broken internal links in this project's README and nothing else, then check the result yourself.

> Use Agent Handoff to debate with the Review tab whether "tests pass" is enough for our release checklist. Agree on one proposal and do not change any files.

### Good to know

- **A busy tab is not interrupted.** The sender waits until the other tab's turn ends. If the other tab waits for an approval, has exited or now runs another agent, nothing is typed and the sender is told why.
- **Nothing is sent twice by guesswork.** If it is unclear whether a message arrived, the run stops there and asks for a look at the tab.
- **Records:** `transcript.md` holds every reply, and `final.md` the accepted proposal or the completion report. Use a new folder for each run, such as `<workspace>/.handoff/<run-id>/`, and keep `.handoff/` out of version control.
- **Limit:** the helper cannot tell whether a report is true. That is the reviewing tab's job.

Full instructions: [SKILL.md](skills/agent-handoff/SKILL.md)

## Agent Council

Two to five member tabs answer the same question, and a separate chair tab sums up the result. Members write their first opinion before they see anyone else's, so the first answer does not pull the others along. Three or more members on different models are recommended. With two, the critique is not anonymous between them, and a disagreement rests more on the chair's judgment. Start with three or more if you want to be able to drop a member who cannot answer.

With only two tabs, or when two tabs just need to agree on one proposal, use [Agent Handoff](#agent-handoff). When you have three or more tabs and want independent opinions summed up by a third party, use Agent Council.

```mermaid
flowchart LR
    Q[Brief] --> S1[Independent opinions]
    S1 --> S2[Anonymous critique]
    S2 --> S3[Final positions]
    S3 --> S4[Chair's synthesis]
    S4 --> P[You decide]
```

| Stage | What happens |
| --- | --- |
| 1. Independent opinions | Every member gets the same brief and answers alone. |
| 2. Anonymous critique | Members read each other's answers as `A`, `B`, `C` and write the strongest objection, wrong facts and what everyone missed. |
| 3. Final positions | Members read the critiques and say what they keep, what they change and why. |
| 4. Chair's synthesis | The chair writes what is agreed, what is still open, and a recommendation with reasons. |

A stage opens when every member has answered. The last member to answer sends the next stage to everyone, so no relay keeps running here either.

The chair runs the council but does not decide: it keeps its own opinion out of the brief, checks important claims itself and says so when its recommendation differs from the majority. The decision is yours.

### Try it

Ask the tab that should be the chair:

> Use Agent Council to have the Plan, Review and Research tabs debate whether we should split this service, and chair it yourself.

### Good to know

- **Members stay read-only** during the council, so several tabs never edit the same code at once. Hand the agreed changes to one tab afterwards, for example with Agent Handoff.
- **If a member cannot answer**, the council waits. The chair is not notified, so ask it to check with `status`. It can then drop that member with `advance --without`; at least two must remain, so a council of two cannot drop anyone.
- **If a delivery fails or a command is interrupted**, answers already submitted are kept, and `resend` continues from there.
- **Records:** `final.md` holds the synthesis, and `result.json` shows who was `A`, `B` and `C`. The run folder keeps every answer in full, so keep it outside the repository.
- **Limits:** anonymity is a rule, not a barrier, because all tabs share one filesystem. Agreement among members is not proof that something is true.

Full instructions: [SKILL.md](skills/agent-council/SKILL.md)

## Agent Ping-Pong

The earlier version that led to Agent Handoff. It has the same two modes, but a relay process runs in the background and passes the replies between the two tabs. It still works; for new work, start with Agent Handoff.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-pingpong -a codex -g
```

A manual copy needs `SKILL.md`, `pingpong.ts` and `pingpong-bg.sh`. Early releases used the name `agent-pingpong` for the Korean version, so installing it again replaces that copy with the English one.

Examples, records and limits: [Agent Ping-Pong guide](docs/agent-pingpong.md)

## Tests

Run these from the repository root. They use a mock `hc` and temporary folders, and need no live tabs.

```sh
bun test tests/agent-handoff
bun test tests/agent-council
bun test tests/agent-colosseum
bun test tests/agent-pingpong
```

`bash tests/agent-pingpong/live/live-hc-check.sh` repeats the Agent Ping-Pong delivery and background checks against a real `hc`, in an isolated core with stand-in agents.

## License

[MIT](LICENSE) © 2026 Yoonwoo-Ha
