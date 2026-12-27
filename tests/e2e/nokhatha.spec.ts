import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { cloneOrCopy } from "../../scripts/clone-or-copy.ts";
import { hostEnv } from "../../src/core/hostEnv";
import { appPathsFor } from "../../src/core/paths";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { seedProject } from "../../src/core/workspace/seedProject";
import { startAttemptsPath } from "../../src/main/reset/startAttempts";
import { RUN_WORDS } from "../../src/main/runCommand";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  inOwnName,
  OWN_PACKAGE,
  OWN_PACKAGE_COPY_DIR,
  OWN_PACKAGE_KEY,
  OWN_PACKAGE_UPDATES,
} from "../../src/shared/ownPackage";
import { DEV_USER_DATA_FOLDER, RELEASE_USER_DATA_FOLDER } from "../../src/shared/userDataFolders";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { builtAppDir, closeApp, hermeticEnv, packagedEntry } from "./launch";
import { writeMockClaudeClient } from "./mockClaudeClient";
import { readSavedData } from "./savedData";
import { settingRow } from "./settings";
import { MAC_ONLY_TAG } from "./tags";
import { commandSearch, pressWindowKey } from "./windowKeys";

/**
 * Nokhatha, this fork's own package, and the official app on one data folder
 * (docs/nokhatha.md): which folder it opens, what it keeps first, that only
 * one of the two ever runs, and that the official app opens the folder again
 * afterwards.
 *
 * Both run as installed apps do (`packagedEntry`), each from a copy of
 * Electron with its own name and identifier, on a throwaway home. The official
 * one is this checkout's build without Nokhatha's stamp, or an official
 * release's own build whose folder `INFINITARY_E2E_OFFICIAL_BUILD` names.
 */

test.skip(process.platform !== "darwin", "Nokhatha is a Mac package");
test.describe.configure({ mode: "serial" });

const OFFICIAL_BUILD = process.env.INFINITARY_E2E_OFFICIAL_BUILD;
const TASK = { id: "installed-task", title: "Write the release notes" };
/** A project on a server the person declared as Forgejo (docs/forge.md, "Forgejo"). */
const FORGEJO = { id: "field-notes", host: "git.example.test" };

type Program = { name: string; executable: string; appDir: string };
let nokhatha: Program;
let official: Program;

/** A copy of Electron named and identified as one app, as two installed bundles are. */
function bundle(name: string, identifier: string): string {
  const app = join(realpathSync(scratchDir("nokhatha-test-bundle-")), `${name}.app`);
  cloneOrCopy(join(builtAppDir(), "node_modules", "electron", "dist", "Electron.app"), app);
  const info = join(app, "Contents", "Info.plist");
  execFileSync("/usr/bin/plutil", ["-replace", "CFBundleIdentifier", "-string", identifier, info]);
  return join(app, "Contents", "MacOS", "Electron");
}

/** This checkout's build with the stamp electron-builder.nokhatha.yml gives the package. */
function stamped(): string {
  const from = builtAppDir();
  const dir = scratchDir("nokhatha-test-app-");
  for (const name of readdirSync(from))
    if (name !== "package.json") symlinkSync(join(from, name), join(dir, name));
  const packageJson = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ ...packageJson, [OWN_PACKAGE_KEY]: true }),
  );
  return dir;
}

test.beforeAll(() => {
  nokhatha = {
    name: OWN_PACKAGE.name,
    executable: bundle(OWN_PACKAGE.name, OWN_PACKAGE.bundleId),
    appDir: stamped(),
  };
  official = {
    name: "Infinitary",
    executable: bundle("Infinitary", "com.getinfinitary.infinitary"),
    appDir: OFFICIAL_BUILD ?? builtAppDir(),
  };
});

/** What a guarded app tried, one line each. */
type Tried = {
  program?: string;
  args?: string[];
  box?: { message: string; detail?: string };
  web?: string;
  login?: unknown;
  /** A page it asked the person's browser to open. */
  opened?: string;
  relaunch?: true;
};

