import { installForgejoInstances } from "@shared/forgejoInstances";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FORGEJO_PROJECT,
  type ForgejoStandIn,
  type StandInTrouble,
  startForgejoStandIn,
} from "../../../../../tests/helpers/forgejoStandIn";
import { type ForgeChange, ForgeError } from "../../forge";
import { forgejoProgramFor, forgejoTokenName } from "./axi";
import { ForgejoForge, type ForgejoForgeOptions } from "./forgejoForge";

// Forgejo through the person's forgejo-axi (docs/forge.md, "Forgejo"). The
// program is a real child process against a server on this computer
// (tests/helpers/forgejoStandIn.ts): a merge is bound to the version whose
// checks passed and counts only once a read says merged, and whatever leaves
// the truth unknown reads as unknown.

// Five times the slowest case (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 15_000 });

let server: ForgejoStandIn;
const BRANCH = "fm/task-notes";

beforeEach(async () => {
  server = await startForgejoStandIn();
  installForgejoInstances({ instances: [{ base: server.base, host: server.host }] });
});
afterEach(async () => {
  installForgejoInstances(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await server.close();
});

function forge(options: Partial<ForgejoForgeOptions> & { problem?: string } = {}): ForgejoForge {
  const { problem, ...rest } = options;
  const [owner, name] = FORGEJO_PROJECT.split("/");
  return new ForgejoForge(
    { kind: "forgejo", host: server.host, owner, name, dir: "/projects/field-notes" },
    { base: server.base, host: server.host, ...(problem ? { problem } : {}) },
    { program: { find: () => server.program }, sleep: async () => {}, ...rest },
  );
}

/** A branch at a version with one passed check, and its open pull request as the app reads it. */
async function opened(): Promise<{ change: ForgeChange; head: string }> {
  server.push("main");
  const head = server.push(BRANCH);
  server.report(head, { context: "ci / test", status: "success" });
  server.open({ title: "feat: sync the notes", body: "Why.", head: BRANCH, base: "main" });
  const change = await forge().changeFor(BRANCH);
  if (!change) throw new Error("The stand-in lists no pull request");
  return { change, head };
}

const failureOf = async (asked: Promise<unknown>): Promise<ForgeError> => {
  const caught = await asked.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(caught instanceof ForgeError)) throw new Error(`Not a typed failure: ${String(caught)}`);
  return caught;
};

