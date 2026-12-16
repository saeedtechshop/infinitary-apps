import { execFile } from "node:child_process";
import { settingFrom } from "@shared/envSettings";
import type { ForgejoInstance } from "@shared/forgejoInstances";
import { cutText } from "@shared/textCut";
import { hostEnv } from "../../../hostEnv";
import { keptProgramLookup } from "../../../userBin";
import { ForgeError, type ForgeFailure } from "../../forge";

/**
 * Every Forgejo call the app makes is one run of `forgejo-axi`, the program
 * the person installed (`docs/forge.md`, "Forgejo"). That program, or a vault
 * that starts it, reads the token from the one variable the app names
 * (`forgejoTokenName`): the app never asks for the token, never holds it and
 * cannot print it. Naming the variable also closes the program's other
 * sources, its hosts file and the general `FORGEJO_TOKEN`.
 *
 * A run that fails is reported as what it is and never as an answer about a
 * pull request. Its exit is read first, so a proof printed by a run that then
 * failed counts for nothing; what it printed outside its own error record is
 * never repeated, because another program, such as the vault, may have
 * printed it.
 */

export const FORGEJO_AXI = "forgejo-axi";

/** forgejo-axi gives one request 15 seconds and may send several; a vault that waits on a locked Mac ends here too. */
export const FORGEJO_AXI_TIMEOUT_MS = 60_000;

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** The variables that would choose another server, project or token than the one the app names. */
const CLOSED_VARIABLES = ["FORGEJO_TOKEN", "FORGEJO_BASE_URL", "FORGEJO_REPOSITORY"] as const;

/**
 * The variable one instance's token is in: its host and port in upper case,
 * with every other character written as its code (`.` is `_2E_`), which is
 * forgejo-axi's own name for it.
 */
export function forgejoTokenName(instance: ForgejoInstance): string {
  const key = instance.host
    .toUpperCase()
    .replace(
      /[^A-Z0-9]/gu,
      (character) => `_${(character.codePointAt(0) as number).toString(16).toUpperCase()}_`,
    );
  return `FORGEJO_TOKEN_${key}`;
}

/** How a Forgejo forge reaches the program; tests hand in a scripted one. */
export type ForgejoProgram = {
  find: () => string | undefined;
  timeoutMs?: number;
};

/**
 * The person's own forgejo-axi, found on the search path the app captured.
 * `INFINITARY_FORGEJO_AXI` stands in for it in dev and e2e only, as
 * `INFINITARY_GITHUB_CLI` does for GitHub CLI: a program's path, or `none`
 * for no program, so no test finds the one installed on its computer.
 */
export function forgejoProgramFor(options: {
  packaged: boolean;
  env?: NodeJS.ProcessEnv;
}): ForgejoProgram {
  const override = options.packaged
    ? undefined
    : settingFrom(options.env ?? process.env, "FORGEJO_AXI")?.trim();
  const lookup = keptProgramLookup(FORGEJO_AXI);
  return {
    find: () =>
      override === undefined
        ? lookup(hostEnv())
        : override === "none" || override === ""
          ? undefined
          : override,
  };
}

/**
 * A run that gave no answer. `code` is forgejo-axi's own name for what went
 * wrong, where its error record gave one. A failure that is a word of the
 * server (`permission`, `not-found`, `refused`) is an answer; `transient` is
 * everything that leaves the truth unknown.
 */
export class ForgejoAxiError extends ForgeError {
  constructor(
    failure: ForgeFailure,
    message: string,
    readonly code?: string,
    beforeSend = false,
  ) {
    super(failure, message, beforeSend);
    this.name = "ForgejoAxiError";
  }
}

/** The codes that are the server's own answer; every other one leaves it unknown. */
const ANSWERED: Readonly<Record<string, ForgeFailure>> = {
  // Never `sign-in`: the app keeps none here and would wait for one that cannot come.
  AUTH_REQUIRED: "permission",
  FORBIDDEN: "permission",
  NOT_FOUND: "not-found",
  HEAD_CHANGED: "refused",
  CONFLICT: "refused",
  VALIDATION_FAILED: "refused",
};

