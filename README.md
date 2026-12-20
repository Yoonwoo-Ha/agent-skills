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

For a manual installation, copy the complete [skill directory](skills/agent-pingpong) to `~/.agents/skills/agent-pingpong/`. The relay needs both `SKILL.md` and `pingpong.ts`; `pingpong-bg.sh` runs it in the background. Install it for the agent starting the relay. The second tab receives its instructions through Ovis.

### Try it

Open a second agent tab named **Review**. In the initiating agent's session, ask:

> Use Agent Ping-Pong to debate with the Review tab whether a release checklist with only “tests pass” is sufficient. Agree on one added check with a one-sentence rationale, without editing project files.

On success the relay exits with code 0 and outcome `agreed`. Check `final.md` for one additional check and its rationale, and verify that the project files are unchanged.

For execution, name the executor and the allowed work explicitly. The relay saves full replies in `pingpong-runs/`. Keep these records private. [See examples, diagrams and stopping rules](docs/agent-pingpong.md).

To keep talking with a review tab while it directs another tab, run the relay in the background with `pingpong-bg.sh start`; it waits for your conversation turn to end before it delivers a report, and `status` and `stop` show and end the run. [See the background relay guide](docs/agent-pingpong.md#background-relay).

### Tests

From the repository root, run `bun test tests/agent-pingpong`. The tests use a mock `hc` and temporary directories. They require no live agent tabs. `bash tests/agent-pingpong/live/live-hc-check.sh` repeats the delivery and background checks against a real `hc`, in an isolated core with stand-in agents.

## License

[MIT](LICENSE) © 2026 Yoonwoo-Ha