describe("pull requests on a Forgejo instance", () => {
  it("opens and reads a numbered pull request, and rewrites it only while it is as it was read", async () => {
    server.push("main");
    const head = server.push(BRANCH);
    const at = forge();
    const draft = await at.openChange({
      branch: BRANCH,
      title: "feat: sync",
      body: "First words.",
      draft: true,
    });
    const url = `${server.base}/${FORGEJO_PROJECT}/pulls/1`;
    expect(draft).toEqual({
      number: 1,
      url,
      branch: BRANCH,
      headSha: head,
      headRepo: FORGEJO_PROJECT,
      draft: true,
      title: "WIP: feat: sync",
      body: "First words.",
      base: "main",
    });
    expect(at.label(draft)).toBe("#1");
    expect(await at.changeFor(BRANCH)).toEqual(draft);
    expect(await at.changeFor("fm/another")).toBeNull();

    // A new description goes to the program's input, and a draft keeps its marker.
    await at.updateChangeBody(draft, "Second words.", "feat: sync the notes");
    expect(server.pulls.get(1)).toMatchObject({
      title: "WIP: feat: sync the notes",
      body: "Second words.",
    });
    expect(server.runs.at(-1)?.input).toBe("Second words.");
    expect(server.runs.flatMap((run) => run.args).join(" ")).not.toContain("Second words.");
    // Only while it is as it was read.
    expect(await failureOf(at.updateChangeBody(draft, "Third words."))).toMatchObject({
      outcome: "failed",
      failure: "refused",
    });
  });

  it("marks a draft ready, closes it with a note and deletes its branch", async () => {
    const { change, head } = await opened();
    const pull = server.pulls.get(1);
    if (pull) pull.title = "WIP: feat: sync the notes";
    const url = change.url;
    const at = forge();
    const fresh = (await at.changeFor(BRANCH)) as ForgeChange;
    expect(fresh.draft).toBe(true);
    const sent: string[] = [];
    expect(await at.markReady(fresh, () => sent.push("ready"))).toMatchObject({
      number: 1,
      title: "feat: sync the notes",
    });
    expect(sent).toEqual(["ready"]);
    expect(await at.pull(1)).toMatchObject({
      number: 1,
      url,
      state: "open",
      merged: false,
      headSha: head,
      base: "main",
      readiness: "clean",
    });

    await at.closeWithNote(fresh, "Its work went elsewhere.");
    expect(server.comments).toEqual([{ number: 1, body: "Its work went elsewhere." }]);
    expect(await at.pull(1)).toMatchObject({ state: "closed", merged: false });
    expect(await at.changeFor(BRANCH)).toBeNull();
    await at.deleteBranch(BRANCH);
    await at.deleteBranch(BRANCH);
    expect((await failureOf(at.branchHead(BRANCH))).failure).toBe("refused");
  });

  it("never takes a fork's pull request from a branch of the same name for its own", async () => {
    const { change } = await opened();
    const pull = server.pulls.get(1);
    if (pull) pull.headRepo = "someone/field-notes";
    expect(await forge().changeFor(change.branch)).toBeNull();
    // A fork whose repository is gone names none.
    if (pull) pull.headRepo = null;
    expect(await forge().changeFor(change.branch)).toBeNull();
  });

  it("reads the repository's own facts", async () => {
    const main = server.push("main");
    const at = forge();
    expect(await at.defaultBranch()).toBe("main");
    expect(await at.holdsCommit(main)).toBe(true);
    expect(await at.holdsCommit("0".repeat(40))).toBe(false);
    expect(await at.mergeWays()).toEqual({ squash: true, rebase: true, merge: true });
    expect(await at.branchPage(BRANCH)).toBe(
      `${server.base}/${FORGEJO_PROJECT}/compare/main...${BRANCH}`,
    );
    // Every version of the app reads this saved destination: it names GitHub's form.
    expect(await at.storyDestination()).toEqual({
      host: server.host,
      projectId: 7,
      fullName: FORGEJO_PROJECT,
      visibility: "private",
      format: "github",
      media: "card-only",
    });
    server.report(main, { context: "ci / test", status: "failure" });
    expect(await at.branchChecks()).toMatchObject({
      sha: main,
      checks: { complete: true, items: [{ name: "ci / test", state: "failure" }] },
    });
  });

  it.each([
    ["another number", { number: 9 }],
    ["another repository", { base: { ref: "main", repo: { full_name: "lab/other" } } }],
    ["another server's page", { html_url: "https://evil.example/lab/field-notes/pulls/1" }],
    ["no head version", { head: { ref: BRANCH, sha: "main" } }],
    ["no merged state", { merged: "yes" }],
  ])("does not believe an answer that names %s", async (_name, answers) => {
    const { change, head } = await opened();
    server.state.answers = answers;
    expect((await failureOf(forge().pull(1))).failure).toBe("transient");
    expect((await failureOf(forge().putIn(change, head, "squash"))).failure).toBe("transient");
    expect(server.merges).toEqual([]);
  });
});

