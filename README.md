# Agent Skills

[한국어](README.ko.md) · [Agent Ping-Pong guide](docs/agent-pingpong.md)

A collection of skills for coding agents. Each directory under `skills/` contains one installable skill.

| Skill | What it does | Supported environment |
| --- | --- | --- |
| [Agent Ping-Pong](skills/agent-pingpong/SKILL.md) | Two agents exchange proposals until they agree, or a director reviews an executor's work until it meets the goal. | Ovis on Linux |
| [Agent Handoff](skills/agent-handoff/SKILL.md) | Two existing agent tabs hand complete replies to each other directly, with no long-running relay. | Ovis on Linux |
| [Agent Council](skills/agent-council/SKILL.md) | Three to five existing agent tabs give independent opinions, anonymous critiques and final positions, and a chair tab writes the synthesis. | Ovis on Linux |

## Agent Ping-Pong

An unofficial Ovis community skill. Start with two agent tabs that share a writable filesystem. The relay uses [Bun](https://bun.sh/) and the herdr-core CLI (`hc`). Both must be on PATH. The filesystem must support hard links. The relay uses English prompts and control markers. For Korean, see [agent-pingpong-ko](README.ko.md).

### Install

Choose one language per installation. Earlier releases used the name `agent-pingpong` for Korean. To keep an existing Korean installation, leave it in place and skip the command below.

For a user-wide Codex installation, run this command with Node.js and Git available. Back up any existing copy of the skill first.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-pingpong -a codex -g
```

For a manual installation, copy the complete [skill directory](skills/agent-pingpong) to `~/.agents/skills/agent-pingpong/`. The skill needs `SKILL.md`, `pingpong.ts` and `pingpong-bg.sh`, which runs the relay in the background. Install it for the agent that starts the relay. The two tabs receive their instructions through `hc`.

### Try it

Open two agent tabs named **Plan** and **Review**. In any agent session with the skill, ask:

> Use Agent Ping-Pong to have the Plan tab and the Review tab debate whether a release checklist with only “tests pass” is sufficient. Agree on one added check with a one-sentence rationale, without editing project files.

The agent starts the relay in the background with `pingpong-bg.sh` between those two tabs, so you can keep talking with either tab meanwhile. It asks for a tab address instead of guessing when a tab is not named or the name is ambiguous, and it never creates a tab. The review tab can also start the relay from itself and stay one side, using its own address; if starting fails, the agent reports it instead of switching to `--a local`. On success `pingpong-bg.sh status` shows exit 0, and `final.md` holds one additional check and its rationale. Verify that the project files are unchanged.

For execution, name the reviewing tab, the executing tab and the allowed work explicitly. The relay saves full replies in `pingpong-runs/`. Keep these records private. [See examples, diagrams and stopping rules](docs/agent-pingpong.md). Running the starting session itself as one side (`--a local`) is an advanced, manual mode: it stops when that session turns to another conversation. [See its limits](docs/agent-pingpong.md#advanced-the-starting-session-as-a-side).

### Tests

From the repository root, run `bun test tests/agent-pingpong`. The tests use a mock `hc` and temporary directories. They require no live agent tabs. `bash tests/agent-pingpong/live/live-hc-check.sh` repeats the delivery and background checks against a real `hc`, in an isolated core with stand-in agents.

## Agent Handoff

Agent Ping-Pong remains the default. Agent Handoff is an alternative for two tabs that are already open: each side saves its final reply and runs one `push` command, which waits while the other tab is busy, delivers the round and the reply's file path, and exits. A closing mark records the result and sends the other tab one end notice instead of a request. It needs Bun and `hc` in both tabs and never creates a tab or uses a local mode. The Korean version is `agent-handoff-ko`.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-handoff -a codex -g
```

For a manual installation, copy the [skill directory](skills/agent-handoff) (`SKILL.md` and `handoff.ts`) to `~/.agents/skills/agent-handoff/` for the agent that starts the run; every message tells the other tab the full push command, so both tabs must be able to run that path. Give each run a new folder, for example `<workspace>/.handoff/<run-id>/`, and keep `.handoff/` out of version control; tabs can be named by address, hc name or Ovis tab name, and an unknown or ambiguous name is refused. Tests: `bun test tests/agent-handoff` (mock `hc`, no live tabs).

## Agent Council

Use it to have three or more tabs review the same question. Members first answer without seeing each other's opinions, then critique the answers anonymously and state final positions. The chair tab sums up what is agreed, what is still open and a recommendation; the person decides. It needs 4 to 6 open tabs in total (3 to 5 members and the chair), with Bun and `hc` in every tab, on a shared filesystem that supports hard links. It never creates a tab. The Korean version is `agent-council-ko`.

```sh
npx skills@1.11.0 add Yoonwoo-Ha/agent-skills --skill agent-council -a codex -g
```

For a manual installation, copy the [skill directory](skills/agent-council) (`SKILL.md` and `council.ts`) to `~/.agents/skills/agent-council/` for the agent in the chair tab; every message holds the full command path, so all tabs must be able to run it. Then ask the chair tab:

> Use Agent Council to have the Plan, Review and Research tabs debate whether we should split this service, and chair it yourself.

A tab that runs `submit`, `advance` or `resend` gets its own next step as command output instead of a message. `submit` identifies the tab by `--from`, the other two by `HC_TERMINAL_ID`. `init` and `submit` can take long while a tab is busy; if interrupted, continue with `resend`. The run folder keeps every answer in full, so keep it outside the repository. Tests: `bun test tests/agent-council` (both languages, mock `hc`, no live tabs).

## License

[MIT](LICENSE) © 2026 Yoonwoo-Ha
