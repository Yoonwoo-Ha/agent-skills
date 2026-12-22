import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BIN = resolve(import.meta.dir, "../agent-handoff/bin");
let script = ""; // the language version under test
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

interface Tab { address: string; tab?: string; app?: string | null; status?: string; state?: string; waits?: string[]; raceTo?: string; send?: "error" | null; createdMs?: number; gets?: string[] }

function setup(change: Record<string, Partial<Tab>> = {}, extra: Tab[] = []) {
  const root = mkdtempSync(join(tmpdir(), "council-test-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const tabs = ["t1", "t2", "t3", "t9"].map((address) => ({ address, tab: `tab ${address}`, status: "idle", createdMs: 1, ...change[address] }));
  writeFileSync(join(root, "state.json"), JSON.stringify({ tabs: [...tabs, ...extra.map((t) => ({ status: "idle", ...t }))] }));
  writeFileSync(join(root, "topic.md"), "the question");
  return { root, dir: join(root, "run") };
}
const env = (root: string, self = "") => ({ ...process.env, PATH: `${BIN}:${process.env["PATH"]}`, MOCK_HC_DIR: root, HC_TERMINAL_ID: self });
function patch(root: string, address: string, change: Partial<Tab>) {
  expect(Bun.spawnSync([join(BIN, "hc"), "mock-set", address, JSON.stringify(change)], { env: env(root) }).exitCode).toBe(0);
}
/** Polls observable state; the test's own timeout bounds it. */
async function until(ready: () => boolean) {
  while (!ready()) await Bun.sleep(5);
}
const sent = (root: string) => (existsSync(join(root, "sent.log")) ? readFileSync(join(root, "sent.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { to: string; text: string }) : []);
const to = (root: string, address: string) => sent(root).filter((m) => m.to === address).map((m) => m.text);
const spawn = (root: string, args: string[], self = "", more: Record<string, string> = {}) =>
  Bun.spawn([process.execPath, script, ...args], { env: { ...env(root, self), ...more }, stdout: "pipe", stderr: "pipe" });
async function run(root: string, args: string[], self = "", more: Record<string, string> = {}) {
  const p = spawn(root, args, self, more);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
const initArgs = (root: string, dir: string, members = "t1,t2,t3", chair = "t9") => ["init", "--dir", dir, "--topic", join(root, "topic.md"), "--members", members, "--chair", chair];
const init = (root: string, dir: string, members?: string, chair?: string) => run(root, initArgs(root, dir, members, chair), "t9");
const tabOf = (id: string) => (id === "chair" ? "t9" : id.replace("m", "t"));
function submitArgs(root: string, dir: string, stage: number, from: string, text: string) {
  const file = join(root, `${from}-${crypto.randomUUID()}.md`);
  writeFileSync(file, text);
  return ["submit", "--dir", dir, "--stage", String(stage), "--from", from, "--file", file];
}
const submit = (root: string, dir: string, stage: number, from: string, text: string) => run(root, submitArgs(root, dir, stage, from, text), tabOf(from));
const resend = (root: string, dir: string, self = "t9", ...more: string[]) => run(root, ["resend", "--dir", dir, ...more], self);
const delivery = (dir: string, key: string) => {
  const file = join(dir, "delivery", `${key}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).state as string) : null;
};
const counts = (root: string) => ["t1", "t2", "t3"].map((t) => to(root, t).length);
const replyFile = (dir: string, key: string) => join(dir, "replies", `${key}.md`);
async function deadPid() {
  const p = Bun.spawn(["true"]);
  await p.exited;
  return p.pid;
}
/** Starts the last submit of stage 1 while t1 is busy and returns once m3's own next step is on its stdout. */
async function lastSubmitWhileBusy(root: string, dir: string) {
  await init(root, dir);
  for (const id of ["m1", "m2"]) await submit(root, dir, 1, id, id);
  patch(root, "t1", { status: "working" });
  const p = spawn(root, submitArgs(root, dir, 1, "m3", "m3"), "t3");
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes(replyFile(dir, "2-m3"))) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`the command ended without the next step: ${out}`);
    out += new TextDecoder().decode(value);
  }
  await until(() => delivery(dir, "2-m2") === "sent" && delivery(dir, "2-m1") === "waiting");
  return p;
}
const aliases = (dir: string) => JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).aliases as Record<string, string>;

/** A PATH folder with bun, and with `hc` only when a script for it is given. */
function pathWith(root: string, hc?: string) {
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "bun"));
  if (hc !== undefined) writeFileSync(join(bin, "hc"), hc, { mode: 0o755 });
  return { PATH: bin };
}

for (const folder of ["agent-council", "agent-council-ko"]) describe(folder, () => {
  beforeAll(() => {
    script = resolve(import.meta.dir, `../../skills/${folder}/council.ts`);
  });

  test("a full council: blind first stage, others' anonymous answers after that, and the chair's synthesis reveals the names", async () => {
    const { root, dir } = setup();
    expect((await init(root, dir)).code).toBe(0);
    expect(sent(root).map((m) => m.to).sort()).toEqual(["t1", "t2", "t3"]);
    const name = aliases(dir);
    expect(Object.values(name).sort()).toEqual(["A", "B", "C"]);

    for (const stage of [1, 2, 3]) {
      for (const id of ["m1", "m2"]) expect((await submit(root, dir, stage, id, `  ${stage} by ${id}\n\n`)).code).toBe(0);
      expect([sent(root).length, readdirSync(join(dir, "shared")).length]).toEqual([3 + (stage - 1) * 2, (stage - 1) * 3]);
      const last = await submit(root, dir, stage, "m3", `  ${stage} by m3\n\n`);
      expect(last.code).toBe(0);
      for (const id of ["m1", "m2", "m3"]) expect(readFileSync(join(dir, "shared", `${stage}-${name[id]}.md`), "utf8")).toBe(`  ${stage} by ${id}\n\n`);
      if (stage === 3) continue;
      expect(last.out).toContain(`--stage ${stage + 1} --from m3 --file ${replyFile(dir, `${stage + 1}-m3`)}`);
      const message = to(root, "t1").at(-1)!;
      expect(["m1", "m2", "m3"].map((id) => message.includes(join(dir, "shared", `${stage}-${name[id]}.md`)))).toEqual([false, true, true]);
      const words = message.replaceAll(root, "").replaceAll(script, ""); // a folder name may contain any of these by chance
      expect(["t2", "m2", "t3", "m3"].filter((other) => words.includes(other))).toEqual([]);
      if (stage === 2) expect(["m1", "m2", "m3"].map((id) => message.includes(join(dir, "shared", `1-${name[id]}.md`)))).toEqual([true, false, false]);
    }

    expect(to(root, "t9").length).toBe(1);
    for (const file of readdirSync(join(dir, "shared"))) expect(to(root, "t9")[0]).toContain(file);
    expect(readdirSync(join(dir, "shared")).length).toBe(9);
    expect(to(root, "t9")[0]).toContain("--stage 4 --from chair");
    expect((await submit(root, dir, 4, "chair", "synthesis")).code).toBe(0);
    expect(readFileSync(join(dir, "final.md"), "utf8")).toBe("synthesis");
    expect(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).aliases[name["m2"]!].address).toBe("t2");
    expect((await submit(root, dir, 4, "chair", "again")).code).toBe(65);
  });

  test("two members are enough for a full council, and neither can be dropped", async () => {
    const { root, dir } = setup();
    expect((await init(root, dir, "t1,t2")).code).toBe(0);
    const name = aliases(dir);
    expect(Object.values(name).sort()).toEqual(["A", "B"]);
    for (const stage of [1, 2, 3]) {
      expect((await submit(root, dir, stage, "m1", `${stage} by m1`)).code).toBe(0);
      expect((await run(root, ["advance", "--dir", dir, "--without", "m2"], "t9")).code).toBe(65);
      const last = await submit(root, dir, stage, "m2", `${stage} by m2`);
      expect(last.code).toBe(0);
      if (stage < 3) expect([to(root, "t1").at(-1)!, last.out].map((message, i) => message.includes(join(dir, "shared", `${stage}-${name[i === 0 ? "m2" : "m1"]}.md`)))).toEqual([true, true]);
    }
    expect([...counts(root), to(root, "t9").length]).toEqual([3, 1, 0, 1]);
    expect(readdirSync(join(dir, "shared")).length).toBe(6);
    expect((await submit(root, dir, 4, "chair", "synthesis")).code).toBe(0);
  });

  test("init takes Ovis tab names and refuses ambiguous or unknown tabs, shells, repeated tabs, a chair who is a member, and bad counts", async () => {
    const { root, dir } = setup({}, [{ address: "t4", app: null }, { address: "t5", tab: "twin" }, { address: "t6", tab: "twin" }]);
    for (const [members, chair, code] of [
      ["t1,t2,twin", "t9", 65], ["t1,t2,nobody", "t9", 65], ["t1,t2,t4", "t9", 65], ["t1,t2,tab t2", "t9", 65],
      ["t1,t2,t3", "t3", 65], ["t1", "t9", 64], ["t1,t2,t3,t4,t5,t6", "t9", 64], ["t1,t2,new:codex", "t9", 64],
    ] as const) expect([members, (await init(root, dir, members, chair)).code, existsSync(dir)]).toEqual([members, code, false]);
    expect((await init(root, dir, "tab t1,t2,t3", "tab t9")).code).toBe(0);
    expect((await init(root, dir)).code).toBe(65);
    expect(sent(root).length).toBe(3);
  });

  test("a blocked tab does not hold up the others; resend reaches only that tab", async () => {
    const { root, dir } = setup({ t2: { status: "blocked" } });
    expect((await init(root, dir)).code).toBe(1);
    expect(["1-m1", "1-m2", "1-m3"].map((k) => delivery(dir, k))).toEqual(["sent", "not_sent", "sent"]);
    patch(root, "t2", { status: "idle" });
    expect((await resend(root, dir)).code).toBe(0);
    expect(counts(root)).toEqual([1, 1, 1]);
    expect((await resend(root, dir)).code).toBe(0);
    expect(sent(root).length).toBe(3);
  });

  test("a failed delivery keeps the last answer and the opened stage", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    await submit(root, dir, 1, "m1", "one");
    await submit(root, dir, 1, "m2", "two");
    patch(root, "t1", { createdMs: 2 });
    const last = await submit(root, dir, 1, "m3", "three");
    expect([last.code, last.out.includes("--from m3"), existsSync(join(dir, "stage-2.json"))]).toEqual([1, true, true]);
    expect(["2-m1", "2-m2", "2-m3"].map((k) => delivery(dir, k))).toEqual(["not_sent", "sent", "sent"]);
  });

  test("a send with an unknown result is repeated only by --retry, which refuses answered members, outsiders and running deliveries", async () => {
    const { root, dir } = setup({ t2: { send: "error" } });
    expect((await init(root, dir)).code).toBe(1);
    expect(delivery(dir, "1-m2")).toBe("unknown");
    expect((await resend(root, dir)).code).toBe(1);
    expect(counts(root)).toEqual([1, 1, 1]);
    const retry = async (id: string) => (await resend(root, dir, "t9", "--retry", id)).code;

    patch(root, "t2", { send: null });
    expect([await retry("m2"), delivery(dir, "1-m2"), ...counts(root)]).toEqual([0, "sent", 1, 2, 1]);
    expect([await retry("m2"), ...counts(root)]).toEqual([0, 1, 3, 1]);
    expect([await retry("m7"), await retry("chair")]).toEqual([65, 65]);

    patch(root, "t2", { status: "working" });
    const running = spawn(root, ["resend", "--dir", dir, "--retry", "m2"], "t9");
    await until(() => delivery(dir, "1-m2") === "waiting");
    expect(await retry("m2")).toBe(65);
    patch(root, "t2", { status: "idle" });
    expect([await running.exited, ...counts(root)]).toEqual([0, 1, 4, 1]);

    await submit(root, dir, 1, "m2", "two");
    expect([await retry("m2"), ...counts(root)]).toEqual([65, 1, 4, 1]);
  });

  test("a busy tab is waited for, also when it starts working just before the send", async () => {
    const { root, dir } = setup({ t1: { status: "working", waits: ["working", "idle"] }, t2: { raceTo: "working", waits: ["idle"] }, t3: { status: "done" } });
    expect((await init(root, dir)).code).toBe(0);
    expect(["t1", "t2", "t3"].map((t) => to(root, t).length)).toEqual([1, 1, 1]);
  });

  test("the last two answers arriving together open the next stage once and reach every member once", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    await submit(root, dir, 1, "m1", "one");
    const both = await Promise.all([submit(root, dir, 1, "m2", "two"), submit(root, dir, 1, "m3", "three")]);
    expect(both.map((r) => r.code)).toEqual([0, 0]);
    const own = both.filter((r) => r.out.includes(join(dir, "replies", "2-"))).length;
    expect([own, sent(root).length]).toEqual([1, 5]);
  });

  test("answers cannot be replaced, empty, early or from outsiders", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    expect((await submit(root, dir, 1, "m1", "one")).code).toBe(0);
    for (const [stage, from, text] of [[1, "m1", "changed"], [1, "m2", " \n"], [1, "m7", "x"], [1, "chair", "x"], [4, "chair", "too early"]] as const) {
      expect([stage, from, (await submit(root, dir, stage, from, text)).code]).toEqual([stage, from, 65]);
    }
    expect([readFileSync(join(dir, "raw", "1-m1.md"), "utf8"), existsSync(join(dir, "final.md"))]).toEqual(["one", false]);
  });

  test("advance drops only named members without an answer, keeps two, and the dropped member is out", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    await submit(root, dir, 1, "m1", "one");
    const advance = (ids: string) => run(root, ["advance", "--dir", dir, "--without", ids], "t9");
    for (const ids of ["m2", "m1", "m2,m3", "m8"]) expect([ids, (await advance(ids)).code]).toEqual([ids, 65]);
    await submit(root, dir, 1, "m2", "two");
    expect((await advance("m3")).code).toBe(0);
    expect(["t1", "t2", "t3"].map((t) => to(root, t).length)).toEqual([2, 2, 1]);
    for (const stage of [1, 2]) expect((await submit(root, dir, stage, "m3", "late")).code).toBe(65);
    expect(readdirSync(join(dir, "shared")).length).toBe(2);
  });

  test("stopping while a tab is busy types nothing there, and resend finishes the delivery", async () => {
    const { root, dir } = setup({ t2: { status: "working" } });
    const p = spawn(root, initArgs(root, dir), "t9");
    await until(() => ["1-m1", "1-m3"].every((k) => delivery(dir, k) === "sent"));
    p.kill("SIGTERM");
    expect(await p.exited).toBe(130);
    expect([delivery(dir, "1-m2"), to(root, "t2").length]).toEqual(["not_sent", 0]);
    patch(root, "t2", { status: "idle" });
    expect((await resend(root, dir)).code).toBe(0);
    expect(counts(root)).toEqual([1, 1, 1]);
  });

  test("repeating a finished stage's command stores nothing, and the right answer is still accepted", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    for (const id of ["m1", "m2", "m3"]) await submit(root, dir, 1, id, `${id} first`);
    expect((await submit(root, dir, 1, "m1", "m1 first")).code).toBe(65);
    expect(existsSync(join(dir, "raw", "2-m1.md"))).toBe(false);
    expect((await submit(root, dir, 2, "m1", "m1 second")).code).toBe(0);
    expect(readFileSync(join(dir, "raw", "2-m1.md"), "utf8")).toBe("m1 second");
    const file = join(root, "topic.md");
    for (const stage of [[], ["--stage", "5"]]) expect((await run(root, ["submit", "--dir", dir, ...stage, "--from", "m2", "--file", file])).code).toBe(64);
  });

  for (const [signal, left] of [["SIGTERM", "not_sent"], ["SIGKILL", "waiting"]] as const) {
    test(`the submitter's own next step is printed before a busy tab is waited for and survives ${signal}`, async () => {
      const { root, dir } = setup();
      const p = await lastSubmitWhileBusy(root, dir);
      expect([delivery(dir, "2-m3"), p.exitCode]).toEqual(["waiting", null]);
      p.kill(signal);
      await p.exited;
      expect(delivery(dir, "2-m3")).toBe(left);
      patch(root, "t1", { status: "idle" });
      const again = await resend(root, dir, "t3");
      expect([again.code, again.out.includes(replyFile(dir, "2-m3")), delivery(dir, "2-m3")]).toEqual([0, true, "sent"]);
      expect(counts(root)).toEqual([2, 2, 1]);
    });
  }

  test("the submitter's own part counts as sent when the command ends", async () => {
    const { root, dir } = setup();
    const p = await lastSubmitWhileBusy(root, dir);
    patch(root, "t1", { status: "idle" });
    expect([await p.exited, delivery(dir, "2-m3"), ...counts(root)]).toEqual([0, "sent", 2, 2, 1]);
  });

  test("resend does not repeat a stage to a member who already answered it", async () => {
    const { root, dir } = setup();
    const p = await lastSubmitWhileBusy(root, dir);
    p.kill("SIGTERM");
    await p.exited;
    expect((await submit(root, dir, 2, "m3", "second")).code).toBe(0);
    patch(root, "t1", { status: "idle" });
    const again = await resend(root, dir, "t3");
    expect([again.code, again.out.includes(replyFile(dir, "2-m3")), ...counts(root)]).toEqual([0, false, 2, 2, 1]);
  });

  test("a delivery still waiting when its stage passes is cancelled without typing or failing", async () => {
    const { root, dir } = setup({ t1: { status: "working" } });
    const p = spawn(root, initArgs(root, dir), "t9");
    await until(() => ["1-m2", "1-m3"].every((k) => delivery(dir, k) === "sent") && delivery(dir, "1-m1") === "waiting");
    for (const id of ["m2", "m3"]) expect((await submit(root, dir, 1, id, id)).code).toBe(0);
    expect((await run(root, ["advance", "--dir", dir, "--without", "m1"], "t9")).code).toBe(0);
    patch(root, "t1", { status: "idle" });
    expect([await p.exited, delivery(dir, "1-m1"), ...counts(root)]).toEqual([0, "cancelled", 0, 2, 2]);
  });

  test("a delivery still waiting when its member answers is cancelled", async () => {
    const { root, dir } = setup({ t1: { status: "working" } });
    const p = spawn(root, initArgs(root, dir), "t9");
    await until(() => delivery(dir, "1-m1") === "waiting");
    expect((await submit(root, dir, 1, "m1", "one")).code).toBe(0);
    patch(root, "t1", { status: "idle" });
    expect([await p.exited, delivery(dir, "1-m1"), to(root, "t1").length]).toEqual([0, "cancelled", 0]);
  });

  test("overlapping resends open a stage left unopened once and reach every member once", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    for (const id of ["m1", "m2"]) await submit(root, dir, 1, id, id);
    writeFileSync(join(dir, "raw", "1-m3.md"), "m3"); // the state a submit killed before opening the stage leaves
    await Promise.all([resend(root, dir), resend(root, dir)]);
    expect(JSON.parse(readFileSync(join(dir, "stage-2.json"), "utf8")).inputs).toEqual(["m1", "m2", "m3"]);
    expect([existsSync(join(dir, "stage-3.json")), ...counts(root)]).toEqual([false, 2, 2, 2]);
    expect((await submit(root, dir, 2, "m3", "second")).code).toBe(0);
  });

  test("locks of dead commands are cleared with any delivery record, also by overlapping resends", async () => {
    const { root, dir } = setup({ t1: { status: "blocked" }, t2: { status: "blocked" }, t3: { status: "blocked" } });
    expect((await init(root, dir)).code).toBe(1);
    unlinkSync(join(dir, "delivery", "1-m1.json"));
    const dead = await deadPid();
    for (const id of ["m1", "m2", "m3"]) writeFileSync(join(dir, "delivery", `1-${id}.json.lock`), String(dead));
    for (const t of ["t1", "t2", "t3"]) patch(root, t, { status: "idle" });
    await Promise.all([1, 2, 3, 4].map(() => resend(root, dir)));
    expect(counts(root)).toEqual([1, 1, 1]);
    expect(readdirSync(join(dir, "delivery")).sort()).toEqual(["1-m1.json", "1-m2.json", "1-m3.json"]);
  });

  test("a dead lock another live command is clearing is left alone; a cleaner that died is replaced", async () => {
    const { root, dir } = setup({ t1: { status: "blocked" } });
    await init(root, dir);
    patch(root, "t1", { status: "idle" });
    const dead = await deadPid();
    const lock = join(dir, "delivery", "1-m1.json.lock");
    writeFileSync(lock, String(dead));
    writeFileSync(`${lock}.${dead}`, String(process.pid));
    expect([(await resend(root, dir)).code, readFileSync(lock, "utf8"), to(root, "t1").length]).toEqual([1, String(dead), 0]);
    writeFileSync(`${lock}.${dead}`, String(await deadPid()));
    expect([(await resend(root, dir)).code, to(root, "t1").length, existsSync(lock)]).toEqual([0, 1, false]);
  });

  test("delivery records are replaced whole, and shared copies are made once", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    for (const id of ["m1", "m2"]) await submit(root, dir, 1, id, id);
    patch(root, "t1", { status: "blocked" });
    expect((await submit(root, dir, 1, "m3", "m3")).code).toBe(1);
    const record = join(dir, "delivery", "2-m1.json");
    const old = join(root, "old.json");
    linkSync(record, old); // writing in place would change this name too
    const before = readFileSync(old, "utf8");
    const copies = () => readdirSync(join(dir, "shared")).map((f) => statSync(join(dir, "shared", f), { bigint: true })).map((s) => [s.ino, s.mtimeNs]);
    const made = copies();
    patch(root, "t1", { status: "idle" });
    expect((await resend(root, dir)).code).toBe(0);
    expect([delivery(dir, "2-m1"), readFileSync(old, "utf8")]).toEqual(["sent", before]);
    expect(copies()).toEqual(made);
  });

  test("the submit command in a message runs as is when paths contain spaces and quotes", async () => {
    const { root } = setup();
    const odd = join(root, "it's a $HOME folder");
    mkdirSync(odd);
    const moved = join(odd, "council.ts");
    copyFileSync(script, moved);
    const dir = join(odd, "run");
    const started = Bun.spawn(["bun", moved, ...initArgs(root, dir)], { env: env(root, "t9"), stdout: "ignore", stderr: "ignore" });
    expect(await started.exited).toBe(0);
    writeFileSync(replyFile(dir, "1-m1"), "one");
    const command = /bun .* submit .*/.exec(to(root, "t1")[0]!)![0];
    expect(await Bun.spawn(["sh", "-c", command], { env: env(root, "t1"), stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    expect(readFileSync(join(dir, "raw", "1-m1.md"), "utf8")).toBe("one");
  });

  test("a registered tab cannot submit for another member or the chair, also after it was dropped", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    const as = async (tab: string, stage: number, from: string) => (await run(root, submitArgs(root, dir, stage, from, `${from} by ${tab}`), tab)).code;
    expect([await as("t1", 1, "m3"), readdirSync(join(dir, "raw"))]).toEqual([65, []]);
    for (const id of ["m1", "m2"]) expect((await submit(root, dir, 1, id, id)).code).toBe(0);
    expect([await as("t1", 1, "m3"), await as("t9", 1, "m3")]).toEqual([65, 65]);
    expect([readdirSync(join(dir, "raw")).sort(), existsSync(join(dir, "stage-2.json"))]).toEqual([["1-m1.md", "1-m2.md"], false]);
    expect([await as("t3", 1, "m3"), ...counts(root)]).toEqual([0, 2, 2, 1]);

    for (const id of ["m1", "m2"]) await submit(root, dir, 2, id, id);
    expect((await run(root, ["advance", "--dir", dir, "--without", "m3"], "t9")).code).toBe(0);
    expect([await as("t3", 3, "m1"), existsSync(join(dir, "raw", "3-m1.md"))]).toEqual([65, false]);
    for (const id of ["m1", "m2"]) expect((await submit(root, dir, 3, id, id)).code).toBe(0);
    expect([await as("t3", 4, "chair"), await as("t1", 4, "chair")]).toEqual([65, 65]);
    expect(["final.md", "result.json"].map((f) => existsSync(join(dir, f)))).toEqual([false, false]);
    expect(await as("t9", 4, "chair")).toBe(0);
  });

  test("a submit from an unregistered address follows --from and prints only that member's next step", async () => {
    const { root, dir } = setup();
    await init(root, dir);
    for (const id of ["m1", "m2"]) await submit(root, dir, 1, id, id);
    const last = await run(root, submitArgs(root, dir, 1, "m3", "m3"), "t77");
    expect([last.code, ...["m1", "m2", "m3"].map((id) => last.out.includes(replyFile(dir, `2-${id}`)))]).toEqual([0, false, false, true]);
    expect(counts(root)).toEqual([2, 2, 1]);
  });

  test("without hc on PATH init makes nothing, and the last submit keeps its own part and leaves the rest to resend", async () => {
    const { root, dir } = setup();
    const noHc = pathWith(root);
    expect([(await run(root, initArgs(root, dir), "t9", noHc)).code, existsSync(dir)]).toEqual([65, false]);
    await init(root, dir);
    for (const id of ["m1", "m2"]) await submit(root, dir, 1, id, id);
    const last = await run(root, submitArgs(root, dir, 1, "m3", "m3"), "t3", noHc);
    expect([last.code, last.out.includes(replyFile(dir, "2-m3"))]).toEqual([1, true]);
    expect(["2-m1", "2-m2", "2-m3"].map((k) => delivery(dir, k))).toEqual(["not_sent", "not_sent", "sent"]);
    expect(readdirSync(join(dir, "delivery")).filter((f) => !f.endsWith(".json"))).toEqual([]);
    expect([(await resend(root, dir)).code, ...counts(root)]).toEqual([0, 2, 2, 1]);
  });

  test("a send whose hc never started counts as not sent", async () => {
    const { root, dir } = setup({ t1: { status: "blocked" } });
    await init(root, dir);
    patch(root, "t1", { status: "idle" });
    const vanishing = pathWith(root, `#!/bin/sh\n/bin/rm "$0"\nexec '${join(BIN, "hc")}' "$@"\n`); // answers the get, then is gone
    expect((await run(root, ["resend", "--dir", dir], "t9", vanishing)).code).toBe(1);
    expect([existsSync(join(root, "bin", "hc")), delivery(dir, "1-m1"), ...counts(root)]).toEqual([false, "not_sent", 0, 1, 1]);
    expect([(await resend(root, dir)).code, ...counts(root)]).toEqual([0, 1, 1, 1]);
  });
});

test("the mock hc keeps every change when calls overlap", async () => {
  const { root } = setup({ t1: { gets: Array.from({ length: 24 }, (_, i) => `s${i}`) } });
  const seen = await Promise.all(Array.from({ length: 24 }, async () => {
    const p = Bun.spawn([join(BIN, "hc"), "get", "--json", "--", "t1"], { env: env(root), stdout: "pipe" });
    return JSON.parse(await new Response(p.stdout).text()).status.state as string;
  }));
  expect(new Set(seen).size).toBe(24);
});