describe("the checks on a version", () => {
  it("reads the newest status of each name, and only Forgejo's own success passes", async () => {
    const { change, head } = await opened();
    server.report(
      head,
      { context: "build", status: "failure", id: 1, updated_at: "2026-12-17T09:00:00Z" },
      { context: "build", status: "success", id: 2, updated_at: "2026-12-17T09:05:00Z" },
      { context: "lint", status: "pending", id: 3 },
      { context: "scan", status: "error", id: 4 },
      { context: "style", status: "warning", id: 5 },
    );
    const read = await forge().checks(change);
    expect(read.complete).toBe(true);
    expect(read.items.map(({ name, state }) => [name, state])).toEqual([
      ["build", "success"],
      ["lint", "pending"],
      ["scan", "failure"],
      ["style", "failure"],
    ]);
  });

  it("holds each check the branch's rules require that no status reports", async () => {
    const { change } = await opened();
    server.state.required = ["ci / test", "ci / deploy"];
    expect((await forge().checks(change)).items).toEqual([
      expect.objectContaining({ name: "ci / test", state: "success" }),
      { name: "ci / deploy", state: "pending", status: "required, not reported" },
    ]);
  });

  it("reads the statuses alone where the account may not read the branch's rules", async () => {
    const { change } = await opened();
    server.state.required = ["ci / deploy"];
    server.state.rulesUnreadable = true;
    expect((await forge().checks(change)).items.map((item) => item.name)).toEqual(["ci / test"]);
  });

  it.each<StandInTrouble>(["locked", "no-token", "malformed", "fails-after", "hangs"])(
    "reads as unknown, never as no checks, when the program %s",
    async (trouble) => {
      const { change } = await opened();
      server.state.trouble = trouble;
      const at = forge({ program: { find: () => server.program, timeoutMs: 700 } });
      const reads = [() => at.checks(change), () => at.changeFor(BRANCH), () => at.pull(1)];
      for (const read of reads) {
        const failure = await failureOf(read());
        expect(failure.failure).toBe("transient");
        // What the vault printed is never repeated.
        expect(failure.message).not.toContain(server.token);
      }
    },
  );

  it("reads as unknown when the server cannot be reached, the program is missing or the list is wrong", async () => {
    const { change } = await opened();
    const missing = await failureOf(forge({ program: { find: () => undefined } }).checks(change));
    expect(missing).toMatchObject({ failure: "transient", beforeSend: true });
    const wrong = await failureOf(
      forge({ problem: "/data/forgejo-instances:3: 0443 is not a port" }).checks(change),
    );
    expect(wrong).toMatchObject({ failure: "transient", beforeSend: true });
    expect(wrong.message).toContain("/data/forgejo-instances:3:");
    const before = server.runs.length;
    const away = new ForgejoForge(
      { kind: "forgejo", host: "127.0.0.1:9", owner: "lab", name: "field-notes", dir: "" },
      { base: "http://127.0.0.1:9", host: "127.0.0.1:9" },
      { program: { find: () => server.program } },
    );
    expect((await failureOf(away.checks(change))).failure).toBe("transient");
    expect(server.runs.length).toBeGreaterThan(before);
  });

  it("reads as unknown when the program read another version than the one asked", async () => {
    const { change } = await opened();
    server.state.checksSha = "f".repeat(40);
    expect((await failureOf(forge().checks(change))).failure).toBe("transient");
  });
});

