import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { promisify } from "node:util";
import { atUtilityQos } from "../utilityQos";

const execFileAsync = promisify(execFile);

/**
 * `rm -rf` below the UI (../utilityQos.ts), with the in-process delete as the
 * fallback. A folder a build left read-only (a Go module cache) stops both, so
 * what is left is made writable to its owner before the second delete.
 */
export async function deleteTree(dir: string): Promise<void> {
  const command = atUtilityQos("rm", ["-rf", dir]);
  try {
    await execFileAsync(command.file, command.args);
  } catch {
    const writable = atUtilityQos("chmod", ["-R", "u+rwX", dir]);
    // Where it cannot run or cannot finish, the delete below still has its try.
    await execFileAsync(writable.file, writable.args).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}
