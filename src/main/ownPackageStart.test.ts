import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Launchctl } from "@core/helper/serviceLifecycle";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { RUN_MARKER } from "./runCommand";

const electron = vi.hoisted(() => ({
  own: true,
  boxes: [] as { message: string; detail: string }[],
  close: () => {},
}));
vi.mock("electron", () => ({
  app: {},
  dialog: {
    showMessageBox: (box: { message: string; detail: string }) => {
      electron.boxes.push(box);
      return new Promise<void>((resolve) => {
        electron.close = resolve;
      });
    },
  },
}));
vi.mock("./ownPackage", () => ({ ownPackage: () => electron.own }));
const { ignoresOtherApp, inTheWay, OWN_PACKAGE_WORDS } = await import("./ownPackageStart");

const NOKHATHA = "/Applications/Nokhatha.app/Contents/MacOS/Nokhatha";
const OFFICIAL = "/Applications/Infinitary.app/Contents/MacOS/Infinitary";
const LABEL = "com.getinfinitary.infinitary.run";

/** A Mac account with nothing of the official app's on it, and a launchd that holds no job. */
function account() {
  const root = scratchDir("nokhatha-test-start-");
  const dataDir = join(root, "infinitary");
  const homeDir = join(root, "home");
  const daemonsDir = join(root, "LaunchDaemons");
  for (const dir of [dataDir, daemonsDir, join(homeDir, "Library", "LaunchAgents")])
    mkdirSync(dir, { recursive: true });
  const asked: (readonly string[])[] = [];
  const launchd = (loaded: boolean): Launchctl =>
    Object.assign(
      async (args: readonly string[]) => {
        asked.push(args);
        return loaded
          ? { ok: true, code: 0, output: `${LABEL} = {\n\tstate = waiting\n}` }
          : { ok: false, code: 113, output: `Could not find service "${LABEL}"` };
      },
      { program: "/test/launchctl" },
    );
  const read = { homeDir, daemonsDir, uid: 501, execPath: NOKHATHA, launchctl: launchd(false) };
  const holdLock = (pid = process.pid) =>
    symlinkSync(`${hostname()}-${pid}`, join(dataDir, "SingletonLock"));
  return { dataDir, homeDir, daemonsDir, read, asked, launchd, holdLock };
}

