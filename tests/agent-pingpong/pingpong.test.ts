import { afterEach, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../../skills/agent-pingpong-ko/pingpong.ts");
const BIN = resolve(import.meta.dir, "bin");
if (Bun.which("hc", { PATH: BIN }) !== join(BIN, "hc")) {
  throw new Error("The mock hc must be executable before running these tests.");
}
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

interface Term {
  address: string; name?: string; app?: string | null; status?: string;
  actions?: {
    write?: string; status?: string; app?: string | null; hang?: boolean; fail?: boolean; raw?: string; flat?: boolean;
    notStarted?: boolean; exit?: boolean; poke?: { address: string; status?: string; busyWaits?: number; raceTo?: string; finished?: boolean };
  }[];
  afterWait?: { status?: string; app?: string | null };
  raw?: { get?: string; wait?: string };
  busyWaits?: number; finished?: boolean;
}

interface MockOptions { hang?: string[]; runRaw?: string; runFail?: boolean; cleanupFail?: boolean }

function setup(terminals: Term[], spawn?: Omit<Term, "address">, mock: MockOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "pp-test-"));
  const dir = join(root, "run");
  mkdirSync(dir);
  writeFileSync(join(root, "state.json"), JSON.stringify({ terminals: terminals.map((t) => ({ status: "idle", actions: [], ...t })), spawn, ...mock }));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return { root, dir };
}

function localDirector(dir: string, replies: string[]): FSWatcher {
  const handled = new Set<string>();
  const w = watch(dir, (_event, name) => {
    const pending = join(dir, "local-pending.json");
    if (name !== "local-pending.json" || !existsSync(pending)) return;
    const { request } = JSON.parse(readFileSync(pending, "utf8")) as { request: string };
    if (handled.has(request)) return;
    handled.add(request);
    const next = replies.shift();
    if (next === undefined) return;
    const src = join(dir, "..", `local-${handled.size}.md`);
    writeFileSync(src, next);
    Bun.spawn(["bun", SCRIPT, "submit", "--dir", dir, src], { stdout: "ignore", stderr: "inherit" });
  });
  cleanup.push(() => w.close());
  return w;
}

