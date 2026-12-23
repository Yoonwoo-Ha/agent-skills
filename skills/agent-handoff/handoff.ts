#!/usr/bin/env bun
/**
 * Agent Handoff (agent-handoff): two existing agent tabs pass complete replies to each other directly. The sender
 * saves its final reply, runs `push`, and the helper delivers the round and the file path to the other tab through
 * herdr-core (`hc`), waiting while that tab is busy, then exits. There is no long-running relay.
 *
 *   init   --dir DIR --mode direct|debate --a TAB --b TAB [--max-rounds N]
 *   push   --dir DIR --from a|b --file REPLY
 *   status --dir DIR
 *
 * Exit codes: 0 delivered (or the run ended), 1 not delivered or delivery unknown, 64 usage, 65 refused.
 */
import { parseArgs } from "node:util";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// <messages> The only part that differs between the English and the Korean versions.
const T = {
  roles: { direct: ["Director", "Executor"], debate: ["A", "B"] } as Record<Mode, [string, string]>,
  marks: { instruct: "[INSTRUCT]", done: "[DONE]", report: "[REPORT]", cont: "[CONTINUE]", final: "[FINAL]", accept: "[ACCEPT]", user: "[NEEDS USER]" },
  finalHeading: "## Final proposal",
  usage: `usage:
  bun handoff.ts init --dir DIR --mode direct|debate --a TAB --b TAB [--max-rounds N]
  bun handoff.ts push --dir DIR --from a|b --file REPLY
  bun handoff.ts status --dir DIR
A and B are the addresses (or names) of two different running agent tabs; local and new:<command> are refused.`,
  noOverwrite: (dir: string) => `${dir} already holds a run (run.json or transcript.md); give a new folder.`,
  badTab: (t: string) => `${t}: only existing agent tabs can take part; local and new:<command> are not supported. Give a tab address.`,
  notLive: (t: string) => `${t} is not a running tab.`,
  shell: (t: string) => `${t} has no agent (a plain shell).`,
  same: (t: string) => `A and B are the same tab (${t}).`,
  notFoundTab: (spec: string) => `${spec}: no running tab has that address, hc name or Ovis tab name; nothing was created. Check with hc ls --json and hc get --json, then give the address.`,
  ambiguousTab: (spec: string, addrs: string[]) => `${spec}: several tabs carry that Ovis tab name (${addrs.join(", ")}); nothing was created. Give the address instead.`,
  lsFailed: "hc ls --json failed, so the Ovis tab name could not be looked up; nothing was created.",
  meta: (key: string, s: Side) => `- ${key.toUpperCase()} ${s.role}: ${s.address} (app ${s.app ?? "?"}, Ovis tab ${s.tab ?? "none"}, workspace ${s.workspace ?? "none"}, cwd ${s.cwd ?? "?"}, created_ms ${s.createdMs ?? "?"})`,
  warnCwd: (a: string, b: string) => `Warning: the two tabs work in different folders (A ${a}, B ${b}); make sure both can read the run folder and the work.`,
  warnWorkspace: (a: string, b: string) => `Warning: the two tabs are in different Ovis workspaces (A ${a}, B ${b}).`,
  warnGit: (dir: string) => `Warning: ${dir} is inside a git work tree and not ignored. Keep run folders outside the repository or add their folder (for example .handoff/) to .gitignore. Nothing was changed.`,
  noRun: (dir: string) => `${dir} holds no handoff run (run.json); create one with init.`,
  ended: (outcome: string) => `This run has already ended (${outcome}); nothing is sent.`,
  notTurn: (side: string, round: number) => `It is not this side's turn: the next push is ${side.toUpperCase()}, round ${round}.`,
  noFile: (f: string) => `${f} is not a file.`,
  empty: (f: string) => `${f} is empty.`,
  badMark: (m: string, allowed: string[]) => `The last line must be exactly one of ${allowed.join(", ")}, alone (now: "${m}").`,
  firstDone: (done: string) => `The first reply of the Director cannot be ${done}: review a report first.`,
  acceptAlone: (accept: string) => `${accept} must be the whole reply, one line and nothing else. Discuss first with the continue mark, or send a full new final proposal.`,
  acceptNoFinal: (accept: string, final: string) => `${accept} needs a ${final} from the other side as its last reply.`,
  finalNoHeading: (heading: string) => `A final proposal needs a "${heading}" heading (outside code blocks) with the full proposal under it.`,
  overLimit: (round: number, max: number) => `Round ${round} is over the limit (${max}). End the run or ask the person.`,
  self: (t: string) => `${t} is the terminal running this command; the other side must be another tab.`,
  inProgress: (pid: string) => `A push for this round and side is already in progress (pid ${pid}); nothing was sent.`,
  interrupted: (lock: string) => `An earlier push for this round and side was interrupted (${lock}); it may or may not have arrived. Check the other tab (hc read) and delivery.log before anything else.`,
  notSent: (why: string) => `Not delivered: ${why}. Nothing was typed into the other tab; push again once it is fixed.`,
  unknown: (why: string) => `Delivery result unknown: ${why}. It may or may not have arrived and is never resent automatically. Check the other tab with hc read.`,
  sent: (to: string) => `Delivered to ${to}. End your turn now.`,
  none: "none",
  endedRun: (outcome: string, file: string | null, to: string) => `The run ended: ${outcome}${file ? ` (${file})` : ""}. The end notice was delivered to ${to}; end your turn and report to the person.`,
  noticeFailed: (outcome: string, file: string | null, why: string) => `The run ended: ${outcome}${file ? ` (${file})` : ""}, and the result stays. The end notice to the other tab was not delivered: ${why}. Tell the person that the other tab was not notified.`,
  noticeUnknown: (outcome: string, why: string) => `The run ended: ${outcome}, and the result stays. Whether the end notice arrived is unknown: ${why}. It is never resent; check the other tab with hc read and tell the person.`,
  why: {
    blocked: (t: string) => `${t} is waiting for a person's approval or answer`, error: (t: string) => `${t} reported an error`,
    notLive: (t: string) => `${t} is no longer running`, shell: (t: string) => `${t} has no agent (a plain shell)`,
    exited: (t: string) => `${t} exited`, hcFailed: (cmd: string) => `hc ${cmd} failed`,
    replaced: (t: string, was: number, now: string) => `${t} is a different terminal now (created_ms ${was} → ${now}); the address was reused`,
    agentChanged: (t: string, was: string, now: string) => `the agent in ${t} changed (${was} → ${now})`,
    interrupted: "the push was stopped (signal)",
    sendFailed: (code: number) => `hc send ended with exit ${code} or an unreadable answer`,
  },
  tags: { sent: "sent", unknown: "result unknown", ended: "ended", noticeSent: "end notice sent", noticeNotSent: "end notice not sent", noticeUnknown: "end notice result unknown" },
  log: {
    waiting: "the other tab is working; waiting", segment: (s: string) => `wait segment ended (status: ${s})`,
    raceAfterWait: "race: the other tab was busy again right after the wait; waiting again",
    raceAtSend: "race: the other tab got busy just before the text went in (status_mismatch); nothing was typed, waiting again",
    sendIdle: "status idle: sending with --if idle", sendOther: (s: string) => `status ${s} re-checked just before the send: sending without a guard`,
    sent: (met: string) => `${T.tags.sent} (status the text met: ${met})`, unknown: (why: string) => `${T.tags.unknown}: ${why}`,
    notSent: (why: string) => `not sent: ${why}`, ended: (outcome: string) => `${T.tags.ended}: ${outcome}`,
    noticeSent: (met: string) => `${T.tags.noticeSent} (status the text met: ${met})`,
    noticeNotSent: (why: string) => `${T.tags.noticeNotSent}: ${why}`, noticeUnknown: (why: string) => `${T.tags.noticeUnknown}: ${why}`,
    tabRenamed: (was: string | null, now: string | null) => `warning: the Ovis tab name changed (${was ?? "none"} → ${now ?? "none"}); same terminal and agent, sending anyway`,
  },
  transcriptHead: (mode: Mode, a: Side, b: Side, max: number, warnings: string[]) => `# Agent Handoff ${mode}\n\n${T.meta("a", a)}\n${T.meta("b", b)}\n- Max rounds: ${max}\n${warnings.map((w) => `- ${w}\n`).join("")}`,
  delivery: (state: string) => `- Delivery: ${state}`,
  common: `- Send only with the push command below. Do not use hc send yourself, and do not start other agents.
- When all your work, checks and background runs have finished, save your final reply to a file once, in one go. Do not write a draft or an unverified report to it first.`,
  rules: {
    directA: (me: string, other: string) => `[HANDOFF RULES - DIRECTOR] You are "${me}" (Director); "${other}" (Executor) does the work. The two of you hand complete replies to each other directly.
- Write instructions for the Executor from the person's goal, with clear completion criteria in the first instructions.
- When a report arrives, check the report and the actual results yourself. Do not create or change the results yourself.
- Do not mark [DONE] while any item is in progress or unconfirmed, or while the report disagrees with the actual results or the check output: send further [INSTRUCT].
Last-line marks: [INSTRUCT] instructions or feedback; [DONE] every criterion is met (a completion report; only after a report); [NEEDS USER] only the person can decide, so the work stops.`,
    directB: (me: string, other: string) => `[HANDOFF RULES - EXECUTOR] You are "${me}" (Executor) and work by the instructions of "${other}" (Director). The two of you hand complete replies to each other directly.
- After the work, report what you did, where the results are, how you verified them (the commands you ran and their results), and the problems and what is left.
- Do not report a check that has not finished, or that you could not confirm, as met: mark it unconfirmed. If you are blocked and only the person can decide, use [NEEDS USER].
Last-line marks: [REPORT] the result report; [NEEDS USER] only the person can decide, so the work stops.`,
    debate: (me: string, other: string) => `[HANDOFF RULES - DEBATE] You are "${me}" and debate "${other}" as an equal; the goal is to agree on one final proposal. The two of you hand complete replies to each other directly.
- Review the other side's view independently and critically; agree, object, add what was missed. Do not agree unconditionally or invent objections. Change your position when a better idea comes.
Last-line marks: [CONTINUE] more to discuss; [FINAL] you propose the final proposal: put a "## Final proposal" heading with the full proposal under it (inside a code block it is only an example); [ACCEPT] you accept the other side's last [FINAL] unchanged, and the whole reply is that one line; [NEEDS USER] only the person can decide, so the work stops.`,
  },
  message: (mode: Mode, round: number, from: Side, record: string, rules: string, marks: string[], suggest: string, push: string, transcript: string) => `[AGENT HANDOFF - ${mode === "direct" ? "DIRECT" : "DEBATE"}] Round ${round}: the full original reply of ${from.role} is in the file below. It was not edited or shortened. Read the whole file, from start to end, before you answer.
===== Original reply from ${from.role}: ${record} =====
${rules ? `\n${rules}\n` : ""}
[HANDOFF NOTE]
- Save your final reply to a file (suggested: ${suggest}). The last line must be exactly one of ${marks.join(", ")}, alone.
- Then send it and end your turn: ${push}
  It waits while the other tab is busy and exits once the text is delivered.
- Full record so far: ${transcript}`,
  endedMessage: (mode: Mode, round: number, from: Side, outcome: string, record: string, finalFile: string | null, result: string, transcript: string) => `[AGENT HANDOFF - ${mode === "direct" ? "DIRECT" : "DEBATE"} - ENDED] Round ${round}: ${from.role} ended the run (${outcome}). This is an end notice, not a request.
- Closing reply (full original, not edited): ${record}
- Result: ${result}${finalFile ? `\n- Final text: ${finalFile}` : ""}
- Full record: ${transcript}
Do not reply with push; the run is over. ${outcome === "needs_user" ? "Do not continue the work on your own: ask the person for the decision." : "Read the result and report it to the person, or go on with the next step they asked for."}`,
  brief: (rules: string, suggest: string, push: string, marks: string[], first: string) => `${rules}

[HANDOFF NOTE]
- You start. ${first}
- Save it to a file (suggested: ${suggest}). The last line must be exactly one of ${marks.join(", ")}, alone.
- Then send it and end your turn: ${push}`,
  firstDirect: "Write the first instructions for the Executor from the person's goal, with completion criteria.",
  firstDebate: "Write your first opinion on the topic the person gave.",
  status: {
    run: (mode: Mode, a: Side, b: Side, max: number) => `run: ${mode}, A ${a.role} ${a.address}, B ${b.role} ${b.address}, max rounds ${max}`,
    ended: (outcome: string, at: string) => `state: ended (${outcome}, ${at})`,
    next: (side: string, round: number, role: string) => `state: waiting for ${side.toUpperCase()} (${role}) to push round ${round}`,
    inProgress: (lock: string, pid: string) => `state: push in progress: ${lock} (pid ${pid})`,
    interrupted: (lock: string) => `state: interrupted push: ${lock} (check the other tab before anything else)`,
    unknown: (record: string) => `state: delivery unknown: ${record} (check the other tab with hc read)`,
    noticeFailed: (tag: string) => `end notice: not delivered (${tag}); the result stands, tell the person the other tab was not notified`,
    noticeUnknown: (tag: string) => `end notice: result unknown (${tag}); never resent, check the other tab with hc read`,
    noticeProgress: (tag: string, pid: string) => `end notice: being delivered (${tag}, pid ${pid})`,
    noticeInterrupted: (tag: string) => `end notice: interrupted (${tag}); check the other tab and tell the person`,
    lastLog: "last delivery lines:",
  },
};
// </messages>

