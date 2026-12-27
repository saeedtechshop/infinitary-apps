import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeScratchDirs, scratchDir } from "./scratchDirs";

it("removes a scratch folder that holds a folder left read-only", () => {
  const dir = scratchDir("infinitary-scratch-");
  const readOnly = join(dir, "pkg", "mod");
  mkdirSync(readOnly, { recursive: true });
  writeFileSync(join(readOnly, "file"), "x");
  chmodSync(readOnly, 0o555);
  try {
    removeScratchDirs();
    expect(existsSync(dir)).toBe(false);
  } finally {
    // A folder left behind must not fail the run's own cleanup too.
    if (existsSync(readOnly)) chmodSync(readOnly, 0o755);
  }
});
