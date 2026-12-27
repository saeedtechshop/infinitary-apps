import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bundleProblems,
  type MadeBundle,
  neededTools,
  packageSteps,
  toolProblems,
} from "../scripts/package-nokhatha.mjs";
import { chooseUserDataDir, packagedFlavor } from "../src/main/userDataDir";
import { hasOwnPackageStamp, OWN_PACKAGE } from "../src/shared/ownPackage";
import { packagedFiles } from "./helpers/packagedFiles";
import { loadYamlFile } from "./helpers/releaseWorkflows";

/**
 * Nokhatha's own package (docs/nokhatha.md): what it is called, which folder
 * it opens, and the one command that makes it. Nothing here packages, signs
 * or reaches a keychain; what runs a real program is in
 * ./nokhatha-package.integration.test.ts.
 */

const root = join(__dirname, "..");
const overlay = "electron-builder.nokhatha.yml";
const own = loadYamlFile(overlay);
const release = loadYamlFile("electron-builder.yml");
const dev = loadYamlFile("electron-builder.dev.yml");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
  scripts: Record<string, string>;
};
const map = (value: unknown) => value as Record<string, unknown>;

/** The package.json inside the bundle a configuration makes. */
const packaged = (config: Record<string, unknown>) => () =>
  JSON.stringify({ ...packageJson, ...(config.extraMetadata as object | undefined) });

/** The folder that bundle opens. */
const folderOf = (config: Record<string, unknown>) =>
  chooseUserDataDir({
    packaged: true,
    env: { INFINITARY_USER_DATA_DIR: "/elsewhere" },
    hasUserDataDirSwitch: false,
    appData: "/Users/me/Library/Application Support",
    readAppPackageJson: packaged(config),
  });

describe("Nokhatha's package (electron-builder.nokhatha.yml)", () => {
  it("opens the official app's folder, and the dev package keeps its own", () => {
    const official = "/Users/me/Library/Application Support/infinitary";
    expect(folderOf(own)).toEqual({ kind: "flavor", flavor: "release", dir: official });
    expect(folderOf(release)).toEqual({ kind: "flavor", flavor: "release", dir: official });
    expect(folderOf(dev)).toMatchObject({ flavor: "dev", dir: `${official}-dev` });
  });

  it("is the one package with Nokhatha's stamp, and has no development stamp", () => {
    expect(hasOwnPackageStamp(packaged(own))).toBe(true);
    expect(hasOwnPackageStamp(packaged(release))).toBe(false);
    expect(hasOwnPackageStamp(packaged(dev))).toBe(false);
    expect(packagedFlavor(packaged(own))).toBe("release");
    expect(
      hasOwnPackageStamp(() => {
        throw new Error("no package.json");
      }),
    ).toBe(false);
  });

  it("has a name and an identifier of its own", () => {
    expect(OWN_PACKAGE.name).toBe("Nokhatha");
    expect(own.productName).toBe(OWN_PACKAGE.name);
    expect(own.appId).toBe(OWN_PACKAGE.bundleId);
    const identifiers = [own.appId, release.appId, dev.appId];
    expect(new Set(identifiers).size).toBe(3);
    expect(map(map(own.mac).extendInfo).CFBundleDisplayName).toBe(OWN_PACKAGE.name);
    // The names that are code, not words a person reads, stay the release's.
    expect(own).not.toHaveProperty("copyright");
    expect(map(own.extraMetadata)).not.toHaveProperty("name");
  });

  // macOS shows these when it first asks, so one that names the other app would mislead.
  it("says the release's permission sentences in its own name", () => {
    const theirs = Object.entries(map(map(release.mac).extendInfo)).filter(([key]) =>
      key.endsWith("UsageDescription"),
    );
    expect(theirs.length).toBeGreaterThan(0);
    const mine = map(map(own.mac).extendInfo);
    for (const [key, sentence] of theirs)
      expect(mine[key], key).toBe(String(sentence).replaceAll("Infinitary", OWN_PACKAGE.name));
  });

  it("signs with this Mac's local certificate through its own hook, never with a release identity", () => {
    expect(own.extends).toBe("./electron-builder.yml");
    expect(map(own.mac).identity).toBe("-");
    expect(map(own.mac).sign).toBe("./scripts/sign-nokhatha-mac.mjs");
    // Intent: Nokhatha runs under Hardened Runtime; its local certificate has no
    // Apple team, so library validation must be off or it exits at launch.
    expect(map(own.mac).hardenedRuntime).toBe(true);
    expect(map(own.mac).entitlements).toBe("packaging/nokhatha/entitlements.plist");
    expect(map(own.mac).entitlementsInherit).toBe(map(own.mac).entitlements);
    const plist = readFileSync(join(root, String(map(own.mac).entitlements)), "utf8");
    const keys = [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]);
    expect(keys.sort()).toEqual([
      "com.apple.security.cs.allow-jit",
      "com.apple.security.cs.disable-library-validation",
      "com.apple.security.device.audio-input",
    ]);
    expect(plist.match(/<true\/>/g)).toHaveLength(3);
  });

  it("is made in a folder the dev package's own check never reads", () => {
    expect(map(own.directories).output).toBe("dist/nokhatha");
  });

  it("carries the built app and package.json, as the release does", async () => {
    const copies = await packagedFiles(overlay, "mac");
    expect(copies("package.json")).toBe(true);
    expect(copies("out/main/index.js")).toBe(true);
    for (const path of ["docs/nokhatha.md", overlay, "packaging/nokhatha/icon.svg"])
      expect(copies(path), path).toBe(false);
  });
});