describe("a merge on a Forgejo instance", () => {
  it("merges the checked version with the app's own words, and only a read that says merged counts", async () => {
    const { change, head } = await opened();
    const answer = await forge().putIn(
      { ...change, squashSubject: "feat: sync the notes", squashMessage: "The notes sync." },
      head,
      "squash",
    );
    expect(server.merges).toEqual([
      {
        number: 1,
        head,
        way: "squash",
        title: "feat: sync the notes",
        message: "The notes sync.",
      },
    ]);
    expect(answer).toEqual({ sha: server.pulls.get(1)?.merge_commit_sha, mergedHead: head });
    expect(server.requests.at(-1)).toBe(`GET repos/${FORGEJO_PROJECT}/pulls/1`);
    // Asked again, it reads merged and sends nothing.
    expect(await forge().putIn(change, head, "squash")).toEqual(answer);
    expect(server.merges).toHaveLength(1);
  });

  it.each([
    ["failed", [{ context: "ci / test", status: "failure" }], "refused"],
    ["stopped by an error", [{ context: "ci / test", status: "error" }], "refused"],
    ["pending", [{ context: "ci / test", status: "pending" }], "refused"],
    [
      "failed beside one that passed",
      [
        { context: "ci / test", status: "success" },
        { context: "ci / lint", status: "failure" },
      ],
      "refused",
    ],
    ["missing", [], "refused"],
  ] as const)("refuses when a check is %s, and sends nothing", async (_name, rows, failure) => {
    const { change, head } = await opened();
    server.report(head, ...rows);
    expect(await failureOf(forge().putIn(change, head, "squash"))).toMatchObject({
      failure,
      beforeSend: true,
    });
    expect(server.merges).toEqual([]);
    expect(server.requests.some((line) => line.startsWith("POST"))).toBe(false);
  });

  it("refuses a required check that has not reported, a list cut short and checks read at another version", async () => {
    const { change, head } = await opened();
    server.state.required = ["ci / deploy"];
    const required = await failureOf(forge().putIn(change, head, "squash"));
    expect(required).toMatchObject({ failure: "refused", beforeSend: true });
    expect(required.message).toContain("ci / deploy");
    server.state.required = [];
    server.state.statusesCut = true;
    expect(await failureOf(forge().putIn(change, head, "squash"))).toMatchObject({
      failure: "transient",
      beforeSend: true,
    });
    server.state.statusesCut = false;
    server.state.checksSha = "e".repeat(40);
    expect(await failureOf(forge().putIn(change, head, "squash"))).toMatchObject({
      failure: "transient",
      beforeSend: true,
    });
    expect(server.merges).toEqual([]);
  });

  it("merges with no check only where the person said the project runs none", async () => {
    const { change, head } = await opened();
    server.report(head);
    let said = false;
    const at = forge({ runsNoChecks: () => said });
    expect((await failureOf(at.putIn(change, head, "squash"))).failure).toBe("refused");
    said = true;
    // A check that did run still holds it.
    server.report(head, { context: "ci / test", status: "failure" });
    expect((await failureOf(at.putIn(change, head, "squash"))).failure).toBe("refused");
    server.report(head);
    expect(await at.putIn(change, head, "squash")).toMatchObject({ mergedHead: head });
  });

  it("refuses a moved head, a draft, a conflict, a closed pull request and no chosen merge", async () => {
    const { change, head } = await opened();
    const pull = server.pulls.get(1);
    if (!pull) throw new Error("No pull request");
    const refused = async () => {
      expect(await failureOf(forge().putIn(change, head, "squash"))).toMatchObject({
        failure: "refused",
        beforeSend: true,
      });
    };
    expect(await failureOf(forge().putIn(change, head, undefined))).toMatchObject({
      failure: "refused",
      beforeSend: true,
    });
    pull.title = "WIP: feat: sync the notes";
    await refused();
    pull.title = "feat: sync the notes";
    pull.mergeable = false;
    await refused();
    pull.mergeable = true;
    const moved = server.push(BRANCH);
    server.report(moved, { context: "ci / test", status: "success" });
    await refused();
    server.push(BRANCH, head);
    Object.assign(pull, { state: "closed", sha: head });
    await refused();
    expect(server.merges).toEqual([]);
  });

  it("is refused by the server when a push lands between the checks and the merge", async () => {
    const { change, head } = await opened();
    server.state.beforeMerge = () => void server.push(BRANCH);
    const failure = await failureOf(forge().putIn(change, head, "squash"));
    expect(failure).toMatchObject({ failure: "refused", beforeSend: false });
    expect(server.merges).toEqual([]);
    expect(
      server.runs.map((run) => run.args.join(" ")).find((line) => line.includes("/merge")),
    ).toContain(`"head_commit_id":"${head}"`);
  });

  it("tells the server's refusal in its own words where the account cannot read the rules", async () => {
    const { change, head } = await opened();
    server.state.rulesUnreadable = true;
    server.state.mergeRefusal = { status: 405, message: "Does not have enough approvals" };
    const failure = await failureOf(forge().putIn(change, head, "squash"));
    expect(failure.failure).toBe("refused");
    expect(failure.message).toContain("Does not have enough approvals");
    expect(server.pulls.get(1)?.merged).toBe(false);
  });

  it("does not count a merge the server accepted and does not say is in", async () => {
    const { change, head } = await opened();
    server.state.acceptsWithoutMerging = true;
    expect(await failureOf(forge().putIn(change, head, "squash"))).toMatchObject({
      failure: "transient",
      beforeSend: false,
    });
  });

  it("does not count a merge at another version than the one whose checks were read", async () => {
    const { change, head } = await opened();
    const pull = server.pulls.get(1);
    if (pull) Object.assign(pull, { state: "closed", merged: true, sha: "d".repeat(40) });
    expect((await failureOf(forge().putIn(change, head, "squash"))).failure).toBe("refused");
  });

  it.each<StandInTrouble>(["locked", "malformed", "fails-after", "hangs"])(
    "decides by the read after it, never by the merge command, when that command %s",
    async (trouble) => {
      const { change, head } = await opened();
      server.state.trouble = trouble;
      server.state.troubleOn = "/merge";
      const at = forge({ program: { find: () => server.program, timeoutMs: 1_500 } });
      const asked = at.putIn(change, head, "squash");
      // The merge of a command that did its work and then failed is in; the others sent nothing.
      if (trouble === "fails-after") expect(await asked).toMatchObject({ mergedHead: head });
      else
        expect(await failureOf(asked)).toMatchObject({ failure: "transient", beforeSend: false });
      expect(server.merges).toHaveLength(trouble === "fails-after" ? 1 : 0);
    },
  );

  it("does not know how a merge ended when nothing can be read after it", async () => {
    const { change, head } = await opened();
    server.state.beforeMerge = () => {
      server.state.trouble = "locked";
    };
    const failure = await failureOf(forge().putIn(change, head, "squash"));
    expect(failure).toMatchObject({ failure: "transient", beforeSend: false });
    expect(server.merges).toHaveLength(1);
  });
});

