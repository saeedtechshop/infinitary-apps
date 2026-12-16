import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { type ForgejoStandIn, startForgejoStandIn } from "../../tests/helpers/forgejoStandIn";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../tests/helpers/taskDelivery";
import { hostEnv } from "./hostEnv";
import { type Core, startCore } from "./index";
import { appPathsFor } from "./paths";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { CardStore } from "./storage/cardStore";
import { openDatabase } from "./storage/db";
import { seedTask } from "./tasks/seedTask";
import { TaskService } from "./tasks/taskService";
import { seedProject } from "./workspace/seedProject";

// The whole app on a declared Forgejo instance (docs/forge.md, "Forgejo"):
// the person's list in the data folder, the app's own wiring, real git, and a
// click on each task's merge card. The server and the program that reaches it
// are stand-ins, and the vault's token is searched for in everything the app
// wrote, said or passed on.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Five times the slowest case (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 10_000 });

const PROJECT = "repo-notes";
const TASKS = ["passed", "failed", "locked"] as const;
type Seeded = (typeof TASKS)[number];
const branchOf = (task: Seeded) => `fm/task-${task}`;

describe("the app on a declared Forgejo instance", () => {
  let userDataDir: string;
  let remote: string;
  let server: ForgejoStandIn;
  let core: Core;
  /** All the app pushed to its views, and all it printed. */
  const said: string[] = [];
  const heads = {} as Record<Seeded, string>;

  const git = (...args: string[]) =>
    execFileSync("git", args, { env: hostEnv(), stdio: "pipe" }).toString().trim();
  const act = (task: Seeded) => core.dispatch("inf:cards:act", [`card-${task}`, "merge", "chrome"]);

  /** What the app told the person about a task, in its feed. */
  const told = (task: Seeded) => core.services.tasks.timeline(task).map((line) => line.text);

  beforeAll(async () => {
    userDataDir = scratchDir("infinitary-core-forgejo-");
    remote = join(scratchDir("infinitary-forgejo-remote-"), "field-notes.git");
    const repoDir = join(scratchDir("infinitary-forgejo-repo-"), "field-notes");
    git("init", "--bare", "--initial-branch=main", remote);
    server = await startForgejoStandIn({
      branches: () =>
        Object.fromEntries(
          git("--git-dir", remote, "for-each-ref", "--format=%(refname:short) %(objectname)")
            .split("\n")
            .map((line) => line.split(" ")),
        ),
    });

    git("init", "--initial-branch=main", repoDir);
    git("-C", repoDir, "config", "user.name", "Test");
    git("-C", repoDir, "config", "user.email", "test@localhost");
    git("-C", repoDir, "commit", "--allow-empty", "-m", "chore: seed the notes");
    git("-C", repoDir, "remote", "add", "origin", server.origin);
    // Git itself reaches the same project through a folder: this is about the host's API.
    git("-C", repoDir, "config", `url.${remote}.insteadOf`, server.origin);
    git("-C", repoDir, "push", "--quiet", "origin", "main");
    git("-C", repoDir, "remote", "set-head", "origin", "main");

    writeFileSync(appPathsFor(userDataDir).forgejoInstancesFile, `# mine\n${server.base}\n`);
    const db = openDatabase(userDataDir);
    seedProject(db, {
      id: PROJECT,
      path: repoDir,
      name: "field-notes",
      setupKind: "clone",
      origin: server.origin,
      runsOn: null,
      delivery: "direct-pr",
    });
    const tasks = new TaskService({ db, strict: true });
    for (const task of TASKS) {
      const worktreeDir = join(scratchDir(`infinitary-forgejo-${task}-`), "work");
      git("-C", repoDir, "worktree", "add", "--quiet", "-b", branchOf(task), worktreeDir);
      writeFileSync(join(worktreeDir, `${task}.txt`), "The notes sync on time.\n");
      git("-C", worktreeDir, "add", ".");
      git("-C", worktreeDir, "commit", "--quiet", "-m", `feat: sync the ${task} notes`);
      git("-C", worktreeDir, "push", "--quiet", "origin", branchOf(task));
      heads[task] = git("-C", worktreeDir, "rev-parse", "HEAD");
      server.report(heads[task], {
        context: "ci / test",
        status: task === "failed" ? "failure" : "success",
      });
      const pull = server.open({
        title: `feat: sync the ${task} notes`,
        body: "Why.",
        head: branchOf(task),
        base: "main",
      });
      seedTask(tasks, {
        id: task,
        title: `Sync the ${task} notes`,
        status: "idle",
        repoId: PROJECT,
        repoDir,
        worktreeDir,
        branch: branchOf(task),
      });
      seedDelivery(tasks, task, {
        prNumber: pull.number,
        prUrl: `${server.base}/lab/field-notes/pulls/${pull.number}`,
      });
      new CardStore(db).upsert({
        id: `card-${task}`,
        taskId: task,
        author: "crewmate",
        priority: 30,
        title: "The pull request is ready",
        meta: "crewmate 1",
        body: "<p>The notes sync on time.</p>",
        status: "ready",
        createdAt: Date.now(),
        actions: [
          {
            id: "merge",
            label: "Merge",
            variant: "primary",
            default: true,
            effect: { kind: "merge", after: "close" },
          },
        ],
      });
    }
    db.close();

    for (const method of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => {
        said.push(args.map(String).join(" "));
      });
    vi.stubEnv("INFINITARY_FORGEJO_AXI", server.program);
    vi.stubEnv("PI_OFFLINE", "1");
    quotaFixture("infinitary-core-forgejo-quota-");
    core = await startCore(fakeHost(userDataDir).host);
    core.events.subscribe((channel, event) => {
      said.push(`${channel} ${JSON.stringify(event)}`);
    });
  }, 60_000);

  afterAll(async () => {
    await core?.dispose();
    await core?.services.workspace.poolSettled();
    await core?.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    await server?.close();
    rmSync(userDataDir, { recursive: true, force: true });
    delete process.env.INFINITARY_QUOTA_FIXTURE_DIR;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("merges on the click, bound to the checked version, and closes the task once the server says merged", async () => {
    // The server merges as a real one does: its main branch moves.
    server.state.beforeMerge = () =>
      git("--git-dir", remote, "update-ref", "refs/heads/main", heads.passed);
    await act("passed");
    await waitFor(() => core.services.tasks.get("passed")?.status === "done", 20_000);
    expect(core.services.tasks.get("passed")?.closedReason).toBe("merged");
    expect(server.merges).toEqual([expect.objectContaining({ number: 1, head: heads.passed })]);
  });

  it("merges nothing on a click while a check is red, and says so", async () => {
    await act("failed");
    await waitFor(() => told("failed").includes("Cannot merge: the checks failed"), 20_000);
    expect(core.services.tasks.get("failed")?.closedReason).toBeNull();
    expect(server.merges).toHaveLength(1);
  });

  it("merges nothing on a click while the vault is locked, and reads it as unknown", async () => {
    server.state.trouble = "locked";
    await act("locked");
    await waitFor(() => told("locked").some((line) => line.startsWith("Cannot merge")), 20_000);
    server.state.trouble = undefined;
    expect(told("locked").join()).toContain("the vault that gives it the token");
    expect(core.services.tasks.get("locked")?.closedReason).toBeNull();
    expect(core.services.tasks.get("locked")?.delivery?.ci).not.toBe("green");
    expect(server.merges).toHaveLength(1);
  });

  it("saves the project as the plain host every version of the app reads", () => {
    expect(core.services.repos.get(PROJECT)?.host).toEqual({ kind: "forgejo", name: server.host });
    const db = openDatabase(userDataDir);
    const row = db.prepare("SELECT forge_kind, forge_host FROM repos WHERE id = ?").get(PROJECT);
    expect(row).toEqual({ forge_kind: "git", forge_host: "127.0.0.1" });
    db.close();
  });

  it("never holds the token: not in an argument, its own environment, a file, a card or a log", async () => {
    // The stand-in vault said the token out loud when it was locked, beside its refusal.
    expect(server.runs.length).toBeGreaterThan(5);
    const passedOn = server.runs.filter((run) => JSON.stringify(run).includes(server.token));
    expect(passedOn).toEqual([]);
    expect(server.runs.every((run) => run.args.includes(server.tokenName))).toBe(true);
    expect(Object.values(process.env).filter((value) => value?.includes(server.token))).toEqual([]);
    expect(said.filter((line) => line.includes(server.token))).toEqual([]);
    expect(JSON.stringify(await core.dispatch("inf:cards:list", []))).not.toContain(server.token);

    const holding = (word: string) =>
      readdirSync(userDataDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((file) => readFileSync(file).includes(word));
    // The search reads what the app saves: the database holds the project's address.
    expect(holding(server.origin).length).toBeGreaterThan(0);
    expect(holding(server.token)).toEqual([]);
  });
});
