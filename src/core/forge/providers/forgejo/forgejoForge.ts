import type { MergeWay, MergeWays } from "@shared/batches";
import { branchComparePage, forgePlace } from "@shared/forge";
import type { ForgejoInstance } from "@shared/forgejoInstances";
import { CHANGE_REQUEST_HOSTS } from "@shared/forgeKinds";
import type { ForgeProject } from "@shared/forges";
import type { PresentationDestination } from "@shared/presentationDestination";
import {
  checkTimes,
  type Forge,
  type ForgeChange,
  type ForgeCheck,
  type ForgeChecks,
  ForgeError,
  type ForgeLocation,
  type ForgePull,
  type ForgeReadiness,
  ForgeWriteError,
  isFullCommitId,
  type MergeAnswer,
  type WhichChange,
  whichOf,
} from "../../forge";
import { ForgejoAxi, ForgejoAxiError, type ForgejoProgram } from "./axi";

/**
 * Forgejo on a server the person declared (`docs/forge.md`, "Forgejo"),
 * reached only through the `forgejo-axi` program they installed
 * (`./axi.ts`). A proposed change is a pull request named `#N`; its checks
 * are the commit statuses on the change's head, with each check the branch's
 * rules require that has not reported yet held as pending.
 *
 * An answer counts for a pull request only when it names that number, this
 * repository and this instance's own page for it: a server that answers for
 * another is not believed.
 *
 * A merge is sent only after the pull request and its checks are read again
 * at the version the caller names, and it names that version, so a push in
 * between makes the server refuse it. What the merge command answers decides
 * nothing: the change is in only when a read after it says merged, at that
 * version.
 */
export type ForgejoForgeOptions = {
  program: ForgejoProgram;
  /**
   * Whether the person turned Require pull request checks off for this
   * project: the one case where a change with no check may merge.
   */
  runsNoChecks?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
};

type RepositoryJson = {
  id?: unknown;
  full_name?: unknown;
  default_branch?: unknown;
  private?: unknown;
  internal?: unknown;
  allow_squash_merge?: unknown;
  allow_rebase?: unknown;
  allow_merge_commits?: unknown;
};

type RefJson = { ref?: unknown; sha?: unknown; repo?: RepositoryJson | null };

type PullJson = {
  number: number;
  title?: unknown;
  body?: unknown;
  /** `open` or `closed`; a merged pull request is closed. */
  state: "open" | "closed";
  draft?: unknown;
  merged: boolean;
  mergeable?: unknown;
  merge_commit_sha?: unknown;
  html_url: string;
  updated_at?: unknown;
  head: RefJson & { sha: string };
  base: RefJson & { ref: string };
};

type StatusJson = {
  id?: unknown;
  status?: unknown;
  context?: unknown;
  description?: unknown;
  target_url?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
};

/** Forgejo works out after each push whether a pull request can merge, and answers no until it knows. */
const REREAD_GAPS_MS = [1_000, 2_000];

/** The markers Forgejo reads a draft from in a title, unless its owner changed them. */
const DRAFT_MARKER = /^\s*(?:WIP:|\[WIP\])\s*/i;

const DRAFT_PREFIX = CHANGE_REQUEST_HOSTS.forgejo.draftTitlePrefix as string;

export class ForgejoForge implements Forge {
  readonly kind = "forgejo" as const;
  readonly host: string;
  readonly place: string;
  readonly hasChecks = true;
  readonly nestedNamespace = false;
  readonly noRunsWords =
    // i18n-exempt: served to the crewmate in a tool's answer
    "Infinitary reads no runs, logs or release files on Forgejo: each check's link names where its run is, and `forgejo-axi run --help` shows how to read one.";
  private readonly axi: ForgejoAxi;

  constructor(
    readonly location: ForgeLocation,
    private readonly instance: ForgejoInstance,
    private readonly options: ForgejoForgeOptions,
  ) {
    this.host = instance.host;
    this.place = forgePlace({ kind: "forgejo", host: this.host }) ?? this.host;
    this.axi = new ForgejoAxi(instance, options.program);
  }