type Mode = "direct" | "debate";
interface Side { address: string; role: string; app?: string | null; tab?: string | null; workspace?: string | null; cwd?: string | null; createdMs?: number | null }
interface Run { skill: "agent-handoff"; mode: Mode; maxRounds: number; a: Side; b: Side; created: string }

const OPTIONS = {
  dir: { type: "string" }, mode: { type: "string" }, a: { type: "string" }, b: { type: "string" },
  "max-rounds": { type: "string" }, from: { type: "string" }, file: { type: "string" },
} as const;
const parsed = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (e) {
    console.error(`${(e as Error).message}\n${T.usage}`);
    process.exit(64);
  }
})();
const { values: opt, positionals } = parsed;
function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}
const usage = (): never => fail(T.usage, 64);
if (positionals.length !== 1 || !opt.dir) usage();
const cmd = positionals[0];
const dir = resolve(opt.dir!);
const runPath = join(dir, "run.json");
const transcript = join(dir, "transcript.md");
const logPath = join(dir, "delivery.log");
const script = resolve(process.argv[1]!);
const pad = (n: number) => String(n).padStart(2, "0");
const lastLine = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
const hcEnv: Record<string, string | undefined> = { ...process.env };
delete hcEnv["HC_TERMINAL_ID"];
const self = process.env["HC_TERMINAL_ID"];