async function run(root: string, args: string[], self = "", script = SCRIPT) {
  const began = Date.now();
  const p = Bun.spawn(["bun", script, ...args], {
    env: { ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: self },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const at = out.startsWith("{") ? 0 : out.indexOf("\n{") + 1;
  const json = at > 0 || out.startsWith("{") ? JSON.parse(out.slice(at)) : null;
  return { code, json, out, err, seconds: (Date.now() - began) / 1000 };
}

const unfinished = (dir: string) => readFileSync(join(dir, "unfinished.md"), "utf8");

const sent = (root: string) => existsSync(join(root, "sent.log"))
  ? readFileSync(join(root, "sent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { to: string; text: string })
  : [];

test("direct with a local director: requests, atomic submit, whitespace kept, done", async () => {
  const report = "  앞 공백 보고\n\n뒤 공백 줄\n\n[보고]\n\n";
  const { root, dir } = setup([{ address: "t1", actions: [{ write: report }] }]);
  const order = "  지시 1: 파일 만들기\n\n[지시]\n";
  localDirector(dir, [order, "완료 보고\n[완료]"]);
  const r = await run(root, ["direct", "--a", "local", "--b", "t1", "--goal", "g", "--dir", dir, "--local-timeout", "20"]);
  expect([r.code, r.json.outcome]).toEqual([0, "done"]);
  expect(existsSync(join(dir, "final.md"))).toBe(true);
  expect(existsSync(join(dir, "local-pending.json"))).toBe(false);
  expect(sent(root)[0]!.text).toContain(`답변 원문 시작 =====\n${order}\n=====`);
  expect(readFileSync(join(dir, "r02-a.request-1.md"), "utf8")).toContain(`답변 원문 시작 =====\n${report}\n=====`);
}, 30_000);

async function submitTo(dir: string, text: string, extra: string[] = []) {
  const src = join(dir, "..", `src-${crypto.randomUUID()}.md`);
  writeFileSync(src, text);
  return Bun.spawn(["bun", SCRIPT, "submit", "--dir", dir, ...extra, src], { stdout: "ignore", stderr: "ignore" }).exited;
}

function pending(dir: string, deadlineFromNow: number, request = "r01-a.request-1.md") {
  writeFileSync(join(dir, "local-pending.json"), JSON.stringify({ request: join(dir, request), reply: join(dir, "r01-a.md"), deadline: new Date(Date.now() + deadlineFromNow).toISOString() }));
}

function nextPending(dir: string): Promise<{ request: string; reply: string; deadline: string }> {
  return new Promise((done) => {
    const w = watch(dir, (_e, name) => {
      const path = join(dir, "local-pending.json");
      if (name !== "local-pending.json" || !existsSync(path)) return;
      w.close();
      done(JSON.parse(readFileSync(path, "utf8")));
    });
    cleanup.push(() => w.close());
  });
}

test("submit refuses a request whose deadline has passed", async () => {
  const { dir } = setup([]);
  pending(dir, -1000);
  expect(await submitTo(dir, "늦은 답\n[지시]")).toBe(65);
  expect(existsSync(join(dir, "r01-a.md"))).toBe(false);
});

test("submit --request must name the pending request; without it the old form still works", async () => {
  const { dir } = setup([]);
  pending(dir, 60_000, "r01-a.request-2.md");
  expect(await submitTo(dir, "이전 답\n[지시]", ["--request", "r01-a.request-1.md"])).toBe(65);
  expect(existsSync(join(dir, "r01-a.md"))).toBe(false);
  expect(await submitTo(dir, "다른 실행\n[지시]", ["--request", join(dir, "..", "other", "r01-a.request-2.md")])).toBe(65);
  expect(existsSync(join(dir, "r01-a.md"))).toBe(false);
  expect(await submitTo(dir, "새 답\n[지시]", ["--request", join(dir, "r01-a.request-2.md")])).toBe(0);
  rmSync(join(dir, "r01-a.md"));
  expect(await submitTo(dir, "이름만\n[지시]", ["--request", "r01-a.request-2.md"])).toBe(0);
  rmSync(join(dir, "r01-a.md"));
  expect(await submitTo(dir, "예전 방식\n[지시]")).toBe(0);
});

test("submit checks the request and the deadline again just before handing in, after a slow read", async () => {
  for (const change of ["deadline", "request", "removed"] as const) {
    const { dir } = setup([]);
    pending(dir, change === "deadline" ? 500 : 60_000);
    const fifo = join(dir, "..", "slow");
    await Bun.$`mkfifo ${fifo}`;
    const p = Bun.spawn(["bun", SCRIPT, "submit", "--dir", dir, "--request", join(dir, "r01-a.request-1.md"), fifo], { stdout: "ignore", stderr: "pipe" });
    const writer = await open(fifo, "w");
    if (change === "deadline") await Bun.sleep(Date.parse(JSON.parse(readFileSync(join(dir, "local-pending.json"), "utf8")).deadline) - Date.now() + 50);
    else if (change === "request") pending(dir, 60_000, "r01-a.request-2.md");
    else rmSync(join(dir, "local-pending.json"));
    await writer.write("이전 답\n[지시]\n");
    await writer.close();
    const err = await new Response(p.stderr).text();
    expect([change, await p.exited]).toEqual([change, 65]);
    expect(err).toStartWith("submit: ");
    expect(err).not.toContain("    at ");
    expect(existsSync(join(dir, "r01-a.md"))).toBe(false);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  }
}, 30_000);

test("two submits racing on one request: exactly one wins and its reply is kept", async () => {
  const { dir } = setup([]);
  for (let i = 0; i < 10; i++) {
    rmSync(join(dir, "r01-a.md"), { force: true });
    pending(dir, 60_000);
    const codes = await Promise.all([submitTo(dir, "답 X\n[지시]"), submitTo(dir, "답 Y\n[지시]")]);
    expect(codes.toSorted()).toEqual([0, 65]);
    expect(readFileSync(join(dir, "r01-a.md"), "utf8")).toStartWith(codes[0] === 0 ? "답 X" : "답 Y");
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  }
}, 30_000);

test("a local answer written before the deadline but posted after it is not used", async () => {
  const { root, dir } = setup([{ address: "t1" }]);
  const asked = nextPending(dir);
  const p = Bun.spawn(["bun", SCRIPT, "direct", "--a", "local", "--b", "t1", "--goal", "g", "--dir", dir, "--local-timeout", "1"], {
    env: { ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: "" },
    stdout: "pipe", stderr: "ignore",
  });
  const { reply, deadline } = await asked;
  const early = join(root, "early.md");
  writeFileSync(early, "미리 쓴 답\n[지시]");
  p.kill("SIGSTOP");
  await Bun.sleep(Date.parse(deadline) - Date.now() + 100);
  linkSync(early, reply);
  p.kill("SIGCONT");
  const out = await new Response(p.stdout).text();
  expect(await p.exited).toBe(1);
  expect(JSON.parse(out.slice(out.indexOf("\n{") + 1)).outcome).toBe("timeout");
  expect(readFileSync(reply, "utf8")).toBe("미리 쓴 답\n[지시]");
  expect(existsSync(join(dir, "r01-a.md"))).toBe(false);
  expect(sent(root).length).toBe(0);
}, 30_000);

test("after a correction request, an answer tagged for the earlier request is refused and the corrected one used", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "보고\n[보고]" }] }]);
  const codes: number[] = [];
  const reposted: string[] = [];
  const seen = new Set<string>();
  const w = watch(dir, (_e, name) => {
    const path = join(dir, "local-pending.json");
    if (name !== "local-pending.json" || !existsSync(path)) return;
    const { request } = JSON.parse(readFileSync(path, "utf8")) as { request: string };
    if (seen.has(request)) return;
    seen.add(request);
    const tag = ["--request", request];
    void (async () => {
      if (request.endsWith("r01-a.request-1.md")) codes.push(await submitTo(dir, "형식 틀림\n[완료됨]", tag));
      if (request.endsWith("r01-a.request-2.md")) {
        writeFileSync(join(root, "stale.md"), "멈췄던 이전 제출\n[지시]");
        try {
          linkSync(join(root, "stale.md"), join(dir, "r01-a.answer-1.md"));
          reposted.push("posted");
        } catch (e) {
          reposted.push((e as NodeJS.ErrnoException).code ?? "?");
        }
        codes.push(await submitTo(dir, "이전 요청용 답\n[지시]", ["--request", "r01-a.request-1.md"]));
        codes.push(await submitTo(dir, "교정한 답\n[지시]", tag));
      }
      if (request.endsWith("r02-a.request-1.md")) codes.push(await submitTo(dir, "끝\n[완료]", tag));
    })();
  });
  cleanup.push(() => w.close());
  const r = await run(root, ["direct", "--a", "local", "--b", "t1", "--goal", "g", "--dir", dir, "--local-timeout", "20"]);
  expect([r.code, r.json.outcome, r.json.corrections]).toEqual([0, "done", 1]);
  expect(codes).toEqual([0, 65, 0, 0]);
  expect(reposted).toEqual(["EEXIST"]);
  expect(readFileSync(join(dir, "r01-a.md"), "utf8")).toBe("교정한 답\n[지시]");
  expect(readFileSync(join(dir, "r01-a.answer-1.md"), "utf8")).toBe("형식 틀림\n[완료됨]");
  expect(readFileSync(join(dir, "r01-a.rejected.md"), "utf8")).toBe("형식 틀림\n[완료됨]");
  expect(readFileSync(join(dir, "r01-a.answer-2.md"), "utf8")).toBe("교정한 답\n[지시]");
}, 30_000);

test("local director that never answers times out as unfinished", async () => {
  const { root, dir } = setup([{ address: "t1" }]);
  const r = await run(root, ["direct", "--a", "local", "--b", "t1", "--goal", "g", "--dir", dir, "--local-timeout", "1"]);
  expect([r.code, r.json.outcome]).toEqual([1, "timeout"]);
  expect(existsSync(join(dir, "unfinished.md"))).toBe(true);
  expect(existsSync(join(dir, "local-pending.json"))).toBe(false);
}, 30_000);

test("local reply with a wrong last line is kept aside and handed in again", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "보고\n[보고]" }] }]);
  localDirector(dir, ["지시\n[완료됨]", "지시\n[지시]", "끝\n[완료]"]);
  const r = await run(root, ["direct", "--a", "local", "--b", "t1", "--goal", "g", "--dir", dir, "--local-timeout", "20"]);
  expect([r.code, r.json.outcome]).toEqual([0, "done"]);
  expect(readFileSync(join(dir, "r01-a.rejected.md"), "utf8")).toBe("지시\n[완료됨]");
  expect(r.json.corrections).toBe(1);
}, 30_000);