/**
 * The app's entry behind a guard. An installed app on the person's own folder
 * reaches this Mac's real login keychain, launchd, login items and the
 * network whatever its home is, so each is refused here and noted instead,
 * as are a page it opens in the browser and a start of itself again.
 * `diskFull` makes every file written under that folder name fail, as a full
 * disk does. `realBox` shows macOS's own box, which holds the app's loop as
 * the person's does; every other box is only noted and answered at once.
 */
function guardedEntry(
  program: Program,
  tried: string,
  { diskFull, realBox }: { diskFull?: string; realBox?: boolean } = {},
): string {
  const entry = join(scratchDir("nokhatha-test-entry-"), "entry.mjs");
  const koffi = pathToFileURL(join(program.appDir, "node_modules/koffi/index.js")).href;
  writeFileSync(
    entry,
    `
    import childProcess from "node:child_process";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { basename } from "node:path";
    import { promisify } from "node:util";
    import { app, dialog, shell, utilityProcess } from "electron";
    const note = (line) => fs.appendFileSync(${JSON.stringify(tried)}, JSON.stringify(line) + "\\n");
    const REFUSED = ["launchctl", "security", "defaults", "codesign", "open", "osascript", "log", "dns-sd", "brew", "tailscale", "infinitary-tailscale"];
    const guard = (real) => (program, ...rest) => {
      if (!REFUSED.includes(basename(String(program)))) return real(program, ...rest);
      note({ program: basename(program), args: Array.isArray(rest[0]) ? rest[0] : [] });
      return real("/usr/bin/false", ...rest);
    };
    for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
      const real = childProcess[name];
      childProcess[name] = guard(real);
      // Kept, or a promised execFile would answer with the bare output, and the app could read
      // no program's name in a journey.
      if (real[promisify.custom]) childProcess[name][promisify.custom] = guard(real[promisify.custom]);
    }
    const full = ${JSON.stringify(diskFull ?? null)};
    if (full) {
      const noSpace = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      for (const name of ["copyFileSync", "cpSync", "openSync", "writeFileSync"]) {
        const real = fs[name];
        fs[name] = (...args) => {
          if (args.slice(0, 2).some((path) => String(path).includes(full))) throw noSpace();
          return real(...args);
        };
      }
      const spawnSync = childProcess.spawnSync;
      childProcess.spawnSync = (program, args, ...rest) =>
        Array.isArray(args) && args.some((arg) => String(arg).includes(full))
          ? { status: 1, stdout: "", stderr: "No space left on device", error: noSpace() }
          : spawnSync(program, args, ...rest);
      const execFileSync = childProcess.execFileSync;
      childProcess.execFileSync = (program, args, ...rest) => {
        if (Array.isArray(args) && args.some((arg) => String(arg).includes(full))) throw noSpace();
        return execFileSync(program, args, ...rest);
      };
    }
    syncBuiltinESMExports();
    const { default: koffi } = await import(${JSON.stringify(koffi)});
    const load = koffi.load;
    koffi.load = (path, ...rest) => {
      if (/Security|LocalAuthentication/.test(String(path))) throw new Error("no keychain in a journey");
      return load(path, ...rest);
    };
    const fork = utilityProcess.fork;
    utilityProcess.fork = (path, ...rest) => {
      if (/keychain/i.test(String(path))) throw new Error("no keychain in a journey");
      return fork(path, ...rest);
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (["127.0.0.1", "localhost"].includes(url.hostname)) return realFetch(input, init);
      note({ web: url.hostname + url.pathname });
      throw new TypeError("no network in a journey");
    };
    app.setLoginItemSettings = (login) => note({ login });
    app.relaunch = () => note({ relaunch: true });
    shell.openExternal = async (url) => note({ opened: url });
    const showMessageBox = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (...args) => {
      const { message, detail } = args.at(-1);
      note({ box: { message, detail } });
      return ${realBox === true} ? showMessageBox(...args) : { response: 0, checkboxChecked: false };
    };
    await import(${JSON.stringify(pathToFileURL(packagedEntry(program.appDir)).href)});
  `,
  );
  return entry;
}

/**
 * One throwaway Mac account whose official app kept one task in its saved
 * record, or, `fresh`, has never been opened.
 */
