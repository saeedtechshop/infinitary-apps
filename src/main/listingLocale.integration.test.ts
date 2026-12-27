import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { findFolderHolders } from "../core/placed/folderHolders";
import { programWords, windowByWords } from "./runCommand";

// Real ps and lsof. Under the C locale a Mac's write a path's non-ASCII bytes as
// escapes, which match no real path: a folder a leftover program works in read
// as free, and the app could not recognize its own window.
vi.setConfig({ testTimeout: 30_000 });

const running: ChildProcess[] = [];
afterEach(() => {
  for (const child of running.splice(0)) child.kill("SIGKILL");
});

/** A new folder with this name, by its real path. */
function folder(name: string): string {
  const path = join(realpathSync(scratchDir("infinitary-locale-")), name);
  mkdirSync(path);
  return path;
}

async function started(file: string, args: string[], cwd: string): Promise<number> {
  const child = spawn(file, args, { cwd, stdio: "ignore" });
  running.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  return child.pid as number;
}

describe.skipIf(process.platform !== "darwin")("a path that is not ASCII, on a Mac", () => {
  it("names the program working in such a folder", async () => {
    const cwd = folder("café-project");
    const pid = await started("/bin/sleep", ["30"], cwd);
    const reading = await findFolderHolders([cwd], { protectDescendants: false, appPid: 1 });
    expect(reading).toMatchObject({ status: "checked" });
    expect(reading.status === "checked" && reading.holders.map((holder) => holder.pid)).toContain(
      pid,
    );
  });

  it("reads the words of a program whose own path holds it", async () => {
    const program = join(folder("Büro Apps"), "infinitary");
    symlinkSync(process.execPath, program);
    const pid = await started(program, ["-e", "setInterval(() => {}, 1000)"], "/");
    await expect
      .poll(() => programWords(pid, "darwin", program), { timeout: 15_000 })
      .not.toBeNull();
    expect(windowByWords(await programWords(pid, "darwin", program), false)).toBe(true);
  });
});
