import type { HostCapabilities } from "@core/host";
import type { StagedChangePresentation } from "@shared/changePresentation";
import { installForgejoInstances } from "@shared/forgejoInstances";
import { presentationDestinationSchema } from "@shared/presentationDestination";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FORGEJO_PROJECT,
  type ForgejoStandIn,
  startForgejoStandIn,
} from "../../../tests/helpers/forgejoStandIn";
import { insertTask, type PrCiHarness, setup } from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { PROJECT_ABSENCE_WORDS } from "../orchestrator/checkChangeTool";
import { appPathsFor } from "../paths";
import { seedProject } from "../workspace/seedProject";
import { type HomeForges, startHomeForges } from "./homeForges";

// A project on a declared Forgejo instance through the app's own delivery
// (docs/forge.md, "Forgejo"): the home picks its forge, a crewmate's change
// opens as a numbered pull request, its checks are read and the merge is
// sent as on every other host. Only the server and the program that reaches
// it are stand-ins (tests/helpers/forgejoStandIn.ts).

// Five times the slowest case (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 20_000 });

const TASK = "ab12cd34";
const BRANCH = `fm/task-${TASK}`;
const PROJECT = "repo-notes";

let server: ForgejoStandIn;
beforeEach(async () => {
  server = await startForgejoStandIn();
  vi.stubEnv("INFINITARY_FORGEJO_AXI", server.program);
  declared();
});
afterEach(async () => {
  installForgejoInstances(undefined);
  vi.unstubAllEnvs();
  await server.close();
});

const declared = () =>
  installForgejoInstances({ instances: [{ base: server.base, host: server.host }] });

function home(): PrCiHarness & { forges: HomeForges } {
  const own: { forges?: HomeForges } = {};
  const harness = setup({
    forgeFor: ((repo: never) => own.forges?.forgeFor(repo)) as never,
  });
  const folder = scratchDir("infinitary-forgejo-home-");
  own.forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: folder, resourcesDir: folder },
    } as unknown as Pick<HostCapabilities, "app">,
    paths: appPathsFor(folder),
    repos: harness.repos,
    push: () => {},
  });
  seedProject(harness.db, {
    id: PROJECT,
    name: "field-notes",
    path: folder,
    origin: server.origin,
    delivery: "direct-pr",
    runsOn: null,
  });
  insertTask(harness.tasks, { repoId: PROJECT, repoDir: folder, branch: BRANCH });
  return { ...harness, forges: own.forges };
}

/**
 * A pushed branch with one passed check, its story prepared and then opened
 * as a pull request the way the crewmate's own tools do both.
 */
async function delivered() {
  const at = home();
  const base = server.push("main");
  const head = server.push(BRANCH);
  server.report(head, { context: "ci / test", status: "success" });
  at.readHead.mockResolvedValue(head);
  const { taskId: _task, revision: _revision, destination: _where, ...story } = storyFixture();
  const presentation = await at.presentations.prepare(
    TASK,
    { ...story, base, head } as StagedChangePresentation,
    at.forges.forgeFor(at.repos.get(PROJECT)),
  );
  const said = await at.service.publication.open(TASK, { title: story.title, presentation });
  return { ...at, head, said };
}

describe("a project on a declared Forgejo instance", () => {
  it("opens, checks and merges a numbered pull request, and the task's record names it", async () => {
    const { service, tasks, head, said } = await delivered();
    const url = `${server.base}/${FORGEJO_PROJECT}/pulls/1`;
    expect(said).toContain("Opened pull request #1");
    expect(said).toContain(url);
    expect(await service.checks.run(TASK)).toMatchObject({
      recorded: true,
      checked: { change: { number: 1, url, headSha: head } },
    });
    expect(service.checks.reading(TASK)?.overall).toBe("green");
    expect(tasks.get(TASK)?.delivery).toMatchObject({
      prNumber: 1,
      prUrl: url,
      ci: "green",
      headSha: head,
    });
    expect(await service.merges.merge(TASK)).toMatchObject({ ok: true });
    expect(server.merges).toEqual([
      expect.objectContaining({
        number: 1,
        head,
        way: "squash",
        title: "fix: ship it",
        message: "The publication recovers.",
      }),
    ]);
  });

  it.each([
    [
      "failed",
      [{ context: "ci / test", status: "failure" }],
      "the checks failed",
      "ci / test (failure)",
    ],
    [
      "pending",
      [{ context: "ci / test", status: "pending" }],
      "the checks have not all passed",
      "ci / test (pending)",
    ],
    ["missing", [], "no checks reported on the head SHA", "No check ran on #1"],
  ])(
    "holds a merge whose check is %s, even past the checks hold",
    async (_name, rows, why, names) => {
      const { service, tasks, head } = await delivered();
      server.report(head, ...rows);
      const held = await service.merges.merge(TASK);
      expect(held).toMatchObject({ ok: false });
      expect(held.text).toContain(why);
      // The captain's words pass the app's own hold; the forge still refuses (docs/forge.md, "Forgejo").
      seedDelivery(tasks, TASK, {
        override: { words: "Merge it anyway", holds: ["checks"], until: "task", at: 1 },
      });
      const overridden = await service.merges.merge(TASK);
      expect(overridden).toMatchObject({ ok: false });
      expect(overridden.text).toContain(names);
      expect(overridden.text).toContain("so nothing was merged");
      expect(server.merges).toEqual([]);
    },
  );

  it("reads a locked vault as unknown: the last reading stays and nothing merges", async () => {
    const { service, tasks } = await delivered();
    server.state.trouble = "locked";
    const run = await service.checks.run(TASK);
    expect(run).toMatchObject({ recorded: false, transient: true });
    expect(run.text).not.toContain(server.token);
    const outcome = await service.merges.merge(TASK);
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.text).toContain("the checks could not be read");
    expect(outcome.text).toContain("the vault that gives it the token");
    expect(JSON.stringify([outcome, tasks.get(TASK)])).not.toContain(server.token);
    expect(server.merges).toEqual([]);
    // Nothing asks the person to sign in: the app keeps no sign-in for this host.
    expect(outcome).not.toHaveProperty("signIn");
  });

  it("notices a merge made on the server itself, and never takes a locked vault for one", async () => {
    const { service, tasks, head } = await delivered();
    const pull = server.pulls.get(1);
    if (!pull) throw new Error("No pull request");
    const landed = "c".repeat(40);
    Object.assign(pull, { state: "closed", merged: true, sha: head, merge_commit_sha: landed });
    server.state.trouble = "locked";
    const locked = await service.checks.run(TASK);
    expect(locked).toMatchObject({ recorded: false, transient: true });
    expect(locked.merged).toBeUndefined();
    server.state.trouble = undefined;
    const run = await service.checks.run(TASK);
    expect(run.merged?.pull).toMatchObject({ number: 1, headSha: head, mergedSha: landed });
    expect(run.text).toContain("overall: merged");
    expect(tasks.get(TASK)?.delivery?.prNumber).toBe(1);
    expect(server.merges).toEqual([]);
  });

  it("merges with no check only once the person turns the project's checks off", async () => {
    const { service, repos, head } = await delivered();
    server.report(head);
    // A crewmate's own declaration records nothing for the project here.
    const answer = await service.checkTool.checkForCrew(TASK, {
      absentChecks: {
        headSha: head,
        evidence: "The main branch holds no workflow file.",
        localGate: "The local checks passed at this version.",
        project: true,
      },
    } as never);
    expect(answer).toContain(PROJECT_ABSENCE_WORDS.personDeclares);
    expect(repos.get(PROJECT)?.noChecks).toBeUndefined();
    expect(await service.merges.merge(TASK)).toMatchObject({ ok: false });
    expect(server.merges).toEqual([]);

    repos.configure(PROJECT, { requireChecks: false });
    expect(await service.merges.merge(TASK)).toMatchObject({ ok: true });
    expect(server.merges).toHaveLength(1);
  });
});

