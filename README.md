# Agent Skills

[한국어](README.ko.md) · [Agent Ping-Pong guide](docs/agent-pingpong.md)

A collection of skills for coding agents. Each directory under `skills/` contains one installable skill.

| Skill | What it does | Supported environment |
| --- | --- | --- |
| [Agent Ping-Pong](skills/agent-pingpong/SKILL.md) | Two agents exchange proposals until they agree, or a director reviews an executor's work until it meets the goal. | Ovis on Linux |

## Agent Ping-Pong

An unofficial Ovis community skill. Start with two agent tabs that share a writable filesystem. The relay uses [Bun](https://bun.sh/) and the herdr-core CLI (`hc`). Both must be on PATH. The filesystem must support hard links. Internal prompts and control markers are in Korean.

### Install

With repository access, GitHub CLI authentication, and Node.js available, run the following in a new directory. Check for an existing installation first. The installer can replace it.

```sh
gh repo clone Yoonwoo-Ha/agent-skills
cd agent-skills
npx skills@1.11.0 add . --skill agent-pingpong -a codex -g
```

For a manual installation, copy the complete [skill directory](skills/agent-pingpong) to `~/.agents/skills/agent-pingpong/`. The relay needs both `SKILL.md` and `pingpong.ts`. Install it for the agent starting the relay. The second tab receives its instructions through Ovis.

### Try it

Open a second agent tab named **Review**. In the initiating agent's session, ask:

> Use Agent Ping-Pong to debate with the Review tab whether our release checklist covers rollback. Give me the agreed recommendation. Do not edit the project.

For execution, name the executor and the allowed work explicitly. The relay saves full replies in `pingpong-runs/`. Keep these records private. [See examples, diagrams and stopping rules](docs/agent-pingpong.md).

### Tests

From the repository root, run `bun test tests/agent-pingpong`. The tests use a mock `hc` and temporary directories. They require no live agent tabs.
