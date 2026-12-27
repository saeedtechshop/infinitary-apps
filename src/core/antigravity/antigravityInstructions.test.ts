import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { SessionSpec } from "../session/session";
import { antigravityInstructionsText } from "./antigravityInstructions";

/** The listed line of one skill whose SKILL.md opens with `frontmatter`. */
function listed(frontmatter: string): string | undefined {
  const cwd = scratchDir("infinitary-agy-instructions-");
  const dir = join(cwd, "quiet");
  mkdirSync(dir);
  writeFileSync(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\nBody.\n`);
  const text = antigravityInstructionsText({
    spec: { cwd, instructions: { base: "BASE" } } as unknown as SessionSpec,
    instructions: undefined,
    fieldGuide: "",
    platform: "darwin",
    home: undefined,
    runbookSkills: [{ name: "quiet", dir }],
  });
  return text?.split("\n").find((line) => line.startsWith("- quiet "));
}

describe("an Antigravity crewmate's skill list", () => {
  it("lists a folded description's words, not its YAML marker", () => {
    expect(listed("name: quiet\ndescription: >-\n  Use when the person\n  wants quiet.")).toMatch(
      /: Use when the person wants quiet\.$/,
    );
  });

  it("lists every line of a description that runs on", () => {
    expect(listed("name: quiet\ndescription: Use when the person\n  wants quiet.")).toMatch(
      /: Use when the person wants quiet\.$/,
    );
  });

  it("still lists the first line where the frontmatter is not valid YAML", () => {
    expect(listed("name: quiet\ndescription: Use when: the person wants quiet.")).toMatch(
      /: Use when: the person wants quiet\.$/,
    );
  });
});