let child: { kill: () => void } | null = null;
async function hc(args: string[], ms: number): Promise<{ code: number; json: any }> {
  const p = Bun.spawn(["hc", ...args], { env: hcEnv, stdout: "pipe", stderr: "pipe" });
  child = p;
  const timer = setTimeout(() => p.kill(), ms);
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  clearTimeout(timer);
  child = null;
  try {
    return { code, json: JSON.parse(out) };
  } catch {
    return { code: code === 0 ? -1 : code, json: null };
  }
}

const marksFor = (mode: Mode, side: "a" | "b") => {
  const m = T.marks;
  if (mode === "debate") return [m.cont, m.final, m.accept, m.user];
  return side === "a" ? [m.instruct, m.done, m.user] : [m.report, m.user];
};
const terminal = (mode: Mode, mark: string) => mark === T.marks.user || (mode === "direct" ? mark === T.marks.done : mark === T.marks.accept);
const rulesFor = (run: Run, side: "a" | "b") => {
  const me = run[side].role, other = run[side === "a" ? "b" : "a"].role;
  const body = run.mode === "debate" ? T.rules.debate(me, other) : side === "a" ? T.rules.directA(me, other) : T.rules.directB(me, other);
  return `${body}\n${T.common}`;
};
const pushCommand = (side: "a" | "b", file: string) => `bun ${script} push --dir ${dir} --from ${side} --file ${file}`;