/** The codes forgejo-axi gives before it sends anything. */
const UNSENT = new Set([
  "VALIDATION_ERROR",
  "BODY_FILE_ERROR",
  "CA_FILE_ERROR",
  "INSECURE_TRANSPORT",
]);

export class ForgejoAxi {
  private readonly tokenName: string;

  constructor(
    private readonly instance: ForgejoInstance,
    private readonly program: ForgejoProgram,
  ) {
    this.tokenName = forgejoTokenName(instance);
  }

  /** Run one command and read its answer. `input` goes to the program's standard input, never an argument. */
  async run(words: readonly string[], input?: string): Promise<unknown> {
    const { base, host, problem } = this.instance;
    if (problem)
      throw new ForgejoAxiError(
        "transient",
        `Nothing was asked of ${host}: the list of Forgejo servers has a mistake. ${problem}. Correct it, then restart Infinitary.`,
        undefined,
        true,
      );
    const program = this.program.find();
    if (!program)
      throw new ForgejoAxiError(
        "transient",
        `Nothing was asked of ${host}: ${FORGEJO_AXI} was not found on this computer. Install it, then try again.`,
        undefined,
        true,
      );
    const env = hostEnv();
    for (const name of CLOSED_VARIABLES) delete env[name];
    const args = [...words, "--base-url", base, "--token-env", this.tokenName, "--json"];
    const { error, stdout } = await new Promise<{ error: Error | null; stdout: string }>(
      (resolve) => {
        const child = execFile(
          program,
          args,
          {
            env,
            encoding: "utf8",
            maxBuffer: MAX_OUTPUT_BYTES,
            timeout: this.program.timeoutMs ?? FORGEJO_AXI_TIMEOUT_MS,
            windowsHide: true,
          },
          (failed, printed) => resolve({ error: failed, stdout: printed }),
        );
        // A program that ends before it reads its input says so by its exit.
        child.stdin?.on("error", () => {});
        child.stdin?.end(input ?? "");
      },
    );
    if (error) throw this.failed(error, stdout);
    const answer = documentOf(stdout);
    if (!answer)
      throw new ForgejoAxiError(
        "transient",
        `${FORGEJO_AXI} gave an answer about ${host} that cannot be read.`,
      );
    return answer;
  }

  /** What a failed run says: forgejo-axi's error record, or only that there was no answer. */
  private failed(error: Error, stdout: string): ForgejoAxiError {
    const { host } = this.instance;
    const exit = error as NodeJS.ErrnoException & { killed?: boolean };
    if (exit.code === "ENOENT" || exit.code === "EACCES" || exit.code === "ENOEXEC")
      return new ForgejoAxiError(
        "transient",
        `Nothing was asked of ${host}: ${FORGEJO_AXI} could not be started.`,
        undefined,
        true,
      );
    if (exit.code === "E2BIG")
      return new ForgejoAxiError(
        "refused",
        `Nothing was sent to ${host}: the words are too long for ${FORGEJO_AXI}.`,
        undefined,
        true,
      );
    if (exit.killed)
      return new ForgejoAxiError(
        "transient",
        `${FORGEJO_AXI} did not answer about ${host} in time.`,
      );
    const record = documentOf(stdout);
    const code = typeof record?.code === "string" ? record.code : undefined;
    const said = typeof record?.error === "string" ? record.error : undefined;
    if (!code || !said)
      return new ForgejoAxiError(
        "transient",
        `${FORGEJO_AXI} gave no answer about ${host}. The program, or the vault that gives it the token, stopped first.`,
      );
    const status = (record?.details as { status?: unknown } | undefined)?.status;
    // A 4xx with no code of its own, such as a merge's 405, is the server's refusal too.
    const refused =
      code === "API_ERROR" && typeof status === "number" && status >= 400 && status < 500;
    const failure = ANSWERED[code] ?? (refused ? "refused" : "transient");
    const words = cutText(said.replace(/\s+/g, " ").trim(), 300).replace(/[.!]+$/, "");
    return new ForgejoAxiError(
      failure,
      failure === "transient"
        ? `${FORGEJO_AXI} could not answer about ${host}: ${words} (${code}).`
        : `${host} refused: ${words} (${code}).`,
      code,
      UNSENT.has(code),
    );
  }
}

/** The one JSON object a run printed, or undefined for anything else. */
function documentOf(printed: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(printed);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
