#!/usr/bin/env bun
/**
 * Agent Ping-Pong (agent-pingpong): relays replies between two agent terminals through herdr-core (`hc`)
 * until the goal is met.
 *
 *   direct  A (Director) writes instructions and reviews; B (Executor) works and reports. Only A ends it,
 *           with a last line of exactly [DONE].
 *   debate  A and B argue as equals. A reply ending [FINAL] proposes the text under "## Final proposal"; the other
 *           side, replying with [ACCEPT] alone, agrees to it.
 *
 * Each agent saves every reply to its own per-round file, and the relay forwards that reply whole: inline up to
 * --inline characters, else as the file's path with an instruction to read all of it. It never shortens or edits one.
 */
import { parseArgs } from "node:util";
import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

type Mode = "debate" | "direct";
type Outcome = "agreed" | "done" | "max_rounds" | "needs_user" | "blocked" | "timeout" | "error";
interface Agent { key: "a" | "b"; role: string; brief: string; address: string; started: boolean; unconfirmed?: boolean }
interface WaitResult { ended?: boolean; reason?: string; status?: string | null }
interface Reply { agent: Agent; round: number; path: string; text: string; mark: string }
interface Final { by: Agent; path: string; text: string }
interface Verdict { agreed: Final | null; pending: Final | null; note: string }

class Stop extends Error {
  constructor(message: string, readonly outcome: Outcome, readonly exit?: number) { super(message); }
}

const NEEDS_USER = "[NEEDS USER]";
const MARKS = {
  debate: ["[CONTINUE]", "[FINAL]", "[ACCEPT]", NEEDS_USER],
  director: ["[INSTRUCT]", "[DONE]", NEEDS_USER],
  executor: ["[REPORT]", NEEDS_USER],
};

const USAGE = `usage:
  bun pingpong.ts direct --a <t|new:CMD> --b <t|new:CMD> --goal <text|@file> [options]
  bun pingpong.ts debate --a <t|new:CMD> --b <t|new:CMD> --topic <text|@file> [options]
  bun pingpong.ts submit --dir DIR [--request <request path>] <file>
                         hand in the local agent's reply: atomic, before the deadline, never over another reply;
                         --request refuses it unless that request is the one pending (a full path is compared
                         whole, a bare file name by name)
--a local: the caller itself is A. Each request is written to DIR/rNN-a.request-K.md and DIR/local-pending.json
  names it and the reply path; answer with submit only.
options:
  --a-role, --b-role     role names (direct: Director/Executor, debate: A/B)
  --a-brief, --b-brief   extra instructions for one agent only (text|@file)
  --max-rounds N         direct: instruction+report rounds, debate: replies per agent (default 10)
  --inline N             forward replies up to N characters in the message, longer ones as a file (default 1500)
  --dir DIR              new run folder (default ./pingpong-runs/<mode>-<time>); new agents start here
  --work-dir DIR         existing folder to work in (default DIR/work)
  --local-timeout S      seconds to wait for each local reply (default 3600)
  --start-timeout S      seconds to wait for a new agent to be ready (default 120)
  --turn-timeout S       seconds for one remote turn: waiting, sending, the reply and any re-request (default 3600)
  --close                kill and remove the agents this run started when it ends`;

const OPTIONS = {
  a: { type: "string" }, b: { type: "string" },
  "a-role": { type: "string" }, "b-role": { type: "string" },
  "a-brief": { type: "string" }, "b-brief": { type: "string" },
  topic: { type: "string" }, goal: { type: "string" },
  "max-rounds": { type: "string", default: "10" },
  inline: { type: "string", default: "1500" },
  dir: { type: "string" },
  request: { type: "string" },
  "work-dir": { type: "string" },
  "local-timeout": { type: "string", default: "3600" },
  "start-timeout": { type: "string", default: "120" },
  "turn-timeout": { type: "string", default: "3600" },
  close: { type: "boolean", default: false },
} as const;

const parsed = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(64);
  }
})();
const { values: opt, positionals } = parsed;

function writeAtomic(path: string, content: string | Buffer) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