  /** The app lists no projects on Forgejo: the person gives a project its address. */
  async listProjects(): Promise<ForgeProject[]> {
    return [];
  }

  /**
   * The story's place. Forgejo draws GitHub's form of a description, and the
   * app uploads no pictures there, so every story's media stays on its card.
   */
  async storyDestination(): Promise<PresentationDestination> {
    const repository = await this.repository();
    const { id, full_name: fullName } = repository;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
      throw this.unreadableError("the repository's identity");
    return {
      host: this.host,
      projectId: id,
      fullName: fullName as string,
      visibility:
        repository.private === false
          ? repository.internal === true
            ? "internal"
            : "public"
          : "private",
      format: "github",
      media: "card-only",
    };
  }

  async defaultBranch(): Promise<string> {
    const { default_branch: name } = await this.repository();
    if (typeof name !== "string" || !name) throw this.unreadableError("the main branch");
    return name;
  }

  async branchPage(branch: string, into?: string): Promise<string | null> {
    const { owner, name } = this.location;
    if (!owner || !name) return null;
    return branchComparePage({
      kind: "forgejo",
      host: this.host,
      owner,
      name,
      base: into ?? (await this.defaultBranch()),
      branch,
    });
  }

  async branchHead(branch: string): Promise<string> {
    let read: { name?: unknown; commit?: { id?: unknown } | null } | null;
    try {
      read = await this.read(`${this.repositoryPath()}/branches/${pathOf(branch)}`);
    } catch (caught) {
      if (caught instanceof ForgeError && caught.failure === "not-found")
        throw new ForgeError(
          "refused",
          `The story's branch has not been confirmed on ${this.place}. Push the reviewed version first.`,
        );
      throw caught;
    }
    const sha = read?.commit?.id;
    if (read?.name !== branch || typeof sha !== "string" || !isFullCommitId(sha))
      throw this.unreadableError(`the branch ${branch}`);
    return sha;
  }

  /** The main branch's head and the statuses on it, for the main-failure wake. */
  async branchChecks(into?: string): Promise<{ sha: string; checks: ForgeChecks }> {
    const sha = await this.branchHead(into ?? (await this.defaultBranch()));
    return { sha, checks: await this.statuses(sha) };
  }

  /** Whether the repository holds this exact commit; a 404 means no only once the repository reads. */
  async holdsCommit(sha: string): Promise<boolean> {
    if (!isFullCommitId(sha)) return false;
    try {
      const commit = await this.read<{ sha?: unknown } | null>(
        `${this.repositoryPath()}/git/commits/${sha}`,
      );
      return commit?.sha === sha;
    } catch (caught) {
      if (!(caught instanceof ForgeError && caught.failure === "not-found")) throw caught;
    }
    await this.repository();
    return false;
  }

  async openChange(input: {
    branch: string;
    title: string;
    body: string;
    draft?: boolean;
    base?: string;
  }): Promise<ForgeChange> {
    const base =
      input.base ??
      (await this.defaultBranch().catch((error: unknown) => {
        throw new ForgeWriteError(
          "failed",
          error instanceof ForgeError ? error.failure : "transient",
          `Could not read the main branch on ${this.place}; no pull request was sent.${error instanceof Error ? ` ${error.message}` : ""}`,
        );
      }));
    const answer = await this.write(
      this.request("POST", `${this.repositoryPath()}/pulls`, {
        title: input.draft ? `${DRAFT_PREFIX}${input.title}` : input.title,
        body: input.body,
        head: input.branch,
        base,
      }),
      // i18n-exempt: names the request in an error served to the crewmate
      "opening the pull request",
    );
    try {
      const opened = this.changeOf(this.pullOf(dataOf(answer)));
      if (opened.branch !== input.branch) throw this.unreadableError("the pull request it opened");
      return opened;
    } catch (caught) {
      // It may be open: only a read of the branch's pull request says.
      throw new ForgeWriteError(
        "uncertain",
        "transient",
        caught instanceof Error ? caught.message : String(caught),
      );
    }
  }