function hasFinalHeading(text: string): boolean {
  let fence = "";
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const open = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (open) {
      if (!fence) fence = open;
      else if (open[0] === fence[0] && open.length >= fence.length) fence = "";
      continue;
    }
    if (!fence && line.trim() === T.finalHeading) return true;
  }
  return false;
}

async function resolveTab(spec: string): Promise<any> {
  if (spec === "local" || spec.startsWith("new:")) fail(T.badTab(spec), 64);
  const direct = await hc(["get", "--json", "--", spec], 60_000);
  let got = direct.code === 0 && typeof direct.json?.address === "string" ? direct.json : null;
  if (!got) {
    const ls = await hc(["ls", "--json"], 60_000);
    const list = ls.json?.terminals;
    if (ls.code !== 0 || !Array.isArray(list)) fail(T.lsFailed, 65);
    const hits: any[] = [];
    for (const item of list.filter((x: any) => x?.state === "live" && typeof x.address === "string")) {
      const one = await hc(["get", "--json", "--", item.address], 60_000);
      if (one.code === 0 && one.json?.labels?.["ovis.tab"] === spec) hits.push(one.json);
    }
    if (hits.length === 0) fail(T.notFoundTab(spec), 65);
    if (hits.length > 1) fail(T.ambiguousTab(spec, hits.map((h) => String(h.address))), 65);
    got = hits[0];
  }
  if (got.state !== "live") fail(T.notLive(spec), 65);
  if (!got.status?.app) fail(T.shell(spec), 65);
  return got;
}
const metaOf = (g: any, role: string): Side => ({
  address: String(g.address), role, app: g.status?.app ?? null, tab: g.labels?.["ovis.tab"] ?? null,
  workspace: g.labels?.["ovis.workspace"] ?? null, cwd: g.cwd ?? null, createdMs: typeof g.created_ms === "number" ? g.created_ms : null,
});
async function quiet(cmd: string[]): Promise<{ code: number; out: string }> {
  try {
    const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, out };
  } catch {
    return { code: -1, out: "" };
  }
}

