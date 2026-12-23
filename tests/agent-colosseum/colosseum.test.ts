import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BIN = resolve(import.meta.dir, "../agent-handoff/bin");
const SCRIPT = resolve(import.meta.dir, "../../skills/agent-colosseum-ko/colosseum.ts");
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

type Role = "requester" | "moderator" | "a" | "b";
const TAB: Record<Role, string> = { requester: "t1", moderator: "t2", a: "t3", b: "t4" };
interface Tab { address: string; app?: string | null; status?: string; send?: "error" | null; createdMs?: number }

const BRIEF = "## 질문\nA와 B 중 무엇이 맞는가?\n## 배경 사실\n없음\n## 자료\n없음\n## 제약\n없음\n";
const PLAN = "## 합의안\nA를 쓴다";
const CONCLUSION = "## 요약\nA가 맞다\n## 합의한 것\nA\n";
const issues = (...rows: [number, "열림" | "닫힘"][]) => rows.map(([id, state]) => `- [${state}] 쟁점 ${id}: 제목 ${id}`).join("\n");
const stances = (...rows: [number, "유지" | "수정" | "인정"][]) => rows.map(([id, stance]) => `- 쟁점 ${id}: ${stance}\n근거`).join("\n");

function setup(change: Partial<Record<Role, Partial<Tab>>> = {}, folder = "run") {
  const root = mkdtempSync(join(tmpdir(), "colosseum-test-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const tabs = (Object.keys(TAB) as Role[]).map((r) => ({ address: TAB[r], status: "idle", createdMs: 1, ...change[r] }));
  writeFileSync(join(root, "state.json"), JSON.stringify({ tabs: [...tabs, { address: "t5", app: null, status: "idle" }] }));
  writeFileSync(join(root, "brief.md"), BRIEF);
  return { root, dir: join(root, folder) };
}
const env = (root: string, self: string) => ({ ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: self });
function patch(root: string, role: Role, change: Partial<Tab>) {
  expect(Bun.spawnSync([join(BIN, "hc"), "mock-set", TAB[role], JSON.stringify(change)], { env: env(root, "") }).exitCode).toBe(0);
}
/** Polls observable state; the test's own timeout bounds it. */
async function until(ready: () => boolean) {
  while (!ready()) await Bun.sleep(5);
}
const spawn = (root: string, args: string[], self: string) => Bun.spawn([process.execPath, SCRIPT, ...args], { env: env(root, self), stdout: "pipe", stderr: "pipe" });
async function run(root: string, args: string[], self = TAB.requester) {
  const p = spawn(root, args, self);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
const startArgs = (root: string, dir: string, more: string[] = []) => ["start", "--dir", dir, "--brief", join(root, "brief.md"), "--moderator", "t2", "--debaters", "t3,t4", ...more];
const start = (root: string, dir: string, more: string[] = []) => run(root, startArgs(root, dir, more));
const step = (dir: string) => JSON.parse(readFileSync(join(dir, "steps", readdirSync(join(dir, "steps")).filter((f) => f.endsWith(".json")).sort().at(-1)!), "utf8"));
function submitArgs(root: string, dir: string, role: Role, text: string, more: string[] = [], n: number = step(dir).n) {
  const file = join(root, `${crypto.randomUUID()}.md`);
  writeFileSync(file, text);
  return ["submit", "--dir", dir, "--step", String(n), "--from", role, "--file", file, ...more];
}
const submit = (root: string, dir: string, role: Role, text: string, more: string[] = []) => run(root, submitArgs(root, dir, role, text, more), TAB[role]);
const rule = (root: string, dir: string, decision: string, text = "정리") => submit(root, dir, "moderator", text, ["--decision", decision]);
async function both(root: string, dir: string, a: string, b = a) {
  for (const [role, text] of [["a", a], ["b", b]] as const) expect((await submit(root, dir, role, text)).code).toBe(0);
}
/** Runs up to the first round with issues 1 and 2 open. */
async function toRound(root: string, dir: string, more: string[] = []) {
  expect((await start(root, dir, more)).code).toBe(0);
  expect((await rule(root, dir, "start")).code).toBe(0);
  await both(root, dir, "의견");
  expect((await rule(root, dir, "continue", issues([1, "열림"], [2, "열림"]))).code).toBe(0);
}
const sent = (root: string) => (existsSync(join(root, "sent.log")) ? readFileSync(join(root, "sent.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { to: string; text: string }) : []);
const to = (root: string, role: Role) => sent(root).filter((m) => m.to === TAB[role]).map((m) => m.text);
const delivery = (dir: string, key: string) => {
  const file = join(dir, "delivery", `${key}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).state as string) : null;
};
const result = (dir: string) => JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
const KEEP = stances([1, "유지"], [2, "유지"]);
const OPEN = issues([1, "열림"], [2, "열림"]);

test("a full debate: independent opinions, rounds until every issue is conceded, a final attack, and one result message", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  expect([to(root, "requester").length, to(root, "a").length, to(root, "b").length]).toEqual([0, 2, 2]);
  expect(to(root, "a")[0]).not.toContain(join(dir, "shared"));
  await both(root, dir, KEEP, stances([1, "유지"], [2, "인정"]));
  expect((await rule(root, dir, "continue", issues([1, "열림"], [2, "닫힘"]))).code).toBe(0);
  expect([step(dir).round, step(dir).issues.map((i: { open: boolean }) => i.open)]).toEqual([2, [true, false]]);
  const message = to(root, "a").at(-1)!;
  expect(["04-a", "04-b", "05-moderator"].map((f) => message.includes(join(dir, "shared", `${f}.md`)))).toEqual([true, true, true]);
  await both(root, dir, stances([1, "인정"]), stances([1, "수정"]));
  expect((await rule(root, dir, "agreed", `${issues([1, "닫힘"], [2, "닫힘"])}\n${PLAN}`)).code).toBe(0);
  expect(step(dir).kind).toBe("attack");
  await both(root, dir, "약점 없음");
  const last = await rule(root, dir, "agreed", issues([1, "닫힘"], [2, "닫힘"]));
  expect([last.code, step(dir).kind, last.out.includes(`--step ${step(dir).n} --from moderator`)]).toEqual([0, "conclusion", true]);
  expect(to(root, "requester").length).toBe(0);
  expect((await submit(root, dir, "moderator", CONCLUSION)).code).toBe(0);
  expect(readFileSync(join(dir, "final.md"), "utf8")).toBe(CONCLUSION);
  expect([result(dir).outcome, result(dir).rounds]).toEqual(["agreed", 2]);
  const notice = to(root, "requester");
  expect([notice.length, notice[0]!.includes("A가 맞다"), notice[0]!.includes(join(dir, "final.md")), notice[0]!.includes("submit")]).toEqual([1, true, true, false]);
  expect((await run(root, submitArgs(root, dir, "moderator", CONCLUSION), "t2")).code).toBe(65);
});

test("start refuses a brief without its headings, repeated tabs, shells and unknown tabs, and creates nothing", async () => {
  const { root, dir } = setup();
  for (const [args, code] of [
    [["--debaters", "t3,t3"], 65], [["--debaters", "t3,t2"], 65], [["--debaters", "t3,t1"], 65], [["--debaters", "t3,t5"], 65],
    [["--debaters", "t3,t8"], 65], [["--debaters", "t3"], 64], [["--max-rounds", "0"], 64], [["--requester", "t4"], 65],
  ] as const) expect([args, (await start(root, dir, [...args])).code, existsSync(dir)]).toEqual([args, code, false]);
  expect((await run(root, startArgs(root, dir), "")).code).toBe(64);
  writeFileSync(join(root, "brief.md"), BRIEF.replace("## 제약\n없음\n", "```\n## 제약\n없음\n```\n"));
  expect([(await start(root, dir)).code, existsSync(dir), sent(root).length]).toEqual([65, false, 0]);
});

test("a returned brief goes back to the requester, and only the corrected one reaches the debaters", async () => {
  const { root, dir } = setup();
  await start(root, dir);
  expect((await rule(root, dir, "return", "질문이 기울었다")).code).toBe(0);
  expect([to(root, "requester").length, to(root, "a").length]).toEqual([1, 0]);
  expect((await submit(root, dir, "requester", "제목 없음")).code).toBe(65);
  expect((await submit(root, dir, "requester", `${BRIEF}\n고침`)).code).toBe(0);
  expect((await rule(root, dir, "start")).code).toBe(0);
  const brief = step(dir).brief as string;
  expect([to(root, "a")[0]!.includes(brief), readFileSync(brief, "utf8").includes("고침")]).toEqual([true, true]);
});

test("a debater must take one position on every open issue", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  for (const text of ["답", stances([1, "유지"]), "```\n" + KEEP + "\n```", `${KEEP}\n${stances([1, "인정"])}`]) {
    expect([text, (await submit(root, dir, "a", text)).code, existsSync(join(dir, "raw", "04-a.json"))]).toEqual([text, 65, false]);
  }
  expect((await submit(root, dir, "a", KEEP)).code).toBe(0);
  expect((await submit(root, dir, "a", KEEP)).code).toBe(65);
});

test("the moderator cannot drop, repeat or close issues nobody conceded, or end while one is open", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  await both(root, dir, stances([1, "인정"], [2, "수정"]), stances([1, "유지"], [2, "수정"]));
  for (const [decision, text] of [
    ["continue", issues([1, "열림"])], ["continue", issues([1, "열림"], [1, "열림"], [2, "열림"])], ["continue", issues([1, "닫힘"], [2, "닫힘"])],
    ["agreed", `${issues([1, "닫힘"], [2, "열림"])}\n${PLAN}`], ["limit", OPEN], ["start", OPEN], ["end", OPEN], ["continue", issues([1, "닫힘"], [2, "열림"], [3, "닫힘"])],
  ] as const) expect([decision, text, (await rule(root, dir, decision, text)).code]).toEqual([decision, text, 65]);
  expect((await submit(root, dir, "moderator", OPEN)).code).toBe(65);
  expect((await rule(root, dir, "continue", issues([1, "닫힘"], [2, "열림"], [3, "열림"]))).code).toBe(0);
  await both(root, dir, stances([2, "인정"], [3, "인정"]));
  expect((await rule(root, dir, "agreed", issues([1, "닫힘"], [2, "닫힘"], [3, "닫힘"]))).code).toBe(65);
  expect(step(dir).kind).toBe("review");
});

test("two rounds in a row without progress end in deadlock; progress in between starts the count again", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  for (const [decision, kind] of [["stalled", "round"], ["continue", "round"], ["stalled", "round"], ["stalled", "conclusion"]] as const) {
    await both(root, dir, KEEP);
    expect((await rule(root, dir, decision, OPEN)).code).toBe(0);
    expect(step(dir).kind).toBe(kind);
  }
  expect((await submit(root, dir, "moderator", "요약 없음")).code).toBe(65);
  expect((await submit(root, dir, "moderator", CONCLUSION)).code).toBe(0);
  expect([result(dir).outcome, to(root, "requester")[0]!.includes("쟁점 2: 제목 2")]).toEqual(["deadlock", true]);
});

test("at the round limit only the person can add rounds; otherwise the debate ends with the issues left open", async () => {
  const { root, dir } = setup();
  await toRound(root, dir, ["--max-rounds", "1"]);
  await both(root, dir, KEEP);
  for (const decision of ["continue", "stalled"]) expect((await rule(root, dir, decision, OPEN)).code).toBe(65);
  expect((await rule(root, dir, "ask", OPEN)).code).toBe(0);
  expect([step(dir).kind, to(root, "requester").length]).toEqual(["ask", 1]);
  expect((await submit(root, dir, "requester", "한 번 더", ["--rounds", "0"])).code).toBe(65);
  expect((await submit(root, dir, "requester", "한 번 더", ["--rounds", "1"])).code).toBe(0);
  expect((await rule(root, dir, "continue", OPEN)).code).toBe(0);
  expect([step(dir).round, step(dir).max]).toEqual([2, 2]);
  await both(root, dir, KEEP);
  expect((await rule(root, dir, "limit", OPEN)).code).toBe(0);
  expect((await submit(root, dir, "moderator", CONCLUSION)).code).toBe(0);
  expect(result(dir).outcome).toBe("limit");
});

for (const [name, list, open] of [["with an issue left open", issues([1, "닫힘"], [2, "열림"]), 1], ["with every issue settled", issues([1, "닫힘"], [2, "닫힘"]), 0]] as const) {
  test(`the person can end the debate early ${name}, and the result does not call it an agreement`, async () => {
    const { root, dir } = setup();
    await toRound(root, dir);
    await both(root, dir, KEEP);
    await rule(root, dir, "ask", OPEN);
    await submit(root, dir, "requester", "여기서 끝낸다");
    expect((await rule(root, dir, "end", list)).code).toBe(0);
    expect((await submit(root, dir, "moderator", CONCLUSION)).code).toBe(0);
    expect([result(dir).outcome, result(dir).issues.filter((i: { open: boolean }) => i.open).length]).toEqual(["ended", open]);
    const notice = to(root, "requester").at(-1)!;
    expect([notice.includes("사용자 종료"), notice.includes("쟁점 2: 제목 2")]).toEqual([true, open === 1]);
  });
}

test("a run whose start was interrupted is refused by every command, and start never builds on leftovers", async () => {
  const { root, dir } = setup();
  await start(root, dir);
  const first = join(dir, "steps", "01.json");
  const args = submitArgs(root, dir, "moderator", "확인", ["--decision", "start"]);
  for (const break_ of [() => rmSync(first), () => writeFileSync(first, ""), () => writeFileSync(first, '{"n": 1,')]) {
    break_();
    for (const command of [["status", "--dir", dir], ["resend", "--dir", dir], ["stop", "--dir", dir], args]) expect([command[0], (await run(root, command, "")).code]).toEqual([command[0], 65]);
  }
  rmSync(join(dir, "run.json"));
  expect([(await start(root, dir)).code, existsSync(join(dir, "run.json")), sent(root).length]).toEqual([65, false, 1]);
});

test("a person's decision may close an issue, and later rounds still show it", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  await both(root, dir, KEEP);
  await rule(root, dir, "ask", OPEN);
  await submit(root, dir, "requester", "비용을 우선한다");
  const answered = join(dir, "shared", "06-requester.md");
  expect(to(root, "moderator").at(-1)).toContain(answered);
  expect((await rule(root, dir, "continue", issues([1, "닫힘"], [2, "열림"]))).code).toBe(0);
  expect(to(root, "b").at(-1)).toContain(answered);
});

test("an attack that breaks the agreed plan reopens the debate", async () => {
  const { root, dir } = setup();
  await start(root, dir);
  await rule(root, dir, "start");
  await both(root, dir, "같은 의견");
  expect((await rule(root, dir, "agreed", PLAN)).code).toBe(0);
  await both(root, dir, "전제가 틀렸다");
  expect((await rule(root, dir, "continue", "쟁점 없음")).code).toBe(65);
  expect((await rule(root, dir, "continue", issues([1, "열림"]))).code).toBe(0);
  expect([step(dir).kind, step(dir).round]).toEqual(["round", 1]);
});

test("a submit from another registered tab, a finished step or the wrong role stores nothing", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  expect((await run(root, submitArgs(root, dir, "b", KEEP), "t3")).code).toBe(65);
  expect((await run(root, submitArgs(root, dir, "a", "의견", [], 2), "t3")).code).toBe(65);
  expect((await submit(root, dir, "requester", KEEP)).code).toBe(65);
  expect((await submit(root, dir, "a", KEEP, ["--decision", "agreed"])).code).toBe(65);
  expect(readdirSync(join(dir, "raw")).filter((f) => f.startsWith("04"))).toEqual([]);
  expect((await run(root, submitArgs(root, dir, "b", KEEP), "t77")).code).toBe(0);
});

test("both debaters answering at once open the review once", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  const before = to(root, "moderator").length;
  const codes = await Promise.all((["a", "b"] as const).map((r) => submit(root, dir, r, KEEP)));
  expect([...codes.map((c) => c.code), step(dir).n, to(root, "moderator").length - before]).toEqual([0, 0, 5, 1]);
});