test("executor waiting for approval stops as blocked", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{ status: "blocked" }] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
  expect([r.code, r.json.outcome]).toEqual([1, "blocked"]);
});

test("an agent asking for the person's decision stops as needs_user", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{ write: "결정 필요\n[사용자 판단 필요]" }] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
  expect([r.code, r.json.outcome]).toEqual([3, "needs_user"]);
  expect(existsSync(join(dir, "unfinished.md"))).toBe(true);
});

test("a wrong last line is fixed once, a second wrong one stops", async () => {
  const fixed = setup([
    { address: "t1", actions: [{ write: "지시\n[지시]" }, { write: "끝\n[완료]" }] },
    { address: "t2", actions: [{ write: "보고\n[완료]" }, { write: "보고\n[보고]" }] },
  ]);
  const ok = await run(fixed.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", fixed.dir]);
  expect([ok.code, ok.json.outcome]).toEqual([0, "done"]);
  const broken = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{ write: "x\n[완료]" }, { write: "x\n[끝]" }] }]);
  const bad = await run(broken.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", broken.dir]);
  expect([bad.code, bad.json.outcome]).toEqual([3, "needs_user"]);
});

test("a reply file never written stops with an error", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{}, {}] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
  expect([r.code, r.json.outcome]).toEqual([1, "error"]);
  expect(r.json.reason).toContain("만들지 않았습니다");
});

test("[수락] carrying its own draft is corrected once; the revised draft, once accepted, is the result", async () => {
  const { root, dir } = setup([
    { address: "t1", actions: [{ write: "의견\n## 최종안\n안 X\n[최종안]" }, { write: "[수락]" }] },
    { address: "t2", actions: [{ write: "## 최종안\n안 Y\n[수락]" }, { write: "## 최종안\n안 Y\n[최종안]" }] },
  ]);
  const r = await run(root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", dir]);
  expect([r.code, r.json.outcome, r.json.rounds, r.json.corrections]).toEqual([0, "agreed", 2, 1]);
  const final = readFileSync(join(dir, "final.md"), "utf8");
  expect([final.includes("안 Y"), final.includes("안 X")]).toEqual([true, false]);
  expect(readFileSync(join(dir, "r01-b.rejected.md"), "utf8")).toBe("## 최종안\n안 Y\n[수락]");
  expect(sent(root).map((m) => m.to)).toEqual(["t1", "t2", "t2", "t1"]);
});

test("a mixed [수락] twice stops as needs_user and keeps the open final draft", async () => {
  const { root, dir } = setup([
    { address: "t1", actions: [{ write: "의견\n## 최종안\n안 X\n[최종안]" }] },
    { address: "t2", actions: [{ write: "좋아\n[수락]" }, { write: "그래도 좋아\n[수락]" }] },
  ]);
  const r = await run(root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", dir]);
  expect([r.code, r.json.outcome, r.json.corrections]).toEqual([3, "needs_user", 1]);
  expect(existsSync(join(dir, "final.md"))).toBe(false);
  expect(unfinished(dir)).toContain("## 아직 수락되지 않은 최종안 (A,");
  expect(readFileSync(join(dir, "r01-b.rejected.md"), "utf8")).toBe("좋아\n[수락]");
});

test("accepting a final draft keeps its code and indentation exactly, CRLF read as LF", async () => {
  const moved = "## 최종안\nif ok:\n    foo()\nbar()\n[최종안]";
  const { root, dir } = setup([
    { address: "t1", actions: [{ write: "의견\n## 최종안\nif ok:\n    foo()\n    bar()\n[최종안]" }, { write: "[수락]\r\n" }] },
    { address: "t2", actions: [{ write: moved.replace(/\n/g, "\r\n") }] },
  ]);
  const r = await run(root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", dir]);
  expect([r.code, r.json.outcome, r.json.corrections]).toEqual([0, "agreed", 0]);
  const final = readFileSync(join(dir, "final.md"), "utf8");
  expect(final).toContain("\n\nif ok:\n    foo()\nbar()\n");
  expect(final).not.toContain("    bar()");
});

test("a '## 최종안' inside a code fence is an example, not a proposal; a real one keeps its fence", async () => {
  const fake = setup([{ address: "t1", actions: [{ write: "예시:\n```md\n## 최종안\n가짜\n```\n[최종안]" }] }, { address: "t2", actions: [{ write: "[수락]" }] }]);
  const r = await run(fake.root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", fake.dir, "--max-rounds", "1"]);
  expect([r.code, r.json.outcome]).toEqual([2, "max_rounds"]);
  expect(sent(fake.root)[1]!.text).toContain("최종안으로 보지 않았어");
  const real = setup([{ address: "t1", actions: [{ write: "## 최종안\n```py\nif ok:\n    x()\n## 최종안\n```\n[최종안]" }] }, { address: "t2", actions: [{ write: "[수락]" }] }]);
  const ok = await run(real.root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", real.dir]);
  expect([ok.code, ok.json.outcome]).toEqual([0, "agreed"]);
  expect(readFileSync(join(real.dir, "final.md"), "utf8")).toContain("```py\nif ok:\n    x()\n## 최종안\n```");
});

test("a first [완료] before any report is corrected once; a second one stops", async () => {
  const fixed = setup([
    { address: "t1", actions: [{ write: "끝\n[완료]" }, { write: "지시\n[지시]" }, { write: "완료 보고\n[완료]" }] },
    { address: "t2", actions: [{ write: "보고\n[보고]" }] },
  ]);
  const ok = await run(fixed.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", fixed.dir]);
  expect([ok.code, ok.json.outcome, ok.json.corrections]).toEqual([0, "done", 1]);
  expect(readFileSync(join(fixed.dir, "r01-a.rejected.md"), "utf8")).toBe("끝\n[완료]");
  expect(sent(fixed.root)[1]!.text).toContain("아직 실행 보고가 없어서");
  const twice = setup([{ address: "t1", actions: [{ write: "끝\n[완료]" }, { write: "또 끝\n[완료]" }] }, { address: "t2" }]);
  const bad = await run(twice.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", twice.dir]);
  expect([bad.code, bad.json.outcome]).toEqual([3, "needs_user"]);
  expect(sent(twice.root).every((m) => m.to === "t1")).toBe(true);
});

test("a turn that keeps waiting ends at --turn-timeout with nothing sent", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", status: "working" }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir, "--turn-timeout", "1"]);
  expect([r.code, r.json.outcome]).toEqual([1, "timeout"]);
  expect(r.seconds).toBeLessThan(8);
  expect(r.out).toContain("r01 기존 작업 대기");
  expect(sent(root).filter((m) => m.to === "t2").length).toBe(0);
  expect(unfinished(dir)).toContain("- 전송 상태: 발송 안 함");
  expect(unfinished(dir)).toContain("중계만 멈춘 것");
});

test("a send that hangs is stopped at the deadline as unknown and never resent", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{ hang: true }, { write: "보고\n[보고]" }] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir, "--turn-timeout", "2"]);
  expect([r.code, r.json.outcome]).toEqual([1, "timeout"]);
  expect(r.seconds).toBeLessThan(10);
  expect(r.json.delivery).toStartWith("결과 불명");
  expect(sent(root).filter((m) => m.to === "t2").length).toBe(1);
  expect(unfinished(dir)).toContain("- 기대한 답변 경로: " + join(dir, "r01-b.md") + " (없음)");
  expect(unfinished(dir)).toContain("`hc read t2`");
}, 30_000);

test("a send that fails is unknown, not resent", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{ fail: true }, { write: "보고\n[보고]" }] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
  expect([r.code, r.json.outcome]).toEqual([1, "error"]);
  expect(r.json.delivery).toStartWith("결과 불명");
  expect(sent(root).filter((m) => m.to === "t2").length).toBe(1);
});