if (cmd === "init") {
  if (opt.mode !== "direct" && opt.mode !== "debate") usage();
  if (!opt.a || !opt.b || opt.from || opt.file) usage();
  const max = opt["max-rounds"] ?? "10";
  if (!/^\d+$/.test(max) || !Number.isSafeInteger(Number(max)) || Number(max) < 1) usage();
  if (existsSync(runPath) || existsSync(transcript)) fail(T.noOverwrite(dir), 65);
  const mode = opt.mode as Mode;
  for (const t of [opt.a!, opt.b!]) if (t === "local" || t.startsWith("new:")) fail(T.badTab(t), 64);
  const ga = await resolveTab(opt.a!), gb = await resolveTab(opt.b!);
  if (ga.address === gb.address) fail(T.same(String(ga.address)), 65);
  const [ra, rb] = T.roles[mode];
  const run: Run = { skill: "agent-handoff", mode, maxRounds: Number(max), a: metaOf(ga, ra), b: metaOf(gb, rb), created: new Date().toISOString() };
  const warnings: string[] = [];
  if (run.a.cwd && run.b.cwd && run.a.cwd !== run.b.cwd) warnings.push(T.warnCwd(run.a.cwd, run.b.cwd));
  if (run.a.workspace !== run.b.workspace) warnings.push(T.warnWorkspace(run.a.workspace ?? T.none, run.b.workspace ?? T.none));
  mkdirSync(join(dir, "replies"), { recursive: true });
  const tree = await quiet(["git", "-C", dir, "rev-parse", "--is-inside-work-tree"]);
  if (tree.code === 0 && tree.out.trim() === "true" && (await quiet(["git", "-C", dir, "check-ignore", "-q", "--", dir])).code === 1) warnings.push(T.warnGit(dir));
  writeFileSync(runPath, JSON.stringify(run, null, 2) + "\n", { flag: "wx" });
  writeFileSync(transcript, T.transcriptHead(mode, run.a, run.b, run.maxRounds, warnings), { flag: "wx" });
  const suggest = join(dir, "replies", "r01-a.md");
  const brief = T.brief(rulesFor(run, "a"), suggest, pushCommand("a", suggest), marksFor(mode, "a"), mode === "direct" ? T.firstDirect : T.firstDebate);
  writeFileSync(join(dir, "brief-a.md"), brief + "\n", { flag: "wx" });
  console.log([T.meta("a", run.a), T.meta("b", run.b), ...warnings, "", brief].join("\n"));
  process.exit(0);
}

