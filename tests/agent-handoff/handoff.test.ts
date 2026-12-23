import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BIN = resolve(import.meta.dir, "bin");
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

interface Tab {
  address: string; name?: string; app?: string | null; status?: string; state?: string; gets?: string[]; waits?: string[]; raceTo?: string; send?: "error" | "garbage";
  createdMs?: number; tab?: string; workspace?: string; cwd?: string;
}

function setup(tabs: Tab[]) {
  const root = mkdtempSync(join(tmpdir(), "handoff-test-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "state.json"), JSON.stringify({ tabs: tabs.map((t) => ({ status: "idle", ...t })) }));
  return { root, dir: join(root, "run") };
}
const patch = (root: string, address: string, change: Partial<Tab>) => {
  const state = JSON.parse(readFileSync(join(root, "state.json"), "utf8")) as { tabs: Tab[] };
  Object.assign(state.tabs.find((t) => t.address === address)!, change);
  writeFileSync(join(root, "state.json"), JSON.stringify(state));
};
const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sent = (root: string) => lines(join(root, "sent.log")) as { to: string; text: string; if: string | null; met: string; files: Record<string, boolean> }[];
const calls = (root: string) => lines(join(root, "calls.log")) as string[][];
const reply = (root: string, name: string, text: string) => {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
};

for (const [locale, folder, M, L] of [
  ["en", "agent-handoff",
    { instruct: "[INSTRUCT]", done: "[DONE]", report: "[REPORT]", cont: "[CONTINUE]", final: "[FINAL]", accept: "[ACCEPT]", user: "[NEEDS USER]", heading: "## Final proposal" },
    { sendOther: "re-checked just before the send", raceAfterWait: "busy again right after the wait", raceAtSend: "status_mismatch", notSent: "not sent: ", unknown: "result unknown: ", waiting: "waiting", statusUnknown: "delivery unknown: ", ended: "state: ended (done",
      warnCwd: "different folders", warnWs: "different Ovis workspaces", warnGit: "not ignored", renamed: "the Ovis tab name changed", replaced: "is a different terminal now", agentChanged: "changed (mock → other)", tabWord: "Ovis tab",
      endedMark: "- ENDED]", noReply: "Do not reply with push", askPerson: "ask the person for the decision", noticeSent: "end notice sent", noticeNotSent: "end notice not sent: ", noticeUnknown: "end notice result unknown: ",
      statusNoticeFailed: "end notice: not delivered", statusNoticeUnknown: "end notice: result unknown", statusProgress: "state: push in progress: ", statusNext: "state: waiting for", endedEvent: "ended: done", statusNoticeInterrupted: "end notice: interrupted" }],
  ["ko", "agent-handoff-ko",
    { instruct: "[지시]", done: "[완료]", report: "[보고]", cont: "[계속]", final: "[최종안]", accept: "[수락]", user: "[사용자 판단 필요]", heading: "## 최종안" },
    { sendOther: "다시 확인함", raceAfterWait: "대기가 끝난 직후", raceAtSend: "status_mismatch", notSent: "발송 안 함: ", unknown: "결과 불명: ", waiting: "기다림", statusUnknown: "전달 결과 불명: ", ended: "상태: 끝남(done",
      warnCwd: "작업 폴더가 다릅니다", warnWs: "Ovis 작업공간이 다릅니다", warnGit: "무시 대상이 아닙니다", renamed: "Ovis 탭 이름이 바뀜", replaced: "다른 터미널로 바뀜", agentChanged: "에이전트가 바뀜(mock → other)", tabWord: "Ovis 탭",
      endedMark: "- 종료]", noReply: "push로 답장하지 마", askPerson: "사용자에게 판단을 요청해 줘", noticeSent: "종료 알림 발송 확인", noticeNotSent: "종료 알림 발송 안 함: ", noticeUnknown: "종료 알림 결과 불명: ",
      statusNoticeFailed: "종료 알림: 전달 못 함", statusNoticeUnknown: "종료 알림: 결과 불명", statusProgress: "상태: 전송 진행 중: ", statusNext: "전송 대기", endedEvent: "종료: done", statusNoticeInterrupted: "종료 알림: 중간에 끊김" }],
] as const) {
  const script = resolve(import.meta.dir, `../../skills/${folder}/handoff.ts`);
  const run = async (root: string, args: string[], env: Record<string, string> = {}) => {
    const p = Bun.spawn(["bun", script, ...args], {
      env: { ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: "", ...env }, stdout: "pipe", stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { out, err, code };
  };
  const init = async (root: string, dir: string, mode = "direct", extra: string[] = []) => {
    const r = await run(root, ["init", "--dir", dir, "--mode", mode, "--a", "t1", "--b", "t2", ...extra]);
    expect(r.code).toBe(0);
  };
  const push = (root: string, dir: string, from: string, text: string, env: Record<string, string> = {}) =>
    run(root, ["push", "--dir", dir, "--from", from, "--file", reply(root, `in-${from}-${Math.random()}.md`, text)], env);
  const log = (dir: string) => (existsSync(join(dir, "delivery.log")) ? readFileSync(join(dir, "delivery.log"), "utf8") : "");
  const sends = (root: string) => calls(root).filter((c) => c[0] === "send");

  test(`${locale}: init writes the run once, resolves tab names, and refuses local, new:, the same tab, unknown tabs and shells`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2", name: "work" }, { address: "t3", app: null }, { address: "t4", state: "finished" }]);
    const r = await run(root, ["init", "--dir", dir, "--mode", "direct", "--a", "t1", "--b", "work"]);
    expect(r.code).toBe(0);
    const runJson = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    expect([runJson.mode, runJson.a.address, runJson.b.address, runJson.maxRounds]).toEqual(["direct", "t1", "t2", 10]);
    expect([existsSync(join(dir, "transcript.md")), existsSync(join(dir, "brief-a.md")), existsSync(join(dir, "replies"))]).toEqual([true, true, true]);
    expect(r.out).toContain(`push --dir ${dir} --from a --file ${join(dir, "replies", "r01-a.md")}`);
    const before = [readFileSync(join(dir, "run.json"), "utf8"), readFileSync(join(dir, "transcript.md"), "utf8")];
    expect((await run(root, ["init", "--dir", dir, "--mode", "debate", "--a", "t1", "--b", "t2"])).code).toBe(65);
    expect([readFileSync(join(dir, "run.json"), "utf8"), readFileSync(join(dir, "transcript.md"), "utf8")]).toEqual(before);
    for (const [a, b, code] of [["local", "t2", 64], ["t1", "new:codex", 64], ["t2", "work", 65], ["t1", "t9", 65], ["t1", "t3", 65], ["t1", "t4", 65]] as const) {
      const other = join(root, `refused-${a}-${b}`);
      const x = await run(root, ["init", "--dir", other, "--mode", "direct", "--a", a, "--b", b]);
      expect([a, b, x.code, existsSync(join(other, "run.json"))]).toEqual([a, b, code, false]);
    }
    expect((await run(root, ["init", "--dir", join(root, "x"), "--mode", "chat", "--a", "t1", "--b", "t2"])).code).toBe(64);
    expect((await run(root, ["init", "--dir", join(root, "y"), "--mode", "direct", "--a", "t1", "--b", "t2", "--max-rounds", "0"])).code).toBe(64);
  });

  const tabs = (b: Partial<Tab> = {}): Tab[] => [
    { address: "t1", createdMs: 111, tab: "Review", workspace: "Tools", cwd: "/work" },
    { address: "t2", createdMs: 222, tab: "Work", workspace: "Tools", cwd: "/work", ...b },
  ];

  test(`${locale}: init records each tab's address, role, app, Ovis tab, workspace, cwd and created_ms in run.json, the transcript and stdout`, async () => {
    const { root, dir } = setup(tabs());
    const r = await run(root, ["init", "--dir", dir, "--mode", "direct", "--a", "t1", "--b", "t2"]);
    expect(r.code).toBe(0);
    const runJson = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    expect(runJson.a).toMatchObject({ address: "t1", app: "mock", tab: "Review", workspace: "Tools", cwd: "/work", createdMs: 111 });
    expect(runJson.b).toMatchObject({ address: "t2", app: "mock", tab: "Work", workspace: "Tools", cwd: "/work", createdMs: 222 });
    const head = readFileSync(join(dir, "transcript.md"), "utf8");
    for (const text of [head, r.out]) expect([text.includes(`${L.tabWord} Review`), text.includes("created_ms 222"), text.includes("cwd /work")]).toEqual([true, true, true]);
    expect([r.out.includes(L.warnCwd), r.out.includes(L.warnWs), r.out.includes(L.warnGit)]).toEqual([false, false, false]);
  });

  test(`${locale}: a tab given by its Ovis tab name is found through hc ls and hc get; no match or several matches are refused`, async () => {
    const { root, dir } = setup([...tabs(), { address: "t3", tab: "Twin" }, { address: "t4", tab: "Twin" }, { address: "t5", tab: "Review", state: "finished" }]);
    expect((await run(root, ["init", "--dir", dir, "--mode", "direct", "--a", "Review", "--b", "t2"])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).a.address).toBe("t1");
    expect(calls(root).some((c) => c[0] === "ls")).toBe(true);
    for (const name of ["Nobody", "Twin"]) {
      const other = join(root, `refused-${name}`);
      const r = await run(root, ["init", "--dir", other, "--mode", "direct", "--a", name, "--b", "t2"]);
      expect([name, r.code, existsSync(join(other, "run.json"))]).toEqual([name, 65, false]);
    }
    expect((await run(root, ["init", "--dir", join(root, "twin-msg"), "--mode", "direct", "--a", "Twin", "--b", "t2"])).err).toContain("t3, t4");
  });

  test(`${locale}: init warns, without refusing, when the tabs work in different folders or Ovis workspaces`, async () => {
    const { root, dir } = setup(tabs({ cwd: "/elsewhere", workspace: "Lab" }));
    const r = await run(root, ["init", "--dir", dir, "--mode", "direct", "--a", "t1", "--b", "t2"]);
    expect(r.code).toBe(0);
    const head = readFileSync(join(dir, "transcript.md"), "utf8");
    for (const text of [head, r.out]) expect([text.includes(L.warnCwd), text.includes(L.warnWs)]).toEqual([true, true]);
  });

  test.skipIf(!Bun.which("git"))(`${locale}: init warns, changing nothing, when the run folder is inside a git work tree and not ignored`, async () => {
    const { root } = setup(tabs());
    const repo = join(root, "repo");
    expect(Bun.spawnSync(["git", "init", "-q", repo]).exitCode).toBe(0);
    const plain = await run(root, ["init", "--dir", join(repo, ".handoff", "run-1"), "--mode", "direct", "--a", "t1", "--b", "t2"]);
    expect([plain.code, plain.out.includes(L.warnGit), existsSync(join(repo, ".gitignore"))]).toEqual([0, true, false]);
    expect(readFileSync(join(repo, ".handoff", "run-1", "transcript.md"), "utf8")).toContain(L.warnGit);
    writeFileSync(join(repo, ".gitignore"), ".handoff/\n");
    const ignored = await run(root, ["init", "--dir", join(repo, ".handoff", "run-2"), "--mode", "direct", "--a", "t1", "--b", "t2"]);
    expect([ignored.code, ignored.out.includes(L.warnGit)]).toEqual([0, false]);
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(".handoff/\n");
  });

  for (const [name, change, word] of [["a new terminal at the same address (created_ms)", { createdMs: 999 }, L.replaced], ["another agent in the tab", { app: "other" }, L.agentChanged]] as const) {
    test(`${locale}: push sends nothing when the target is ${name}`, async () => {
      const { root, dir } = setup(tabs());
      await init(root, dir);
      patch(root, "t2", change);
      const r = await push(root, dir, "a", `go\n${M.instruct}`);
      expect([r.code, sent(root).length, existsSync(join(dir, "r01-a.md")), existsSync(join(dir, "r01-a.lock"))]).toEqual([1, 0, false, false]);
      expect(log(dir)).toContain(L.notSent);
      expect(log(dir)).toContain(word);
      expect(calls(root).filter((c) => c[0] === "get").length).toBe(3);
    });
  }

  test(`${locale}: a renamed Ovis tab with the same terminal and agent is logged as a warning and still sent to`, async () => {
    const { root, dir } = setup(tabs());
    await init(root, dir);
    patch(root, "t2", { tab: "Work (renamed)" });
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect(sent(root).length).toBe(1);
    expect(log(dir)).toContain(L.renamed);
  });

  test(`${locale}: a run without tab metadata (an older run) keeps the old behavior`, async () => {
    const { root, dir } = setup(tabs());
    await init(root, dir);
    const runJson = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    runJson.b = { address: runJson.b.address, role: runJson.b.role };
    writeFileSync(join(dir, "run.json"), JSON.stringify(runJson));
    patch(root, "t2", { createdMs: 999, app: "other", tab: "Elsewhere" });
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect(sent(root).length).toBe(1);
    expect(log(dir)).not.toContain(L.renamed);
  });

  const toEnd = async (root: string, dir: string, mark: "done" | "accept" | "user") => {
    if (mark === "accept") {
      await init(root, dir, "debate");
      expect((await push(root, dir, "a", `proposal\n\n${M.heading}\nkeep\n${M.final}`)).code).toBe(0);
      return push(root, dir, "b", M.accept);
    }
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    if (mark === "user") return push(root, dir, "b", `stuck\n${M.user}`);
    expect((await push(root, dir, "b", `report\n${M.report}`)).code).toBe(0);
    return push(root, dir, "a", `all met\n${M.done}`);
  };

  for (const [mark, outcome, endTo] of [["done", "done", "t2"], ["accept", "agreed", "t1"], ["user", "needs_user", "t1"]] as const) {
    test(`${locale}: ${outcome} records the result first, then sends one end notice without a push command, and closes the run`, async () => {
      const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
      const before = (await toEnd(root, dir, mark)).code;
      expect(before).toBe(0);
      const notice = sent(root).at(-1)!;
      expect([notice.to, sent(root).filter((m) => m.text.includes(L.endedMark)).length]).toEqual([endTo, 1]);
      expect(notice.files["result.json"]).toBe(true);
      expect(notice.files["final.md"]).toBe(outcome === "needs_user" ? undefined : true);
      expect([notice.text.includes("push --dir"), notice.text.includes(L.noReply), notice.text.includes(outcome), notice.text.includes(join(dir, "transcript.md"))]).toEqual([false, true, true, true]);
      expect(notice.text.includes(L.askPerson)).toBe(outcome === "needs_user");
      expect(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).outcome).toBe(outcome);
      expect(log(dir)).toContain(L.noticeSent);
      const count = sent(root).length;
      expect((await push(root, dir, mark === "accept" ? "a" : "b", `late\n${M.user}`)).code).toBe(65);
      expect(sent(root).length).toBe(count);
    });
  }

  for (const [name, change] of [["waits for a person", { status: "blocked" }], ["has exited", { state: "finished" }], ["runs another agent", { app: "other" }], ["is a new terminal", { createdMs: 999 }]] as const) {
    test(`${locale}: when the other tab ${name}, the end notice is not sent but the result, final.md and the record stay`, async () => {
      const { root, dir } = setup(tabs());
      await init(root, dir);
      expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
      expect((await push(root, dir, "b", `report\n${M.report}`)).code).toBe(0);
      patch(root, "t2", change);
      const r = await push(root, dir, "a", `all met\n${M.done}`);
      expect(r.code).toBe(1);
      expect([existsSync(join(dir, "result.json")), existsSync(join(dir, "final.md")), existsSync(join(dir, "r02-a.md")), existsSync(join(dir, "r02-a.lock"))]).toEqual([true, true, true, true]);
      expect(sent(root).length).toBe(2);
      expect(log(dir)).toContain(L.noticeNotSent);
      expect(readFileSync(join(dir, "transcript.md"), "utf8")).toContain(L.noticeNotSent);
      const status = (await run(root, ["status", "--dir", dir])).out;
      expect([status.includes(L.ended), status.includes(L.statusNoticeFailed)]).toEqual([true, true]);
      expect((await push(root, dir, "a", `again\n${M.done}`)).code).toBe(65);
      expect(sent(root).length).toBe(2);
    });
  }

  test(`${locale}: an end notice with an unknown send result is never resent and status shows it`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    patch(root, "t1", { send: "error" });
    const r = await push(root, dir, "b", `stuck\n${M.user}`);
    expect([r.code, sends(root).length, existsSync(join(dir, "result.json"))]).toEqual([1, 2, true]);
    expect(log(dir)).toContain(L.noticeUnknown);
    expect((await push(root, dir, "b", `again\n${M.user}`)).code).toBe(65);
    expect(sends(root).length).toBe(2);
    const status = (await run(root, ["status", "--dir", dir])).out;
    expect(status).toContain(L.statusNoticeUnknown);
  });

  test(`${locale}: the end event reaches delivery.log before result.json is written`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect((await push(root, dir, "b", `report\n${M.report}`)).code).toBe(0);
    writeFileSync(join(dir, "final.md"), "left over");
    expect((await push(root, dir, "a", `all met\n${M.done}`)).code).not.toBe(0);
    expect([log(dir).includes(`r02-a A→B ${L.endedEvent}`), existsSync(join(dir, "result.json")), sent(root).length]).toEqual([true, false, 2]);
  });

  test(`${locale}: a push killed hard while sending the end notice shows as ended with an interrupted notice`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect((await push(root, dir, "b", `report\n${M.report}`)).code).toBe(0);
    const deadPid = 2_147_483_646;
    writeFileSync(join(dir, "r02-a.md"), `all met\n${M.done}\n`);
    writeFileSync(join(dir, "r02-a.lock"), JSON.stringify({ pid: deadPid, at: new Date().toISOString() }));
    writeFileSync(join(dir, "delivery.log"), readFileSync(join(dir, "delivery.log"), "utf8") + `${new Date().toISOString()} r02-a A→B ${L.endedEvent}\n`);
    writeFileSync(join(dir, "final.md"), `all met\n${M.done}\n`);
    writeFileSync(join(dir, "result.json"), JSON.stringify({ outcome: "done", round: 2, side: "a", at: new Date().toISOString() }));
    const out = (await run(root, ["status", "--dir", dir])).out;
    expect([out.includes(L.ended), out.includes(L.statusNoticeInterrupted + "(r02-a") || out.includes(L.statusNoticeInterrupted + " (r02-a")]).toEqual([true, true]);
    expect(sent(root).length).toBe(2);
  });

  test(`${locale}: status puts an unfinished push before the next turn`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    patch(root, "t2", { status: "working" });
    const p = Bun.spawn(["bun", script, "push", "--dir", dir, "--from", "a", "--file", reply(root, "go.md", `go\n${M.instruct}`)], {
      env: { ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: "" }, stdout: "ignore", stderr: "ignore",
    });
    cleanup.push(() => p.kill());
    for (let i = 0; i < 250 && !log(dir).includes(L.waiting); i++) await Bun.sleep(20);
    const busy = (await run(root, ["status", "--dir", dir])).out.split("\n")[1]!;
    expect([busy.startsWith(L.statusProgress), busy.includes(L.statusNext)]).toEqual([true, false]);
    p.kill("SIGTERM");
    await p.exited;
    expect((await run(root, ["status", "--dir", dir])).out.split("\n")[1]).toContain(L.statusNext);
  });

  test(`${locale}: an idle tab gets the round and the file path through --if idle, once, without --wait; the record is the reply unchanged`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    const text = `  first instructions\n\ntrailing space   \n${M.instruct}\n\n`;
    const r = await push(root, dir, "a", text);
    expect(r.code).toBe(0);
    const record = join(dir, "r01-a.md");
    expect(readFileSync(record, "utf8")).toBe(text);
    expect(sent(root).map((m) => [m.to, m.if])).toEqual([["t2", "idle"]]);
    const msg = sent(root)[0]!.text;
    expect([msg.includes(record), msg.includes(`--from b --file ${join(dir, "replies", "r01-b.md")}`), msg.includes(M.report)]).toEqual([true, true, true]);
    expect(calls(root).some((c) => c.includes("--wait"))).toBe(false);
    expect(readFileSync(join(dir, "transcript.md"), "utf8")).toContain(text);
    expect(log(dir)).toContain(" r01-a A→B ");
  });

  test(`${locale}: a working tab is waited for in segments with no overall limit, then sent to with --if idle`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2", status: "working", waits: ["working", "working", "working", "idle"] }]);
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect(calls(root).filter((c) => c[0] === "wait").length).toBe(4);
    expect(sent(root).map((m) => [m.if, m.met])).toEqual([["idle", "idle"]]);
    expect(log(dir)).toContain(L.waiting);
  });

  test(`${locale}: a tab resting at done (Codex) is checked again right before the send and sent to without a guard`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2", status: "done" }]);
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect(sent(root).map((m) => [m.if, m.met])).toEqual([[null, "done"]]);
    const order = calls(root).slice(-2).map((c) => c[0]);
    expect(order).toEqual(["get", "send"]);
    expect(log(dir)).toContain(L.sendOther);
  });

  for (const [name, tab] of [
    ["waiting for a person", { status: "blocked" }], ["reporting an error", { status: "error" }],
    ["no longer running", { state: "finished" }], ["a plain shell", { app: null }],
  ] as const) {
    test(`${locale}: a tab ${name} stops the push with nothing typed, and the same push works once it is fixed`, async () => {
      const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
      await init(root, dir);
      patch(root, "t2", tab);
      const r = await push(root, dir, "a", `go\n${M.instruct}`);
      expect([r.code, sent(root).length, existsSync(join(dir, "r01-a.md")), existsSync(join(dir, "r01-a.lock"))]).toEqual([1, 0, false, false]);
      expect(log(dir)).toContain(L.notSent);
      patch(root, "t2", { status: "idle", state: "live", app: "mock" });
      expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
      expect(sent(root).length).toBe(1);
    });
  }

  test(`${locale}: a tab that is busy again right after the wait, or just before the text goes in, is waited for again and sent to once`, async () => {
    const after = setup([{ address: "t1" }, { address: "t2" }]);
    await init(after.root, after.dir);
    patch(after.root, "t2", { status: "working", gets: ["working", "working", "idle"], waits: ["idle", "idle"] });
    expect((await push(after.root, after.dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect([sent(after.root).length, calls(after.root).filter((c) => c[0] === "wait").length]).toEqual([1, 2]);
    expect(log(after.dir)).toContain(L.raceAfterWait);
    const atSend = setup([{ address: "t1" }, { address: "t2", raceTo: "working", waits: ["idle"] }]);
    await init(atSend.root, atSend.dir);
    expect((await push(atSend.root, atSend.dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect([sent(atSend.root).length, sends(atSend.root).length]).toEqual([1, 2]);
    expect(log(atSend.dir)).toContain(L.raceAtSend);
  });

  test(`${locale}: stopping a push while it waits types nothing and frees the round for the same push`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    patch(root, "t2", { status: "working" });
    const p = Bun.spawn(["bun", script, "push", "--dir", dir, "--from", "a", "--file", reply(root, "go.md", `go\n${M.instruct}`)], {
      env: { ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: "" }, stdout: "ignore", stderr: "ignore",
    });
    cleanup.push(() => p.kill());
    for (let i = 0; i < 250 && !log(dir).includes(L.waiting); i++) await Bun.sleep(20);
    expect(log(dir)).toContain(L.waiting);
    p.kill("SIGTERM");
    expect(await p.exited).toBe(130);
    expect([sent(root).length, existsSync(join(dir, "r01-a.md")), existsSync(join(dir, "r01-a.lock"))]).toEqual([0, false, false]);
    expect(log(dir)).toContain(L.notSent);
    patch(root, "t2", { status: "idle" });
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect(sent(root).length).toBe(1);
  });

  test(`${locale}: a send with an unknown result is never resent and blocks a second push of the same round`, async () => {
    for (const failure of ["error", "garbage"] as const) {
      const { root, dir } = setup([{ address: "t1" }, { address: "t2", send: failure }]);
      await init(root, dir);
      const r = await push(root, dir, "a", `go\n${M.instruct}`);
      expect([failure, r.code, sends(root).length, existsSync(join(dir, "r01-a.md")), existsSync(join(dir, "r01-a.lock"))]).toEqual([failure, 1, 1, true, true]);
      expect(log(dir)).toContain(L.unknown);
      expect((await push(root, dir, "a", `again\n${M.instruct}`)).code).toBe(65);
      expect(sends(root).length).toBe(1);
      expect((await run(root, ["status", "--dir", dir])).out).toContain(L.statusUnknown + join(dir, "r01-a.md"));
    }
  });

  test(`${locale}: two pushes of the same round and side at once send exactly once`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2", status: "working", waits: ["working", "working", "idle"] }]);
    await init(root, dir);
    const [x, y] = await Promise.all([push(root, dir, "a", `one\n${M.instruct}`), push(root, dir, "a", `two\n${M.instruct}`)]);
    expect([x.code, y.code].sort()).toEqual([0, 65]);
    expect(sent(root).length).toBe(1);
    expect((await push(root, dir, "a", `three\n${M.instruct}`)).code).toBe(65);
    expect(sent(root).length).toBe(1);
  });

  test(`${locale}: direct marks, turn order and the round limit are enforced; the Director's completion ends the run with one end notice`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir, "direct", ["--max-rounds", "1"]);
    expect((await push(root, dir, "a", `all done\n${M.done}`)).code).toBe(65);
    expect((await push(root, dir, "a", `go\n${M.report}`)).code).toBe(65);
    expect((await push(root, dir, "b", `report\n${M.report}`)).code).toBe(65);
    expect([sent(root).length, existsSync(join(dir, "r01-a.md"))]).toEqual([0, false]);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect((await push(root, dir, "b", `report\n${M.instruct}`)).code).toBe(65);
    expect((await push(root, dir, "b", `report\n${M.report}`)).code).toBe(0);
    expect(sent(root).map((m) => m.to)).toEqual(["t2", "t1"]);
    expect(sent(root)[1]!.text).toContain(`--from a --file ${join(dir, "replies", "r02-a.md")}`);
    expect((await push(root, dir, "a", `more\n${M.instruct}`)).code).toBe(65);
    const report = `completion report\n${M.done}`;
    const end = await push(root, dir, "a", report);
    expect(end.code).toBe(0);
    expect(sent(root).map((m) => m.to)).toEqual(["t2", "t1", "t2"]);
    expect(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).outcome).toBe("done");
    expect(readFileSync(join(dir, "final.md"), "utf8")).toBe(report);
    expect((await push(root, dir, "b", `late\n${M.report}`)).code).toBe(65);
    expect((await run(root, ["status", "--dir", dir])).out).toContain(L.ended);
  });

  test(`${locale}: debate needs a real final heading, a lone accept of the other side's last final, and ends as agreed`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir, "debate");
    expect((await push(root, dir, "a", `no heading\n${M.final}`)).code).toBe(65);
    expect((await push(root, dir, "a", `\`\`\`\n${M.heading}\nexample\n\`\`\`\n${M.final}`)).code).toBe(65);
    expect((await push(root, dir, "a", `opinion\n${M.cont}`)).code).toBe(0);
    expect((await push(root, dir, "b", M.accept)).code).toBe(65);
    const proposal = `reasons\n\n${M.heading}\n  keep this exactly\n${M.final}`;
    expect((await push(root, dir, "b", proposal)).code).toBe(0);
    expect((await push(root, dir, "a", `fine\n${M.accept}`)).code).toBe(65);
    expect((await push(root, dir, "a", M.accept)).code).toBe(0);
    expect(sent(root).map((m) => m.to)).toEqual(["t2", "t1", "t2"]);
    expect(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).outcome).toBe("agreed");
    expect(readFileSync(join(dir, "final.md"), "utf8")).toBe(proposal);
  });

  test(`${locale}: asking for the person's decision ends the run with one end notice, and a push to this terminal itself is refused`, async () => {
    const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
    await init(root, dir);
    expect((await push(root, dir, "a", `go\n${M.instruct}`, { HC_TERMINAL_ID: "t2" })).code).toBe(65);
    expect((await push(root, dir, "a", `go\n${M.instruct}`)).code).toBe(0);
    expect((await push(root, dir, "b", `blocked on a choice\n${M.user}`)).code).toBe(0);
    expect([sent(root).map((m) => m.to), existsSync(join(dir, "final.md"))]).toEqual([["t2", "t1"], false]);
    expect(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).outcome).toBe("needs_user");
  });
}
