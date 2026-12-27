import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { scratchDir } from "./scratchDirs";

/**
 * A Forgejo server on this computer's loopback, and the `forgejo-axi` program
 * the app runs to reach it (`docs/forge.md`, "Forgejo"). The server answers
 * the part of Forgejo's API the app reads and writes, and only with the
 * token. The program is a real child process that hands its arguments, its
 * input and its environment to this server and prints what comes back, as
 * forgejo-axi itself answers those arguments (`runProgram`): its token comes
 * from a stand-in vault here, under the one variable its `--token-env`
 * names, so the app's process never has it. Every run is kept for a test to
 * read.
 */

export type StandInStatus = { context: string; status: string; id?: number; updated_at?: string };

export type StandInPull = {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  merged: boolean;
  mergeable: boolean;
  merge_commit_sha: string | null;
  head: string;
  headRepo: string | null;
  base: string;
  /** The head a closed or merged pull request keeps; an open one is at its branch. */
  sha?: string;
};

/** How the next runs of the program end, in place of its ordinary answer. */
export type StandInTrouble =
  /** The vault gives no token, as on a locked Mac, and says so beside it on standard error. */
  | "locked"
  /** The vault starts the program without its token. */
  | "no-token"
  /** The program prints something that is not JSON and ends well. */
  | "malformed"
  /** The program does its work and prints its whole answer, then fails. */
  | "fails-after"
  /** The program never ends. */
  | "hangs";

export type StandInRun = { args: string[]; input: string; env: Record<string, string> };

export type StandInMerge = {
  number: number;
  head: string;
  way: string;
  title?: string;
  message?: string;
};

export const FORGEJO_PROJECT = "lab/field-notes";

const PROGRAM = (node: string, port: number) => `#!${node}
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /forgejo/i.test(name)));
  const run = { args: process.argv.slice(2), input: Buffer.concat(chunks).toString(), env };
  const asked = require("node:http").request({ host: "127.0.0.1", port: ${port}, path: "/program", method: "POST" }, (answer) => {
    const read = [];
    answer.on("data", (chunk) => read.push(chunk));
    answer.on("end", () => {
      const { out, err, code } = JSON.parse(Buffer.concat(read).toString());
      process.stderr.write(err);
      process.stdout.write(out, () => process.exit(code));
    });
  });
  asked.end(JSON.stringify(run));
});
`;

/** What one run of the program prints and how it ends; none for a run that never ends. */
type Printed = { out: string; err: string; code: number };

/** One answer of the server's API: a status, its JSON, and whether a list is whole. */
type Answered = { status: number; data?: unknown; complete?: boolean };

/** forgejo-axi's own name for a refusal, from the server's status and words. */
function codeOf(status: number, message: string): string {
  if (status === 409) return /head out of date/.test(message) ? "HEAD_CHANGED" : "CONFLICT";
  const named: Record<number, string> = {
    401: "AUTH_REQUIRED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    422: "VALIDATION_FAILED",
    429: "RATE_LIMITED",
  };
  return named[status] ?? "API_ERROR";
}

/** A refusal forgejo-axi prints as its error record. */
class Refused extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type ForgejoStandIn = Awaited<ReturnType<typeof startForgejoStandIn>>;