if (cmd !== "push" && cmd !== "status") usage();
if (!existsSync(runPath)) fail(T.noRun(dir), 65);
const run = JSON.parse(readFileSync(runPath, "utf8")) as Run;
const resultPath = join(dir, "result.json");
const records = (side: "a" | "b") => readdirSync(dir).filter((n) => new RegExp(`^r\\d+-${side}\\.md$`).test(n)).length;
const turn = () => {
  const na = records("a"), nb = records("b");
  return na === nb ? { side: "a" as const, round: na + 1 } : { side: "b" as const, round: na };
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
};
const lockInfo = (lock: string) => {
  try {
    return JSON.parse(readFileSync(lock, "utf8")) as { pid: number; at: string };
  } catch {
    return { pid: 0, at: "" };
  }
};

if (cmd === "status") {
  console.log(T.status.run(run.mode, run.a, run.b, run.maxRounds));
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean) : [];
  const events = (tag: string) => log.map((l) => l.split(" ")).filter((w) => w[1] === tag).map((w) => w.slice(3).join(" "));
  const ended = existsSync(resultPath) ? (JSON.parse(readFileSync(resultPath, "utf8")) as { outcome: string; at: string }) : null;
  const notices: string[] = [];
  let primary: string | null = null;
  for (const lock of readdirSync(dir).filter((n) => /^r\d+-[ab]\.lock$/.test(n)).sort()) {
    const tag = lock.replace(".lock", "");
    const seen = events(tag);
    const has = (k: string) => seen.some((e) => e.startsWith(k));
    const info = lockInfo(join(dir, lock));
    const running = info.pid > 0 && alive(info.pid);
    if (has(T.tags.ended)) {
      if (has(T.tags.noticeSent)) continue;
      notices.push(has(T.tags.noticeNotSent) ? T.status.noticeFailed(tag) : has(T.tags.noticeUnknown) ? T.status.noticeUnknown(tag)
        : running ? T.status.noticeProgress(tag, String(info.pid)) : T.status.noticeInterrupted(tag));
      continue;
    }
    if (has(T.tags.sent)) continue;
    primary = has(T.tags.unknown) ? T.status.unknown(join(dir, `${tag}.md`))
      : running ? T.status.inProgress(join(dir, lock), String(info.pid)) : T.status.interrupted(join(dir, lock));
  }
  const next = turn();
  console.log(ended ? T.status.ended(ended.outcome, ended.at) : primary ?? T.status.next(next.side, next.round, run[next.side].role));
  for (const line of notices) console.log(line);
  if (log.length > 0) console.log([T.status.lastLog, ...log.slice(-5)].join("\n"));
  process.exit(0);
}

