#!/usr/bin/env bun
/**
 * 에이전트 핑퐁 (agent-pingpong): relays replies between two agent terminals through herdr-core (`hc`)
 * until the goal is met.
 *
 *   direct  A (지시·피드백) writes instructions and reviews; B (실행) works and reports. Only A ends it,
 *           with a last line of exactly [완료].
 *   debate  A and B argue as equals. A reply ending [최종안] proposes the text under "## 최종안"; the other
 *           side ending [수락], without a different final text of its own, agrees to it.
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

const NEEDS_USER = "[사용자 판단 필요]";
const MARKS = {
  debate: ["[계속]", "[최종안]", "[수락]", NEEDS_USER],
  director: ["[지시]", "[완료]", NEEDS_USER],
  executor: ["[보고]", NEEDS_USER],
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
  --a-role, --b-role     role names (direct: 지시·피드백/실행, debate: A/B)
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
  if (Date.now() >= deadline) throw new Stop(`마감 시각이 지나 hc ${args[0]}를 실행하지 않았습니다.`, "timeout");
  const p = Bun.spawn(["hc", ...args], { env: hcEnv, stdout: "pipe", stderr: "pipe" });
  let killed = false;
  const timer = Number.isFinite(deadline) ? setTimeout(() => { killed = true; p.kill(); }, deadline - Date.now()) : undefined;
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  if (killed) throw new Stop(`hc ${args[0]}가 마감 시각까지 끝나지 않아 강제로 멈췄습니다.`, "timeout");
  if (code !== 0) throw new Stop(`hc ${args[0]} failed (exit ${code}): ${(err || out).trim()}`, "error", code);
  let value: unknown;
  try {
    value = JSON.parse(out);
  } catch {
    value = undefined;
  }
  if (typeof value !== "object" || value === null) {
    throw new Stop(`hc ${args[0]}의 응답을 해석할 수 없습니다: ${JSON.stringify(out.trim().slice(0, 80))}`, "error");
  }
  return value;
}

function asWait(r: any, agent: Agent, what: string): WaitResult {
  if (typeof r.ended !== "boolean" || typeof r.reason !== "string") {
    throw new Stop(`${agent.role}(${agent.address})의 ${what} 결과가 올바른 대기 결과가 아닙니다: ${JSON.stringify(r).slice(0, 80)}`, "error");
  }
  return r;
}

function asSent(r: any, agent: Agent): WaitResult {
  if (r.started === false) throw new Stop(`${agent.role}(${agent.address})에 보낸 차례가 시작되지 않았습니다(started: false).`, "error");
  if (r.started !== true) return asWait(r, agent, "발송");
  if (typeof r.wait !== "object" || r.wait === null) {
    throw new Stop(`${agent.role}(${agent.address})의 발송 결과에 대기 결과(wait)가 없습니다: ${JSON.stringify(r).slice(0, 80)}`, "error");
  }
  return asWait(r.wait, agent, "발송 뒤 대기");
}

const STATUS_MISMATCH = 10;
const secondsLeft = (deadline: number) => String(Math.min(600, Math.max(1, Math.ceil((deadline - Date.now()) / 1000))));
const progress = { agent: "", address: "", round: 0, phase: "시작 전", deliveries: [] as string[], expected: "", since: Date.now() };
const deliveryText = () => progress.deliveries.join(" → ") || "없음";
function step(phase: string) {
  progress.phase = phase;
  console.log(`[pingpong] ${progress.agent} r${pad(progress.round)} ${phase} (경과 ${Math.round((Date.now() - progress.since) / 1000)}초)`);
}

async function settle(agent: Agent, first: WaitResult | null, deadline = Infinity, what = "응답"): Promise<void> {
  const wait = async (): Promise<WaitResult> => {
    if (Date.now() >= deadline) throw new Stop(`${agent.role}(${agent.address})의 ${what} 대기가 마감 시각을 넘었습니다.`, "timeout");
    const r = asWait(await hc(["wait", "--json", "--timeout", secondsLeft(deadline), "--", agent.address], deadline), agent, `${what} 대기`);
    step(`${what} 대기 구간 끝(상태: ${r.status ?? "없음"})`);
    return r;
  };
  let r: WaitResult = first ?? await wait();
  for (;;) {
    if (r.status === "blocked") throw new Stop(`${agent.role}(${agent.address})가 사람의 승인이나 답을 기다립니다. hc attach ${agent.address}로 확인하세요.`, "blocked");
    if (r.status === "error") throw new Stop(`${agent.role}(${agent.address})가 오류를 보고했습니다. hc read ${agent.address}로 확인하세요.`, "error");
    if (r.reason === "exit") throw new Stop(`${agent.role}(${agent.address})가 종료됐습니다.`, "error");
    if (r.ended && r.reason !== "timeout" && r.status !== "working") return;
    r = await wait();
  }
}

async function ready(agent: Agent, deadline: number): Promise<string> {
  for (;;) {
    const now = await hc(["get", "--json", "--", agent.address], deadline);
    if (now.state !== "live") throw new Stop(`${agent.role}(${agent.address})가 더 이상 실행 중이 아닙니다. 메시지를 보내지 않았습니다.`, "error");
    if (!now.status?.app) throw new Stop(`${agent.role}(${agent.address})에 에이전트가 없습니다(일반 셸). 메시지를 보내지 않았습니다.`, "error");
    if (now.status.state !== "working") {
      await settle(agent, { ended: true, reason: "status", status: now.status.state });
      return now.status.state;
    }
    step("기존 작업 대기");
    await settle(agent, null, deadline, "기존 작업");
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
    if (!got.status?.app) throw new Stop(`${spec}(${got.address})에는 에이전트가 없습니다(일반 셸). 메시지를 보내지 않았습니다.`, "error");
    if (self && got.address === self) throw new Stop(`${spec}(${got.address})는 중계를 실행한 자기 터미널이라 자기 답을 기다리게 됩니다. 이 탭을 원격 주소로 쓰려면 이 터미널 밖에서 실행하는 pingpong-bg.sh로 시작하세요.`, "error");
    agents.push({ key, role, brief, address: got.address, started: false });
    return;
  }
  const agent: Agent = { key, role, brief, address: `pp-${stamp.slice(-6)}-${runId}-${key}`, started: false, unconfirmed: true };
  agents.push(agent);
  const unknown = (why: string, outcome: Outcome = "error") => new Stop(`hc run 결과 불명(${why}): ${agent.address} 탭이 생겼는지 \`hc get --json ${agent.address}\`로 확인하세요. 자동으로 종료하거나 지우지 않았습니다.`, outcome);
  let run: { address?: unknown };
  try {
    run = await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", agent.address, "--cwd", dir, "--", spec.slice(4)], deadline);
  } catch (e) {
    if (e instanceof Stop) throw unknown(e.message, e.outcome);
    throw e;
  }
  if (typeof run.address !== "string") throw unknown("응답에 생성 주소가 없음");
  Object.assign(agent, { address: run.address, started: true, unconfirmed: false });
  Object.assign(progress, { agent: `${role}(${agent.address})`, address: agent.address, round: 0, since: Date.now() });
  step("시작 대기");
  await settle(agent, null, deadline, "시작");
}

function log(title: string, body: string) {
  appendFileSync(transcript, `\n## ${title}\n\n${body}\n`);
  console.log(`[pingpong] ${title}`);
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastLine = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
const last = new Map<"a" | "b", Reply>();

const handIn = (agent: Agent, path: string) => agent.address === "local"
  ? `파일로 쓴 뒤 submit으로 제출해 줘: bun ${resolve(process.argv[1]!)} submit --dir ${dir} --request <${pendingPath}의 request> <파일>`
  : `이 파일에 저장해 줘: ${path}`;

function footer(agent: Agent, path: string, marks: string[]) {
  return `[중계 안내]
- 답변 전체를 ${handIn(agent, path)}
- 그 파일의 마지막 줄에는 ${marks.join(", ")} 중 하나만 단독으로 써 줘(그 줄에 다른 글자 없이).
- 지금까지의 전체 대화 기록: ${transcript} (필요할 때 참고)`;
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
  progress.deliveries.push(`요청 파일 생성 ${request} (${kind})`);
  log(`r${pad(round)} → ${agent.role} (${kind}, 요청 파일 생성 ${request})`, text);
  console.log(`[pingpong] local 요청: ${request} → 제출: ${answer}`);
  step("local 답변 대기");
  while (!existsSync(answer) && Date.now() <= deadline) await Bun.sleep(500);
  rmSync(pendingPath, { force: true });
  if (!existsSync(answer)) throw new Stop(`${agent.role}(local)가 ${localTimeout}초 안에 ${answer}를 제출하지 않았습니다.`, "timeout");
  if (statSync(answer).ctimeMs > deadline) {
    throw new Stop(`${agent.role}(local)의 답변이 기한(${new Date(deadline).toISOString()}) 뒤에 게시돼 받지 않았습니다. 원문은 ${answer}에 그대로 두었습니다.`, "timeout");
  }
  linkSync(answer, reply);
}

async function deliver(agent: Agent, round: number, kind: string, text: string, reply: string, deadline: number): Promise<void> {
  if (agent.address === "local") return askLocal(agent, round, kind, text, reply);
  let state = "발송 안 함";
  let sent: WaitResult | null = null;
  try {
    let answer: any;
    for (;;) {
      step(`${kind} 준비`);
      const status = await ready(agent, deadline);
      step(`${kind} 발송`);
      state = "결과 불명";
      const guard = status === "idle" ? ["--if", "idle"] : [];
      try {
        answer = await hc(["send", "--json", "--wait", "--timeout", secondsLeft(deadline), ...guard, "--", agent.address, text], deadline);
        break;
      } catch (e) {
        if (!(e instanceof Stop && e.exit === STATUS_MISMATCH && guard.length > 0)) throw e;
        state = "발송 안 함";
        step(`${kind}: 입력 직전에 탭이 작업을 시작해 아무것도 입력하지 않았고 다시 기다림`);
      }
    }
    sent = asSent(answer, agent);
    if (sent?.reason === "not_started") throw new Stop(`${agent.role}(${agent.address})에 보낸 차례가 시작되지 않았습니다(not_started).`, "error");
    state = answer.started !== undefined && answer.status === "working" ? "발송 확인(입력 당시 탭이 작업 중)" : "발송 확인";
  } catch (e) {
    if (e instanceof Stop) state = `${state}: ${e.message}`;
    throw e;
  } finally {
    progress.deliveries.push(`${state} (${kind})`);
    log(`r${pad(round)} → ${agent.role} (${kind}, ${state})`, text);
  }
  step("응답 대기");
  await settle(agent, sent, deadline, "응답");
}

async function collect(agent: Agent, round: number, path: string, marks: string[], deadline: number): Promise<string> {
  if (!existsSync(path)) {
    await deliver(agent, round, "재요청", `[중계 안내] 방금 답변 전체를 ${path} 파일에 저장해 줘. 마지막 줄 규칙(${marks.join(", ")} 중 하나만 단독으로)도 지켜 줘.`, path, deadline);
  }
  if (!existsSync(path)) throw new Stop(`${agent.role}(${agent.address})가 ${path}를 만들지 않았습니다.`, "error");
  return readFileSync(path, "utf8");
}

type Check = (text: string, mark: string) => string | null;

async function turn(agent: Agent, round: number, body: string, marks: string[], check?: Check): Promise<Reply> {
  const path = join(dir, `r${pad(round)}-${agent.key}.md`);
  if (existsSync(path)) throw new Stop(`${path}가 이미 있습니다. 라운드 파일은 다시 쓰지 않습니다.`, "error");
  const deadline = agent.address === "local" ? Infinity : Date.now() + turnTimeout * 1000;
  Object.assign(progress, { agent: `${agent.role}(${agent.address})`, address: agent.address, round, deliveries: [], expected: path, since: Date.now() });
  const problem = (t: string) => {
    const m = lastLine(t);
    return check?.(t, m) ?? (marks.includes(m) ? null : `마지막 줄이 허용된 표시와 정확히 일치하지 않아(지금: "${m}").`);
  };
  await deliver(agent, round, "요청", `${body}\n\n${footer(agent, path, marks)}`, path, deadline);
  let text = await collect(agent, round, path, marks, deadline);
  let note = problem(text);
  if (note) {
    corrections += 1;
    const kept = path.replace(/\.md$/, ".rejected.md");
    renameSync(path, kept);
    log(`r${pad(round)} ← ${agent.role} (교정 전 원문, ${kept})`, text);
    await deliver(agent, round, "교정", `[중계 안내] ${note} 방금 답변 원문은 ${kept}에 보존했어. 고친 답변 전문을 다시 써서 ${handIn(agent, path)}\n마지막 줄에는 ${marks.join(", ")} 중 하나만 단독으로 써 줘.`, path, deadline);
    text = await collect(agent, round, path, marks, deadline);
    note = problem(text);
  }
  const reply: Reply = { agent, round, path, text, mark: lastLine(text) };
  log(`r${pad(round)} ← ${agent.role} (${reply.mark})`, text);
  last.set(agent.key, reply);
  if (note) throw new Stop(`${agent.role}의 답변이 교정 요청 뒤에도 규칙과 맞지 않습니다(${path}): ${note}`, "needs_user");
  if (reply.mark === NEEDS_USER) throw new Stop(`${agent.role}가 사용자 판단이 필요하다고 답했습니다: ${path}`, "needs_user");
  return reply;
}

function quote(r: Reply, ask: string): string {
  const who = r.agent.role;
  if (r.text.length <= inlineLimit) {
    return `[중계 안내] 아래는 ${who}의 직전 답변 원문 전체야. 중계자는 고치거나 줄이지 않았어.
===== ${who} 답변 원문 시작 =====
${r.text}
===== ${who} 답변 원문 끝 =====
${ask}`;
  }
  return `[중계 안내] ${who}의 직전 답변 원문 전체(${r.text.length}자)는 아래 파일에 있어. 중계자는 고치거나 줄이지 않았어. 답하기 전에 반드시 이 파일 전체를 처음부터 끝까지 읽어 줘.
===== ${who} 답변 원문: ${r.path} =====
${ask}`;
}

const NO_SIDE_CHANNEL = "- hc send로 다른 터미널에 보고하거나 다른 에이전트를 띄우지 마. 답은 지정한 파일과 이 화면에만 써.";
const briefOf = (me: Agent) => (me.brief ? `\n너에게만 주는 추가 지시:\n${me.brief}` : "");

function debateRules(me: Agent, other: Agent) {
  return `[핑퐁 규칙 - 토론·합의] 너는 "${me.role}"이고 "${other.role}"와 대등하게 토론해서 하나의 최종안에 합의하는 것이 목표야. 중계자가 양쪽 답변 원문을 그대로 전달해.
공통 원칙:
- 상대방의 의견을 독립적이고 비판적으로 검토한다.
- 동의하는 부분, 반론, 놓친 점, 개선안 등을 자유롭게 제시한다.
- 무조건 동의하거나 억지로 반론을 만들지 않는다.
- 더 나은 의견이 나오면 자신의 기존 입장을 수정할 수 있다.
- 서로 동일한 최종안에 동의하고 추가로 개선할 부분이 없을 때 합의한다.
마지막 줄 표시:
- [계속]: 아직 논의할 점이 있다.
- [최종안]: 합의할 최종안을 제시한다. 답변 안에 "## 최종안" 제목을 두고 그 아래에 최종안 전문을 쓴다. 다른 답변을 가리키지 말고 그 자체로 완결되게 쓴다. 코드 블록(\`\`\`) 안의 "## 최종안"은 예시로 보고 제안으로 세지 않는다.
- [수락]: 상대의 직전 [최종안]을 한 글자도 고치지 않고 조건 없이 받아들인다. 이때 답변 전체는 [수락] 한 줄뿐이어야 한다. 근거나 이견은 그 전에 [계속]으로 논의하고, 고칠 점이 있으면 고친 최종안 전문과 [최종안]으로 답한다.
- ${NEEDS_USER}: 사용자만 정할 수 있는 문제가 있어 멈춰야 한다. 그 이유를 쓴다.
${NO_SIDE_CHANNEL}${briefOf(me)}`;
}

function directorRules(me: Agent, other: Agent) {
  return `[핑퐁 규칙 - 지시·피드백] 너는 "${me.role}"(지시·피드백)이고 "${other.role}"(실행)가 작업해. 중계자가 양쪽 답변 원문을 그대로 전달해.
- 사용자의 목표를 바탕으로 실행자에게 줄 지시문을 쓴다. 첫 지시문에는 완료 기준을 분명히 적는다.
- 실행자의 보고를 받으면 보고 내용과 실제 결과물(${workDir})을 직접 검토한다. 결과물을 직접 만들거나 고치지 않는다(파일 읽기와 검증용 실행은 된다).
- 부족한 부분이 있으면 피드백과 추가 지시문을 쓴다. 완료 여부는 너만 판단한다.
마지막 줄 표시:
- [지시]: 실행자에게 보낼 지시문·피드백이다.
- [완료]: 최초 목표와 완료 기준이 모두 충족됐다. 이 답변은 완료 보고로 쓴다(기준별 충족 근거, 결과물 위치). 실행 보고를 검토한 뒤에만 쓸 수 있다(첫 답변은 [지시] 또는 [사용자 판단 필요]).
- ${NEEDS_USER}: 사용자만 정할 수 있는 문제가 있어 멈춰야 한다. 그 이유를 쓴다.
${NO_SIDE_CHANNEL}${briefOf(me)}`;
}

function executorRules(me: Agent, other: Agent) {
  return `[핑퐁 규칙 - 실행] 너는 "${me.role}"(실행)이고 "${other.role}"(지시·피드백)의 지시문에 따라 작업해. 중계자가 양쪽 답변 원문을 그대로 전달해. 파일은 ${workDir} 폴더 안에서만 만들고 고친다.
- 작업 후 보고서에 작업 내용, 결과물 위치, 검증 결과(실행한 명령과 그 결과), 문제점과 남은 일을 정리한다.
마지막 줄 표시:
- [보고]: 이번 지시에 대한 결과 보고다.
- ${NEEDS_USER}: 사용자만 정할 수 있는 문제가 있어 멈춰야 한다. 그 이유를 쓴다.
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
    return !fence && /^#{1,6}\s*최종안\s*$/.test(l.trim());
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
  if (r.mark === "[최종안]") {
    return own
      ? { agreed: null, pending: { by: r.agent, path: r.path, text: own }, note: "" }
      : { agreed: null, pending: null, note: `${who}가 [최종안]을 표시했지만 "## 최종안" 아래 전문이 없어서 최종안으로 보지 않았어.` };
  }
  if (r.mark !== "[수락]") return { agreed: null, pending: null, note: "" };
  if (pending === null || pending.by.key === r.agent.key) {
    return { agreed: null, pending: null, note: `${who}가 [수락]을 표시했지만 수락할 상대의 직전 [최종안]이 없어서 합의로 보지 않았어.` };
  }
  return { agreed: pending, pending: null, note: "" };
}

const bareAccept: Check = (text, mark) =>
  mark === "[수락]" && text.replace(/\r\n?/g, "\n").trim() !== "[수락]"
    ? "[수락]은 상대의 직전 최종안을 조건 없이 받아들일 때 [수락] 한 줄로만 써야 해. 근거나 이견이 있으면 [계속], 고칠 점이 있으면 고친 최종안 전문과 [최종안]으로 다시 답해 줘."
    : null;
const noEarlyDone: Check = (_text, mark) =>
  mark === "[완료]" ? "아직 실행 보고가 없어서 [완료]할 수 없어. 실행자에게 줄 첫 지시문 전문을 다시 써 줘." : null;
let openFinal: Final | null = null;

interface Result {
  outcome: Outcome;
  rounds: number;
  reason?: string;
  agreed?: { final: Final; accept: Reply };
  done?: Reply;
}

async function debate(a: Agent, b: Agent): Promise<Result> {
  let r = await turn(a, 1, `${debateRules(a, b)}\n\n주제: ${subject}\n\n주제에 대한 너의 최초 의견을 써 줘.`, MARKS.debate, bareAccept);
  let verdict = judge(r, null);
  openFinal = verdict.pending;
  for (let i = 2; i <= maxRounds * 2; i++) {
    const to = i % 2 === 0 ? b : a;
    const intro = i === 2 ? `${debateRules(b, a)}\n\n주제: ${subject}\n\n` : "";
    const note = verdict.note ? `[중계 안내] ${verdict.note}\n\n` : "";
    r = await turn(to, Math.ceil(i / 2), intro + note + quote(r, "라고 하는데 어떻게 생각해?"), MARKS.debate, bareAccept);
    verdict = judge(r, verdict.pending);
    if (verdict.agreed) return { outcome: "agreed", rounds: r.round, agreed: { final: verdict.agreed, accept: r } };
    openFinal = verdict.pending;
  }
  return { outcome: "max_rounds", rounds: maxRounds, reason: `최대 라운드(${maxRounds})에 도달했지만 합의하지 못했습니다.` };
}

async function direct(a: Agent, b: Agent): Promise<Result> {
  let order = await turn(a, 1, `${directorRules(a, b)}\n\n사용자의 목표: ${subject}\n\n실행자에게 줄 첫 지시문을 완료 기준과 함께 써 줘.`, ["[지시]", NEEDS_USER], noEarlyDone);
  for (let round = 1; ; round++) {
    if (order.mark === "[완료]") return { outcome: "done", rounds: round - 1, done: order };
    if (round > maxRounds) return { outcome: "max_rounds", rounds: maxRounds, reason: `최대 라운드(${maxRounds})에 도달했지만 지시자가 완료로 판단하지 않았습니다.` };
    const intro = round === 1 ? `${executorRules(b, a)}\n\n` : "";
    const report = await turn(b, round, intro + quote(order, "라고 지시하는데, 이 지시문대로 작업하고 결과를 보고해 줘."), MARKS.executor);
    order = await turn(a, round + 1, quote(report, "라고 보고하는데, 보고와 실제 결과물을 검토하고 피드백해 줘."), MARKS.director);
  }
}

function writeFinal(res: Result) {
  const body = res.agreed
    ? `# 최종 합의안\n\n- 주제: ${subject}\n- 제안: ${res.agreed.final.by.role} (${res.agreed.final.path})\n- 수락: ${res.agreed.accept.agent.role} (${res.agreed.accept.path})\n- 라운드: ${res.rounds}, 교정 ${corrections}회\n\n${res.agreed.final.text}\n`
    : `# 완료 보고\n\n- 목표: ${subject}\n- 완료 판단: ${res.done!.agent.role} (${res.done!.path})\n- 마지막 실행 보고: ${last.get("b")?.path ?? "없음"}\n- 결과물 폴더: ${workDir}\n- 라운드: ${res.rounds}, 교정 ${corrections}회\n\n${res.done!.text}\n`;
  writeFileSync(join(dir, "final.md"), body);
}

function writeUnfinished(res: Result, agents: Agent[]) {
  const addr = progress.address;
  const check = addr === "local"
    ? `${pendingPath}(남아 있으면 대기 중이던 요청)과 요청 파일`
    : `\`hc get --json ${addr}\`(상태), \`hc read ${addr}\`(화면), \`hc attach ${addr}\`(직접 확인)`;
  const parts = [`# 미완료: ${res.outcome}

- 사유: ${res.reason}
- ${mode === "debate" ? "주제" : "목표"}: ${subject}
- 마지막 단계: ${progress.phase} (${progress.agent}, r${pad(progress.round)})
- 전송 상태: ${deliveryText()}
- 기대한 답변 경로: ${progress.expected} (${existsSync(progress.expected) ? "있음" : "없음"})
- 그 탭 확인 방법: ${check}
- 교정 횟수: ${corrections}
- 전체 기록: ${transcript}

중계는 자동으로 다시 보내지 않았다. 전송 상태가 발송 확인이나 결과 불명이면 그 탭이 아직 작업 중일 수 있으니 화면을 확인한 뒤 다음 행동을 정한다.${res.outcome === "timeout" ? " 시간 초과는 중계만 멈춘 것이고, 기존 탭의 작업은 계속될 수 있다." : ""}

아래는 남은 쟁점과 작업을 확인하기 위한 원문이다. 중계자가 요약하거나 고치지 않았다.`];
  if (openFinal) parts.push(`## 아직 수락되지 않은 최종안 (${openFinal.by.role}, ${openFinal.path})\n\n${openFinal.text}`);
  for (const g of agents) {
    const r = last.get(g.key);
    parts.push(r ? `## ${g.role}의 마지막 답변 (${r.path})\n\n${r.text}` : `## ${g.role}의 마지막 답변\n\n없음`);
  }
  writeFileSync(join(dir, "unfinished.md"), parts.join("\n\n") + "\n");
}

const roles = mode === "debate" ? ["A", "B"] : ["지시·피드백", "실행"];
const agents: Agent[] = [];
let result: Result;
try {
  await start("a", opt.a, opt["a-role"] ?? roles[0]!, textArg(opt["a-brief"]));
  await start("b", opt.b, opt["b-role"] ?? roles[1]!, textArg(opt["b-brief"]));
  if (agents[0]!.address === agents[1]!.address) throw new Stop(`A와 B가 같은 터미널(${agents[0]!.address})입니다. 서로 다른 두 에이전트를 지정하세요.`, "error");
  writeFileSync(transcript, `# 에이전트 핑퐁 ${mode} ${stamp}\n\n- ${mode === "debate" ? "주제" : "목표"}: ${subject}\n- 최대 라운드: ${maxRounds}, 직접 전달 한도: ${inlineLimit}자\n- 작업 폴더: ${workDir}\n${agents.map((g) => `- ${g.key.toUpperCase()} ${g.role}: ${g.address}${g.started ? " (new)" : ""}`).join("\n")}\n`);
  result = mode === "debate" ? await debate(agents[0]!, agents[1]!) : await direct(agents[0]!, agents[1]!);
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  result = { outcome: e.outcome, rounds: Math.max(0, ...[...last.values()].map((r) => r.round)), reason: e.message };
}
const success = result.outcome === "agreed" || result.outcome === "done";
if (existsSync(transcript)) {
  appendFileSync(transcript, `\n---\n결과: ${result.outcome}${result.reason ? ` (${result.reason})` : ""}, 교정 ${corrections}회\n`);
  if (success) writeFinal(result);
  else writeUnfinished(result, agents);
}
const cleanup: { address: string; kill: string; rm: string }[] = [];
if (opt.close) {
  const attempt = (cmd: string, address: string) => hc([cmd, "--json", "--", address], Date.now() + startTimeout * 1000)
    .then(() => "ok", (e: unknown) => (e instanceof Stop ? `실패: ${e.message}` : Promise.reject(e)));
  for (const g of agents.filter((x) => x.started)) {
    const kill = await attempt("kill", g.address);
    const rm = await attempt("rm", g.address);
    cleanup.push({ address: g.address, kill, rm });
    if (kill !== "ok" || rm !== "ok") console.error(`[pingpong] ${g.address} 정리 실패 - kill: ${kill}, rm: ${rm}`);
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