describe("Nokhatha's icon", () => {
  const icon = readFileSync(join(root, String(map(own.mac).icon)));
  const entries = new Map<string, Buffer>();
  for (let at = 8; at < icon.length; at += icon.readUInt32BE(at + 4))
    entries.set(
      icon.toString("ascii", at, at + 4),
      icon.subarray(at + 8, at + icon.readUInt32BE(at + 4)),
    );

  it("is not the official app's", () => {
    const hash = (file: Buffer) => createHash("sha256").update(file).digest("hex");
    expect(hash(icon)).not.toBe(hash(readFileSync(join(root, String(map(release.mac).icon)))));
  });

  // The form tests/app-icon.test.ts asks of the official one: macOS's icon service draws PNG data at
  // 16 and 32px as stripes, and iconutil writes those sizes as ARGB.
  it("has every size in the form macOS draws", () => {
    for (const type of ["icp4", "icp5", "icp6"]) expect(entries.has(type), type).toBe(false);
    for (const type of ["ic04", "ic05"])
      expect(entries.get(type)?.toString("ascii", 0, 4), type).toBe("ARGB");
    const sizes = {
      ic11: 32,
      ic12: 64,
      ic07: 128,
      ic13: 256,
      ic08: 256,
      ic14: 512,
      ic09: 512,
      ic10: 1024,
    };
    for (const [type, size] of Object.entries(sizes)) {
      const png = entries.get(type);
      expect([png?.readUInt32BE(16), png?.readUInt32BE(20)], type).toEqual([size, size]);
    }
  });
});

describe("the tools `pnpm package:nokhatha` checks first", () => {
  const needed = { node: 24, pnpm: "11.1.2", go: "1.27.4" };
  const right = { node: "v24.20.0", pnpm: "11.1.2", go: "go version go1.27.4 darwin/arm64" };

  it("reads the versions from the files that already name them", () => {
    const found = neededTools(root);
    expect(found.node).toBe(24);
    expect(found.pnpm).toMatch(/^\d+\.\d+\.\d+$/);
    expect(found.go).toMatch(/^\d+\.\d+/);
  });

  it("goes on with the right versions, and with a newer Go", () => {
    expect(toolProblems(needed, right)).toEqual([]);
    expect(toolProblems(needed, { ...right, go: "go version go1.30 darwin/arm64" })).toEqual([]);
  });

  it("names each missing version in words", () => {
    expect(
      toolProblems(needed, {
        node: "v26.15.0",
        pnpm: "12.4.2",
        go: "go version go1.26.9 darwin/arm64",
      }),
    ).toEqual([
      "Node 24 is needed. This is Node 26.15.0.",
      "pnpm 11.1.2 is needed. This is pnpm 12.4.2.",
      "Go 1.27.4 or newer is needed. This is Go 1.26.9.",
    ]);
    expect(toolProblems(needed, { node: "v22.1.0", pnpm: null, go: null })).toEqual([
      "Node 24 is needed. This is Node 22.1.0.",
      "pnpm 11.1.2 is needed. pnpm was not found.",
      "Go 1.27.4 or newer is needed. Go was not found.",
    ]);
  });

  it("is one documented command", () => {
    expect(packageJson.scripts["package:nokhatha"]).toBe("node scripts/package-nokhatha.mjs");
    expect(readFileSync(join(root, "docs", "nokhatha.md"), "utf8")).toContain(
      "pnpm package:nokhatha",
    );
  });
});

describe("the steps that make the package", () => {
  it("are package:mac's own, with Nokhatha's overlay and the release's version", () => {
    const theirs = String(packageJson.scripts["package:mac"]).split(" && ");
    const steps = packageSteps(String(packageJson.scripts["package:mac"]), "0.8.19");
    expect(steps.slice(0, -1)).toEqual(theirs.slice(0, -2));
    expect(steps.at(-1)).toBe(
      "electron-builder --mac dir --universal --config electron-builder.nokhatha.yml -c.extraMetadata.version=0.8.19",
    );
    expect(steps.join(" ")).not.toContain("electron-builder.dev.yml");
  });

  it("refuse a package:mac line they cannot follow, and never package with the release configuration", () => {
    expect(() =>
      packageSteps("electron-vite build && electron-builder --mac dir", "0.8.19"),
    ).toThrow("The package:mac line in package.json changed");
  });
});

describe("the proof of a made bundle", () => {
  const made: MadeBundle = {
    identifier: OWN_PACKAGE.bundleId,
    name: OWN_PACKAGE.name,
    displayName: OWN_PACKAGE.name,
    version: "0.8.19",
    packageJson: { version: "0.8.19", infinitaryOwnPackage: true },
  };

  it("passes Nokhatha", async () => {
    expect(await bundleProblems(made, "0.8.19")).toEqual([]);
  });

  it("refuses one under the official name, without the stamp, or on the dev folder", async () => {
    expect(
      await bundleProblems(
        {
          ...made,
          identifier: "com.getinfinitary.infinitary",
          packageJson: { version: "0.8.19", infinitaryBuildFlavor: "dev" },
        },
        "0.8.19",
      ),
    ).toEqual([
      "Its identifier is com.getinfinitary.infinitary, not local.nokhatha.",
      "It has no Nokhatha stamp.",
      "It has a development stamp, so it would open another data folder.",
    ]);
  });
});
