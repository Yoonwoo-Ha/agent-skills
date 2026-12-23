#!/usr/bin/env bun
/**
 * 에이전트 핸드오프 (agent-handoff-ko): two existing agent tabs pass complete replies to each other directly. The sender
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
  roles: { direct: ["지시·피드백", "실행"], debate: ["A", "B"] } as Record<Mode, [string, string]>,
  marks: { instruct: "[지시]", done: "[완료]", report: "[보고]", cont: "[계속]", final: "[최종안]", accept: "[수락]", user: "[사용자 판단 필요]" },
  finalHeading: "## 최종안",
  usage: `사용법:
  bun handoff.ts init --dir DIR --mode direct|debate --a TAB --b TAB [--max-rounds N]
  bun handoff.ts push --dir DIR --from a|b --file REPLY
  bun handoff.ts status --dir DIR
A와 B는 서로 다른 실행 중인 에이전트 탭의 주소(또는 이름)입니다. local과 new:<명령>은 거부합니다.`,
  noOverwrite: (dir: string) => `${dir}에 이미 실행 기록(run.json 또는 transcript.md)이 있습니다. 새 폴더를 주세요.`,
  badTab: (t: string) => `${t}: 기존 에이전트 탭만 참여할 수 있습니다. local과 new:<명령>은 지원하지 않습니다. 탭 주소를 주세요.`,
  notLive: (t: string) => `${t}는 실행 중인 탭이 아닙니다.`,
  shell: (t: string) => `${t}에는 에이전트가 없습니다(일반 셸).`,
  same: (t: string) => `A와 B가 같은 탭입니다(${t}).`,
  notFoundTab: (spec: string) => `${spec}: 그 주소, hc 이름, Ovis 탭 이름을 가진 실행 중인 탭이 없어 아무것도 만들지 않았습니다. hc ls --json과 hc get --json으로 확인한 뒤 주소를 주세요.`,
  ambiguousTab: (spec: string, addrs: string[]) => `${spec}: 같은 Ovis 탭 이름을 가진 탭이 여러 개라(${addrs.join(", ")}) 아무것도 만들지 않았습니다. 주소를 주세요.`,
  lsFailed: "hc ls --json이 실패해 Ovis 탭 이름을 찾지 못했습니다. 아무것도 만들지 않았습니다.",
  meta: (key: string, s: Side) => `- ${key.toUpperCase()} ${s.role}: ${s.address} (앱 ${s.app ?? "?"}, Ovis 탭 ${s.tab ?? "없음"}, 작업공간 ${s.workspace ?? "없음"}, cwd ${s.cwd ?? "?"}, created_ms ${s.createdMs ?? "?"})`,
  warnCwd: (a: string, b: string) => `경고: 두 탭의 작업 폴더가 다릅니다(A ${a}, B ${b}). 두 탭 모두 실행 폴더와 작업 결과를 읽을 수 있는지 확인하세요.`,
  warnWorkspace: (a: string, b: string) => `경고: 두 탭의 Ovis 작업공간이 다릅니다(A ${a}, B ${b}).`,
  warnGit: (dir: string) => `경고: ${dir}는 git 작업 트리 안에 있고 무시 대상이 아닙니다. 실행 폴더는 저장소 밖에 두거나 그 폴더(예: .handoff/)를 .gitignore에 추가하세요. 아무것도 바꾸지 않았습니다.`,
  noRun: (dir: string) => `${dir}에 핸드오프 실행(run.json)이 없습니다. init으로 만드세요.`,
  ended: (outcome: string) => `이 실행은 이미 끝났습니다(${outcome}). 아무것도 보내지 않았습니다.`,
  notTurn: (side: string, round: number) => `이쪽 차례가 아닙니다. 다음은 ${side.toUpperCase()}의 ${round}라운드 전송입니다.`,
  noFile: (f: string) => `${f}는 파일이 아닙니다.`,
  empty: (f: string) => `${f}가 비어 있습니다.`,
  badMark: (m: string, allowed: string[]) => `마지막 줄은 ${allowed.join(", ")} 중 하나만 단독으로 써야 합니다(지금: "${m}").`,
  firstDone: (done: string) => `지시·피드백의 첫 답변은 ${done}일 수 없습니다. 먼저 실행 보고를 검토하세요.`,
  acceptAlone: (accept: string) => `${accept}는 답변 전체가 그 한 줄뿐이어야 합니다. 논의는 [계속]으로 먼저 하거나, 고친 최종안 전문을 다시 보내세요.`,
  acceptNoFinal: (accept: string, final: string) => `${accept}는 상대의 직전 답변이 ${final}일 때만 쓸 수 있습니다.`,
  finalNoHeading: (heading: string) => `최종안에는 코드 블록 밖에 "${heading}" 제목과 그 아래 최종안 전문이 있어야 합니다.`,
  overLimit: (round: number, max: number) => `${round}라운드는 한도(${max})를 넘습니다. 실행을 끝내거나 사용자에게 물으세요.`,
  self: (t: string) => `${t}는 이 명령을 실행한 자기 터미널입니다. 상대는 다른 탭이어야 합니다.`,
  inProgress: (pid: string) => `이 라운드·이쪽의 전송이 이미 진행 중입니다(pid ${pid}). 아무것도 보내지 않았습니다.`,
  interrupted: (lock: string) => `이 라운드·이쪽의 이전 전송이 중간에 끊겼습니다(${lock}). 도착했는지 알 수 없으니 먼저 상대 탭(hc read)과 delivery.log를 확인하세요.`,
  notSent: (why: string) => `전달하지 못했습니다: ${why}. 상대 탭에는 아무것도 입력하지 않았으니, 문제를 해결한 뒤 다시 push하세요.`,
  unknown: (why: string) => `전달 결과 불명: ${why}. 도착했을 수도 있으며 자동으로 다시 보내지 않습니다. hc read로 상대 탭을 확인하세요.`,
  sent: (to: string) => `${to}에 전달했습니다. 이제 턴을 끝내세요.`,
  none: "없음",
  endedRun: (outcome: string, file: string | null, to: string) => `실행이 끝났습니다: ${outcome}${file ? `(${file})` : ""}. 종료 알림을 ${to}에 전달했습니다. 턴을 끝내고 사용자에게 보고하세요.`,
  noticeFailed: (outcome: string, file: string | null, why: string) => `실행이 끝났고(${outcome}${file ? `, ${file}` : ""}) 결과는 그대로 남아 있습니다. 상대 탭에 종료 알림을 전달하지 못했습니다: ${why}. 상대 탭이 알림을 받지 못했다고 사용자에게 알리세요.`,
  noticeUnknown: (outcome: string, why: string) => `실행이 끝났고(${outcome}) 결과는 그대로 남아 있습니다. 종료 알림이 도착했는지 알 수 없습니다: ${why}. 다시 보내지 않으니 hc read로 상대 탭을 확인하고 사용자에게 알리세요.`,
  why: {
    blocked: (t: string) => `${t}가 사람의 승인이나 답을 기다리는 중`, error: (t: string) => `${t}가 오류를 보고함`,
    notLive: (t: string) => `${t}가 더 이상 실행 중이 아님`, shell: (t: string) => `${t}에 에이전트가 없음(일반 셸)`,
    exited: (t: string) => `${t}가 종료됨`, hcFailed: (cmd: string) => `hc ${cmd} 실패`,
    replaced: (t: string, was: number, now: string) => `${t}가 다른 터미널로 바뀜(created_ms ${was} → ${now}, 주소 재사용)`,
    agentChanged: (t: string, was: string, now: string) => `${t}의 에이전트가 바뀜(${was} → ${now})`,
    interrupted: "push가 신호로 중단됨",
    sendFailed: (code: number) => `hc send가 종료 코드 ${code} 또는 읽을 수 없는 응답으로 끝남`,
  },
  tags: { sent: "발송 확인", unknown: "결과 불명", ended: "종료", noticeSent: "종료 알림 발송 확인", noticeNotSent: "종료 알림 발송 안 함", noticeUnknown: "종료 알림 결과 불명" },
  log: {
    waiting: "상대 탭이 작업 중이라 기다림", segment: (s: string) => `대기 구간 끝(상태: ${s})`,
    raceAfterWait: "경합: 대기가 끝난 직후 상대 탭이 다시 작업 중이라 다시 기다림",
    raceAtSend: "경합: 입력 직전에 상대 탭이 작업을 시작함(status_mismatch). 아무것도 입력하지 않았고 다시 기다림",
    sendIdle: "상태 idle: --if idle로 전송", sendOther: (s: string) => `전송 직전 상태 ${s}를 다시 확인함: 조건 없이 전송`,
    sent: (met: string) => `${T.tags.sent}(입력 당시 상태: ${met})`, unknown: (why: string) => `${T.tags.unknown}: ${why}`,
    notSent: (why: string) => `발송 안 함: ${why}`, ended: (outcome: string) => `${T.tags.ended}: ${outcome}`,
    noticeSent: (met: string) => `${T.tags.noticeSent}(입력 당시 상태: ${met})`,
    noticeNotSent: (why: string) => `${T.tags.noticeNotSent}: ${why}`, noticeUnknown: (why: string) => `${T.tags.noticeUnknown}: ${why}`,
    tabRenamed: (was: string | null, now: string | null) => `경고: Ovis 탭 이름이 바뀜(${was ?? "없음"} → ${now ?? "없음"}). 같은 터미널과 에이전트라 계속 전송`,
  },
  transcriptHead: (mode: Mode, a: Side, b: Side, max: number, warnings: string[]) => `# 에이전트 핸드오프 ${mode}\n\n${T.meta("a", a)}\n${T.meta("b", b)}\n- 최대 라운드: ${max}\n${warnings.map((w) => `- ${w}\n`).join("")}`,
  delivery: (state: string) => `- 전송 상태: ${state}`,
  common: `- 아래 push 명령으로만 보낸다. hc send를 직접 쓰거나 다른 에이전트를 띄우지 않는다.
- 모든 작업·검증·백그라운드 실행이 끝난 뒤에 최종 답변을 파일에 한 번에 저장한다. 초안이나 확인하지 않은 보고를 먼저 쓰지 않는다.`,
  rules: {
    directA: (me: string, other: string) => `[핸드오프 규칙 - 지시·피드백] 너는 "${me}"(지시·피드백)이고 "${other}"(실행)가 작업해. 두 탭이 답변 전문을 서로 직접 넘긴다.
- 사용자의 목표를 바탕으로 실행자에게 줄 지시문을 쓴다. 첫 지시문에는 완료 기준을 분명히 적는다.
- 보고를 받으면 보고 내용과 실제 결과물을 직접 검토한다. 결과물을 직접 만들거나 고치지 않는다.
- 진행 중이거나 미확인인 항목이 남아 있거나, 보고가 실제 결과물·검증 출력과 맞지 않으면 [완료]를 내리지 말고 추가 [지시]를 보낸다.
마지막 줄 표시: [지시] 지시문·피드백, [완료] 모든 완료 기준 충족(완료 보고, 실행 보고를 검토한 뒤에만), [사용자 판단 필요] 사용자만 정할 수 있어 멈춰야 함.`,
    directB: (me: string, other: string) => `[핸드오프 규칙 - 실행] 너는 "${me}"(실행)이고 "${other}"(지시·피드백)의 지시문에 따라 작업해. 두 탭이 답변 전문을 서로 직접 넘긴다.
- 작업 후 보고서에 작업 내용, 결과물 위치, 검증 결과(실행한 명령과 그 결과), 문제점과 남은 일을 정리한다.
- 끝나지 않았거나 확인하지 못한 검증은 충족으로 보고하지 말고 미확인으로 적는다. 진행이 막혀 사용자 판단이 필요하면 [사용자 판단 필요]를 쓴다.
마지막 줄 표시: [보고] 결과 보고, [사용자 판단 필요] 사용자만 정할 수 있어 멈춰야 함.`,
    debate: (me: string, other: string) => `[핸드오프 규칙 - 토론·합의] 너는 "${me}"이고 "${other}"와 대등하게 토론해서 하나의 최종안에 합의하는 것이 목표야. 두 탭이 답변 전문을 서로 직접 넘긴다.
- 상대 의견을 독립적이고 비판적으로 검토하고 동의, 반론, 놓친 점을 제시한다. 무조건 동의하거나 억지로 반론을 만들지 않는다. 더 나은 의견이 나오면 입장을 바꾼다.
마지막 줄 표시: [계속] 더 논의할 점이 있음, [최종안] 최종안 제시("## 최종안" 제목 아래 전문, 코드 블록 안이면 예시일 뿐), [수락] 상대의 직전 [최종안]을 그대로 받아들임(답변 전체가 그 한 줄), [사용자 판단 필요] 사용자만 정할 수 있어 멈춰야 함.`,
  },
  message: (mode: Mode, round: number, from: Side, record: string, rules: string, marks: string[], suggest: string, push: string, transcript: string) => `[에이전트 핸드오프 - ${mode === "direct" ? "지시·실행" : "토론·합의"}] ${round}라운드: ${from.role}의 답변 원문 전체는 아래 파일에 있어. 고치거나 줄이지 않았어. 답하기 전에 이 파일 전체를 처음부터 끝까지 읽어 줘.
===== ${from.role} 답변 원문: ${record} =====
${rules ? `\n${rules}\n` : ""}
[핸드오프 안내]
- 최종 답변을 파일에 저장해 줘(권장 경로: ${suggest}). 마지막 줄에는 ${marks.join(", ")} 중 하나만 단독으로 써 줘.
- 그다음 이 명령으로 보내고 턴을 끝내: ${push}
  상대 탭이 작업 중이면 기다렸다가 전달한 뒤 끝나.
- 지금까지의 전체 기록: ${transcript}`,
  endedMessage: (mode: Mode, round: number, from: Side, outcome: string, record: string, finalFile: string | null, result: string, transcript: string) => `[에이전트 핸드오프 - ${mode === "direct" ? "지시·실행" : "토론·합의"} - 종료] ${round}라운드: ${from.role}가 실행을 끝냈어(${outcome}). 요청이 아니라 종료 알림이야.
- 종료 답변 원문(고치지 않음): ${record}
- 결과: ${result}${finalFile ? `\n- 최종 문서: ${finalFile}` : ""}
- 전체 기록: ${transcript}
실행이 끝났으니 push로 답장하지 마. ${outcome === "needs_user" ? "임의로 작업을 이어 가지 말고 사용자에게 판단을 요청해 줘." : "결과를 확인해 사용자에게 보고하거나, 사용자가 요청한 다음 단계로 진행해 줘."}`,
  brief: (rules: string, suggest: string, push: string, marks: string[], first: string) => `${rules}

[핸드오프 안내]
- 네가 먼저 시작해. ${first}
- 파일에 저장해 줘(권장 경로: ${suggest}). 마지막 줄에는 ${marks.join(", ")} 중 하나만 단독으로 써 줘.
- 그다음 이 명령으로 보내고 턴을 끝내: ${push}`,
  firstDirect: "사용자의 목표를 바탕으로 실행자에게 줄 첫 지시문을 완료 기준과 함께 써.",
  firstDebate: "사용자가 준 주제에 대한 첫 의견을 써.",
  status: {
    run: (mode: Mode, a: Side, b: Side, max: number) => `실행: ${mode}, A ${a.role} ${a.address}, B ${b.role} ${b.address}, 최대 라운드 ${max}`,
    ended: (outcome: string, at: string) => `상태: 끝남(${outcome}, ${at})`,
    next: (side: string, round: number, role: string) => `상태: ${side.toUpperCase()}(${role})의 ${round}라운드 전송 대기`,
    inProgress: (lock: string, pid: string) => `상태: 전송 진행 중: ${lock}(pid ${pid})`,
    interrupted: (lock: string) => `상태: 끊긴 전송: ${lock}(무엇보다 먼저 상대 탭을 확인하세요)`,
    unknown: (record: string) => `상태: 전달 결과 불명: ${record}(hc read로 상대 탭을 확인하세요)`,
    noticeFailed: (tag: string) => `종료 알림: 전달 못 함(${tag}). 결과는 유효하니 상대 탭이 알림을 받지 못했다고 사용자에게 알리세요`,
    noticeUnknown: (tag: string) => `종료 알림: 결과 불명(${tag}). 다시 보내지 않으니 hc read로 상대 탭을 확인하세요`,
    noticeProgress: (tag: string, pid: string) => `종료 알림: 전달 중(${tag}, pid ${pid})`,
    noticeInterrupted: (tag: string) => `종료 알림: 중간에 끊김(${tag}). 상대 탭을 확인하고 사용자에게 알리세요`,
    lastLog: "마지막 전송 기록:",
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