export async function startForgejoStandIn(
  options: {
    /** Where the project's own branches are, when a test keeps them in git. */
    branches?: () => Record<string, string>;
  } = {},
) {
  /** Never a real token: made for this server, so a leaked one is found by its words. */
  const token = `stand-in-${randomBytes(20).toString("hex")}`;
  const pulls = new Map<number, StandInPull>();
  const statuses = new Map<string, StandInStatus[]>();
  const runs: StandInRun[] = [];
  const requests: string[] = [];
  const merges: StandInMerge[] = [];
  const comments: { number: number; body: string }[] = [];
  const branches = new Map<string, string>();
  const state = {
    trouble: undefined as StandInTrouble | undefined,
    /** A trouble for the runs whose arguments hold this word alone. */
    troubleOn: undefined as string | undefined,
    /** The contexts the main branch's rules require. */
    required: [] as string[],
    /** The account may not read the branch's rules: the server still holds merges to them. */
    rulesUnreadable: false,
    /** The server's refusal of every merge, as its rules give it. */
    mergeRefusal: undefined as { status: number; message: string } | undefined,
    /** What the server does to a merge it accepts in place of merging. */
    acceptsWithoutMerging: false,
    /** The list of statuses stops before its end. */
    statusesCut: false,
    /** The version `pr checks` says it read, when it is another than the head. */
    checksSha: undefined as string | undefined,
    /** Runs just before the server reads a merge: a push that lands in between. */
    beforeMerge: undefined as (() => void) | undefined,
    ways: { allow_squash_merge: true, allow_rebase: true, allow_merge_commits: true },
    private: true,
    /** Fields laid over each pull request the server answers with. */
    answers: {} as Record<string, unknown>,
  };
  let base = "";
  let revoked = false;
  const headOf = (branch: string) => branches.get(branch) ?? options.branches?.()[branch];
  const repository = () => ({
    id: 7,
    full_name: FORGEJO_PROJECT,
    default_branch: "main",
    private: state.private,
    internal: false,
    ...state.ways,
  });
  const pullJson = (pull: StandInPull) => ({
    number: pull.number,
    title: pull.title,
    body: pull.body,
    state: pull.state,
    draft: /^(?:WIP:|\[WIP\])/i.test(pull.title),
    merged: pull.merged,
    mergeable: pull.mergeable,
    merge_commit_sha: pull.merge_commit_sha,
    html_url: `${base}/${FORGEJO_PROJECT}/pulls/${pull.number}`,
    updated_at: "2026-12-17T10:00:00Z",
    head: {
      ref: pull.head,
      sha: pull.sha ?? headOf(pull.head),
      repo: pull.headRepo ? { id: 7, full_name: pull.headRepo } : null,
    },
    base: { ref: pull.base, repo: { id: 7, full_name: FORGEJO_PROJECT } },
    ...state.answers,
  });
  /** The server's API, as one call with the token `given` is answered. */
  const respond = (
    given: string | undefined,
    method: string,
    asked: string,
    // biome-ignore lint/suspicious/noExplicitAny: a request body is whatever the app sent
    body?: any,
  ): Answered => {
    const answer = (status: number, data?: unknown): Answered => ({ status, data });
    const refuse = (status: number, message: string) => answer(status, { message });
    requests.push(`${method} ${asked.slice(1)}`);
    if (revoked || given !== token) return refuse(401, "token is required");
    const url = new URL(asked, "http://stand-in");
    const root = `/repos/${FORGEJO_PROJECT}`;
    if (!url.pathname.startsWith(root)) return refuse(404, "The target couldn't be found.");
    const path = decodeURIComponent(url.pathname.slice(root.length)).replace(/^\//, "");
    if (path === "") return answer(200, repository());
    const [, branch] = /^branches\/(.+)$/.exec(path) ?? [];
    if (branch) {
      const sha = headOf(branch);
      if (!sha) return refuse(404, "branch does not exist");
      if (method === "DELETE") {
        branches.delete(branch);
        return answer(204);
      }
      // Only `pr checks` reads the base branch for its rules.
      if (state.rulesUnreadable && pulls.size > 0 && branch === "main")
        return refuse(403, "user should have a permission to read the branch's rules");
      return answer(200, {
        name: branch,
        commit: { id: sha },
        protected: state.required.length > 0,
        enable_status_check: state.required.length > 0,
        status_check_contexts: state.required,
      });
    }
    const [, statusSha] = /^statuses\/(\w+)$/.exec(path) ?? [];
    if (statusSha)
      return {
        status: 200,
        data: statuses.get(statusSha) ?? [],
        complete: !state.statusesCut,
      };
    const [, commit] = /^git\/commits\/(\w+)$/.exec(path) ?? [];
    if (commit)
      return [...branches.values()].includes(commit)
        ? answer(200, { sha: commit })
        : refuse(404, "commit does not exist");
    if (path === "pulls" && method === "GET")
      return answer(200, [...pulls.values()].filter((pull) => pull.state === "open").map(pullJson));
    if (path === "pulls" && method === "POST") {
      if (!headOf(body.head)) return refuse(404, "The target couldn't be found.");
      if ([...pulls.values()].some((pull) => pull.state === "open" && pull.head === body.head))
        return refuse(409, "pull request already exists for these targets");
      return answer(201, pullJson(open({ ...body, head: body.head })));
    }
    const [, commented] = /^issues\/(\d+)\/comments$/.exec(path) ?? [];
    if (commented && method === "POST") {
      comments.push({ number: Number(commented), body: body.body });
      return answer(201, { id: comments.length });
    }
    const [, number, action] = /^pulls\/(\d+)(\/merge)?$/.exec(path) ?? [];
    const pull = pulls.get(Number(number));
    if (!pull) return refuse(404, "The target couldn't be found.");
    if (action && method === "POST") {
      state.beforeMerge?.();
      const head = headOf(pull.head) ?? "";
      if (state.mergeRefusal) return refuse(state.mergeRefusal.status, state.mergeRefusal.message);
      if (body.head_commit_id !== head) return refuse(409, "head out of date");
      if (state.acceptsWithoutMerging) return answer(200);
      merges.push({
        number: pull.number,
        head,
        way: body.Do,
        title: body.MergeTitleField,
        message: body.MergeMessageField,
      });
      Object.assign(pull, {
        state: "closed",
        merged: true,
        sha: head,
        merge_commit_sha: randomBytes(20).toString("hex"),
      });
      return answer(200);
    }
    if (method === "PATCH") {
      if (body.state === "closed") pull.sha = headOf(pull.head);
      Object.assign(pull, body);
      return answer(201, pullJson(pull));
    }
    return answer(200, pullJson(pull));
  };

  /** What forgejo-axi prints for one run: its own reading of the arguments, and the API behind it. */
  const runProgram = (run: StandInRun): Printed | undefined => {
    runs.push(run);
    const trouble =
      !state.troubleOn || run.args.some((arg) => arg.includes(state.troubleOn ?? ""))
        ? state.trouble
        : undefined;
    if (trouble === "hangs") return undefined;
    if (trouble === "locked")
      return { out: "", err: `vault: locked, and it refused ${token}\n`, code: 1 };
    if (trouble === "malformed") return { out: '{"status":200,"data":', err: "", code: 0 };
    const flags = new Map<string, string>();
    const words: string[] = [];
    const left = [...run.args];
    for (let arg = left.shift(); arg !== undefined; arg = left.shift()) {
      const cut = arg.indexOf("=");
      if (!arg.startsWith("--")) words.push(arg);
      else if (cut > 0) flags.set(arg.slice(0, cut), arg.slice(cut + 1));
      else if (arg === "--json" || arg === "--paginate") flags.set(arg, "");
      else flags.set(arg, left.shift() ?? "");
    }
    const given =
      trouble !== "no-token" && flags.get("--token-env") === tokenName() ? token : undefined;
    const call = (method: string, path: string, body?: unknown): Answered => {
      if (flags.get("--base-url") !== base)
        throw new Refused("Unable to reach Forgejo", "NETWORK_ERROR");
      const answered = respond(given, method, `/${path}`, body);
      if (answered.status < 300) return answered;
      const said = String((answered.data as { message?: unknown })?.message);
      throw new Refused(
        `Forgejo API request failed: ${said}`,
        codeOf(answered.status, said),
        answered.status,
      );
    };
    const repo = `repos/${flags.get("--repo")}`;
    try {
      if (!given)
        throw new Refused(
          `Token environment variable ${flags.get("--token-env")} is unset or empty`,
          "VALIDATION_ERROR",
        );
      let printed: unknown;
      if (words[0] === "api") {
        const data = flags.get("--data");
        const answered = call(
          words[1] as string,
          words[2] as string,
          data === undefined ? undefined : JSON.parse(data),
        );
        printed = flags.has("--paginate")
          ? { data: answered.data, page_info: { complete: answered.complete ?? true } }
          : { status: answered.status, data: answered.data ?? null };
      } else if (words[0] === "pr" && words[1] === "update") {
        const title = flags.get("--title");
        const { data } = call("PATCH", `${repo}/pulls/${words[2]}`, {
          ...(title === undefined ? {} : { title }),
          ...(flags.get("--body-file") === "-" ? { body: run.input } : {}),
        });
        printed = { updated: true, pull_request: data };
      } else if (words[0] === "pr" && words[1] === "checks") {
        const pull = call("GET", `${repo}/pulls/${words[2]}`).data as ReturnType<typeof pullJson>;
        const rows = call("GET", `${repo}/statuses/${pull.head.sha}`).data as StandInStatus[];
        call("GET", `${repo}/branches/${pull.base.ref}`);
        printed = {
          checks: {
            sha: state.checksSha ?? pull.head.sha,
            reported: rows.length,
            required: state.required.map((context) => ({
              context,
              state: rows.find((row) => row.context === context)?.status ?? "missing",
            })),
          },
        };
      } else throw new Refused(`Unknown command: ${words.join(" ")}`, "VALIDATION_ERROR");
      return { out: JSON.stringify(printed), err: "", code: trouble === "fails-after" ? 1 : 0 };
    } catch (caught) {
      if (!(caught instanceof Refused)) throw caught;
      const { message: error, code, status } = caught;
      return {
        out: JSON.stringify({ error, code, details: { ...(status ? { status } : {}) }, help: [] }),
        err: "",
        code: code === "VALIDATION_ERROR" ? 2 : 1,
      };
    }
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text ? JSON.parse(text) : undefined;
      const send = (status: number, value: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(value === undefined ? "" : JSON.stringify(value));
      };
      if (request.url === "/program") {
        const printed = runProgram(body as StandInRun);
        // A run that never ends waits for an answer that never comes.
        if (printed) send(200, printed);
        return;
      }
      const given = request.headers.authorization?.replace(/^token /, "");
      const { status, data } = respond(
        given,
        request.method ?? "GET",
        (request.url ?? "").replace(/^\/api\/v1/, ""),
        body,
      );
      send(status, data);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  const tokenName = () => `FORGEJO_TOKEN_127_2E_0_2E_0_2E_1_3A_${port}`;
  const program = join(scratchDir("infinitary-forgejo-axi-"), "forgejo-axi");
  writeFileSync(program, PROGRAM(process.execPath, port));
  chmodSync(program, 0o755);

  function open(input: { title: string; body: string; head: string; base: string }): StandInPull {
    const pull: StandInPull = {
      number: pulls.size + 1,
      title: input.title,
      body: input.body ?? "",
      state: "open",
      merged: false,
      mergeable: true,
      merge_commit_sha: null,
      head: input.head,
      headRepo: FORGEJO_PROJECT,
      base: input.base,
    };
    pulls.set(pull.number, pull);
    return pull;
  }

  return {
    base,
    host: `127.0.0.1:${port}`,
    origin: `${base}/${FORGEJO_PROJECT}.git`,
    program,
    token,
    tokenName: tokenName(),
    state,
    pulls,
    runs,
    requests,
    merges,
    comments,
    open,
    /** Put a branch at a version, as a push would. */
    push: (branch: string, sha = randomBytes(20).toString("hex")) => {
      branches.set(branch, sha);
      return sha;
    },
    report: (sha: string, ...rows: StandInStatus[]) => {
      statuses.set(sha, rows);
    },
    /** The server takes the token no more. */
    revoke: () => {
      revoked = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
