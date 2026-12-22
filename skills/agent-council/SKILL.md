---
name: agent-council
license: MIT
description: Two to five agent tabs already open in Ovis answer the same question independently, critique each other anonymously and state final positions; a chair tab then sums up what is agreed and what is still open. Use Agent Council when the person asks for a council, a debate or a review among several tabs. For a debate or directed work between two tabs without a separate chair, use agent-handoff.
---

# Agent Council

Needs Linux with Bun and herdr-core (`hc`) on PATH, and all tabs on one shared, writable filesystem that supports hard
links. Two to five members and a chair make 3 to 6 different tabs in total. Prompts are in English (the Korean
version is `agent-council-ko`).

`council.ts` (next to this file) is a short helper, not a relay. The `submit` that brings in the last answer of a stage
sends the next stage to everyone and exits.

```sh
C="$HOME/.agents/skills/agent-council/council.ts"  # adjust for the actual skill directory
bun "$C" init    --dir <new folder> --topic <brief file> --members <tab>,<tab>,<tab> --chair <chair tab>
bun "$C" submit  --dir <folder> --stage <stage> --from m1|m2|...|chair --file <answer file>
bun "$C" advance --dir <folder> --without m2[,m3]
bun "$C" resend  --dir <folder> [--retry m2|chair]
bun "$C" status  --dir <folder>
```

Exit codes: 0 done, 1 saved but some delivery failed or is unknown, 64 usage, 65 refused, 130 interrupted.

## Roles

- **Members (2 to 5):** three or more, on different models, are recommended. They stay read-only during the council.
- **Chair:** runs the council and sums it up, but does not decide. The chair is not a member. Usually it is the tab the
  person asked for the council.
- **The person:** decides. Anything done after the synthesis stays within what the person asked for.

## What the chair does

1. **Check the tabs.** Use only the tabs the person named, by address, hc name or Ovis tab name. `init` refuses a name
   that matches no tab or several; do not guess, ask for the address. Never create a tab.
2. **Write the brief.** Give the question, the background, absolute paths of the material, the constraints and the
   points every answer must cover. Leave out your own opinion and the answer you expect: they would pull the first
   opinions that way.
3. **Start.** Run `init` with a new folder that is outside the repository or ignored, then end your turn. A message
   comes to this tab when it is time for the synthesis. While the chair tab is busy, the last member's `submit` waits.
4. **Clear a stall.** `status` shows who has not answered. The chair decides whether to wait or to drop a member, and
   only then uses `advance --without`. Nobody is dropped automatically. At least 2 members must remain,
   so a council of 2 cannot drop anyone. Start with 3 or more if a member may be unable to answer.
5. **Write the synthesis.** Read all the records and check important factual claims yourself. Write what is agreed, what
   is still open, and the recommendation with its reasons. Do not present a disagreement as agreement, and say so when
   the recommendation differs from the majority. Do not count a member who dropped out as final agreement. Submit with
   `submit --stage 4 --from chair` and report to the person.

## Stages

| Stage | Receives | Hands in |
| --- | --- | --- |
| 1. Independent opinions | the brief | position, evidence, the less certain parts |
| 2. Anonymous critique | the other members' stage 1 answers | strongest objection, wrong facts, what everyone missed |
| 3. Final positions | own stage 1 answer, the other members' critiques | what was kept or changed and why, remaining disagreement |
| 4. Chair's synthesis | all answers of stages 1 to 3 | `final.md` |

A stage opens only when everyone has answered. When `--stage` is not the current stage, nothing is saved and the submit
is refused (65). Answers are passed on by file path, never edited or shortened, and a submitted answer cannot be changed.
Each run names the members `A`, `B`, `C` at random and keeps those names through all stages. The chair reads the
anonymous copies too. `result.json` shows who was who once the synthesis is submitted.

## Delivery

- Before a send, the tab's address, `created_ms` and app are compared with `run.json`. If they differ, nothing is sent.
- A busy tab is waited for until it is done (no overall limit). Tabs are sent to in parallel, so one stuck tab does not
  hold up the others.
- The tab that runs `submit`, `advance` or `resend` cannot wait for itself, so it gets its own part as command output,
  before other tabs are waited for. `submit` knows the tab by `--from`, the other two by `HC_TERMINAL_ID`.
- When `HC_TERMINAL_ID` is another tab registered in this run (dropped members and the chair included), `submit` saves
  nothing and refuses (65): an answer is submitted from the tab it belongs to. When the variable is missing or not
  registered, `--from` is used.
- `init` and `submit` can take long while a tab is busy. If they are interrupted, continue with `resend`. A tab's own
  part counts as `sent` only when the command ends, so a part already seen may appear once more. `resend` also opens the
  next stage when everyone has answered but it was not opened.
- If the stage moves on, or the tab answers, while a delivery waits, nothing is typed and it is recorded as `cancelled`.
  That is not a failure.
- Each tab has its own delivery state. `not sent` means nothing was typed: fix the cause and run `resend`. `result
  unknown` may have arrived and is not sent again: check that tab with `hc read`.
- `resend --retry <id>` sends again to a tab that has not answered yet, even after `result unknown` or `sent`. Use it only
  when `hc read` shows that the message did not arrive. Not seeing it on screen does not prove that. Used wrongly, the
  same message arrives twice.
- A failed delivery leaves submitted answers and the open stage as they are.
- Only a person answers an approval dialog.

## Records

`run.json` (tabs and anonymous names), `brief.md`, `stage-N.json` (members per stage), `raw/` (submitted answers),
`shared/` (anonymous copies), `replies/` (where answers are written), `delivery/` and `delivery.log` (delivery states),
`final.md`, `result.json`.

## Limits

- Blind and anonymous are rules, not barriers. On a shared filesystem a member could open `raw/` or `run.json`, and
  writing style can give someone away.
- With 2 members, each knows whose answer it reads, so the critique is not anonymous between them. There is no majority
  either: when they disagree, more rests on the chair's judgment.
- The conversation already in a tab influences its opinion. Put facts everyone needs in the brief. The council also stays
  in each tab's conversation.
- If a member does not answer, the council waits until the chair runs `advance`. The chair is not notified; check with
  `status`.
- A tab resting at `done` (Codex and others) can start a turn in the instant between the last check and the send.
- Whether an answer is true is not checked. Agreement is not evidence that something is a fact.