async function account({ fresh = false } = {}) {
  const home = realpathSync(scratchDir("nokhatha-test-home-"));
  const appSupport = join(home, "Library", "Application Support");
  const folder = join(appSupport, RELEASE_USER_DATA_FOLDER);
  const db = openDatabase(folder);
  if (!fresh) seedTask(new TaskService({ db, strict: true }), { ...TASK, status: "completed" });
  const project = join(home, FORGEJO.id);
  const origin = `https://${FORGEJO.host}/crew/${FORGEJO.id}.git`;
  for (const args of [
    ["init", "--quiet", "--initial-branch=main", project],
    ["-C", project, "remote", "add", "origin", origin],
  ])
    execFileSync("git", args, { env: hostEnv(), stdio: "pipe" });
  seedProject(db, { id: FORGEJO.id, path: project, name: FORGEJO.id, origin, runsOn: null });
  db.close();
  // e2e-fixture: input -- the person's own list of their Forgejo servers, which the app only reads
  writeFileSync(appPathsFor(folder).forgejoInstancesFile, `https://${FORGEJO.host}\n`);
  // The programs an installed app looks for on the person's search path, none of them this Mac's own.
  const programs = join(home, "programs");
  mkdirSync(programs);
  // e2e-fixture: input -- the person's own programs on the search path, which no journey may find
  for (const name of ["codex", "gh"]) {
    // e2e-fixture: input -- the person's own programs on the search path, which no journey may find
    writeFileSync(join(programs, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }
  const claude = writeMockClaudeClient(join(home, "claude-stub"));
  // e2e-fixture: input -- the stand-in client an installed app finds on the search path
  symlinkSync(claude, join(programs, "claude"));
  const { INFINITARY_USER_DATA_DIR: _isolated, ...hermetic } = hermeticEnv({
    userDataDir: folder,
    homeDir: home,
    loopbackPort: String(await claimedPort()),
  });
  const env = {
    ...hermetic,
    PATH: `${programs}:/usr/bin:/bin:/usr/sbin:/sbin`,
    SHELL: "/bin/sh",
    INFINITARY_CLAUDE_CLI: claude,
    INFINITARY_CODEX_CLI: join(programs, "codex"),
  };
  return { home, appSupport, folder, env };
}
type Account = Awaited<ReturnType<typeof account>>;

const SWITCHES = [
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  "--use-mock-keychain",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
];

const opened: ElectronApplication[] = [];
const started: ChildProcess[] = [];

test.afterEach(async () => {
  for (const app of opened.splice(0)) await closeApp(app);
  for (const child of started.splice(0))
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
});

function triedIn(file: string): () => Tried[] {
  return () =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Tried)
      : [];
}

/** Opens an app and waits until its first mate answers. */
async function open(program: Program, on: Account) {
  const file = join(scratchDir("nokhatha-test-tried-"), "tried.jsonl");
  const app = await electron.launch({
    executablePath: program.executable,
    artifactsDir: scratchDir("infinitary-pw-artifacts-"),
    args: [guardedEntry(program, file), ...SWITCHES],
    env: on.env,
  });
  opened.push(app);
  const page = await app.firstWindow();
  await expect
    .poll(() => page.evaluate(() => window.infinitary.app.healthcheck()).catch(() => null), {
      timeout: 60_000,
    })
    .toMatchObject({ ok: true });
  const close = async () => {
    opened.splice(opened.indexOf(app), 1);
    expect(await closeApp(app)).toBe("quit");
  };
  return { app, page, close, tried: triedIn(file) };
}

/** Starts an app that is expected to end by itself, with the words it was given. */
function start(
  program: Program,
  on: Account,
  words: string[] = [],
  guard: { diskFull?: string; realBox?: boolean } = {},
) {
  const file = join(scratchDir("nokhatha-test-tried-"), "tried.jsonl");
  const child = spawn(
    program.executable,
    [guardedEntry(program, file, guard), ...SWITCHES, ...words],
    { env: on.env, cwd: on.home },
  );
  started.push(child);
  let said = "";
  child.stdout.on("data", (chunk) => (said += String(chunk)));
  child.stderr.on("data", (chunk) => (said += String(chunk)));
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return { child, ended, said: () => said, tried: triedIn(file) };
}

const tasks = (dir: string) =>
  readSavedData(dir, (saved) => saved.prepare("SELECT id, title FROM tasks").all());

const answers = (page: Awaited<ReturnType<typeof open>>["page"]) =>
  page.evaluate(() => window.infinitary.app.healthcheck());

/** Where an app says the declared Forgejo project lives. */
const forgejoHost = async (page: Awaited<ReturnType<typeof open>>["page"]) =>
  (await page.evaluate(() => window.infinitary.repos.list())).find(({ id }) => id === FORGEJO.id)
    ?.host;

test("Nokhatha opens the official app's folder, keeps a copy first, and hands the folder back", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(240_000);
  const on = await account();
  const own = await open(nokhatha, on);

  expect(realpathSync(await own.app.evaluate(({ app }) => app.getPath("userData")))).toBe(
    on.folder,
  );
  expect(existsSync(join(on.appSupport, DEV_USER_DATA_FOLDER))).toBe(false);
  expect(tasks(join(on.folder, OWN_PACKAGE_COPY_DIR))).toEqual([TASK]);

  // The person's own Forgejo list is read from that folder too.
  expect(await forgejoHost(own.page)).toMatchObject({ kind: "forgejo", name: FORGEJO.host });

  // Its own name where macOS and its window show one.
  expect(await own.app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items[0]?.label)).toBe(
    OWN_PACKAGE.name,
  );
  await expect
    .poll(() =>
      own.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle()),
    )
    .toBe(OWN_PACKAGE.name);

  // It offers no official update, and asks no release list about one.
  const update = await own.page.evaluate(() => window.infinitary.update.check());
  expect(update).toMatchObject({ problem: OWN_PACKAGE_UPDATES });
  expect(own.tried().filter((line) => line.web?.includes("/releases"))).toEqual([]);
  // It sets up no background and no start at login of the official app's.
  expect(own.tried().filter((line) => line.program === "launchctl" || line.login)).toEqual([]);
  // What the person changes in it is saved in the one record both apps keep.
  await own.page.evaluate((id) => window.infinitary.task.pin(id, true), TASK.id);
  await own.close();
  // A Forgejo project is saved as the plain Git host that every release reads.
  const saved = readSavedData(on.folder, (db) =>
    db.prepare("SELECT forge_kind AS kind FROM repos WHERE id = ?").get(FORGEJO.id),
  );
  expect(saved).toEqual({ kind: "git" });

  // The official app opens the folder again, with the same work in it.
  const back = await open(official, on);
  expect(realpathSync(await back.app.evaluate(({ app }) => app.getPath("userData")))).toBe(
    on.folder,
  );
  const board = await back.page.evaluate(() => window.infinitary.tasks.board());
  expect(board.tasks).toContainEqual(
    expect.objectContaining({ ...TASK, pinnedAt: expect.any(Number) }),
  );
  // A release that knows no Forgejo reads the same project as a plain Git host.
  expect(await forgejoHost(back.page)).toMatchObject({
    kind: OFFICIAL_BUILD ? "git" : "forgejo",
    name: FORGEJO.host,
  });
  await back.close();
});

