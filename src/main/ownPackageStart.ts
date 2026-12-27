import { execFile } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { systemLaunchctl } from "@core/helper/background";
import { loginAgentFile } from "@core/helper/runAgent";
import { type Launchctl, launchdLifecycle } from "@core/helper/serviceLifecycle";
import { hostEnv } from "@core/hostEnv";
import { removeAll } from "@core/removeWhole";
import type { DataRefusal } from "@core/storage/dataFolderRefusal";
import { APP_IDENTITIES, OWN_IDENTITY, runLabelOf } from "@shared/codeNames";
import { OWN_PACKAGE } from "@shared/ownPackage";
import { app, dialog } from "electron";
import { homePinned } from "./commandStarter";
import { ownPackage } from "./ownPackage";
import { commandHolding, lockHolder, processAlive, runCommand } from "./runCommand";
import { bundleOf } from "./runReopen";
import { MAC_DAEMONS_DIR } from "./startAtBoot";
import type { UserDataChoice } from "./userDataDir";

/**
 * How Nokhatha, this fork's own package, shares one data folder with the
 * official app (src/shared/ownPackage.ts, docs/nokhatha.md): only one of the
 * two ever has it open. Chromium's own lock inside the folder holds whatever
 * the bundle's identifier is, so it already refuses the second window. What it
 * cannot do is tell the person why, or see that the official app's background
 * job will start its run again: launchd holds that job under the official
 * app's label and tries again every ten seconds, taking the folder the moment
 * Nokhatha lets it go. So Nokhatha sets up no background of its own, runs its
 * first mate in its window, and opens only where the official app is closed,
 * stopped and not set to start by itself.
 */

const OFFICIAL = APP_IDENTITIES[OWN_IDENTITY].app.release;
const { name: OWN } = OWN_PACKAGE;
/** Who has the folder where macOS names no program for its holder. */
// i18n-exempt: Nokhatha's own words (below)
const EITHER = `${OWN} or ${OFFICIAL}`;

/** What keeps Nokhatha from opening the folder. */
export type InTheWay = {
  /** The name of the other app whose window has the folder open, null for none. */
  open: string | null;
  /** The official app's run works with no window, or launchd still holds its job. */
  background: boolean;
  /** launchd starts the official app's run at login, or at boot from an earlier version's entry. */
  startsItself: boolean;
};

const told = promisify(execFile);

