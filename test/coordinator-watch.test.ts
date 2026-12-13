import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Acta } from "../src/index.ts";
import { Log } from "../src/log.ts";
import { coordinatorWatch, frontOfArtifact, frontOfBranch, frontOfWorktree, type WatchReading } from "../src/coordinator-watch.ts";
import { watchConfig } from "../examples/coordinator-watch.ts";

// acta coordinator-watch (src/coordinator-watch.ts): one reading of
// the watch over the coordinator. Every proof runs on scratch state
// in a temp directory: a scratch log, the scratch config carrying
// the amended work slice (examples/coordinator-watch.ts), scratch
// clones with scratch branches and commits, a stub prCommand. Each
// path of each net is proven by name; the happy path runs through
// the CLI and is read back from the scratch log.

const CLI = resolve("src/cli.ts");
const MIN = 60000;
const DAY = 86400000;

function g(dir: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  }).trim();
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "acta-watch-"));
  const logPath = join(dir, "operation.jsonl");
  const repo = join(dir, "acta");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  g(repo, ["commit", "-q", "--allow-empty", "-m", "base"]);
  const house = join(dir, "house");
  mkdirSync(house);
  const ctx = (over: Record<string, unknown> = {}) => ({
    defaultWindowMinutes: 180, clones: [] as string[], repo, artifactRoots: [] as string[], lookbackDays: 7, ...over,
  });
  const write = async (seat: string, transition: string, payload: unknown, minutesAgo = 0) => {
    const acta = new Acta(watchConfig, { logPath, now: () => new Date(Date.now() - minutesAgo * MIN) });
    const r = await acta.propose(seat, transition, payload);
    await acta.settle();
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  const declare = (task: string, extra: Record<string, unknown> = {}, minutesAgo = 0) =>
    write("coordinator", "workDeclared", { task, worker: "coordinator", class: "coordinator", front: "acta-scratch", ...extra }, minutesAgo);
  const run = async (context: unknown = ctx(), now?: () => Date) =>
    (await coordinatorWatch({ config: watchConfig, logPath, context, now })) as WatchReading;
  const records = () => (new Log(logPath).readAll());
  const of = (transition: string) => records().filter((r) => r.transition === transition);
  const worktree = (name: string, branch: string, daysAgo = 0) => {
    const wt = join(dir, name);
    g(repo, ["worktree", "add", "-q", "-b", branch, wt, "main"]);
    const when = new Date(Date.now() - daysAgo * DAY).toISOString();
    g(wt, ["commit", "-q", "--allow-empty", "-m", `work on ${branch}`], daysAgo ? { GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } : {});
    return { wt, sha: g(wt, ["rev-parse", "HEAD"]) };
  };
  return { dir, logPath, repo, house, ctx, write, declare, run, records, of, worktree, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

// Net one: the deadline on the declaration.

test("net one: a coordinator declaration inside its window earns no miss", async () => {
  const s = scratch();
  try {
    await s.declare("inside-own", { dueAt: iso(60 * MIN) });
    await s.declare("inside-default", {}, 10);
    const out = await s.run();
    assert.equal(out.ok, true);
    assert.deepEqual(out.misses, []);
    assert.equal(s.of("workMissed").length, 0);
  } finally {
    s.done();
  }
});

test("net one: a declaration past its payload dueAt earns exactly one miss across two runs", async () => {
  const s = scratch();
  try {
    const due = iso(-5 * MIN);
    const decl = await s.declare("past-own", { dueAt: due });
    const first = await s.run();
    assert.equal(first.misses.length, 1);
    assert.equal(first.misses[0].form, "payload-dueAt");
    assert.equal(first.misses[0].dueAt, due);
    assert.equal(first.misses[0].declaredSeq, decl.ok && decl.record.seq);
    const second = await s.run();
    assert.deepEqual(second.misses, []);
    const missed = s.of("workMissed");
    assert.equal(missed.length, 1);
    assert.equal(missed[0].seat, "watcher");
    assert.deepEqual(
      { task: (missed[0].payload as any).task, dueAt: (missed[0].payload as any).dueAt },
      { task: "past-own", dueAt: due },
    );
  } finally {
    s.done();
  }
});

test("net one: a declaration carrying no dueAt earns its miss past the default window and not before it", async () => {
  const s = scratch();
  try {
    await s.declare("no-due", {}, 179);
    const before = await s.run();
    assert.deepEqual(before.misses, []);
    const later = await s.run(s.ctx(), () => new Date(Date.now() + 2 * MIN));
    assert.equal(later.misses.length, 1);
    assert.equal(later.misses[0].form, "default-window");
    const work = (Acta.replay(watchConfig, s.records()).state.work as { records: any[] }).records;
    const miss = work.find((r) => r.status === "missed");
    assert.equal(miss.task, "no-due");
    assert.equal(miss.class, "coordinator");
    assert.match(miss.detail, /default window: 180 minutes/);
  } finally {
    s.done();
  }
});

test("net one: a declaration deposited before the reading earns none", async () => {
  const s = scratch();
  try {
    await s.declare("deposited", { dueAt: iso(-60 * MIN) }, 120);
    await s.write("coordinator", "workDeposited", { task: "deposited", artifact: "report.md" });
    const out = await s.run();
    assert.deepEqual(out.misses, []);
  } finally {
    s.done();
  }
});

test("net one: an agent-class declaration past any window earns none (out of population)", async () => {
  const s = scratch();
  try {
    await s.write("launcher", "workDeclared", { task: "agent-build", worker: "acta-x", class: "agent", front: "acta-x", dueAt: iso(-DAY) }, 10000);
    const out = await s.run();
    assert.deepEqual(out.misses, []);
  } finally {
    s.done();
  }
});

test("net one: a miss already standing is neither duplicated by a second run nor erased by a deposit written after it", async () => {
  const s = scratch();
  try {
    await s.declare("late", { dueAt: iso(-MIN) });
    assert.equal((await s.run()).misses.length, 1);
    await s.write("coordinator", "workDeposited", { task: "late", artifact: "report.md" });
    assert.deepEqual((await s.run()).misses, []);
    const work = (Acta.replay(watchConfig, s.records()).state.work as { records: any[] }).records;
    assert.deepEqual(work.filter((r) => r.task === "late").map((r) => r.status), ["deposited", "missed"]);
    assert.equal(s.of("workMissed").length, 1);
  } finally {
    s.done();
  }
});

// Net two: reconciliation against mechanical evidence.

test("net two: the house naming names each evidence item's front", () => {
  assert.equal(frontOfBranch("feat/ghost"), "acta-ghost");
  assert.equal(frontOfBranch("origin/feat/ghost-2"), "acta-ghost-2");
  assert.equal(frontOfBranch("origin/feat/acta-inspect"), "acta-inspect");
  assert.equal(frontOfBranch("main"), null);
  assert.equal(frontOfBranch("docs/nascimento"), null);
  assert.equal(frontOfWorktree("/x/acta-ghost"), "acta-ghost");
  assert.equal(frontOfWorktree("/x/acta"), null);
  assert.equal(frontOfArtifact("acta-paper-declared.json"), "acta-paper");
  assert.equal(frontOfArtifact("acta-paper-notes.md"), null);
});

test("net two: a commit in a scratch worktree naming an undeclared front earns exactly one finding across two runs", async () => {
  const s = scratch();
  try {
    const { wt, sha } = s.worktree("acta-ghost", "feat/ghost");
    const context = s.ctx({ clones: [s.repo, wt] });
    const first = await s.run(context);
    assert.equal(first.ok, true);
    assert.deepEqual(first.findings.map((f) => [f.evidence, f.ref, f.front]), [["commit", sha, "acta-ghost"]]);
    assert.deepEqual((await s.run(context)).findings, []);
    const found = s.of("workUndeclared");
    assert.equal(found.length, 1);
    assert.equal(found[0].seat, "watcher");
  } finally {
    s.done();
  }
});

test("net two: the same commit with a declaration for its front standing earns none", async () => {
  const s = scratch();
  try {
    const { wt } = s.worktree("acta-ghost", "feat/ghost");
    await s.declare("ghost-build", { front: "acta-ghost" });
    const out = await s.run(s.ctx({ clones: [s.repo, wt] }));
    assert.deepEqual(out.findings, []);
  } finally {
    s.done();
  }
});

test("net two: a re-fired session's worktree and branch match its sessionDeclared", async () => {
  const s = scratch();
  try {
    const { wt } = s.worktree("acta-ghost-2", "feat/ghost-2");
    await s.write("launcher", "sessionDeclared", { session: "acta-ghost-2", front: "acta-ghost" });
    const out = await s.run(s.ctx({ clones: [s.repo, wt] }));
    assert.deepEqual(out.findings, []);
  } finally {
    s.done();
  }
});

test("net two: a remote branch naming an undeclared front earns one finding", async () => {
  const s = scratch();
  try {
    g(s.repo, ["update-ref", "refs/remotes/origin/feat/far", "main"]);
    const out = await s.run();
    assert.deepEqual(out.findings.map((f) => [f.evidence, f.ref, f.front]), [["branch", "origin/feat/far", "acta-far"]]);
    assert.ok(out.sources.some((r) => r.source === "remote-branches" && r.readable));
  } finally {
    s.done();
  }
});

test("net two: a pull request item from the stub prCommand naming an undeclared front earns one", async () => {
  const s = scratch();
  try {
    g(s.repo, ["update-ref", "refs/remotes/origin/feat/far", "main"]);
    const list = JSON.stringify([{ number: 7, headRefName: "feat/pr-ghost", createdAt: iso(-MIN) }]);
    const out = await s.run(s.ctx({ prCommand: `echo '${list}'` }));
    assert.deepEqual(out.findings.map((f) => [f.evidence, f.ref, f.front]), [["pull-request", "7", "acta-pr-ghost"]]);
    assert.ok(!out.sources.some((r) => r.source === "remote-branches"), "with a prCommand named, the remote branches are not the PR net");
  } finally {
    s.done();
  }
});

test("net two: an artifact naming an undeclared front earns one", async () => {
  const s = scratch();
  try {
    writeFileSync(join(s.house, "acta-paper-brief.md"), "# brief\n");
    writeFileSync(join(s.house, "notes.md"), "not an artifact\n");
    const out = await s.run(s.ctx({ artifactRoots: [s.house] }));
    assert.deepEqual(out.findings.map((f) => [f.evidence, f.ref, f.front]), [["artifact", join(s.house, "acta-paper-brief.md"), "acta-paper"]]);
  } finally {
    s.done();
  }
});

test("net two: an evidence item older than the lookback earns none", async () => {
  const s = scratch();
  try {
    const { wt, sha } = s.worktree("acta-old", "feat/old", 30);
    g(s.repo, ["update-ref", "refs/remotes/origin/feat/old", sha]);
    const brief = join(s.house, "acta-old-brief.md");
    writeFileSync(brief, "# old\n");
    const then = new Date(Date.now() - 30 * DAY);
    utimesSync(brief, then, then);
    const branches = await s.run(s.ctx({ clones: [s.repo, wt], artifactRoots: [s.house] }));
    const list = JSON.stringify([{ number: 1, headRefName: "feat/old", createdAt: then.toISOString() }]);
    const prs = await s.run(s.ctx({ prCommand: `echo '${list}'` }));
    assert.deepEqual([...branches.findings, ...prs.findings], []);
    assert.equal(s.of("workUndeclared").length, 0);
  } finally {
    s.done();
  }
});

test("net two: an unreadable source is named in the outcome and writes nothing from itself while the other nets complete", async () => {
  const s = scratch();
  try {
    await s.declare("overdue", { dueAt: iso(-MIN) });
    writeFileSync(join(s.house, "acta-paper-report.md"), "# report\n");
    const notRepo = join(s.dir, "plain");
    mkdirSync(notRepo);
    const missing = join(s.dir, "missing");
    const out = await s.run(s.ctx({ clones: [missing, notRepo], prCommand: "echo not-json", artifactRoots: [missing, s.house] }));
    assert.equal(out.ok, false);
    assert.deepEqual(out.unreadable, [`clone ${missing}`, `clone ${notRepo}`, "pull-requests echo not-json", `artifacts ${missing}`]);
    assert.equal(out.misses.length, 1);
    assert.deepEqual(out.findings.map((f) => f.front), ["acta-paper"]);
    const failing = await s.run(s.ctx({ prCommand: "echo boom >&2; exit 3" }));
    assert.equal(failing.ok, false);
    assert.match(failing.sources.find((r) => r.source === "pull-requests")!.reason!, /exited 3: boom/);
    assert.equal(s.of("workUndeclared").length, 1);
  } finally {
    s.done();
  }
});

// The full happy path, through the CLI, read back from the scratch log.

test("happy path: one overdue declaration and one undeclared commit, the watch writes exactly the miss and the finding, read back in seq order", () => {
  const s = scratch();
  try {
    const configPath = join(s.dir, "config.ts");
    writeFileSync(configPath, `export { watchConfig as default } from ${JSON.stringify(resolve("examples/coordinator-watch.ts"))};\n`);
    return (async () => {
      await s.declare("contract-build", { front: "acta-contract", dueAt: iso(-10 * MIN) }, 60);
      const { wt, sha } = s.worktree("acta-ghost", "feat/ghost");
      const before = s.records().length;
      const contextPath = join(s.dir, "coordinator-watch.json");
      writeFileSync(contextPath, JSON.stringify(s.ctx({ clones: [s.repo, wt], artifactRoots: [s.house] })));
      const cli = (extra: string[]) =>
        spawnSync(process.execPath, [CLI, "coordinator-watch", "--config", configPath, "--log", s.logPath, ...extra], { encoding: "utf8" });
      const done = cli(["--context", contextPath]);
      assert.equal(done.status, 0, done.stderr);
      const outcome = JSON.parse(done.stdout) as WatchReading;
      assert.equal(outcome.misses.length, 1);
      assert.equal(outcome.findings.length, 1);
      const written = s.records().slice(before);
      assert.deepEqual(
        written.map((r) => [r.seat, r.transition, (r.payload as any).task ?? (r.payload as any).ref]),
        [["watcher", "workMissed", "contract-build"], ["watcher", "workUndeclared", sha]],
      );
      assert.deepEqual(written.map((r) => r.seq), [outcome.misses[0].seq, outcome.findings[0].seq]);
      assert.ok(written[0].seq < written[1].seq);
      assert.equal(cli(["--context", contextPath]).status, 0);
      assert.equal(s.records().length, before + 2, "a second run writes nothing");
      assert.equal(cli([]).status, 2, "no --context is a usage failure");
      writeFileSync(contextPath, JSON.stringify({ clones: [] }));
      const refused = cli(["--context", contextPath]);
      assert.equal(refused.status, 1);
      assert.equal(JSON.parse(refused.stdout).refusal, "context");
    })().finally(() => s.done());
  } catch (caught) {
    s.done();
    throw caught;
  }
});