test("while the official app has the folder open, Nokhatha says so and opens nothing", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(180_000);
  const on = await account();
  const other = await open(official, on);
  const own = start(nokhatha, on);

  expect(await own.ended).toBe(1);
  const boxes = own.tried().flatMap((line) => (line.box ? [line.box] : []));
  expect(boxes).toHaveLength(1);
  expect(boxes[0]?.message).toBe("Infinitary has your work open");
  expect(boxes[0]?.detail).toContain("Nokhatha stopped before it opened your work.");
  expect(own.said()).toContain("Infinitary has your work open");
  expect(existsSync(join(on.folder, OWN_PACKAGE_COPY_DIR))).toBe(false);
  expect(await answers(other.page)).toMatchObject({ ok: true });
});

test("while Nokhatha has the folder open, the official app and its run do not open it", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(240_000);
  const on = await account();
  const own = await open(nokhatha, on);

  const other = start(official, on);
  await other.ended;
  await expect
    .poll(() => own.tried().flatMap((line) => (line.box ? [line.box.message] : [])))
    .toEqual(["Infinitary did not open"]);

  // The official app's background job starts this one, again and again: it ends, and says nothing here.
  const run = start(official, on, ["run"]);
  expect(await run.ended).toBe(1);
  expect(run.said()).toContain(RUN_WORDS.alreadyOpen[0]);
  expect(own.tried().filter((line) => line.box)).toHaveLength(1);

  expect(await answers(own.page)).toMatchObject({ ok: true });
  expect(tasks(on.folder)).toContainEqual(TASK);
});