test("a blocked requester does not lose the result: resend delivers it once", async () => {
  const { root, dir } = setup();
  await toRound(root, dir, ["--max-rounds", "1"]);
  await both(root, dir, KEEP);
  await rule(root, dir, "limit", OPEN);
  patch(root, "requester", { status: "blocked" });
  expect([(await submit(root, dir, "moderator", CONCLUSION)).code, existsSync(join(dir, "final.md")), delivery(dir, "07-requester")]).toEqual([1, true, "not_sent"]);
  patch(root, "requester", { status: "idle" });
  for (let i = 0; i < 2; i++) expect((await run(root, ["resend", "--dir", dir], "t2")).code).toBe(0);
  expect(to(root, "requester").length).toBe(1);
});

test("resend opens a step left unopened and repeats an unknown send only with --retry", async () => {
  const { root, dir } = setup();
  await toRound(root, dir);
  await submit(root, dir, "a", KEEP);
  patch(root, "moderator", { send: "error" });
  writeFileSync(join(dir, "raw", "04-b.json"), JSON.stringify({ text: KEEP, decision: null, rounds: null })); // a submit killed before opening the step
  expect([(await run(root, ["resend", "--dir", dir])).code, step(dir).kind, delivery(dir, "05-moderator")]).toEqual([1, "review", "unknown"]);
  const before = to(root, "moderator").length;
  patch(root, "moderator", { send: null });
  expect([(await run(root, ["resend", "--dir", dir])).code, to(root, "moderator").length - before]).toEqual([1, 0]);
  expect((await run(root, ["resend", "--dir", dir, "--retry", "a"])).code).toBe(65);
  expect([(await run(root, ["resend", "--dir", dir, "--retry", "moderator"])).code, to(root, "moderator").length - before]).toEqual([0, 1]);
});