describe("the token", () => {
  it("names one variable for an instance, as forgejo-axi spells it", () => {
    const name = (host: string) => forgejoTokenName({ base: `https://${host}`, host });
    expect(name("forgejo.example")).toBe("FORGEJO_TOKEN_FORGEJO_2E_EXAMPLE");
    expect(name("git-lab.example:8443")).toBe("FORGEJO_TOKEN_GIT_2D_LAB_2E_EXAMPLE_3A_8443");
  });

  it("is named on every run and never given, with no general variable, server or project to fall back to", async () => {
    vi.stubEnv("FORGEJO_TOKEN", "general-token");
    vi.stubEnv("FORGEJO_BASE_URL", "https://elsewhere.example");
    vi.stubEnv("FORGEJO_REPOSITORY", "other/project");
    const { change, head } = await opened();
    const at = forge();
    await at.checks(change);
    await at.updateChangeBody(change, "New words.");
    await at.putIn({ ...change, body: "New words." }, head, "squash");
    expect(server.runs.length).toBeGreaterThan(6);
    for (const run of server.runs) {
      const line = run.args.join(" ");
      expect(line).toContain(`--base-url ${server.base} --token-env ${server.tokenName} --json`);
      expect(run.env).toEqual({});
      expect(`${line} ${run.input}`).not.toContain(server.token);
      expect(line).not.toContain("general-token");
    }
  });

  it("stays out of every argument, input and log even where the app's own environment holds it", async () => {
    vi.stubEnv(server.tokenName, server.token);
    const printed: unknown[] = [];
    for (const way of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, way).mockImplementation((...words) => void printed.push(...words));
    const { change, head } = await opened();
    const at = forge();
    await at.checks(change);
    await at.putIn(change, head, "squash");
    server.state.trouble = "locked";
    const failure = await failureOf(at.pull(1));
    for (const run of server.runs) {
      expect(run.env).toEqual({ [server.tokenName]: server.token });
      expect(`${run.args.join(" ")} ${run.input}`).not.toContain(server.token);
    }
    expect(`${printed.map(String).join("\n")} ${failure.message}`).not.toContain(server.token);
  });

  it("is no answer when the vault gives none, even beside a general token", async () => {
    vi.stubEnv("FORGEJO_TOKEN", "general-token");
    await opened();
    server.state.trouble = "no-token";
    const requests = server.requests.length;
    expect((await failureOf(forge().pull(1))).failure).toBe("transient");
    expect(server.requests.length).toBe(requests);
  });

  it("is refused by the server as a permission, never as a sign-in the app could ask for", async () => {
    await opened();
    server.state.answers = {};
    const real = server.token;
    const at = forge();
    // The server forgets the token, as after it is revoked.
    server.revoke();
    const failure = await failureOf(at.pull(1));
    expect(failure.failure).toBe("permission");
    expect(failure.message).not.toContain(real);
  });
});

describe("the program", () => {
  it("is the one named for a test only while the app is not packaged", () => {
    const env = { INFINITARY_FORGEJO_AXI: "/stand-in/forgejo-axi" };
    expect(forgejoProgramFor({ packaged: false, env }).find()).toBe("/stand-in/forgejo-axi");
    expect(
      forgejoProgramFor({ packaged: false, env: { INFINITARY_FORGEJO_AXI: "none" } }).find(),
    ).toBeUndefined();
    expect(forgejoProgramFor({ packaged: true, env }).find()).not.toBe("/stand-in/forgejo-axi");
  });
});