// The official window starts its first mate through launchd, which a throwaway home turns off, so here
// it runs from source with a stand-in launchctl that writes down what it is asked.
test("the official app opened over Nokhatha sets up no background job", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(180_000);
  const windowOn = (folder: string, home: string, env: Record<string, string>) => {
    const asked = join(scratchDir("nokhatha-test-launchctl-"), "asked");
    const launchctl = `${asked}.sh`;
    writeFileSync(launchctl, `#!/bin/sh\necho "$@" >> "${asked}"\nexit 113\n`, { mode: 0o755 });
    const child = spawn(official.executable, [official.appDir, ...SWITCHES], {
      env: {
        ...env,
        INFINITARY_USER_DATA_DIR: folder,
        INFINITARY_WINDOW_STARTS_RUN: "1",
        INFINITARY_LAUNCHCTL: launchctl,
      },
      cwd: home,
      stdio: "ignore",
    });
    started.push(child);
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const jobs = () =>
      existsSync(asked)
        ? readFileSync(asked, "utf8")
            .split("\n")
            .filter((line) => line.startsWith("bootstrap"))
        : [];
    return { ended, jobs };
  };
  // On a folder nothing holds, it does ask launchd to start its job.
  const free = await account();
  const alone = windowOn(free.folder, free.home, free.env);
  await expect.poll(alone.jobs, { timeout: 60_000 }).not.toEqual([]);

  const on = await account();
  const own = await open(nokhatha, on);
  const over = windowOn(on.folder, on.home, on.env);
  await over.ended;
  expect(over.jobs()).toEqual([]);
  expect(await answers(own.page)).toMatchObject({ ok: true });
});

test("Nokhatha does not open the saved record when it cannot keep the copy", {
  tag: MAC_ONLY_TAG,
}, async () => {
  const on = await account();
  const record = join(on.folder, "firstmate.db");
  const read = () => createHash("sha256").update(readFileSync(record)).digest("hex");
  const before = read();
  const own = start(nokhatha, on, [], { diskFull: OWN_PACKAGE_COPY_DIR });
  await expect.poll(own.said, { timeout: 60_000 }).toContain("Could not keep a copy");
  // The window that says so stays until the person closes it, and nothing opens behind it.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect(own.child.exitCode).toBeNull();
  expect(read()).toBe(before);
  expect(existsSync(`${record}-wal`)).toBe(false);
  expect(existsSync(join(on.folder, OWN_PACKAGE_COPY_DIR))).toBe(false);
});

