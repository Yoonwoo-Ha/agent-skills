# Agent Skills

[한국어](README.ko.md) · [Agent Ping-Pong guide](docs/agent-pingpong.md)

A collection of skills for coding agents. Each directory under `skills/` contains one installable skill.

| Skill | What it does | Supported environment |
| --- | --- | --- |
| [Agent Ping-Pong](skills/agent-pingpong/SKILL.md) | Two agents exchange proposals until they agree, or a director reviews an executor's work until it meets the goal. | Ovis on Linux |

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

## License

[MIT](LICENSE) © 2026 Yoonwoo-Ha