test("a stop after a proposal keeps the open draft, the delivery state and how to check the tab", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "의견\n## 최종안\n안 X\n[최종안]" }] }, { address: "t2", actions: [{ status: "blocked" }] }]);
  const r = await run(root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", dir]);
  expect([r.code, r.json.outcome, r.json.delivery]).toEqual([1, "blocked", "발송 확인 (요청)"]);
  const u = unfinished(dir);
  expect(u).toContain("## 아직 수락되지 않은 최종안 (A, " + join(dir, "r01-a.md") + ")\n\n안 X");
  expect(u).toContain("`hc get --json t2`");
  expect(u).toContain("- 마지막 단계: 응답 대기");
});

test("max rounds without agreement is unfinished, even with an unbacked [수락]", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "의견\n[계속]" }] }, { address: "t2", actions: [{ write: "[수락]" }] }]);
  const r = await run(root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", dir, "--max-rounds", "1"]);
  expect([r.code, r.json.outcome]).toEqual([2, "max_rounds"]);
  expect([existsSync(join(dir, "final.md")), existsSync(join(dir, "unfinished.md"))]).toEqual([false, true]);
});

test("same terminal twice, the caller's own terminal, and local as B are refused", async () => {
  const { root, dir } = setup([{ address: "t1", name: "one" }, { address: "t2" }]);
  const same = await run(root, ["direct", "--a", "t1", "--b", "one", "--goal", "g", "--dir", dir]);
  expect([same.code, same.json.outcome, same.json.transcript, same.json.result_file]).toEqual([1, "error", null, null]);
  expect(same.json.reason).toContain("같은 터미널");
  const own = await run(root, ["direct", "--a", "t2", "--b", "t1", "--goal", "g", "--dir", dir], "t1");
  expect(own.json.reason).toContain("자기 터미널");
  const localB = await run(root, ["direct", "--a", "t1", "--b", "local", "--goal", "g", "--dir", dir]);
  expect(localB.code).toBe(64);
  expect(existsSync(join(root, "sent.log"))).toBe(false);
});

test("a run folder holding any earlier run record is refused and left as it was", async () => {
  for (const record of ["transcript.md", "local-pending.json", "final.md", "unfinished.md", "r01-a.md", "r01-a.request-1.md"]) {
    const used = setup([{ address: "t1" }, { address: "t2" }]);
    writeFileSync(join(used.dir, record), "old");
    const r = await run(used.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", used.dir]);
    expect([record, r.code]).toEqual([record, 64]);
    expect(readFileSync(join(used.dir, record), "utf8")).toBe("old");
    expect(existsSync(join(used.root, "sent.log"))).toBe(false);
  }
});

test("numbers must be safe integers in range, the local timeout a finite positive number", async () => {
  const { root, dir } = setup([{ address: "t1" }, { address: "t2" }]);
  const base = ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir];
  const bad = [
    ["--max-rounds", "0"], ["--max-rounds", "1.5"], ["--max-rounds", "1e3"], ["--max-rounds", "9007199254740993"],
    ["--inline", "-1"], ["--inline=-1"], ["--inline", "abc"], ["--inline", "0x10"],
    ["--local-timeout", "0"], ["--local-timeout", "-1"], ["--local-timeout", "Infinity"], ["--local-timeout", "NaN"], ["--local-timeout", "1e400"], ["--local-timeout", "99999999999999"],
    ["--start-timeout", "0"], ["--start-timeout", "Infinity"], ["--turn-timeout", "0"], ["--turn-timeout", "1e400"],
  ];
  for (const flag of bad) expect([flag, (await run(root, [...base, ...flag])).code]).toEqual([flag, 64]);
  expect(existsSync(join(root, "sent.log"))).toBe(false);
});

test("a terminal with no agent (a plain shell) is never sent to", async () => {
  const shell = setup([{ address: "t1" }, { address: "t2", app: null }]);
  const r = await run(shell.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", shell.dir]);
  expect([r.code, r.json.outcome]).toEqual([1, "error"]);
  expect(r.json.reason).toContain("일반 셸");
  expect(existsSync(join(shell.root, "sent.log"))).toBe(false);
  const exited = setup([{ address: "t1", actions: [{ write: "지시\n[지시]", app: null }] }, { address: "t2", actions: [{ write: "보고\n[보고]" }] }]);
  const later = await run(exited.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", exited.dir]);
  expect([later.code, later.json.outcome]).toEqual([1, "error"]);
  expect(sent(exited.root).map((m) => m.to)).toEqual(["t1", "t2"]);
});

test("no follow-up send once the agent fell back to a shell after a missing or wrong reply", async () => {
  for (const first of [{ app: null }, { write: "x\n[완료]", app: null }]) {
    const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [first, { write: "보고\n[보고]" }] }]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
    expect([r.code, r.json.outcome]).toEqual([1, "error"]);
    expect(r.json.reason).toContain("일반 셸");
    expect(sent(root).filter((m) => m.to === "t2").length).toBe(1);
    expect(unfinished(dir)).toMatch(/- 전송 상태: 발송 확인 \(요청\) → 발송 안 함: .*\((재요청|교정)\)/);
  }
});

