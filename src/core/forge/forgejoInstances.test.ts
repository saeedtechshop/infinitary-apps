import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { forgeOf } from "@shared/forge";
import { installForgejoInstances } from "@shared/forgejoInstances";
import { projectForge, savedForge } from "@shared/projectForge";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readForgejoInstances } from "./forgejoInstances";

// The person's list of Forgejo servers (docs/forge.md, "Forgejo"): an
// instance is its exact scheme, host and port, the whole file is right or
// none of it counts, and no host is Forgejo unless a line says so.

afterEach(() => installForgejoInstances(undefined));

function file(text: string | Buffer): string {
  const path = join(scratchDir("infinitary-forgejo-instances-"), "forgejo-instances");
  writeFileSync(path, text);
  return path;
}

const declare = (text: string) => installForgejoInstances(readForgejoInstances(file(text)));

describe("the list of Forgejo servers", () => {
  it("declares nothing when it is absent, empty or only comments, so every host stays as it was", () => {
    const absent = join(scratchDir("infinitary-forgejo-instances-"), "forgejo-instances");
    for (const path of [absent, file(""), file("\n  # my servers\n\t\n")]) {
      expect(readForgejoInstances(path)).toEqual({ instances: [] });
      installForgejoInstances(readForgejoInstances(path));
      expect(forgeOf("https://forgejo.example/o/r.git").kind).toBe("git");
    }
  });

  it("matches an instance by its exact scheme, host and port alone", () => {
    declare("# mine\n\nhttps://forgejo.example\nhttps://git.example.com:8443");
    const places = (origins: string[]) => origins.map((origin) => forgeOf(origin));
    expect(
      places([
        "https://forgejo.example/o/r.git",
        "https://person@forgejo.example/o/r",
        "https://git.example.com:8443/o/r.git",
      ]),
    ).toEqual([
      { kind: "forgejo", host: "forgejo.example", owner: "o", name: "r" },
      { kind: "forgejo", host: "forgejo.example", owner: "o", name: "r" },
      { kind: "forgejo", host: "git.example.com:8443", owner: "o", name: "r" },
    ]);
    // Another port, scheme or host is another place, and a longer path is no Forgejo project.
    expect(
      places([
        "https://forgejo.example:8443/o/r.git",
        "http://forgejo.example/o/r.git",
        "https://other.example/o/r.git",
        "https://sub.forgejo.example/o/r.git",
        "https://git.example.com/o/r.git",
        "https://forgejo.example/sub/o/r.git",
        "git@forgejo.example:o/r.git",
        "ssh://git@forgejo.example/o/r.git",
      ]).map((place) => place.kind),
    ).toEqual(Array.from({ length: 8 }, () => "git"));
    // The public hosts keep their own kinds.
    expect(
      places([
        "https://github.com/o/r",
        "https://gitlab.com/o/r",
        "https://bitbucket.org/o/r",
        "https://company.ghe.com/o/r",
      ]).map((place) => place.kind),
    ).toEqual(["github", "gitlab", "bitbucket", "github"]);
  });

  it.each([
    "forgejo.example",
    "https://forgejo.example/",
    "https://forgejo.example/path",
    "https://user@forgejo.example",
    "https://Forgejo.example",
    "HTTPS://forgejo.example",
    "https://forgejo.example:443",
    "http://localhost:80",
    "https://forgejo.example:0443",
    "https://forgejo.example:65536",
    "https://forgejo.example:",
    "https://forgejo.example?query",
    "https://forgejo.example#fragment",
    "https://-bad.example",
    "https://forgejo..example",
    " https://forgejo.example",
    "https://forgejo.example # comment",
    "https://forgejo.example\r",
    "ssh://forgejo.example",
    "https://forgejo.\0example",
    // Two schemes for one host and port share one token name.
    "http://localhost:3000\nhttps://localhost:3000",
    // forgejo-axi refuses plain http to another computer.
    "http://forgejo.example",
    "https://github.com",
  ])("refuses the whole list for one wrong line, and names the line: %j", (bad) => {
    const path = file(`# servers\nhttps://forgejo.example\n${bad}`);
    const read = readForgejoInstances(path);
    const line = 2 + bad.split("\n").length;
    expect(read).toEqual({
      problem: expect.stringMatching(
        new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${line}: .`),
      ),
      text: expect.any(String),
    });
    // The right line beside it declares nothing: its project is held with the problem, never a plain host.
    installForgejoInstances(read);
    expect(forgeOf("https://forgejo.example/o/r").kind).toBe("forgejo");
    expect(forgeOf("https://unnamed.example/o/r").kind).toBe("git");
  });

  it("refuses a link, a folder and a file too large, and holds every web host it may have named", () => {
    const folder = scratchDir("infinitary-forgejo-instances-");
    const target = file("https://forgejo.example\n");
    symlinkSync(target, join(folder, "link"));
    mkdirSync(join(folder, "folder"));
    writeFileSync(join(folder, "large"), "#".repeat(70_000));
    for (const name of ["link", "folder", "large"]) {
      const read = readForgejoInstances(join(folder, name));
      expect(read, name).toEqual({ problem: expect.stringContaining(join(folder, name)) });
      installForgejoInstances(read);
      expect(forgeOf("https://forgejo.example/o/r").kind, name).toBe("forgejo");
      expect(forgeOf("https://github.com/o/r").kind, name).toBe("github");
    }
  });
});

describe("a Forgejo project's saved row", () => {
  it("keeps the plain Git host every version of the app reads, and is Forgejo only while declared", () => {
    const origin = "https://git.example.com:8443/o/r.git";
    const plain = forgeOf(origin);
    declare("https://git.example.com:8443\n");
    const here = forgeOf(origin);
    expect(here).toMatchObject({ kind: "forgejo", host: "git.example.com:8443" });
    // The row is byte for byte what the app saved before it knew Forgejo.
    const saved = savedForge(here);
    expect(saved).toEqual({ kind: plain.kind, host: plain.host });
    expect(saved).toEqual({ kind: "git", host: "git.example.com" });
    expect(projectForge(origin, saved)).toMatchObject({
      kind: "forgejo",
      host: "git.example.com:8443",
    });
    installForgejoInstances(undefined);
    expect(projectForge(origin, saved)).toEqual(saved);
  });

  it("leaves every other kind's stamp alone", () => {
    declare("https://git.example.com\n");
    for (const kind of ["github", "gitlab", "bitbucket", "none"] as const) {
      const saved = { kind, host: kind === "none" ? null : "git.example.com" };
      expect(savedForge(saved)).toEqual(saved);
      expect(projectForge("https://git.example.com/o/r", saved)).toEqual(saved);
    }
  });
});