const from = opt.from;
if ((from !== "a" && from !== "b") || !opt.file || opt.mode || opt.a || opt.b || opt["max-rounds"]) usage();
if (existsSync(resultPath)) fail(T.ended((JSON.parse(readFileSync(resultPath, "utf8")) as { outcome: string }).outcome), 65);
const file = resolve(opt.file!);
if (!existsSync(file) || !statSync(file).isFile()) fail(T.noFile(file), 65);
const text = readFileSync(file, "utf8");
if (text.trim() === "") fail(T.empty(file), 65);
const next = turn();
if (from !== next.side) fail(T.notTurn(next.side, next.round), 65);
const round = next.round;
const to = from === "a" ? "b" : "a";
const sender = run[from], target = run[to];
const mark = lastLine(text);
const allowed = marksFor(run.mode, from);
if (!allowed.includes(mark)) fail(T.badMark(mark, allowed), 65);
if (run.mode === "direct" && from === "a" && round === 1 && mark === T.marks.done) fail(T.firstDone(T.marks.done), 65);
if (!terminal(run.mode, mark) && round > run.maxRounds) fail(T.overLimit(round, run.maxRounds), 65);
let accepted: string | null = null;
if (run.mode === "debate" && mark === T.marks.accept) {
  if (text.trim() !== T.marks.accept) fail(T.acceptAlone(T.marks.accept), 65);
  const theirs = join(dir, from === "b" ? `r${pad(round)}-a.md` : `r${pad(round - 1)}-b.md`);
  if (!existsSync(theirs) || lastLine(readFileSync(theirs, "utf8")) !== T.marks.final) fail(T.acceptNoFinal(T.marks.accept, T.marks.final), 65);
  accepted = readFileSync(theirs, "utf8");
}
if (run.mode === "debate" && mark === T.marks.final && !hasFinalHeading(text)) fail(T.finalNoHeading(T.finalHeading), 65);
if (self && self === target.address) fail(T.self(self), 65);

const tag = `r${pad(round)}-${from}`;
const lock = join(dir, `${tag}.lock`);
try {
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: "wx" });
} catch {
  const info = lockInfo(lock);
  fail(info.pid && alive(info.pid) ? T.inProgress(String(info.pid)) : T.interrupted(lock), 65);
}
const record = join(dir, `${tag}.md`);
writeFileSync(record, text, { flag: "wx" });
const note = (event: string) => appendFileSync(logPath, `${new Date().toISOString()} ${tag} ${from.toUpperCase()}→${to.toUpperCase()} ${event}\n`);
appendFileSync(transcript, `\n## ${tag} ${sender.role} → ${target.role}\n\n${text}\n`);

const endOutcome = terminal(run.mode, mark) ? (mark === T.marks.user ? "needs_user" : run.mode === "direct" ? "done" : "agreed") : null;
const finalFile = endOutcome && endOutcome !== "needs_user" ? join(dir, "final.md") : null;
if (endOutcome) {
  note(T.log.ended(endOutcome));
  if (finalFile) writeFileSync(finalFile, accepted ?? text, { flag: "wx" });
  writeFileSync(resultPath, JSON.stringify({ outcome: endOutcome, round, side: from, at: new Date().toISOString() }, null, 2) + "\n", { flag: "wx" });
  appendFileSync(transcript, `\n${T.delivery(T.log.ended(endOutcome))}\n`);
}

function logDelivery(event: string) {
  note(event);
  appendFileSync(transcript, `\n${T.delivery(event)}\n`);
}
function notSent(why: string): never {
  if (endOutcome) {
    logDelivery(T.log.noticeNotSent(why));
    fail(T.noticeFailed(endOutcome, finalFile, why), 1);
  }
  unlinkSync(record);
  unlinkSync(lock);
  note(T.log.notSent(why));
  appendFileSync(transcript, `\n${T.delivery(T.log.notSent(why))}\n`);
  fail(T.notSent(why), 1);
}
function unknown(why: string): never {
  logDelivery(endOutcome ? T.log.noticeUnknown(why) : T.log.unknown(why));
  fail(endOutcome ? T.noticeUnknown(endOutcome, why) : T.unknown(why), 1);
}