test("a send answered with nothing, garbage or a non-wait object is unknown, sent once, and keeps the open draft", async () => {
  for (const raw of ["", "malformed", '{"ok":true}', '{"started":true,"turn":1}', '{"started":true,"turn":1,"wait":{"ok":1}}', '{"started":false,"turn":1}']) {
    const { root, dir } = setup([{ address: "t1", actions: [{ write: "의견\n## 최종안\n안 X\n[최종안]" }] }, { address: "t2", actions: [{ raw }, { write: "[수락]" }] }]);
    const r = await run(root, ["debate", "--a", "t1", "--b", "t2", "--topic", "t", "--dir", dir]);
    expect([raw, r.code, r.json.outcome]).toEqual([raw, 1, "error"]);
    expect(sent(root).filter((m) => m.to === "t2").length).toBe(1);
    expect(unfinished(dir)).toContain("- 전송 상태: 결과 불명");
    expect(unfinished(dir)).toContain("## 아직 수락되지 않은 최종안 (A,");
  }
});

test("both the nested send result (started + wait) and the flat one are accepted", async () => {
  for (const flat of [false, true]) {
    const { root, dir } = setup([
      { address: "t1", actions: [{ write: "지시\n[지시]", flat }, { write: "끝\n[완료]", flat }] },
      { address: "t2", actions: [{ write: "보고\n[보고]", flat }] },
    ]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
    expect([flat, r.code, r.json.outcome, r.json.delivery]).toEqual([flat, 0, "done", "발송 확인 (요청)"]);
    expect(sent(root).length).toBe(3);
  }
});

test("started: false from hc send stops as unknown, sent once", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", actions: [{ notStarted: true }, { write: "보고\n[보고]" }] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
  expect([r.code, r.json.outcome]).toEqual([1, "error"]);
  expect(r.json.delivery).toContain("결과 불명: ");
  expect(r.json.reason).toContain("started: false");
  expect(sent(root).filter((m) => m.to === "t2").length).toBe(1);
});

test("garbage from hc get or hc wait stops the run before anything is sent", async () => {
  const get = setup([{ address: "t1" }, { address: "t2", raw: { get: "oops" } }]);
  const g = await run(get.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", get.dir]);
  expect([g.code, g.json.outcome, g.json.transcript]).toEqual([1, "error", null]);
  expect(g.json.reason).toContain("해석할 수 없습니다");
  expect(sent(get.root).length).toBe(0);
  const wait = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", status: "working", raw: { wait: "" } }]);
  const w = await run(wait.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", wait.dir]);
  expect([w.code, w.json.outcome]).toEqual([1, "error"]);
  expect(sent(wait.root).filter((m) => m.to === "t2").length).toBe(0);
  expect(unfinished(wait.dir)).toContain("- 전송 상태: 발송 안 함: ");
});

test("a new agent that works is used and, with --close, cleaned up after the run", async () => {
  const { root, dir } = setup([{ address: "t2", actions: [{ write: "보고\n[보고]" }] }], { actions: [{ write: "지시\n[지시]" }, { write: "끝\n[완료]" }] });
  const r = await run(root, ["direct", "--a", "new:mock-agent", "--b", "t2", "--goal", "g", "--dir", dir, "--close"]);
  expect([r.code, r.json.outcome]).toEqual([0, "done"]);
  expect(r.json.cleanup).toEqual([{ address: "t101", kill: "ok", rm: "ok" }]);
  expect(readFileSync(join(root, "killed.log"), "utf8")).toBe("kill t101\nrm t101\n");
});

test("a new agent whose hc run fails or names no address is left to check, never killed", async () => {
  for (const mock of [{ runFail: true }, { runRaw: "{}" }, { runRaw: "garbage" }]) {
    const { root, dir } = setup([{ address: "t2" }], undefined, mock);
    const r = await run(root, ["direct", "--a", "new:mock-agent", "--b", "t2", "--goal", "g", "--dir", dir, "--close"]);
    expect([mock, r.code, r.json.outcome]).toEqual([mock, 1, "error"]);
    expect(r.json.agents[0]).toMatchObject({ started: false, unconfirmed: true });
    expect(r.json.reason).toContain(`hc get --json ${r.json.agents[0].address}`);
    expect(r.json.cleanup).toEqual([]);
    expect(existsSync(join(root, "killed.log"))).toBe(false);
  }
});

test("a failed cleanup is reported, not hidden", async () => {
  const { root, dir } = setup([{ address: "t2" }], { status: "working" }, { cleanupFail: true });
  const r = await run(root, ["direct", "--a", "new:mock-agent", "--b", "t2", "--goal", "g", "--dir", dir, "--start-timeout", "1", "--close"]);
  expect([r.code, r.json.outcome]).toEqual([1, "timeout"]);
  expect(r.json.cleanup).toEqual([{ address: "t101", kill: expect.stringMatching(/^실패: /), rm: expect.stringMatching(/^실패: /) }]);
  expect(r.err).toContain("t101 정리 실패");
}, 30_000);

test("a hanging hc get or hc run at start ends at --start-timeout; an unconfirmed run is not killed", async () => {
  const get = setup([{ address: "t1" }, { address: "t2" }], undefined, { hang: ["get"] });
  const g = await run(get.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", get.dir, "--start-timeout", "1"]);
  expect([g.code, g.json.outcome]).toEqual([1, "timeout"]);
  expect(g.seconds).toBeLessThan(6);
  const spawn = setup([{ address: "t2" }], undefined, { hang: ["run"] });
  const s = await run(spawn.root, ["direct", "--a", "new:mock-agent", "--b", "t2", "--goal", "g", "--dir", spawn.dir, "--start-timeout", "1", "--close"]);
  expect([s.code, s.json.outcome]).toEqual([1, "timeout"]);
  expect(s.seconds).toBeLessThan(6);
  expect(s.json.agents[0]).toMatchObject({ started: false, unconfirmed: true });
  expect(s.json.agents[0].address).toStartWith("pp-");
  expect(s.json.reason).toContain("hc run 결과 불명");
  expect(existsSync(join(spawn.root, "killed.log"))).toBe(false);
}, 30_000);

test("a working agent is waited for, then checked again before the send", async () => {
  for (const [after, outcome] of [[{ status: "idle", app: null }, "error"], [{ status: "blocked" }, "blocked"], [{ status: "error" }, "error"]] as const) {
    const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }] }, { address: "t2", status: "working", afterWait: after }]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir]);
    expect([after, r.json.outcome]).toEqual([after, outcome]);
    expect(sent(root).filter((m) => m.to === "t2").length).toBe(0);
    expect(unfinished(dir)).toContain("- 전송 상태: 발송 안 함");
  }
});