describe("what keeps Nokhatha from opening the official app's folder", () => {
  it("is nothing while the official app is closed, stopped and not set to start by itself", async () => {
    const { dataDir, read } = account();
    expect(await inTheWay(dataDir, { ...read, accountsOwn: true })).toBeNull();
  });

  it("is the official app's window, named by the program that holds the folder's lock", async () => {
    const { dataDir, read, holdLock } = account();
    holdLock();
    expect(
      await inTheWay(dataDir, { ...read, accountsOwn: true, program: async () => OFFICIAL }),
    ).toEqual({ open: "Infinitary", background: false, startsItself: false });
    // A holder macOS cannot name keeps the folder closed, and may be either app.
    expect(
      await inTheWay(dataDir, { ...read, accountsOwn: true, program: async () => null }),
    ).toMatchObject({ open: "Nokhatha or Infinitary" });
  });

  it("is never Nokhatha's own window, or a lock whose holder has ended", async () => {
    const own = account();
    own.holdLock();
    expect(
      await inTheWay(own.dataDir, {
        ...own.read,
        accountsOwn: true,
        program: async () => NOKHATHA,
      }),
    ).toBeNull();
    const ended = account();
    ended.holdLock(2 ** 30);
    expect(await inTheWay(ended.dataDir, { ...ended.read, accountsOwn: true })).toBeNull();
  });

  it("is the official app's run with no window", async () => {
    const { dataDir, read, holdLock } = account();
    holdLock();
    writeFileSync(
      join(dataDir, RUN_MARKER),
      JSON.stringify({ pid: process.pid, startedAt: Date.now(), version: "0.8.19" }),
    );
    expect(await inTheWay(dataDir, { ...read, accountsOwn: false })).toMatchObject({
      background: true,
    });
  });

  // launchd starts the official app's run again after it ends, so a job it still holds would take
  // the folder the moment Nokhatha lets it go.
  it("is the official app's background job, though no run of it lives now", async () => {
    const { dataDir, read, launchd, asked } = account();
    expect(
      await inTheWay(dataDir, { ...read, accountsOwn: true, launchctl: launchd(true) }),
    ).toEqual({ open: null, background: true, startsItself: false });
    // It asks launchd about that job, by questions alone, and changes nothing.
    expect(asked).toContainEqual(["print", `gui/501/${LABEL}`]);
    expect(asked.filter(([verb]) => verb !== "print")).toEqual([]);
  });

  it("is the official app's start at login, and an earlier version's start at boot", async () => {
    const login = account();
    writeFileSync(join(login.homeDir, "Library", "LaunchAgents", `${LABEL}.plist`), "<plist/>");
    expect(await inTheWay(login.dataDir, { ...login.read, accountsOwn: true })).toMatchObject({
      startsItself: true,
    });
    const boot = account();
    writeFileSync(join(boot.daemonsDir, `${LABEL}.plist`), "<plist/>");
    expect(await inTheWay(boot.dataDir, { ...boot.read, accountsOwn: true })).toMatchObject({
      startsItself: true,
    });
  });

  it("leaves this account's background out of it on another folder", async () => {
    const { dataDir, homeDir, read, launchd, asked } = account();
    writeFileSync(join(homeDir, "Library", "LaunchAgents", `${LABEL}.plist`), "<plist/>");
    expect(
      await inTheWay(dataDir, { ...read, accountsOwn: false, launchctl: launchd(true) }),
    ).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("what Nokhatha says when it does not open", () => {
  it("names what to turn off in the official app, in the order that works", () => {
    const words = OWN_PACKAGE_WORDS.blocked({ open: null, background: true, startsItself: true });
    expect(words.message).toBe("Infinitary is still working in the background");
    expect(words.detail).toBe(
      "Nokhatha and Infinitary share one data folder, so only one of them can run at a time. Nokhatha stopped before it opened your work.\n\nOpen Infinitary. In Settings → General, turn off Start at login, then choose Stop. Then quit Infinitary and open Nokhatha again.",
    );
  });

  it("claims neither app where macOS cannot name the holder, and its advice fits both", async () => {
    const { dataDir, homeDir, read, holdLock } = account();
    holdLock();
    const unnamed = { ...read, accountsOwn: true, program: async () => null };
    const found = await inTheWay(dataDir, unnamed);
    const words = OWN_PACKAGE_WORDS.blocked(found as NonNullable<typeof found>);
    expect(words.message).toBe("Nokhatha or Infinitary has your work open");
    expect(words.detail).toContain(
      "macOS could not say which of the two has it. Quit Nokhatha and Infinitary, whichever is open, and open Nokhatha again.",
    );

    // With the official app also set to start at login, its switch is turned off in it, after
    // Nokhatha lets the folder go: the official app cannot open the folder while Nokhatha has it.
    writeFileSync(join(homeDir, "Library", "LaunchAgents", `${LABEL}.plist`), "<plist/>");
    const both = await inTheWay(dataDir, unnamed);
    expect(OWN_PACKAGE_WORDS.blocked(both as NonNullable<typeof both>).detail).toContain(
      "macOS could not say which of the two has it. If Nokhatha is open, quit it. Then open Infinitary. In Settings → General, turn off Start at login, then choose Stop. Then quit Infinitary and open Nokhatha again.",
    );
  });

  it("asks only for a quit when a window alone is in the way", () => {
    const words = OWN_PACKAGE_WORDS.blocked({
      open: "Infinitary",
      background: false,
      startsItself: false,
    });
    expect(words.message).toBe("Infinitary has your work open");
    expect(words.detail).toContain("Quit Infinitary and open Nokhatha again.");
  });
});

describe("the official app opened while Nokhatha has the folder", () => {
  beforeEach(() => {
    electron.own = true;
    electron.boxes.length = 0;
    electron.close();
  });

  it("is told once over Nokhatha's window, however often it is opened meanwhile", () => {
    expect(ignoresOtherApp([OFFICIAL], NOKHATHA)).toBe(false);
    expect(ignoresOtherApp([OFFICIAL], NOKHATHA)).toBe(false);
    expect(electron.boxes.map((box) => box.message)).toEqual(["Infinitary did not open"]);
  });

  it("is passed over without a word when it is the official app's run, which launchd starts again and again", () => {
    expect(ignoresOtherApp([`${OFFICIAL} Background`, "run"], NOKHATHA)).toBe(true);
    expect(electron.boxes).toEqual([]);
  });

  it("is no concern of a second Nokhatha, or of the official app itself", () => {
    expect(ignoresOtherApp([NOKHATHA], NOKHATHA)).toBe(false);
    electron.own = false;
    expect(ignoresOtherApp([NOKHATHA, "run"], OFFICIAL)).toBe(false);
    expect(electron.boxes).toEqual([]);
  });
});