  /**
   * The open pull request from the branch of this repository that `which` means; a fork's branch
   * of the same name is another's. The list cannot ask for one branch, so a list the program did
   * not read to its end answers only the very one `which` names, or the branch's first.
   */
  async changeFor(branch: string, which?: WhichChange): Promise<ForgeChange | null> {
    const listed = await this.list<{
      head?: RefJson | null;
      base?: RefJson | null;
      number?: unknown;
    }>(`${this.repositoryPath()}/pulls?state=open&sort=recentupdate`);
    const own = listed.items.filter(
      (pull) =>
        pull.head?.ref === branch &&
        typeof pull.head.repo?.full_name === "string" &&
        this.isRepository(pull.head.repo.full_name),
    );
    const facts = (pull: (typeof own)[number]) => ({
      number: typeof pull.number === "number" ? pull.number : undefined,
      base: typeof pull.base?.ref === "string" ? pull.base.ref : undefined,
    });
    const open = whichOf(own, which, facts);
    const named =
      open !== undefined &&
      (which === undefined || "base" in which || facts(open).number === which.number);
    if (!named && !listed.complete) throw this.unreadableError("every open pull request");
    return open ? this.changeOf(this.pullOf(open)) : null;
  }

  /**
   * Replace the description, and the title with it, only while both and the
   * code version are still the ones read. A draft stays one: its marker
   * stays in front of the new title.
   */
  async updateChangeBody(change: ForgeChange, body: string, title?: string): Promise<void> {
    const id = this.numbered(change);
    let pull: PullJson;
    let fresh: ForgeChange;
    try {
      pull = await this.pullJson(id);
      fresh = this.changeOf(pull);
    } catch (error) {
      throw new ForgeWriteError(
        "failed",
        error instanceof ForgeError ? error.failure : "transient",
        `Could not reread pull request #${id}; no description was sent.`,
      );
    }
    if (
      pull.state !== "open" ||
      fresh.headSha !== change.headSha ||
      fresh.body !== (change.body ?? "") ||
      (title !== undefined && fresh.title !== change.title)
    )
      throw new ForgeWriteError(
        "failed",
        "refused",
        "The pull request changed after it was read, so its description was not replaced. Read it again before updating.",
      );
    const marker = fresh.draft ? (DRAFT_MARKER.exec(fresh.title ?? "")?.[0] ?? DRAFT_PREFIX) : "";
    await this.write(
      [
        "pr",
        "update",
        String(id),
        `--repo=${this.fullName()}`,
        ...(title === undefined ? [] : [`--title=${marker}${title}`]),
        "--body-file=-",
      ],
      // i18n-exempt: names the request in an error served to the crewmate
      "replacing the description",
      body,
    );
  }

  async markReady(change: ForgeChange, beforeSend: () => void): Promise<ForgeChange> {
    const id = this.numbered(change);
    const pull = await this.pullJson(id);
    const current = this.changeOf(pull);
    if (
      current.headSha !== change.headSha ||
      current.branch !== change.branch ||
      pull.state !== "open"
    )
      throw new ForgeError(
        "refused",
        "The prerequisite pull request changed; review its current version first.",
      );
    if (!current.draft) return current;
    const title = (current.title ?? "").replace(DRAFT_MARKER, "");
    if (!title || title === current.title)
      throw new ForgeError(
        "refused",
        "The draft title changed; read the pull request before making it ready.",
      );
    beforeSend();
    await this.axi.run(this.request("PATCH", this.pullPath(id), { title }));
    const ready = this.changeOf(await this.pullJson(id));
    if (ready.draft)
      throw new ForgeError(
        "refused",
        `${this.place} did not confirm the draft is ready; read its state before another request.`,
      );
    return ready;
  }

  async pull(number: number, options?: { description: true }): Promise<ForgePull> {
    const pull = await this.settledPull(number);
    const change = this.changeOf(pull);
    const readiness = readinessOf(pull);
    const source = pull.head.repo;
    return {
      number,
      url: pull.html_url,
      state: pull.state,
      merged: pull.merged,
      ...(pull.merged && fullId(pull.merge_commit_sha)
        ? { mergedSha: pull.merge_commit_sha as string }
        : {}),
      ...(typeof pull.updated_at === "string" ? { updatedAt: pull.updated_at } : {}),
      headSha: change.headSha,
      base: pull.base.ref,
      ...(change.branch ? { branch: change.branch } : {}),
      ...(change.title ? { title: change.title } : {}),
      ...(options?.description ? { description: change.body ?? "" } : {}),
      ...(change.headRepo ? { headRepo: change.headRepo } : {}),
      ...(typeof source?.id === "number" ? { headRepoId: source.id } : {}),
      readiness,
      mergeable: typeof pull.mergeable === "boolean" ? pull.mergeable : null,
      mergeableState: readiness,
    };
  }