test("a new agent that never gets ready times out and is still cleaned up", async () => {
  const { root, dir } = setup([{ address: "t2" }], { status: "working" });
  const r = await run(root, ["direct", "--a", "new:mock-agent", "--b", "t2", "--goal", "g", "--dir", dir, "--start-timeout", "1", "--close"]);
  expect([r.code, r.json.outcome, r.json.result_file]).toEqual([1, "timeout", null]);
  expect(r.json.agents).toEqual([{ key: "a", role: "지시·피드백", address: "t101", started: true }]);
  expect(readFileSync(join(root, "killed.log"), "utf8")).toBe("kill t101\nrm t101\n");
  expect(r.json.cleanup).toEqual([{ address: "t101", kill: "ok", rm: "ok" }]);
  expect(existsSync(join(root, "sent.log"))).toBe(false);
}, 30_000);

test("--work-dir points the run at an existing folder and must exist", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "지시\n[지시]" }, { write: "끝\n[완료]" }] }, { address: "t2", actions: [{ write: "보고\n[보고]" }] }]);
  const project = join(root, "project");
  expect((await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir, "--work-dir", project])).code).toBe(64);
  mkdirSync(project);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir, "--work-dir", project]);
  expect([r.code, r.json.outcome]).toEqual([0, "done"]);
  expect(sent(root).every((m) => !m.text.includes(join(dir, "work")))).toBe(true);
  expect(sent(root)[1]!.text).toContain(`${project} 폴더 안에서만`);
  expect(existsSync(join(dir, "work"))).toBe(false);
});

test("a reply longer than --inline goes as its file path", async () => {
  const { root, dir } = setup([{ address: "t1", actions: [{ write: "긴 지시문\n[지시]" }, { write: "끝\n[완료]" }] }, { address: "t2", actions: [{ write: "보고\n[보고]" }] }]);
  const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir, "--inline", "3"]);
  expect(r.code).toBe(0);
  expect(sent(root)[1]!.text).toContain(`===== 지시·피드백 답변 원문: ${join(dir, "r01-a.md")} =====`);
});

const EN = resolve(import.meta.dir, "../../skills/agent-pingpong/pingpong.ts");
for (const [locale, script, instruct, report, done, heading, final, accept, more, user] of [
  ["en", EN, "[INSTRUCT]", "[REPORT]", "[DONE]", "## Final proposal", "[FINAL]", "[ACCEPT]", "[CONTINUE]", "[NEEDS USER]"],
  ["ko", SCRIPT, "[지시]", "[보고]", "[완료]", "## 최종안", "[최종안]", "[수락]", "[계속]", "[사용자 판단 필요]"],
] as const) {
  const check = async (mode: string, a: string[], b: string[], extra: string[] = []) => {
    const { root, dir } = setup([
      { address: "t1", actions: a.map(write => ({ write })) },
      { address: "t2", actions: b.map(write => ({ write })) },
    ]);
    const flag = mode === "direct" ? "--goal" : "--topic";
    const r = await run(root, [mode, "--a", "t1", "--b", "t2", flag, "Review", "--dir", dir, ...extra], "", script);
    if (locale === "en") expect(sent(root).map(m => m.text).join("")).not.toMatch(/[가-힣]/);
    return { ...r, root, dir };
  };

  test(`${locale}: correct early completion and relay full reports through a revision`, async () => {
    const report1 = "First line\n\n  evidence\n" + report;
    const r = await check("direct", [done, "Check\n" + instruct, "Retry\n" + instruct, "Verified\n" + done], [report1, "Fixed\n" + report]);
    expect([r.code, r.json.outcome, r.json.corrections]).toEqual([0, "done", 1]);
    expect(sent(r.root)[3]!.text).toContain(report1);
    expect(readFileSync(join(r.dir, "final.md"), "utf8")).toContain("Verified");
  });

  test(`${locale}: ignore fenced example, reject mixed acceptance, accept revised proposal`, async () => {
    const draft = heading + "\n    exact draft\n" + final;
    const r = await check("debate", ["```\n" + draft + "\n```\n" + final, "Revise\n" + more, "Reasons\n" + accept, accept], ["Example only\n" + more, draft]);
    expect([r.code, r.json.outcome, r.json.corrections]).toEqual([0, "agreed", 1]);
    expect(readFileSync(join(r.dir, "final.md"), "utf8")).toContain("\n    exact draft\n");
  });

  test(`${locale}: unresolved decisions stop with a record`, async () => {
    const r = await check("direct", [instruct], ["Choose a target\n" + user]);
    expect([r.code, r.json.outcome]).toEqual([3, "needs_user"]);
    expect(unfinished(r.dir)).toContain("Choose a target");
  });

  test(`${locale}: a fenced example cannot be accepted`, async () => {
    const r = await check("debate", ["```\n" + heading + "\nexample\n```\n" + final], [accept], ["--max-rounds", "1"]);
    expect([r.code, r.json.outcome]).toEqual([2, "max_rounds"]);
    expect(existsSync(join(r.dir, "final.md"))).toBe(false);
  });
}

function waitForFile(path: string, ms: number): Promise<string> {
  const read = () => (existsSync(path) ? readFileSync(path, "utf8").trim() : "");
  return new Promise((done, fail) => {
    if (read()) return done(read());
    const w = watch(dirname(path), () => {
      if (!read()) return;
      clearTimeout(timer);
      w.close();
      done(read());
    });
    const timer = setTimeout(() => { w.close(); fail(new Error(`${path} did not appear within ${ms} ms`)); }, ms);
    cleanup.push(() => { clearTimeout(timer); w.close(); });
  });
}