describe("what a Forgejo project leaves as it was", () => {
  it("saves the row and the story's place in words every version of the app reads", async () => {
    const { db, repos, forges } = home();
    const row = () =>
      db.prepare("SELECT forge_kind, forge_host FROM repos WHERE id = ?").get(PROJECT);
    expect(repos.get(PROJECT)?.host).toEqual({ kind: "forgejo", name: server.host });
    expect(row()).toEqual({ forge_kind: "git", forge_host: "127.0.0.1" });
    // No later write of the row, and no known host, stamps it otherwise.
    repos.configure(PROJECT, { rigor: "quick", origin: server.origin });
    repos.stampKnownHosts([]);
    expect(row()).toEqual({ forge_kind: "git", forge_host: "127.0.0.1" });
    server.push("main");
    const destination = await forges.forgeFor(repos.get(PROJECT)).storyDestination?.();
    expect(presentationDestinationSchema.parse(destination)).toMatchObject({ format: "github" });
  });

  it("is a plain Git host again without its line, and on another port", () => {
    const { repos, forges, db } = home();
    expect(forges.forgeFor(repos.get(PROJECT)).kind).toBe("forgejo");
    installForgejoInstances(undefined);
    const other = home();
    expect(other.repos.get(PROJECT)?.host).toEqual({ kind: "git", name: "127.0.0.1" });
    expect(other.forges.forgeFor(other.repos.get(PROJECT)).kind).toBe("git");
    declared();
    seedProject(db, {
      id: "repo-other",
      name: "other",
      path: scratchDir("infinitary-forgejo-other-"),
      origin: "http://127.0.0.1:9/lab/other.git",
      delivery: "direct-pr",
    });
    expect(forges.forgeFor(repos.get("repo-other")).kind).toBe("git");
  });

  it("refuses everything, and never merges as a plain host, while the list has a mistake", async () => {
    const { service, forges, repos } = await delivered();
    installForgejoInstances({
      problem: "/data/forgejo-instances:2: 0443 is not a port",
      text: `${server.base}\nhttps://git.example.com:0443`,
    });
    const again = home();
    const forge = again.forges.forgeFor(again.repos.get(PROJECT));
    expect(forge.kind).toBe("forgejo");
    await expect(forge.changeFor(BRANCH)).rejects.toThrow("/data/forgejo-instances:2:");
    expect(await service.merges.merge(TASK)).toMatchObject({ ok: false });
    expect(server.merges).toEqual([]);
    expect(forges.forgeFor(repos.get(PROJECT)).kind).toBe("forgejo");
  });

  it("leaves GitHub, GitLab, Bitbucket and a plain host to their own forges", () => {
    const { db, repos, forges } = home();
    const origins = {
      github: "https://github.com/lab/notes.git",
      gitlab: "https://gitlab.com/lab/notes.git",
      bitbucket: "https://bitbucket.org/lab/notes.git",
      git: "https://git.example.com/lab/notes.git",
    };
    for (const [kind, origin] of Object.entries(origins)) {
      seedProject(db, { id: `repo-${kind}`, name: kind, path: `/projects/${kind}`, origin });
      expect(forges.forgeFor(repos.get(`repo-${kind}`)).kind).toBe(kind);
    }
    expect(server.runs).toEqual([]);
  });
});