if (positionals[0] === "submit") {
  const pendingPath = join(resolve(opt.dir ?? "."), "local-pending.json");
  const from = positionals[1];
  if (!from || !existsSync(from) || !existsSync(pendingPath)) {
    console.error(`submit: needs --dir with a pending local request (${pendingPath}) and an existing <file>.`);
    process.exit(64);
  }
  type Pending = { reply: string; request: string; deadline: string };
  const current = (): Pending | null => {
    try {
      return JSON.parse(readFileSync(pendingPath, "utf8"));
    } catch (e) {
      if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  };
  const asked = current();
  if (!asked) {
    console.error(`submit: no pending request in ${pendingPath}; nothing was handed in.`);
    process.exit(65);
  }
  const named = opt.request;
  const problem = (now: Pending | null): string | null => {
    if (!now || now.request !== asked.request || now.reply !== asked.reply) return `the pending request changed from ${asked.request}; nothing was handed in.`;
    if (named !== undefined && (named.includes("/") ? resolve(named) !== resolve(now.request) : named !== basename(now.request))) {
      return `the pending request is ${now.request}, not ${named}.`;
    }
    if (Date.now() > Date.parse(now.deadline)) return `the deadline ${now.deadline} for ${basename(now.request)} has passed.`;
    return null;
  };
  const publish = (): string | null => {
    const early = problem(asked);
    if (early) return early;
    const tmp = `${asked.reply}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, readFileSync(from));
      const late = problem(current());
      if (late) return late;
      linkSync(tmp, asked.reply);
      if (statSync(asked.reply).ctimeMs > Date.parse(asked.deadline)) {
        return `${asked.reply} was posted after the deadline ${asked.deadline}; the relay will not use it (the file is kept).`;
      }
      return null;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      return `${asked.reply} was already handed in.`;
    } finally {
      rmSync(tmp, { force: true });
    }
  };
  const refused = publish();
  if (refused) {
    console.error(`submit: ${refused}`);
    process.exit(65);
  }
  console.log(asked.reply);
  process.exit(0);
}

const mode = positionals[0] as Mode;
const subjectArg = mode === "debate" ? opt.topic : opt.goal;
const intArg = (v: string | undefined, min: number) =>
  v !== undefined && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) && Number(v) >= min ? Number(v) : NaN;
const maxRounds = intArg(opt["max-rounds"], 1);
const inlineLimit = intArg(opt.inline, 0);
const secArg = (v: string | undefined) =>
  /^\d+(\.\d+)?$/.test(v ?? "") && Number(v) > 0 && Date.now() + Number(v) * 1000 <= 8.64e15 ? Number(v) : NaN;
const localTimeout = secArg(opt["local-timeout"]);
const startTimeout = secArg(opt["start-timeout"]);
const turnTimeout = secArg(opt["turn-timeout"]);
if ((mode !== "debate" && mode !== "direct") || !opt.a || !opt.b || !subjectArg || [maxRounds, inlineLimit, localTimeout, startTimeout, turnTimeout].some(Number.isNaN) || opt.b === "local") {
  console.error(USAGE);
  process.exit(64);
}
const textArg = (v: string | undefined) => (v === undefined ? "" : v.startsWith("@") ? readFileSync(v.slice(1), "utf8").trim() : v);
const subject = textArg(subjectArg);
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
const runId = crypto.randomUUID().slice(0, 4);
const dir = resolve(opt.dir ?? join("pingpong-runs", `${mode}-${stamp}-${runId}`));
const workDir = opt["work-dir"] ? resolve(opt["work-dir"]) : join(dir, "work");
const transcript = join(dir, "transcript.md");
const pendingPath = join(dir, "local-pending.json");
const leftovers = existsSync(dir)
  ? readdirSync(dir).filter((n) => /^(transcript\.md|final\.md|unfinished\.md|local-pending\.json.*|r\d+-[ab]\..+)$/.test(n))
  : [];
if (leftovers.length > 0) {
  console.error(`${dir} already holds run records (${leftovers.join(", ")}); give a new --dir.`);
  process.exit(64);
}
if (opt["work-dir"] && !(existsSync(workDir) && statSync(workDir).isDirectory())) {
  console.error(`--work-dir ${workDir} is not an existing folder.`);
  process.exit(64);
}
mkdirSync(opt["work-dir"] ? dir : workDir, { recursive: true });
const self = process.env["HC_TERMINAL_ID"];

// Without a caller address, hc tags no reply-to on the messages, so the agents do not report into this terminal.
const hcEnv = { ...process.env };
delete hcEnv["HC_TERMINAL_ID"];

async function hc(args: string[], deadline = Infinity): Promise<any> {
  if (Date.now() >= deadline) throw new Stop(`The deadline had passed, so hc ${args[0]} was not run.`, "timeout");
  const p = Bun.spawn(["hc", ...args], { env: hcEnv, stdout: "pipe", stderr: "pipe" });
  let killed = false;
  const timer = Number.isFinite(deadline) ? setTimeout(() => { killed = true; p.kill(); }, deadline - Date.now()) : undefined;
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  if (killed) throw new Stop(`hc ${args[0]} did not finish by the deadline and was stopped.`, "timeout");
  if (code !== 0) throw new Stop(`hc ${args[0]} failed (exit ${code}): ${(err || out).trim()}`, "error", code);
  let value: unknown;
  try {
    value = JSON.parse(out);
  } catch {
    value = undefined;
  }
  if (typeof value !== "object" || value === null) {
    throw new Stop(`Could not parse the answer of hc ${args[0]}: ${JSON.stringify(out.trim().slice(0, 80))}`, "error");
  }
  return value;
}

function asWait(r: any, agent: Agent, what: string): WaitResult {
  if (typeof r.ended !== "boolean" || typeof r.reason !== "string") {
    throw new Stop(`The ${what} result of ${agent.role}(${agent.address}) is not a valid wait result: ${JSON.stringify(r).slice(0, 80)}`, "error");
  }
  return r;
}

function asSent(r: any, agent: Agent): WaitResult {
  if (r.started === false) throw new Stop(`The turn sent to ${agent.role}(${agent.address}) did not start (started: false).`, "error");
  if (r.started !== true) return asWait(r, agent, "send");
  if (typeof r.wait !== "object" || r.wait === null) {
    throw new Stop(`The send result of ${agent.role}(${agent.address}) has no wait result (wait): ${JSON.stringify(r).slice(0, 80)}`, "error");
  }
  return asWait(r.wait, agent, "post-send wait");
}

const STATUS_MISMATCH = 10;
const secondsLeft = (deadline: number) => String(Math.min(600, Math.max(1, Math.ceil((deadline - Date.now()) / 1000))));
const progress = { agent: "", address: "", round: 0, phase: "not started", deliveries: [] as string[], expected: "", since: Date.now() };
const deliveryText = () => progress.deliveries.join(" → ") || "none";
function step(phase: string) {
  progress.phase = phase;
  console.log(`[pingpong] ${progress.agent} r${pad(progress.round)} ${phase} (elapsed ${Math.round((Date.now() - progress.since) / 1000)}s)`);
}

async function settle(agent: Agent, first: WaitResult | null, deadline = Infinity, what = "reply"): Promise<void> {
  const wait = async (): Promise<WaitResult> => {
    if (Date.now() >= deadline) throw new Stop(`The ${what} wait for ${agent.role}(${agent.address}) passed the deadline.`, "timeout");
    const r = asWait(await hc(["wait", "--json", "--timeout", secondsLeft(deadline), "--", agent.address], deadline), agent, `${what} wait`);
    step(`${what} wait segment ended (status: ${r.status ?? "none"})`);
    return r;
  };
  let r: WaitResult = first ?? await wait();
  for (;;) {
    if (r.status === "blocked") throw new Stop(`${agent.role}(${agent.address}) is waiting for a person's approval or answer. Check it with hc attach ${agent.address}.`, "blocked");
    if (r.status === "error") throw new Stop(`${agent.role}(${agent.address}) reported an error. Check it with hc read ${agent.address}.`, "error");
    if (r.reason === "exit") throw new Stop(`${agent.role}(${agent.address}) exited.`, "error");
    if (r.ended && r.reason !== "timeout" && r.status !== "working") return;
    r = await wait();
  }
}

async function ready(agent: Agent, deadline: number): Promise<string> {
  for (;;) {
    const now = await hc(["get", "--json", "--", agent.address], deadline);
    if (now.state !== "live") throw new Stop(`${agent.role}(${agent.address}) is no longer running. No message was sent.`, "error");
    if (!now.status?.app) throw new Stop(`${agent.role}(${agent.address}) has no agent (a plain shell). No message was sent.`, "error");
    if (now.status.state !== "working") {
      await settle(agent, { ended: true, reason: "status", status: now.status.state });
      return now.status.state;
    }
    step("waiting for current work");
    await settle(agent, null, deadline, "current work");
  }
}

async function start(key: "a" | "b", spec: string, role: string, brief: string): Promise<void> {
  if (spec === "local") {
    agents.push({ key, role, brief, address: "local", started: false });
    return;
  }
  const deadline = Date.now() + startTimeout * 1000;
  if (!spec.startsWith("new:")) {
    const got = await hc(["get", "--json", "--", spec], deadline);
    if (got.state !== "live") throw new Stop(`${spec} is not live.`, "error");
    if (!got.status?.app) throw new Stop(`${spec}(${got.address}) has no agent (a plain shell). No message was sent.`, "error");
    if (self && got.address === self) throw new Stop(`${spec}(${got.address}) is the terminal running this relay, so it would wait for its own reply. Start the relay with pingpong-bg.sh, which runs it outside this terminal and keeps this tab as a remote address.`, "error");
    agents.push({ key, role, brief, address: got.address, started: false });
    return;
  }
  const agent: Agent = { key, role, brief, address: `pp-${stamp.slice(-6)}-${runId}-${key}`, started: false, unconfirmed: true };
  agents.push(agent);
  const unknown = (why: string, outcome: Outcome = "error") => new Stop(`hc run result unknown (${why}): check with \`hc get --json ${agent.address}\` whether the tab ${agent.address} was created. It was not stopped or removed automatically.`, outcome);
  let run: { address?: unknown };
  try {
    run = await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", agent.address, "--cwd", dir, "--", spec.slice(4)], deadline);
  } catch (e) {
    if (e instanceof Stop) throw unknown(e.message, e.outcome);
    throw e;
  }
  if (typeof run.address !== "string") throw unknown("no address in the answer");
  Object.assign(agent, { address: run.address, started: true, unconfirmed: false });
  Object.assign(progress, { agent: `${role}(${agent.address})`, address: agent.address, round: 0, since: Date.now() });
  step("waiting for start");
  await settle(agent, null, deadline, "start");
}

function log(title: string, body: string) {
  appendFileSync(transcript, `\n## ${title}\n\n${body}\n`);
  console.log(`[pingpong] ${title}`);
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastLine = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
const last = new Map<"a" | "b", Reply>();

const handIn = (agent: Agent, path: string) => agent.address === "local"
  ? `Write your full reply to a file and hand it in with submit: bun ${resolve(process.argv[1]!)} submit --dir ${dir} --request <request in ${pendingPath}> <file>`
  : `Save your full reply to: ${path}`;

function footer(agent: Agent, path: string, marks: string[]) {
  return `[RELAY NOTE]
- ${handIn(agent, path)}
- The last line of that file must be exactly one of ${marks.join(", ")}, alone (nothing else on that line).
- Full conversation so far: ${transcript} (read it when needed)`;
}

let corrections = 0;

async function askLocal(agent: Agent, round: number, kind: string, text: string, reply: string): Promise<void> {
  let k = 1;
  while (existsSync(join(dir, `r${pad(round)}-${agent.key}.request-${k}.md`))) k++;
  const request = join(dir, `r${pad(round)}-${agent.key}.request-${k}.md`);
  const answer = join(dir, `r${pad(round)}-${agent.key}.answer-${k}.md`);
  const deadline = Date.now() + localTimeout * 1000;
  writeAtomic(request, text);
  writeAtomic(pendingPath, JSON.stringify({ round, role: agent.role, request, reply: answer, deadline: new Date(deadline).toISOString() }, null, 2));
  progress.deliveries.push(`request file written ${request} (${kind})`);
  log(`r${pad(round)} → ${agent.role} (${kind}, request file written ${request})`, text);
  console.log(`[pingpong] local request: ${request} → hand-in: ${answer}`);
  step("waiting for the local reply");
  while (!existsSync(answer) && Date.now() <= deadline) await Bun.sleep(500);
  rmSync(pendingPath, { force: true });
  if (!existsSync(answer)) throw new Stop(`${agent.role}(local) did not hand in ${answer} within ${localTimeout} seconds.`, "timeout");
  if (statSync(answer).ctimeMs > deadline) {
    throw new Stop(`The reply of ${agent.role}(local) was posted after the deadline (${new Date(deadline).toISOString()}) and was not used. It stays at ${answer}.`, "timeout");
  }
  linkSync(answer, reply);
}

async function deliver(agent: Agent, round: number, kind: string, text: string, reply: string, deadline: number): Promise<void> {
  if (agent.address === "local") return askLocal(agent, round, kind, text, reply);
  let state = "not sent";
  let sent: WaitResult | null = null;
  try {
    let answer: any;
    for (;;) {
      step(`${kind}: preparing`);
      const status = await ready(agent, deadline);
      step(`${kind}: sending`);
      state = "result unknown";
      const guard = status === "idle" ? ["--if", "idle"] : [];
      try {
        answer = await hc(["send", "--json", "--wait", "--timeout", secondsLeft(deadline), ...guard, "--", agent.address, text], deadline);
        break;
      } catch (e) {
        if (!(e instanceof Stop && e.exit === STATUS_MISMATCH && guard.length > 0)) throw e;
        state = "not sent";
        step(`${kind}: the tab got busy before the text went in; nothing was typed, waiting again`);
      }
    }
    sent = asSent(answer, agent);
    if (sent?.reason === "not_started") throw new Stop(`The turn sent to ${agent.role}(${agent.address}) did not start (not_started).`, "error");
    state = answer.started !== undefined && answer.status === "working" ? "sent (the tab was working when it went in)" : "sent";
  } catch (e) {
    if (e instanceof Stop) state = `${state}: ${e.message}`;
    throw e;
  } finally {
    progress.deliveries.push(`${state} (${kind})`);
    log(`r${pad(round)} → ${agent.role} (${kind}, ${state})`, text);
  }
  step("waiting for the reply");
  await settle(agent, sent, deadline, "reply");
}

async function collect(agent: Agent, round: number, path: string, marks: string[], deadline: number): Promise<string> {
  if (!existsSync(path)) {
    await deliver(agent, round, "re-request", `[RELAY NOTE] Your reply file did not arrive. Save your full reply to: ${path}\nThe last line must be exactly one of ${marks.join(", ")}, alone.`, path, deadline);
  }
  if (!existsSync(path)) throw new Stop(`${agent.role}(${agent.address}) did not write ${path}.`, "error");
  return readFileSync(path, "utf8");
}

type Check = (text: string, mark: string) => string | null;

async function turn(agent: Agent, round: number, body: string, marks: string[], check?: Check): Promise<Reply> {
  const path = join(dir, `r${pad(round)}-${agent.key}.md`);
  if (existsSync(path)) throw new Stop(`${path} already exists. Round files are never written twice.`, "error");
  const deadline = agent.address === "local" ? Infinity : Date.now() + turnTimeout * 1000;
  Object.assign(progress, { agent: `${agent.role}(${agent.address})`, address: agent.address, round, deliveries: [], expected: path, since: Date.now() });
  const problem = (t: string) => {
    const m = lastLine(t);
    return check?.(t, m) ?? (marks.includes(m) ? null : `The last line does not exactly match an allowed mark (now: "${m}").`);
  };
  await deliver(agent, round, "request", `${body}\n\n${footer(agent, path, marks)}`, path, deadline);
  let text = await collect(agent, round, path, marks, deadline);
  let note = problem(text);
  if (note) {
    corrections += 1;
    const kept = path.replace(/\.md$/, ".rejected.md");
    renameSync(path, kept);
    log(`r${pad(round)} ← ${agent.role} (original before correction, ${kept})`, text);
    await deliver(agent, round, "correction", `[RELAY NOTE] ${note} Your previous reply is kept at ${kept}. Write the corrected full reply again. ${handIn(agent, path)}\nThe last line must be exactly one of ${marks.join(", ")}, alone.`, path, deadline);
    text = await collect(agent, round, path, marks, deadline);
    note = problem(text);
  }
  const reply: Reply = { agent, round, path, text, mark: lastLine(text) };
  log(`r${pad(round)} ← ${agent.role} (${reply.mark})`, text);
  last.set(agent.key, reply);
  if (note) throw new Stop(`The reply of ${agent.role} still breaks the rules after the correction request (${path}): ${note}`, "needs_user");
  if (reply.mark === NEEDS_USER) throw new Stop(`${agent.role} answered that the person's decision is needed: ${path}`, "needs_user");
  return reply;
}

function quote(r: Reply, ask: string): string {
  const who = r.agent.role;
  if (r.text.length <= inlineLimit) {
    return `[RELAY NOTE] Below is the full original of the last reply from ${who}. The relay did not edit or shorten it.
===== Original reply from ${who}: start =====
${r.text}
===== Original reply from ${who}: end =====
${ask}`;
  }
  return `[RELAY NOTE] The full original of the last reply from ${who} (${r.text.length} characters) is in the file below. The relay did not edit or shorten it. Read the whole file, from start to end, before you answer.
===== Original reply from ${who}: ${r.path} =====
${ask}`;
}

const NO_SIDE_CHANNEL = "- Do not report to other terminals with hc send, and do not start other agents. Write your answer only to the given file and this screen.";
const briefOf = (me: Agent) => (me.brief ? `\nExtra instructions for you only:\n${me.brief}` : "");

function debateRules(me: Agent, other: Agent) {
  return `[PING-PONG RULES - DEBATE] You are "${me.role}". Debate "${other.role}" as an equal; the goal is to agree on one final proposal. The relay forwards the replies of both sides unchanged.
Common principles:
- Review the other side's view independently and critically.
- Say freely what you agree with, your objections, what was missed and what could be improved.
- Do not agree unconditionally, and do not invent objections.
- Change your position when a better idea comes up.
- Agree only when both sides accept the same final proposal and nothing is left to improve.
Last-line marks:
- [CONTINUE]: there is still something to discuss.
- [FINAL]: you propose the final proposal. Put a "## Final proposal" heading in your reply and the full proposal under it, complete on its own, without pointing to other replies. A "## Final proposal" inside a code block (\`\`\`) is an example, not a proposal.
- [ACCEPT]: you accept the other side's last [FINAL] unconditionally, without changing a single character. The whole reply must then be the single line [ACCEPT]. Discuss reasons or objections first, with [CONTINUE]; if anything should change, reply with the full corrected proposal and [FINAL].
- ${NEEDS_USER}: something only the person can decide is left, so the work must stop. Write why.
${NO_SIDE_CHANNEL}${briefOf(me)}`;
}

function directorRules(me: Agent, other: Agent) {
  return `[PING-PONG RULES - DIRECTOR] You are "${me.role}" (Director), and "${other.role}" (Executor) does the work. The relay forwards the replies of both sides unchanged.
- Write instructions for the Executor from the person's goal. State the completion criteria clearly in the first instructions.
- When the Executor reports, check the report and the actual results (${workDir}) yourself. Do not create or change the results yourself (reading files and running checks are fine).
- If something is missing, write feedback and further instructions. Only you decide when the work is done.
Last-line marks:
- [INSTRUCT]: instructions or feedback for the Executor.
- [DONE]: the original goal and every completion criterion are met. Write this reply as the completion report (evidence per criterion, where the results are). Use it only after reviewing a report (your first reply may only be [INSTRUCT] or [NEEDS USER]).
- ${NEEDS_USER}: something only the person can decide is left, so the work must stop. Write why.
${NO_SIDE_CHANNEL}${briefOf(me)}`;
}

function executorRules(me: Agent, other: Agent) {
  return `[PING-PONG RULES - EXECUTOR] You are "${me.role}" (Executor) and work by the instructions of "${other.role}" (Director). The relay forwards the replies of both sides unchanged. Create and change files only inside ${workDir}.
- After the work, report what you did, where the results are, how you verified them (the commands you ran and their results), and the problems and what is left.
Last-line marks:
- [REPORT]: the result report for these instructions.
- ${NEEDS_USER}: something only the person can decide is left, so the work must stop. Write why.
${NO_SIDE_CHANNEL}${briefOf(me)}`;
}

const finalSection = (text: string): string | null => {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let fence = "";
  const at = lines.findIndex((l) => {
    const open = /^\s*(`{3,}|~{3,})/.exec(l)?.[1];
    if (open && (!fence || (open[0] === fence[0] && open.length >= fence.length && l.trim() === open))) {
      fence = fence ? "" : open;
      return false;
    }
    return !fence && /^#{1,6}\s*Final proposal\s*$/.test(l.trim());
  });
  if (at < 0) return null;
  const body = lines.slice(at + 1);
  while (body.length > 0 && (body.at(-1)!.trim() === "" || MARKS.debate.includes(body.at(-1)!.trim()))) body.pop();
  while (body.length > 0 && body[0]!.trim() === "") body.shift();
  return body.join("\n");
};

function judge(r: Reply, pending: Final | null): Verdict {
  const own = finalSection(r.text);
  const who = r.agent.role;
  if (r.mark === "[FINAL]") {
    return own
      ? { agreed: null, pending: { by: r.agent, path: r.path, text: own }, note: "" }
      : { agreed: null, pending: null, note: `${who} marked [FINAL], but there was no full text under "## Final proposal", so it was not taken as a final proposal.` };
  }
  if (r.mark !== "[ACCEPT]") return { agreed: null, pending: null, note: "" };
  if (pending === null || pending.by.key === r.agent.key) {
    return { agreed: null, pending: null, note: `${who} marked [ACCEPT], but there was no last [FINAL] from the other side to accept, so it was not taken as agreement.` };
  }
  return { agreed: pending, pending: null, note: "" };
}

const bareAccept: Check = (text, mark) =>
  mark === "[ACCEPT]" && text.replace(/\r\n?/g, "\n").trim() !== "[ACCEPT]"
    ? "When you accept the other side's last final proposal unconditionally, the reply must be the single line [ACCEPT]. If you have reasons or objections, reply with [CONTINUE]; if something should change, reply again with the full corrected proposal and [FINAL]."
    : null;
const noEarlyDone: Check = (_text, mark) =>
  mark === "[DONE]" ? "There is no report yet, so you cannot use [DONE]. Write the full first instructions for the Executor again." : null;
let openFinal: Final | null = null;

interface Result {
  outcome: Outcome;
  rounds: number;
  reason?: string;
  agreed?: { final: Final; accept: Reply };
  done?: Reply;
}

async function debate(a: Agent, b: Agent): Promise<Result> {
  let r = await turn(a, 1, `${debateRules(a, b)}\n\nTopic: ${subject}\n\nWrite your first opinion on the topic.`, MARKS.debate, bareAccept);
  let verdict = judge(r, null);
  openFinal = verdict.pending;
  for (let i = 2; i <= maxRounds * 2; i++) {
    const to = i % 2 === 0 ? b : a;
    const intro = i === 2 ? `${debateRules(b, a)}\n\nTopic: ${subject}\n\n` : "";
    const note = verdict.note ? `[RELAY NOTE] ${verdict.note}\n\n` : "";
    r = await turn(to, Math.ceil(i / 2), intro + note + quote(r, "That is what they say. What do you think?"), MARKS.debate, bareAccept);
    verdict = judge(r, verdict.pending);
    if (verdict.agreed) return { outcome: "agreed", rounds: r.round, agreed: { final: verdict.agreed, accept: r } };
    openFinal = verdict.pending;
  }
  return { outcome: "max_rounds", rounds: maxRounds, reason: `Reached the round limit (${maxRounds}) without agreement.` };
}

async function direct(a: Agent, b: Agent): Promise<Result> {
  let order = await turn(a, 1, `${directorRules(a, b)}\n\nThe person's goal: ${subject}\n\nWrite the first instructions for the Executor, with completion criteria.`, ["[INSTRUCT]", NEEDS_USER], noEarlyDone);
  for (let round = 1; ; round++) {
    if (order.mark === "[DONE]") return { outcome: "done", rounds: round - 1, done: order };
    if (round > maxRounds) return { outcome: "max_rounds", rounds: maxRounds, reason: `Reached the round limit (${maxRounds}) without the Director judging the work done.` };
    const intro = round === 1 ? `${executorRules(b, a)}\n\n` : "";
    const report = await turn(b, round, intro + quote(order, "These are the instructions. Carry them out and report the results."), MARKS.executor);
    order = await turn(a, round + 1, quote(report, "This is the report. Review it and the actual results, and give feedback."), MARKS.director);
  }
}

function writeFinal(res: Result) {
  const body = res.agreed
    ? `# Agreed final proposal\n\n- Topic: ${subject}\n- Proposed by: ${res.agreed.final.by.role} (${res.agreed.final.path})\n- Accepted by: ${res.agreed.accept.agent.role} (${res.agreed.accept.path})\n- Rounds: ${res.rounds}, corrections: ${corrections}\n\n${res.agreed.final.text}\n`
    : `# Completion report\n\n- Goal: ${subject}\n- Judged done by: ${res.done!.agent.role} (${res.done!.path})\n- Last report: ${last.get("b")?.path ?? "none"}\n- Results folder: ${workDir}\n- Rounds: ${res.rounds}, corrections: ${corrections}\n\n${res.done!.text}\n`;
  writeFileSync(join(dir, "final.md"), body);
}

function writeUnfinished(res: Result, agents: Agent[]) {
  const addr = progress.address;
  const check = addr === "local"
    ? `${pendingPath} (the waiting request, if it is still there) and the request files`
    : `\`hc get --json ${addr}\` (state), \`hc read ${addr}\` (screen), \`hc attach ${addr}\` (look yourself)`;
  const parts = [`# Unfinished: ${res.outcome}

- Reason: ${res.reason}
- ${mode === "debate" ? "Topic" : "Goal"}: ${subject}
- Last phase: ${progress.phase} (${progress.agent}, r${pad(progress.round)})
- Delivery: ${deliveryText()}
- Expected reply path: ${progress.expected} (${existsSync(progress.expected) ? "exists" : "missing"})
- How to check that tab: ${check}
- Corrections: ${corrections}
- Full record: ${transcript}

The relay did not resend anything. If the delivery is sent or result unknown, the tab may still be working: check its screen before deciding what to do next.${res.outcome === "timeout" ? " A timeout stopped only the relay; the work in the tab may go on." : ""}

Below are the originals for checking the open issues and the remaining work. The relay did not summarize or edit them.`];
  if (openFinal) parts.push(`## Final proposal not yet accepted (${openFinal.by.role}, ${openFinal.path})\n\n${openFinal.text}`);
  for (const g of agents) {
    const r = last.get(g.key);
    parts.push(r ? `## Last reply of ${g.role} (${r.path})\n\n${r.text}` : `## Last reply of ${g.role}\n\nnone`);
  }
  writeFileSync(join(dir, "unfinished.md"), parts.join("\n\n") + "\n");
}

const roles = mode === "debate" ? ["A", "B"] : ["Director", "Executor"];
const agents: Agent[] = [];
let result: Result;
try {
  await start("a", opt.a, opt["a-role"] ?? roles[0]!, textArg(opt["a-brief"]));
  await start("b", opt.b, opt["b-role"] ?? roles[1]!, textArg(opt["b-brief"]));
  if (agents[0]!.address === agents[1]!.address) throw new Stop(`A and B are the same terminal (${agents[0]!.address}). Give two different agents.`, "error");
  writeFileSync(transcript, `# Agent Ping-Pong ${mode} ${stamp}\n\n- ${mode === "debate" ? "Topic" : "Goal"}: ${subject}\n- Max rounds: ${maxRounds}, inline limit: ${inlineLimit} characters\n- Work folder: ${workDir}\n${agents.map((g) => `- ${g.key.toUpperCase()} ${g.role}: ${g.address}${g.started ? " (new)" : ""}`).join("\n")}\n`);
  result = mode === "debate" ? await debate(agents[0]!, agents[1]!) : await direct(agents[0]!, agents[1]!);
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  result = { outcome: e.outcome, rounds: Math.max(0, ...[...last.values()].map((r) => r.round)), reason: e.message };
}
const success = result.outcome === "agreed" || result.outcome === "done";
if (existsSync(transcript)) {
  appendFileSync(transcript, `\n---\nResult: ${result.outcome}${result.reason ? ` (${result.reason})` : ""}, corrections: ${corrections}\n`);
  if (success) writeFinal(result);
  else writeUnfinished(result, agents);
}
const cleanup: { address: string; kill: string; rm: string }[] = [];
if (opt.close) {
  const attempt = (cmd: string, address: string) => hc([cmd, "--json", "--", address], Date.now() + startTimeout * 1000)
    .then(() => "ok", (e: unknown) => (e instanceof Stop ? `failed: ${e.message}` : Promise.reject(e)));
  for (const g of agents.filter((x) => x.started)) {
    const kill = await attempt("kill", g.address);
    const rm = await attempt("rm", g.address);
    cleanup.push({ address: g.address, kill, rm });
    if (kill !== "ok" || rm !== "ok") console.error(`[pingpong] cleanup of ${g.address} failed - kill: ${kill}, rm: ${rm}`);
  }
}
console.log(JSON.stringify({
  mode, outcome: result.outcome, rounds: result.rounds, reason: result.reason, dir, corrections,
  last_phase: progress.phase, delivery: deliveryText(),
  transcript: existsSync(transcript) ? transcript : null,
  result_file: [join(dir, success ? "final.md" : "unfinished.md")].find((f) => existsSync(f)) ?? null,
  agents: agents.map(({ key, role, address, started, unconfirmed }) => ({ key, role, address, started, ...(unconfirmed ? { unconfirmed } : {}) })),
  ...(opt.close ? { cleanup } : {}),
}, null, 2));
process.exit(success ? 0 : result.outcome === "max_rounds" ? 2 : result.outcome === "needs_user" ? 3 : 1);