for (const [locale, script, instruct, report, done, sentWord, notSent, unknown, delivery] of [
  ["en", EN, "[INSTRUCT]", "[REPORT]", "[DONE]", "sent", "not sent", "result unknown", "- Delivery: "],
  ["ko", SCRIPT, "[지시]", "[보고]", "[완료]", "발송 확인", "발송 안 함", "결과 불명", "- 전송 상태: "],
] as const) {
  const launcher = join(dirname(script), "pingpong-bg.sh");
  const reportText = `full report line 1\nfull report line 2\n${report}`;
  const toA = (root: string) => sent(root).filter((m) => m.to === "t1");

  test(`${locale}: a report waits through several check-ins while the review tab works, then goes in whole once it is idle`, async () => {
    const { root, dir } = setup([
      { address: "t1", actions: [{ write: `go\n${instruct}` }, { write: `ok\n${done}` }] },
      { address: "t2", actions: [{ write: reportText, poke: { address: "t1", status: "working", busyWaits: 3 } }] },
    ]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir], "", script);
    expect([r.code, r.json.outcome]).toEqual([0, "done"]);
    expect(toA(root).length).toBe(2);
    expect(toA(root)[1]).toMatchObject({ if: "idle", met: "idle" });
    expect(toA(root)[1]!.text).toContain(reportText);
    expect(r.out.split("\n").filter((l) => l.includes(locale === "en" ? "current work wait segment ended (status: working)" : "기존 작업 대기 구간 끝(상태: working)")).length).toBe(2);
  });

  test(`${locale}: when the review tab gets busy just before the text goes in, nothing is typed and the relay waits again`, async () => {
    const { root, dir } = setup([
      { address: "t1", actions: [{ write: `go\n${instruct}` }, { write: `ok\n${done}` }] },
      { address: "t2", actions: [{ write: reportText, poke: { address: "t1", raceTo: "working", busyWaits: 1 } }] },
    ]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir], "", script);
    expect([r.code, r.json.outcome]).toEqual([0, "done"]);
    expect(toA(root).map((m) => m.met)).toEqual(["idle", "idle"]);
    expect(toA(root)[1]!.text).toContain(reportText);
    expect(r.out).toContain(locale === "en" ? "nothing was typed, waiting again" : "아무것도 입력하지 않았고 다시 기다림");
    expect(r.json.delivery).toBe(`${sentWord} (${locale === "en" ? "request" : "요청"})`);
  });

  test(`${locale}: a tab whose resting status is not idle is sent to without the idle guard`, async () => {
    const { root, dir } = setup([
      { address: "t1", status: "done", actions: [{ write: `go\n${instruct}` }, { write: `ok\n${done}` }] },
      { address: "t2", actions: [{ write: reportText }] },
    ]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir], "", script);
    expect([r.code, r.json.outcome]).toEqual([0, "done"]);
    expect(toA(root).map((m) => m.if)).toEqual([null, null]);
  });

  test(`${locale}: a done tab that got busy just before the text went in is recorded as such`, async () => {
    const { root, dir } = setup([
      { address: "t1", status: "done", actions: [{ write: `go\n${instruct}` }, { write: `ok\n${done}` }] },
      { address: "t2", actions: [{ write: reportText, poke: { address: "t1", raceTo: "working", busyWaits: 1 } }] },
    ]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir], "", script);
    expect(toA(root).map((m) => m.met)).toEqual(["done", "working"]);
    expect(readFileSync(join(dir, "transcript.md"), "utf8")).toContain(locale === "en" ? "(request, sent (the tab was working when it went in))" : "(요청, 발송 확인(입력 당시 탭이 작업 중))");
    expect(r.json.outcome).toBe("done");
  });

  test(`${locale}: a failed send is recorded as unknown and never resent`, async () => {
    const { root, dir } = setup([{ address: "t1", actions: [{ write: `go\n${instruct}` }] }, { address: "t2", actions: [{ fail: true }, { write: reportText }] }]);
    const r = await run(root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", dir], "", script);
    expect([r.code, r.json.outcome]).toEqual([1, "error"]);
    expect(sent(root).filter((m) => m.to === "t2").length).toBe(1);
    expect(unfinished(dir)).toContain(delivery + unknown);
  });

  test(`${locale}: a tab that exits while working on a request, or before it, is recorded and not sent to again`, async () => {
    const during = setup([{ address: "t1", actions: [{ write: `go\n${instruct}` }] }, { address: "t2", actions: [{ exit: true }, { write: reportText }] }]);
    const a = await run(during.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", during.dir], "", script);
    expect([a.code, a.json.outcome]).toEqual([1, "error"]);
    expect(sent(during.root).filter((m) => m.to === "t2").length).toBe(1);
    expect(unfinished(during.dir)).toContain(`${delivery}${sentWord} (`);
    const before = setup([{ address: "t1", actions: [{ write: `go\n${instruct}`, poke: { address: "t2", finished: true } }] }, { address: "t2" }]);
    const b = await run(before.root, ["direct", "--a", "t1", "--b", "t2", "--goal", "g", "--dir", before.dir], "", script);
    expect([b.code, b.json.outcome]).toEqual([1, "error"]);
    expect(sent(before.root).filter((m) => m.to === "t2").length).toBe(0);
    expect(unfinished(before.dir)).toContain(`${delivery}${notSent}: `);
  });

  const bg = (root: string, args: string[], extraEnv: Record<string, string> = {}) =>
    Bun.spawn(["bash", launcher, ...args], {
      env: { ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: "", ...extraEnv },
      stdout: "pipe", stderr: "pipe",
    });
  const bgRun = async (root: string, args: string[], extraEnv: Record<string, string> = {}) => {
    const p = bg(root, args, extraEnv);
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { out, err, code };
  };
  const twoTabs = () => setup([
    { address: "t1", actions: [{ write: `go\n${instruct}` }, { write: `ok\n${done}` }] },
    { address: "t2", actions: [{ write: reportText }] },
  ]);

  test(`${locale}: the launcher refuses new tabs, local, unknown tabs and a used folder`, async () => {
    const { root, dir } = twoTabs();
    const fresh = join(root, "fresh");
    for (const [a, b] of [["new:claude", "t2"], ["local", "t2"], ["t1", "t9"]]) {
      expect([a, b, (await bgRun(root, ["start", "--dir", fresh, "direct", "--a", a!, "--b", b!, "--goal", "g"])).code]).toEqual([a, b, 64]);
    }
    writeFileSync(join(dir, "old.txt"), "x");
    expect((await bgRun(root, ["start", "--dir", dir, "direct", "--a", "t1", "--b", "t2", "--goal", "g"])).code).toBe(64);
    expect(existsSync(fresh)).toBe(false);
    expect(sent(root).length).toBe(0);
  });

  test(`${locale}: the launcher runs a relay as a background process and reports its end`, async () => {
    const { root } = twoTabs();
    const run = join(root, "bg-run");
    const started = await bgRun(root, ["start", "--dir", run, "direct", "--a", "t1", "--b", "t2", "--goal", "g"]);
    expect(started.code).toBe(0);
    expect(await waitForFile(join(run, "relay.exit"), 20_000)).toBe("0");
    expect(existsSync(join(run, "final.md"))).toBe(true);
    const status = await bgRun(root, ["status", "--dir", run]);
    expect(status.out).toContain(locale === "en" ? "state: ended (exit 0)" : "상태: 끝남(종료 0)");
    expect(readFileSync(join(run, "relay.log"), "utf8")).toContain('"outcome": "done"');
  }, 30_000);

  test(`${locale}: a background run waits while the review tab works through the person's turn, then delivers once it is idle`, async () => {
    const { root } = setup([
      { address: "t1", actions: [{ write: `go\n${instruct}` }, { write: `ok\n${done}` }] },
      { address: "t2", actions: [{ write: reportText, poke: { address: "t1", status: "working", busyWaits: 3 } }] },
    ]);
    const run = join(root, "bg-busy");
    expect((await bgRun(root, ["start", "--dir", run, "direct", "--a", "t1", "--b", "t2", "--goal", "g"])).code).toBe(0);
    expect(await waitForFile(join(run, "relay.exit"), 20_000)).toBe("0");
    const log = readFileSync(join(run, "relay.log"), "utf8");
    expect(log.split("\n").filter((l) => l.includes(locale === "en" ? "current work wait segment ended (status: working)" : "기존 작업 대기 구간 끝(상태: working)")).length).toBe(2);
    expect(toA(root)[1]).toMatchObject({ if: "idle", met: "idle" });
    expect(toA(root)[1]!.text).toContain(reportText);
  }, 30_000);

  test(`${locale}: stopping a background relay ends its whole process group and leaves the tabs alone`, async () => {
    const { root } = setup([{ address: "t1", actions: [{ write: `go\n${instruct}` }] }, { address: "t2", actions: [{ hang: true }] }]);
    const run = join(root, "bg-stop");
    expect((await bgRun(root, ["start", "--dir", run, "direct", "--a", "t1", "--b", "t2", "--goal", "g"])).code).toBe(0);
    const pid = Number(readFileSync(join(run, "relay.pid"), "utf8"));
    expect((await bgRun(root, ["status", "--dir", run])).out).toContain(locale === "en" ? "state: running" : "상태: 실행 중");
    expect((await bgRun(root, ["stop", "--dir", run])).code).toBe(0);
    expect(readFileSync(join(run, "relay.exit"), "utf8").trim()).toBe("stopped");
    expect(() => process.kill(-pid, 0)).toThrow();
    expect(existsSync(join(root, "killed.log"))).toBe(false);
  }, 30_000);

  for (const useTmux of [false, true]) {
    test.skipIf(useTmux && !Bun.which("tmux"))(`${locale}: started from the review tab itself (${useTmux ? "tmux" : "setsid"}), the relay keeps that tab as remote A, never local`, async () => {
      const { root } = twoTabs();
      const run = join(root, useTmux ? "self-tmux" : "self-setsid");
      const extra: Record<string, string> = { HC_TERMINAL_ID: "t1" };
      if (useTmux) {
        const tmuxDir = mkdtempSync(join(tmpdir(), "pp-tmux-"));
        cleanup.push(() => { Bun.spawnSync(["tmux", "kill-server"], { env: { ...process.env, TMUX_TMPDIR: tmuxDir } }); rmSync(tmuxDir, { recursive: true, force: true }); });
        Object.assign(extra, { TMUX_TMPDIR: tmuxDir, TMUX: "" });
      }
      const started = await bgRun(root, ["start", ...(useTmux ? ["--tmux"] : []), "--dir", run, "direct", "--a", "t1", "--b", "t2", "--goal", "g"], extra);
      expect(started.code).toBe(0);
      expect(await waitForFile(join(run, "relay.exit"), 20_000)).toBe("0");
      const log = readFileSync(join(run, "relay.log"), "utf8");
      const result = JSON.parse(log.slice(log.lastIndexOf("\n{") + 1));
      expect([result.outcome, result.agents.map((g: { address: string }) => g.address)]).toEqual(["done", ["t1", "t2"]]);
      expect(sent(root).map((m) => m.to)).toEqual(["t1", "t2", "t1"]);
      expect(readdirSync(run).some((n) => n.includes("request") || n === "local-pending.json")).toBe(false);
    }, 30_000);
  }

  test(`${locale}: the launcher never turns a refused tab into --a local`, async () => {
    const { root } = twoTabs();
    const run = join(root, "no-local");
    const r = await bgRun(root, ["start", "--dir", run, "direct", "--a", "t9", "--b", "t2", "--goal", "g"], { HC_TERMINAL_ID: "t1" });
    expect(r.code).toBe(64);
    expect(existsSync(run)).toBe(false);
    expect(sent(root).length).toBe(0);
    expect((await bgRun(root, ["start", "--dir", run, "direct", "--a", "local", "--b", "t2", "--goal", "g"], { HC_TERMINAL_ID: "t1" })).code).toBe(64);
  });

  test.skipIf(!Bun.which("tmux"))(`${locale}: the launcher can run the relay in its own tmux session`, async () => {
    const { root } = twoTabs();
    const tmuxDir = mkdtempSync(join(tmpdir(), "pp-tmux-"));
    cleanup.push(() => { Bun.spawnSync(["tmux", "kill-server"], { env: { ...process.env, TMUX_TMPDIR: tmuxDir } }); rmSync(tmuxDir, { recursive: true, force: true }); });
    const run = join(root, "bg-tmux");
    const started = await bgRun(root, ["start", "--tmux", "--dir", run, "direct", "--a", "t1", "--b", "t2", "--goal", "g"], { TMUX_TMPDIR: tmuxDir, TMUX: "" });
    expect(started.code).toBe(0);
    expect(existsSync(join(run, "relay.tmux"))).toBe(true);
    expect(await waitForFile(join(run, "relay.exit"), 20_000)).toBe("0");
    expect(existsSync(join(run, "final.md"))).toBe(true);
  }, 30_000);
}
