import { type ForgeKind, forgeOf } from "./forge";

/**
 * Where a saved project lives now, and what its row keeps (`docs/forge.md`,
 * "Forgejo", and `docs/saved-data-compatibility.md`). A project on a declared
 * Forgejo instance is saved as the plain Git host every version of the app
 * reads, and is Forgejo only while the declaration names its instance.
 */
type Lives = { kind: ForgeKind; host: string | null };

/** What a row keeps of where its project lives: never a kind an earlier version cannot read. */
export function savedForge(where: Lives): Lives {
  return where.kind === "forgejo"
    ? {
        kind: "git",
        host: where.host?.replace(/:\d+$/, "").replace(/^www\./, "") ?? null,
      }
    : { kind: where.kind, host: where.host };
}

/** Where a row's project lives: its stamp, but Forgejo where its address is on a declared instance. */
export function projectForge(
  origin: string | null,
  saved: { kind: ForgeKind | null; host: string | null },
): Lives {
  if (saved.kind && saved.kind !== "git") return { kind: saved.kind, host: saved.host };
  const read = forgeOf(origin);
  return read.kind === "forgejo" || !saved.kind ? read : { kind: saved.kind, host: saved.host };
}