/** The two ways macOS and the person's tools ask a program to end. */
const STOP_REQUESTS = {
  "a stop signal": (child: ChildProcess) => child.kill("SIGTERM"),
  // What macOS sends every app at log out, restart and shut down, and the Dock's Quit.
  "macOS's quit request": (child: ChildProcess) =>
    execFileSync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${child.pid}).terminate;`,
    ]),
};

for (const [request, ask] of Object.entries(STOP_REQUESTS)) {
  test(`${request} ends Nokhatha while its refusal box is open, and it opens nothing`, {
    tag: MAC_ONLY_TAG,
  }, async () => {
    test.setTimeout(180_000);
    const on = await account();
    await open(official, on);
    const own = start(nokhatha, on, [], { realBox: true });
    await expect.poll(() => own.tried().filter((line) => line.box).length).toBe(1);
    // The box is on screen once macOS holds the app's loop for it.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(
      own.child.exitCode,
      `Nokhatha ended before the request; it said: ${own.said()}`,
    ).toBeNull();

    ask(own.child);
    await expect
      .poll(() => own.child.exitCode !== null || own.child.signalCode !== null, { timeout: 10_000 })
      .toBe(true);
    expect(existsSync(join(on.folder, OWN_PACKAGE_COPY_DIR))).toBe(false);
  });
}

/** Opens Settings, on General, where the Version and Reset rows are. */
async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(settingRow(page, "reset-infinitary")).toBeVisible();
}

const menuLabels = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) =>
    (Menu.getApplicationMenu()?.items[0]?.submenu?.items ?? []).map((item) => item.label),
  );

/** What the Version row, the menu and command search offer about updates. */
async function updateControls(opened: Awaited<ReturnType<typeof open>>) {
  const { app, page } = opened;
  await openSettings(page);
  const version = settingRow(page, "version");
  // The line that says where the update stands, or the step's button: one is there once read.
  await expect(version.locator("[data-update-line], [data-update-action]").first()).toBeVisible();
  const buttons = await version
    .locator("[data-update-action]")
    .evaluateAll((found) => found.map((button) => button.getAttribute("data-update-action")));
  const menu = (await menuLabels(app)).includes(m.menuCheckUpdates());
  const search = commandSearch(page);
  await pressWindowKey(app, "k", ["meta"]);
  await search.field.fill(m.commandUpdatesCheck());
  await expect(search.dialog).toBeVisible();
  const command = await search.row("updates.check").count();
  return { buttons, menu, command };
}

test("no control of Nokhatha's leads to the official app's downloads", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(240_000);
  const on = await account();
  const own = await open(nokhatha, on);
  expect(await updateControls(own)).toEqual({
    buttons: [],
    menu: false,
    command: 0,
  });
  await expect(settingRow(own.page, "version")).toContainText(OWN_PACKAGE_UPDATES);
  // Asked all the same, it opens nothing.
  await own.page.evaluate(() => window.infinitary.update.openReleasePage());
  expect(own.tried().filter((line) => line.opened)).toEqual([]);
  await own.close();

  const back = await open(official, on);
  expect(await updateControls(back)).toEqual({
    buttons: ["check"],
    menu: true,
    command: 1,
  });
});

/** The first screen's heading in an app that was never set up. */
async function welcome(program: Program) {
  const on = await account({ fresh: true });
  const opened = await open(program, on);
  const gate = opened.page.locator('[data-first-run-gate="open"]');
  await expect(gate).toBeVisible();
  const heading = await gate.locator("[data-gate-title]").innerText();
  await opened.close();
  return heading;
}

/** What the Reset row and its question read, left unanswered with Keep everything. */
async function resetWords(page: Page) {
  const row = settingRow(page, "reset-infinitary");
  await row.getByRole("button", { name: m.settingsGeneralResetButton(), exact: true }).click();
  await expect(row.locator("[data-reset-question]")).toBeVisible();
  return await row.innerText();
}

/** The catalog's words as Nokhatha's pages say them. */
const ours = (words: string) => inOwnName(words, true);

test("the welcome and Reset say Nokhatha, and Reset warns it erases the official app's work", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(300_000);
  expect(await welcome(official)).toBe(m.shellGateHomeTitle());
  expect(await welcome(nokhatha)).toBe(ours(m.shellGateHomeTitle()));

  const on = await account();
  const back = await open(official, on);
  await openSettings(back.page);
  const theirs = await resetWords(back.page);
  expect(theirs).toContain(m.settingsGeneralResetQuestion());
  expect(theirs).not.toContain(OWN_PACKAGE.name);
  expect(theirs).not.toContain(m.settingsGeneralResetShared());
  await back.close();

  const own = await open(nokhatha, on);
  await openSettings(own.page);
  const said = await resetWords(own.page);
  expect(said).toContain(ours(m.settingsGeneralResetQuestion()));
  expect(said).toContain(ours(m.settingsGeneralResetDescription()));
  expect(said).toContain(ours(m.settingsGeneralResetDeletes()));
  expect(said).toContain(m.settingsGeneralResetShared());
  // The one place it names the official app is the warning.
  expect(said.match(/Infinitary/g)).toHaveLength(1);

  // Confirmed, it quits to start again, and that start wipes the one folder both apps keep.
  const exited = new Promise<void>((done) => own.app.process().once("exit", () => done()));
  await settingRow(own.page, "reset-infinitary")
    .getByRole("button", { name: ours(m.settingsGeneralReset()), exact: true })
    .click();
  await exited;
  expect(own.tried().filter((line) => line.relaunch)).toHaveLength(1);
  opened.splice(opened.indexOf(own.app), 1);

  const fresh = await open(nokhatha, on);
  await expect(fresh.page.locator('[data-first-run-gate="open"]')).toContainText(
    ours(m.shellGateHomeTitle()),
  );
  expect(tasks(on.folder)).toEqual([]);
  expect(existsSync(join(on.folder, OWN_PACKAGE_COPY_DIR))).toBe(false);
  expect(fresh.tried().filter((line) => line.program === "defaults")).not.toEqual([]);
});

/** The screen after two starts that never got through, and the question its Reset asks. */
async function couldNotStart(program: Program) {
  const on = await account();
  // e2e-fixture: input -- the count two starts that never got through leave beside the folder
  writeFileSync(startAttemptsPath(on.folder), "2\n");
  const app = await electron.launch({
    executablePath: program.executable,
    artifactsDir: scratchDir("infinitary-pw-artifacts-"),
    args: [guardedEntry(program, join(scratchDir("nokhatha-test-tried-"), "t.jsonl")), ...SWITCHES],
    env: on.env,
  });
  opened.push(app);
  const page = await app.firstWindow();
  const screen = page.getByRole("main");
  await expect(screen.getByRole("button", { name: m.resetHeldTryAgain() })).toBeVisible();
  const offer = await screen.innerText();
  await screen.getByRole("button", { name: /^Reset / }).click();
  await expect(page.locator("[data-reset-question]")).toBeVisible();
  const question = await screen.innerText();
  opened.splice(opened.indexOf(app), 1);
  await closeApp(app);
  return { offer, question };
}

test("the screen Nokhatha shows when it cannot start resets under its own name, with the warning", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.setTimeout(180_000);
  const theirs = await couldNotStart(official);
  expect(theirs.offer).toContain(m.resetCouldNotStartTitle());
  expect(theirs.question).toContain(m.settingsGeneralResetQuestion());
  expect(`${theirs.offer}${theirs.question}`).not.toContain(OWN_PACKAGE.name);

  const said = await couldNotStart(nokhatha);
  expect(said.offer).toContain(ours(m.resetCouldNotStartTitle()));
  expect(said.offer).toContain(ours(m.resetCouldNotStartNext()));
  expect(said.offer).not.toContain("Infinitary");
  expect(said.question).toContain(ours(m.settingsGeneralResetQuestion()));
  expect(said.question).toContain(m.settingsGeneralResetShared());
  expect(said.question.match(/Infinitary/g)).toHaveLength(1);
});

test("the lines Nokhatha writes in its output name it", { tag: MAC_ONLY_TAG }, async () => {
  test.setTimeout(180_000);
  const on = await account();
  const first = start(nokhatha, on);
  await expect.poll(first.said, { timeout: 60_000 }).toContain("Kept a copy");
  expect(first.said()).toContain("To go back, quit Nokhatha and copy its files back into");
  // It holds the folder's lock since before it copied, so a second start of it is refused.
  const second = start(nokhatha, on);
  await expect.poll(second.said, { timeout: 60_000 }).toContain("is already open on");
  expect(second.said()).toContain("Nokhatha is already open on");
});

test("Nokhatha refuses the commands that would run it with no window", {
  tag: MAC_ONLY_TAG,
}, async () => {
  const on = await account();
  for (const word of ["run", "work", "start-at-boot"]) {
    const own = start(nokhatha, on, [word]);
    expect(await own.ended, word).toBe(2);
    expect(own.said()).toContain(
      `Nokhatha runs only in its window, so it has no "${word}" command.`,
    );
    expect(own.tried(), word).toEqual([]);
  }
  expect(existsSync(join(on.folder, OWN_PACKAGE_COPY_DIR))).toBe(false);
});