let typing = false;
const stop = () => {
  child?.kill();
  if (typing) logDelivery(endOutcome ? T.log.noticeUnknown(T.why.interrupted) : T.log.unknown(T.why.interrupted));
  else if (endOutcome) logDelivery(T.log.noticeNotSent(T.why.interrupted));
  else {
    unlinkSync(record);
    unlinkSync(lock);
    note(T.log.notSent(T.why.interrupted));
    appendFileSync(transcript, `\n${T.delivery(T.log.notSent(T.why.interrupted))}\n`);
  }
  process.exit(130);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const nextRound = to === "b" ? round : round + 1;
const suggest = join(dir, "replies", `r${pad(nextRound)}-${to}.md`);
const firstToB = to === "b" && round === 1;
const message = endOutcome
  ? T.endedMessage(run.mode, round, sender, endOutcome, record, finalFile, resultPath, transcript)
  : T.message(run.mode, round, sender, record, firstToB ? rulesFor(run, to) : "", marksFor(run.mode, to), suggest, pushCommand(to, suggest), transcript);
const addr = target.address;

async function waitWhileBusy(): Promise<void> {
  for (;;) {
    const w = await hc(["wait", "--json", "--timeout", "600", "--", addr], 660_000);
    if (w.code !== 0 || !w.json) notSent(T.why.hcFailed("wait"));
    const r = w.json as { ended?: boolean; reason?: string; status?: string | null };
    if (r.reason === "exit") notSent(T.why.exited(addr));
    if (r.status === "blocked") notSent(T.why.blocked(addr));
    if (r.status === "error") notSent(T.why.error(addr));
    note(T.log.segment(r.status ?? T.none));
    if (r.ended && r.reason !== "timeout" && r.status !== "working") return;
  }
}

let waited = false;
let tabWarned = false;
for (;;) {
  const got = await hc(["get", "--json", "--", addr], 60_000);
  if (got.code !== 0 || !got.json) notSent(T.why.hcFailed("get"));
  if (got.json.state !== "live") notSent(T.why.notLive(addr));
  if (!got.json.status?.app) notSent(T.why.shell(addr));
  if (typeof target.createdMs === "number" && got.json.created_ms !== target.createdMs) notSent(T.why.replaced(addr, target.createdMs, String(got.json.created_ms ?? T.none)));
  if (target.app && got.json.status.app !== target.app) notSent(T.why.agentChanged(addr, target.app, String(got.json.status.app)));
  const tabNow: string | null = got.json.labels?.["ovis.tab"] ?? null;
  if (target.tab !== undefined && tabNow !== target.tab && !tabWarned) {
    note(T.log.tabRenamed(target.tab, tabNow));
    tabWarned = true;
  }
  const state = String(got.json.status.state);
  if (state === "blocked") notSent(T.why.blocked(addr));
  if (state === "error") notSent(T.why.error(addr));
  if (state === "working") {
    note(waited ? T.log.raceAfterWait : T.log.waiting);
    await waitWhileBusy();
    waited = true;
    continue;
  }
  const guard = state === "idle" ? ["--if", "idle"] : [];
  note(state === "idle" ? T.log.sendIdle : T.log.sendOther(state));
  typing = true;
  const sent = await hc(["send", "--json", ...guard, "--", addr, message], 120_000);
  if (sent.code === 10 && guard.length > 0) {
    typing = false;
    note(T.log.raceAtSend);
    await waitWhileBusy();
    waited = true;
    continue;
  }
  if (sent.code !== 0 || !sent.json || typeof sent.json.status !== "string") unknown(T.why.sendFailed(sent.code));
  logDelivery(endOutcome ? T.log.noticeSent(sent.json.status) : T.log.sent(sent.json.status));
  console.log(endOutcome ? T.endedRun(endOutcome, finalFile, addr) : T.sent(addr));
  process.exit(0);
}