/** The file a process runs, as macOS names it; null where it cannot be read. */
async function programOf(pid: number): Promise<string | null> {
  try {
    const { stdout } = await told("/bin/ps", ["-ww", "-o", "comm=", "-p", String(pid)], {
      env: hostEnv({ LC_ALL: "C" }),
      encoding: "utf8",
      timeout: 5_000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** The app a program belongs to, by its bundle's name; the program's own name outside one. */
function appNameOf(program: string): string {
  const bundle = bundleOf(program);
  return bundle ? basename(bundle, ".app") : basename(program);
}

/**
 * What of the official app is in the way of opening `dataDir`, or null for
 * nothing. `accountsOwn` says the folder is the one the official app's
 * background opens, this account's own: its job and its start at login matter
 * there alone. It only reads: `launchctl print` asks about a job and changes
 * none. A second copy of this same program is never in the way, since its
 * window comes forward as any second launch's does.
 */
export async function inTheWay(
  dataDir: string,
  read: {
    accountsOwn: boolean;
    homeDir?: string;
    uid?: number;
    daemonsDir?: string;
    launchctl?: Launchctl;
    execPath?: string;
    program?: (pid: number) => Promise<string | null>;
  },
): Promise<InTheWay | null> {
  const label = runLabelOf("release");
  const job = launchdLifecycle(read.launchctl ?? systemLaunchctl, read.uid ?? userInfo().uid);
  const run = commandHolding(dataDir).running;
  const background =
    run || (read.accountsOwn && (await job.state(label).catch(() => "unknown")) === "running");
  const startsItself =
    read.accountsOwn &&
    (existsSync(loginAgentFile({ homeDir: read.homeDir ?? homedir(), label })) ||
      existsSync(join(read.daemonsDir ?? MAC_DAEMONS_DIR, `${label}.plist`)));
  const holder = run ? null : lockHolder(dataDir);
  let open: string | null = null;
  if (typeof holder === "number" && processAlive(holder)) {
    const program = await (read.program ?? programOf)(holder);
    const same =
      program !== null && appPlace(program) === appPlace(read.execPath ?? process.execPath);
    // A holder that cannot be named keeps the folder closed, and may be either app.
    if (!same) open = program ? appNameOf(program) : EITHER;
  }
  return open || background || startsItself ? { open, background, startsItself } : null;
}

/** Where a program's app is: its bundle, or the program itself outside one. */
const appPlace = (program: string): string => bundleOf(program) ?? program;

/**
 * Nokhatha's own words. They stay out of the shared catalog, in English: one
 * person uses this package, and a catalog entry in every language would have
 * to be carried over each upstream release.
 */
export const OWN_PACKAGE_WORDS = {
  blocked: (found: InTheWay): { message: string; detail: string } => {
    const other = found.open ?? OFFICIAL;
    const either = found.open === EITHER;
    // Its switches are in its own Settings, and opening it to reach them starts its background again.
    const steps =
      found.background || found.startsItself
        ? // i18n-exempt: Nokhatha's own words (above)
          `${either ? `If ${OWN} is open, quit it. Then open` : "Open"} ${OFFICIAL}. In Settings → General, ${found.startsItself ? "turn off Start at login, then " : ""}choose Stop. Then quit ${OFFICIAL}`
        : // i18n-exempt: Nokhatha's own words (above)
          `Quit ${either ? `${OWN} and ${OFFICIAL}, whichever is open,` : other}`;
    return {
      message: found.open
        ? // i18n-exempt: Nokhatha's own words (above)
          `${other} has your work open`
        : found.background
          ? // i18n-exempt: Nokhatha's own words (above)
            `${other} is still working in the background`
          : // i18n-exempt: Nokhatha's own words (above)
            `${other} is set to start at login`,
      // i18n-exempt: Nokhatha's own words (above)
      detail: `${OWN} and ${OFFICIAL} share one data folder, so only one of them can run at a time. ${OWN} stopped before it opened your work.\n\n${either ? "macOS could not say which of the two has it. " : ""}${steps} and open ${OWN} again.`,
    };
  },
  /** Over Nokhatha's window, when the official app was opened meanwhile. */
  refusedOther: (other: string): { message: string; detail: string } => ({
    // i18n-exempt: Nokhatha's own words (above)
    message: `${other} did not open`,
    // i18n-exempt: Nokhatha's own words (above)
    detail: `${OWN} has your work open, and only one of the two can run at a time. To use ${other}, quit ${OWN} first.`,
  }),
  // i18n-exempt: Nokhatha's own words (above)
  windowOnly: (word: string) => `${OWN} runs only in its window, so it has no "${word}" command.`,
  // i18n-exempt: Nokhatha's own words (above)
  ok: "OK",
} as const;

/** Why the record was not opened when the copy to go back to could not be kept. */
export const OWN_PACKAGE_COPY_REFUSAL: DataRefusal = {
  // i18n-exempt: Nokhatha's own words (above)
  title: "Nokhatha could not keep a copy of your saved work",
  message:
    // i18n-exempt: Nokhatha's own words (above)
    "Nokhatha keeps a copy to go back to before it opens your saved work, and it could not make one. It did not open your saved work, and nothing in it has been changed.",
  // i18n-exempt: Nokhatha's own words (above)
  next: "Check that this disk has free space, then open Nokhatha again.",
};

/**
 * Whether Nokhatha's start goes no further, asked by the main entry before
 * anything opens the folder (./index.ts): for a command, `word`, that would
 * run with no window or beside one, and where the official app is in the way,
 * each said before this start ends.
 *
 * Never waits for Electron to be ready, which waits for the main entry.
 */
export async function startStops(
  word: string | null,
  folder: () => Promise<{ choice: UserDataChoice; dataDir: string }>,
): Promise<boolean> {
  if (word) {
    process.stderr.write(`${OWN_PACKAGE_WORDS.windowOnly(word)}\n`, () => process.exit(2));
    return true;
  }
  const { choice, dataDir } = await folder();
  const accountsOwn = choice.kind === "flavor" && !homePinned(process.env);
  const found = await inTheWay(dataDir, { accountsOwn });
  if (!found) {
    nameOwnWindows();
    return false;
  }
  void tellBlocked(OWN_PACKAGE_WORDS.blocked(found));
  return true;
}

/** Says why Nokhatha did not open, in one box and in its output, and ends. Nothing of the folder is opened. */
async function tellBlocked(words: { message: string; detail: string }): Promise<void> {
  console.warn(`[nokhatha] ${words.message}. ${words.detail}`);
  // Chromium's profile for this one box, outside the folder the other app holds.
  const profile = mkdtempSync(join(tmpdir(), "nokhatha-"));
  app.setPath("userData", profile);
  await app.whenReady();
  endAtAStopSignal();
  try {
    app.focus({ steal: true });
    // No `type`: Electron draws "warning" as a critical alert, under which macOS refuses
    // a quit request, a log out's included.
    await dialog.showMessageBox({ ...words, buttons: [OWN_PACKAGE_WORDS.ok] });
  } catch (error) {
    console.warn(`[nokhatha] could not show why it did not open: ${(error as Error).message}`);
  }
  removeAll(profile);
  app.exit(1);
}

/**
 * While the box is open macOS holds the app's loop, so Electron's own answer
 * to a stop signal waits for the person's click. A start that has opened
 * nothing has nothing to save: taking a signal's last listener away gives it
 * back the system's own handling, which ends the process at once.
 */
function endAtAStopSignal(): void {
  const unused = (): void => {};
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, unused).removeListener(signal, unused);
}

/** The app's windows take Nokhatha's name where their page gives the official one. */
function nameOwnWindows(): void {
  app.on("browser-window-created", (_event, win) => {
    win.on("page-title-updated", (event, title) => {
      if (title !== OFFICIAL) return;
      event.preventDefault();
      win.setTitle(OWN);
    });
  });
}

/**
 * Whether a start refused the folder's lock found the official app there,
 * which took it after this start last looked: Nokhatha then starts again, to
 * say so, and never waits or opens beside it.
 */
export async function heldByOfficial(dataDir: string): Promise<boolean> {
  return (await inTheWay(dataDir, { accountsOwn: false })) !== null;
}

let telling = false;

/**
 * A second launch that reached Nokhatha's window, read by the program it names
 * first. Another app's window launch is refused the folder's lock and ends
 * without a word, so Nokhatha says why over its own window. True for another
 * app's run with no window, which brings nothing forward: launchd may start
 * one again every ten seconds.
 */
export function ignoresOtherApp(argv: readonly string[], execPath = process.execPath): boolean {
  const program = argv[0] ?? "";
  if (!ownPackage() || !bundleOf(program) || appPlace(program) === appPlace(execPath)) return false;
  if (runCommand(argv, Boolean(process.defaultApp))) return true;
  if (!telling) {
    telling = true;
    void dialog
      .showMessageBox({
        type: "info",
        ...OWN_PACKAGE_WORDS.refusedOther(appNameOf(program)),
        buttons: [OWN_PACKAGE_WORDS.ok],
      })
      .catch(() => {})
      .finally(() => {
        telling = false;
      });
  }
  return false;
}
