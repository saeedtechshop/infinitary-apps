import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

/**
 * A SKILL.md's description on one line, however its YAML lays it out (a `>-`
 * block, a value that runs on), for a session that is told its skills in
 * words. Where the frontmatter is not valid YAML, as with an unquoted colon,
 * it is the description's first line as written.
 */
export function skillDescription(skillFile: string): string | undefined {
  try {
    const { description } = parseFrontmatter<{ description?: unknown }>(skillFile).frontmatter;
    if (typeof description === "string") return description.replace(/\s+/g, " ").trim();
  } catch {
    // Read as written below.
  }
  return /^description:\s*(.+)$/m.exec(skillFile)?.[1]?.trim();
}