test("stop cancels a waiting delivery and refuses everything after it", async () => {
  const { root, dir } = setup({ moderator: { status: "working" } });
  const p = spawn(root, startArgs(root, dir), "t1");
  await until(() => delivery(dir, "01-moderator") === "waiting");
  expect((await run(root, ["stop", "--dir", dir])).code).toBe(0);
  patch(root, "moderator", { status: "idle" });
  expect([await p.exited, delivery(dir, "01-moderator"), sent(root).length]).toEqual([0, "cancelled", 0]);
  expect([(await rule(root, dir, "start")).code, (await run(root, ["resend", "--dir", dir])).code, (await run(root, ["status", "--dir", dir])).code]).toEqual([65, 65, 0]);
});

test("the submit command in a message runs as is, plus the decision, when the path contains spaces and quotes", async () => {
  const { root, dir } = setup({}, "it's a $HOME run");
  mkdirSync(dir);
  await start(root, dir);
  writeFileSync(join(dir, "replies", "01-moderator.md"), "확인함");
  const command = /bun .* submit .*/.exec(to(root, "moderator")[0]!)![0];
  expect(await Bun.spawn(["sh", "-c", `${command} --decision start`], { env: env(root, "t2"), stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
  expect(step(dir).kind).toBe("opinion");
});