  /**
   * The statuses on one version, each a check, and beside them each check
   * the branch's rules require that no status reports yet. An account that
   * may not read the rules reads the statuses alone: the server still holds
   * a merge to its rules, and its refusal is told in its own words.
   */
  async checks(change: ForgeChange, movedPast?: string): Promise<ForgeChecks> {
    const head = movedPast ?? change.headSha;
    if (!isFullCommitId(head)) throw this.unreadableError(`the checks on ${head}`);
    // The rules hold the pull request's own version alone.
    if (movedPast !== undefined || change.number === undefined) return this.statuses(head);
    const [read, missing] = await Promise.all([
      this.statuses(head),
      this.missingRequired(change.number, head),
    ]);
    return { ...read, items: [...read.items, ...missing] };
  }

  /** The merges the repository allows, from its own settings. */
  async mergeWays(): Promise<MergeWays> {
    const {
      allow_squash_merge: squash,
      allow_rebase: rebase,
      allow_merge_commits: merge,
    } = await this.repository();
    if (typeof squash !== "boolean" || typeof rebase !== "boolean" || typeof merge !== "boolean")
      throw this.unreadableError("the repository's merges");
    return { squash, rebase, merge };
  }

  async putIn(
    change: ForgeChange,
    headSha: string,
    way: MergeWay | undefined,
  ): Promise<MergeAnswer | undefined> {
    const id = this.numbered(change);
    // The merge is read from the repository's settings right before the call, never assumed.
    if (!way)
      throw new ForgeError(
        "refused",
        `No merge was read for #${id} on ${this.place}, so nothing was sent.`,
        true,
      );
    try {
      const before = await this.settledPull(id);
      if (before.merged) return this.mergedAt(before, headSha);
      this.assertMayMerge(before, headSha);
      this.assertPassed(id, await this.checks(this.changeOf(before)));
    } catch (caught) {
      throw sentNothing(caught);
    }
    let problem: unknown;
    try {
      await this.axi.run(
        this.request("POST", `${this.pullPath(id)}/merge`, {
          Do: way,
          // The server refuses the merge when the pull request is at another version.
          head_commit_id: headSha,
          // A rebase writes no commit of its own: each change keeps its own.
          ...(way === "rebase"
            ? {}
            : {
                MergeTitleField: change.squashSubject ?? change.title ?? "",
                // An explicitly empty squash body must not fall back to the public description.
                MergeMessageField: change.squashMessage ?? change.body?.trim() ?? "",
              }),
        }),
      );
    } catch (caught) {
      if (caught instanceof ForgeError && caught.beforeSend) throw caught;
      problem = caught;
    }
    // Neither an answer nor a failure of the command says how the merge ended: only this read does.
    const answered = problem instanceof ForgeError && problem.failure !== "transient";
    let after: PullJson | undefined;
    try {
      after = await this.pullJson(id);
      for (const gap of problem ? [] : REREAD_GAPS_MS) {
        if (after.merged) break;
        await this.pause(gap);
        after = await this.pullJson(id);
      }
    } catch (caught) {
      if (answered) throw problem;
      throw new ForgeError(
        "transient",
        `The merge of #${id} was sent to ${this.place}, and whether it went in is not known. ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
    if (after.merged) return this.mergedAt(after, headSha);
    if (answered)
      throw new ForgeError(
        (problem as ForgeError).failure,
        `${(problem as ForgeError).message} Nothing was merged.`,
      );
    throw new ForgeError(
      "transient",
      `The merge of #${id} was sent, and ${this.place} does not say that it is merged.${problem instanceof Error ? ` ${problem.message}` : ""}`,
    );
  }

  async close(change: ForgeChange): Promise<void> {
    const id = this.numbered(change);
    await this.axi.run(this.request("PATCH", this.pullPath(id), { state: "closed" }));
    if ((await this.pullJson(id)).state !== "closed")
      throw new ForgeError("refused", `${this.place} did not confirm that #${id} is closed.`);
  }

  async closeWithNote(change: ForgeChange, note: string): Promise<void> {
    await this.axi.run(
      this.request("POST", `${this.repositoryPath()}/issues/${this.numbered(change)}/comments`, {
        body: note,
      }),
    );
    await this.close(change);
  }

  async deleteBranch(branch: string): Promise<void> {
    try {
      await this.axi.run(
        this.request("DELETE", `${this.repositoryPath()}/branches/${pathOf(branch)}`),
      );
    } catch (caught) {
      if (!(caught instanceof ForgeError && caught.failure === "not-found")) throw caught;
    }
  }

  label(change: ForgeChange): string {
    return change.number !== undefined ? `#${change.number}` : change.branch;
  }

  url(change: ForgeChange): string | null {
    return change.url;
  }

  /** What a pull request that reads merged proves: this version is in, or another one is. */
  private mergedAt(pull: PullJson, headSha: string): MergeAnswer {
    if (pull.head.sha !== headSha)
      throw new ForgeError(
        "refused",
        `#${pull.number} is merged on ${this.place} at ${pull.head.sha}, not at ${headSha}, the version whose checks were read.`,
      );
    return {
      ...(fullId(pull.merge_commit_sha) ? { sha: pull.merge_commit_sha as string } : {}),
      mergedHead: headSha,
    };
  }

  private assertMayMerge(pull: PullJson, headSha: string): void {
    const name = `#${pull.number}`;
    if (pull.state !== "open") throw unmergedError(`${name} is closed on ${this.place}`);
    if (pull.head.sha !== headSha)
      throw unmergedError(
        `${this.place} holds ${name} at ${pull.head.sha}, not at ${headSha}, the version whose checks were read`,
      );
    const readiness = readinessOf(pull);
    if (readiness === "draft") throw unmergedError(`${name} is a draft on ${this.place}`);
    if (readiness === "conflict")
      throw unmergedError(
        `${this.place} says ${name} cannot merge, such as for a conflict with newer work`,
      );
    if (readiness !== "clean")
      throw unmergedError(`${this.place} does not say yet whether ${name} can merge`, "transient");
  }

  /** A merge needs a whole list of checks, each passed, and at least one unless the person said none run. */
  private assertPassed(id: number, { items, complete }: ForgeChecks): void {
    if (complete !== true)
      throw unmergedError(`${this.place} did not list every check of #${id}`, "transient");
    const held = items
      .filter((check) => check.state !== "success")
      .map((check) => `${check.name} (${check.status})`);
    if (held.length > 0)
      throw unmergedError(
        `#${id} has checks that did not pass: ${held.slice(0, 5).join(", ")}${held.length > 5 ? `, and ${held.length - 5} more` : ""}`,
      );
    if (items.length === 0 && !this.options.runsNoChecks?.())
      throw new ForgeError(
        "refused",
        `No check ran on #${id}, so nothing was merged. If this project runs none, turn off Require pull request checks for it in Settings, Projects.`,
        true,
      );
  }

  private async statuses(sha: string): Promise<ForgeChecks> {
    const listed = await this.list<StatusJson>(
      `${this.repositoryPath()}/statuses/${sha}?sort=recentupdate`,
    );
    const newest = new Map<string, StatusJson>();
    for (const status of listed.items) {
      if (typeof status?.status !== "string" || typeof status.context !== "string")
        throw this.unreadableError(`the checks on ${sha}`);
      const kept = newest.get(status.context);
      if (!kept || isNewer(status, kept)) newest.set(status.context, status);
    }
    return { items: [...newest.values()].map(statusCheck), complete: listed.complete };
  }

  /** Each check the branch's rules require and no status reports; none where the account may not read the rules. */
  private async missingRequired(number: number, head: string): Promise<ForgeCheck[]> {
    let answer: unknown;
    try {
      answer = await this.axi.run(["pr", "checks", String(number), `--repo=${this.fullName()}`]);
    } catch (caught) {
      if (
        caught instanceof ForgejoAxiError &&
        (caught.code === "FORBIDDEN" || caught.code === "NOT_FOUND")
      )
        return [];
      throw caught;
    }
    const read = (answer as { checks?: { sha?: unknown; required?: unknown } | null }).checks;
    if (!read || !Array.isArray(read.required))
      throw this.unreadableError(`the checks of #${number}`);
    if (read.sha !== head)
      throw new ForgeError(
        "transient",
        `#${number} moved on ${this.place} while its checks were read. Read them again.`,
      );
    return (read.required as { context?: unknown; state?: unknown }[]).flatMap((rule) => {
      if (typeof rule?.context !== "string" || typeof rule.state !== "string")
        throw this.unreadableError(`the checks of #${number}`);
      // i18n-exempt: stands where the server's own word for a check's state does
      return rule.state === "missing"
        ? [{ name: rule.context, state: "pending" as const, status: "required, not reported" }]
        : [];
    });
  }

  private changeOf(pull: PullJson): ForgeChange {
    const source = pull.head.repo?.full_name;
    return {
      number: pull.number,
      url: pull.html_url,
      branch: typeof pull.head.ref === "string" ? pull.head.ref : "",
      headSha: pull.head.sha,
      ...(typeof source === "string" ? { headRepo: source } : {}),
      ...(pull.draft === true ? { draft: true } : {}),
      title: typeof pull.title === "string" ? pull.title : "",
      body: typeof pull.body === "string" ? pull.body : "",
      base: pull.base.ref,
    };
  }

  private async pullJson(number: number): Promise<PullJson> {
    return this.pullOf(await this.read(this.pullPath(number)), number);
  }

  /** The pull request, read again while the server still works out whether it can merge. */
  private async settledPull(number: number): Promise<PullJson> {
    let pull = await this.pullJson(number);
    for (const gap of REREAD_GAPS_MS) {
      if (readinessOf(pull) !== "conflict") break;
      await this.pause(gap);
      pull = await this.pullJson(number);
    }
    return pull;
  }

  /** An answer read as a pull request of this repository, on this instance's own page, and `number` where one was asked. */
  private pullOf(answer: unknown, number?: number): PullJson {
    const pull = answer as Partial<PullJson> | null;
    const id = pull?.number;
    const page = `${this.instance.base}/${this.fullName()}/pulls/${id}`;
    if (
      !pull ||
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      (number !== undefined && id !== number) ||
      typeof pull.html_url !== "string" ||
      pull.html_url.toLowerCase() !== page.toLowerCase() ||
      typeof pull.base?.repo?.full_name !== "string" ||
      !this.isRepository(pull.base.repo.full_name) ||
      typeof pull.base.ref !== "string" ||
      !fullId(pull.head?.sha) ||
      (pull.state !== "open" && pull.state !== "closed") ||
      typeof pull.merged !== "boolean"
    )
      throw this.unreadableError(
        number === undefined ? "a pull request" : `pull request #${number}`,
      );
    return pull as PullJson;
  }

  private async repository(): Promise<RepositoryJson> {
    const repository = await this.read<RepositoryJson | null>(this.repositoryPath());
    if (typeof repository?.full_name !== "string" || !this.isRepository(repository.full_name))
      throw this.unreadableError("the repository");
    return repository;
  }

  /** Forgejo finds a repository in any case of its name. */
  private isRepository(fullName: string): boolean {
    return fullName.toLowerCase() === this.fullName().toLowerCase();
  }

  private async read<T>(path: string): Promise<T> {
    return dataOf(await this.axi.run(this.request("GET", path))) as T;
  }

  /** Every entry of a list, and whether the program reached its end. */
  private async list<T>(path: string): Promise<{ items: T[]; complete: boolean }> {
    const answer = (await this.axi.run([...this.request("GET", path), "--paginate"])) as {
      data?: unknown;
      page_info?: { complete?: unknown } | null;
    };
    const complete = answer.page_info?.complete;
    if (!Array.isArray(answer.data) || typeof complete !== "boolean")
      throw this.unreadableError("a list");
    return { items: answer.data as T[], complete };
  }

  private request(method: string, path: string, body?: object): string[] {
    return ["api", method, path, ...(body ? [`--data=${JSON.stringify(body)}`] : [])];
  }

  /** A write whose owner must know whether a failure may still have gone in. */
  private async write(words: string[], what: string, input?: string): Promise<unknown> {
    try {
      return await this.axi.run(words, input);
    } catch (caught) {
      if (!(caught instanceof ForgeError)) throw caught;
      if (caught.beforeSend || caught.failure !== "transient")
        throw new ForgeWriteError("failed", caught.failure, caught.message);
      throw new ForgeWriteError(
        "uncertain",
        "transient",
        `${this.place} gave no clear answer when ${what}; read it back before any retry. ${caught.message}`,
      );
    }
  }

  private fullName(): string {
    const { owner, name } = this.location;
    if (!owner || !name)
      throw new ForgeError(
        "not-found",
        `the project's address on ${this.place} names no owner and repository`,
      );
    return `${owner}/${name}`;
  }

  private repositoryPath(): string {
    return `repos/${pathOf(this.fullName())}`;
  }

  private pullPath(number: number): string {
    return `${this.repositoryPath()}/pulls/${number}`;
  }

  private numbered(change: ForgeChange): number {
    if (change.number === undefined)
      throw new ForgeError("unsupported", `${change.branch} has no pull request on ${this.place}`);
    return change.number;
  }

  private unreadableError(what: string): ForgeError {
    return new ForgeError(
      "transient",
      `${this.place}'s answer about ${what} of ${this.location.owner}/${this.location.name} could not be read.`,
    );
  }

  private pause(ms: number): Promise<void> {
    return this.options.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/** Why a merge was not sent, read before anything went out. */
function unmergedError(why: string, failure: "refused" | "transient" = "refused"): ForgeError {
  return new ForgeError(failure, `${why}, so nothing was merged.`, true);
}

/** Whether the server would merge it: a draft first, then its own yes or no. */
function readinessOf(pull: PullJson): ForgeReadiness {
  if (pull.state !== "open") return "computing";
  if (pull.draft === true) return "draft";
  if (pull.mergeable === true) return "clean";
  return pull.mergeable === false ? "conflict" : "computing";
}

/** A path whose names are encoded and whose slashes stay: forgejo-axi refuses an encoded one. */
function pathOf(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function dataOf(answer: unknown): unknown {
  return (answer as { data?: unknown }).data ?? null;
}

function fullId(value: unknown): boolean {
  return typeof value === "string" && isFullCommitId(value);
}

/** Forgejo keeps every status a service posted: the newest of each name is the one that counts. */
function isNewer(status: StatusJson, kept: StatusJson): boolean {
  const at = Date.parse(String(status.updated_at));
  const keptAt = Date.parse(String(kept.updated_at));
  if (Number.isFinite(at) && Number.isFinite(keptAt) && at !== keptAt) return at > keptAt;
  return typeof status.id === "number" && typeof kept.id === "number" && status.id > kept.id;
}

/** One status as a check. Only Forgejo's own `success` passes, and only its `pending` still runs. */
function statusCheck(status: StatusJson): ForgeCheck {
  const said = status.status as string;
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const detail = text(status.description);
  const link = text(status.target_url);
  const state = said === "success" || said === "pending" ? said : "failure";
  return {
    name: text(status.context) ?? "status",
    state,
    ...checkTimes(
      text(status.created_at),
      state === "pending" ? undefined : text(status.updated_at),
    ),
    status: said,
    ...(detail ? { detail } : {}),
    ...(link ? { link } : {}),
  };
}

/** A failure before the merge left: nothing was sent, which a caller may retry. */
function sentNothing(caught: unknown): unknown {
  if (caught instanceof ForgeError && caught.beforeSend) return caught;
  const message = caught instanceof Error ? caught.message : String(caught);
  return new ForgeError(caught instanceof ForgeError ? caught.failure : "transient", message, true);
}
