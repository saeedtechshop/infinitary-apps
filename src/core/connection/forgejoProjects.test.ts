import { installForgejoInstances } from "@shared/forgejoInstances";
import { type RepoView, repoViewSchema } from "@shared/repos";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// A project on Forgejo (`forgejo-projects`, docs/forge.md, "Forgejo"): a side
// from before it reads where a project lives as a closed set, so it is told
// the plain Git host the project's own row keeps, and refuses nothing.

afterEach(() => installForgejoInstances(undefined));

const repo = (id: string, host: RepoView["host"], origin: string): RepoView =>
  repoViewSchema.parse({
    id,
    name: id,
    path: `/projects/${id}`,
    setupKind: "clone",
    kind: "project",
    origin,
    host,
    delivery: "direct-pr",
    autonomy: false,
    rigor: "reviewed",
    runsOn: null,
  });
const notes = repo(
  "notes",
  { kind: "forgejo", name: "git.example.com:3000" },
  "https://git.example.com:3000/lab/notes.git",
);
const harbour = repo("harbour", { kind: "github", name: null }, "https://github.com/o/harbour.git");

/** Where a project lives as a side from before the change reads it. */
const olderRepo = z.looseObject({
  host: z
    .strictObject({
      kind: z.enum(["github", "gitlab", "bitbucket", "git", "none"]),
      name: z.string().nullable(),
    })
    .nullable(),
});

it("hands a view without the change the plain Git host, and one with it the Forgejo project", async () => {
  const served = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:repos:list") return [notes, harbour];
      if (channel === "inf:repos:configure") return notes;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await served.join();
  const older = await connectClient(grant, { changes: ["project-file-working-branch"] });
  const current = await connectClient(grant, {
    changes: ["project-file-working-branch", "forgejo-projects"],
  });
  expect(olderRepo.safeParse(notes).success).toBe(false);
  const listed = (await older.invoke("inf:repos:list", [])) as unknown[];
  expect(listed).toEqual([{ ...notes, host: { kind: "git", name: "git.example.com" } }, harbour]);
  expect(z.array(olderRepo).safeParse(listed).success).toBe(true);
  expect(
    olderRepo.safeParse(await older.invoke("inf:repos:configure", ["notes", {}])).success,
  ).toBe(true);
  expect(await current.invoke("inf:repos:list", [])).toEqual([notes, harbour]);
  await older.close();
  await current.close();
});
