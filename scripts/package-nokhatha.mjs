#!/usr/bin/env node
// `pnpm package:nokhatha`: makes dist/nokhatha/mac-universal/Nokhatha.app,
// this fork's own package of Infinitary (docs/nokhatha.md).
//
// It first checks Node, pnpm and Go, and builds nothing while one is missing
// or of another version: it names each, and changes no installed version. It
// is plain JavaScript that imports nothing of the repository at the top, so
// an older Node can still say which version it needs. The steps are
// package.json's own `package:mac` line with Nokhatha's overlay in place of
// the dev one, so a step upstream adds to its package is in this one too.
//
// It signs with this Mac's local certificate, as `pnpm package:mac` does, so
// it can read and change the local signing keychain (docs/local-code-signing.md).
//
//   node scripts/package-nokhatha.mjs --check    # only checks the tools
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The Node the project's own packages are built with (.github/workflows/release.yml). */
export const NODE_MAJOR = 24;

const DEV_OVERLAY = "electron-builder.dev.yml";
const OWN_OVERLAY = "electron-builder.nokhatha.yml";
const DEV_VERIFY = "node scripts/verify-local-codesign.mjs --packaged";

/** The versions this checkout needs, from the files that already name them. */
export function neededTools(root) {
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const pnpm = /^pnpm@([^+]+)/.exec(packageJson.packageManager ?? "")?.[1];
  const go = /^go (\S+)$/m.exec(readFileSync(join(root, "tailscale-helper", "go.mod"), "utf8"))?.[1];
  if (!pnpm || !go) throw new Error("package.json or tailscale-helper/go.mod no longer names the version it needs.");
  return { node: NODE_MAJOR, pnpm, go };
}

/** What a tool prints about its version, or null where it is not installed. */
export function toolOutput(root, command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  return result.error || result.status !== 0 ? null : result.stdout.trim();
}

const numbers = (version) => version.split(".").map((part) => Number.parseInt(part, 10) || 0);

function atLeast(found, needed) {
  const [a, b] = [numbers(found), numbers(needed)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** One sentence for each tool that is missing or of another version; none when the package can be made. */
export function toolProblems(needed, found) {
  const problems = [];
  if (Number.parseInt(found.node.replace(/^v/, ""), 10) !== needed.node)
    problems.push(`Node ${needed.node} is needed. This is Node ${found.node.replace(/^v/, "")}.`);
  if (found.pnpm !== needed.pnpm)
    problems.push(
      `pnpm ${needed.pnpm} is needed. ${found.pnpm ? `This is pnpm ${found.pnpm}.` : "pnpm was not found."}`,
    );
  const go = /\bgo(\d[\w.]*)/.exec(found.go ?? "")?.[1];
  if (!go || !atLeast(go, needed.go))
    problems.push(`Go ${needed.go} or newer is needed. ${go ? `This is Go ${go}.` : "Go was not found."}`);
  return problems;
}

/**
 * The release this checkout is built from, by the newest release tag behind
 * it. package.json keeps an old version (docs/alpha.md, "Versions"), and the
 * record, the phone apps and the person's other computers read the app's.
 */
export function releaseVersion(root) {
  const tag = toolOutput(root, "git", [
    "describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "--exclude", "*-*", "HEAD",
  ]);
  if (!tag) throw new Error("No release tag is behind this commit. This fork keeps none, so add the upstream project's tags to this working copy (`git fetch https://github.com/infinitary-labs/infinitary-apps.git --tags`), then run this again.");
  return tag.slice(1);
}

/** package.json's `package:mac` steps, for Nokhatha. Throws when that line no longer has the pieces it exchanges. */
export function packageSteps(packageMac, version) {
  const steps = packageMac.split(" && ");
  const builds = steps.filter((step) => step.startsWith("electron-builder ") && step.includes(`--config ${DEV_OVERLAY}`));
  if (builds.length !== 1 || steps.at(-1) !== DEV_VERIFY)
    throw new Error("The package:mac line in package.json changed, so scripts/package-nokhatha.mjs cannot follow it. Read both and bring them back together.");
  return steps
    .slice(0, -1)
    .map((step) =>
      step === builds[0] ? `${step.replace(DEV_OVERLAY, OWN_OVERLAY)} -c.extraMetadata.version=${version}` : step,
    );
}

/** What a made bundle says it is: its Info.plist and the package.json inside its archive. */
export function readBundle(app) {
  const contents = join(app, "Contents");
  const plist = (key) =>
    toolOutput(contents, "/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", join(contents, "Info.plist")]);
  const require = createRequire(import.meta.url);
  const builder = createRequire(require.resolve("electron-builder/package.json"));
  const asar = createRequire(builder.resolve("app-builder-lib/package.json"))("@electron/asar");
  return {
    identifier: plist("CFBundleIdentifier"),
    name: plist("CFBundleName"),
    displayName: plist("CFBundleDisplayName"),
    version: plist("CFBundleShortVersionString"),
    packageJson: JSON.parse(asar.extractFile(join(contents, "Resources", "app.asar"), "package.json").toString("utf8")),
  };
}

/** Why a made bundle is not Nokhatha on the official app's data folder; none when it is. */
export async function bundleProblems(bundle, version) {
  const { OWN_PACKAGE, hasOwnPackageStamp } = await import("../src/shared/ownPackage.ts");
  const problems = [];
  const same = (what, found, wanted) => {
    if (found !== wanted) problems.push(`Its ${what} is ${found ?? "missing"}, not ${wanted}.`);
  };
  same("identifier", bundle.identifier, OWN_PACKAGE.bundleId);
  same("name", bundle.name, OWN_PACKAGE.name);
  same("display name", bundle.displayName, OWN_PACKAGE.name);
  same("version", bundle.version, version);
  same("version inside the app", bundle.packageJson.version, version);
  if (!hasOwnPackageStamp(() => JSON.stringify(bundle.packageJson))) problems.push("It has no Nokhatha stamp.");
  if (bundle.packageJson.infinitaryBuildFlavor !== undefined)
    problems.push("It has a development stamp, so it would open another data folder.");
  return problems;
}

/** Runs one step with this Node and the checkout's own commands first on PATH. */
function runStep(root, step, version) {
  const path = [dirname(process.execPath), join(root, "node_modules", ".bin"), process.env.PATH].join(delimiter);
  const result = spawnSync(step, {
    cwd: root,
    shell: true,
    stdio: "inherit",
    env: { ...process.env, PATH: path, INFINITARY_RELEASE_VERSION: version },
  });
  if (result.status !== 0) throw new Error(`This step failed: ${step}`);
}

async function main(args) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  if (process.platform !== "darwin") throw new Error("Nokhatha is a Mac package, so it is made on a Mac.");
  const needed = neededTools(root);
  const problems = toolProblems(needed, {
    node: process.version,
    pnpm: toolOutput(root, "pnpm", ["--version"]),
    go: toolOutput(root, "go", ["version"]),
  });
  if (problems.length > 0)
    throw new Error(`${problems.join("\n")}\nNothing was built, and no installed version was changed (docs/nokhatha.md, "Make the package").`);
  if (!existsSync(join(root, "node_modules", ".bin", "electron-builder")))
    throw new Error("This checkout has no packages yet. Run `pnpm install --frozen-lockfile`, then run this again.");
  const version = releaseVersion(root);
  const steps = packageSteps(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["package:mac"], version);
  console.log(`Node ${process.version.slice(1)}, pnpm ${needed.pnpm} and Go are ready. This makes Nokhatha ${version}.`);
  if (args.includes("--check")) return;
  for (const step of steps) {
    console.log(`\n> ${step}`);
    runStep(root, step, version);
  }
  const app = join(root, "dist", "nokhatha", "mac-universal", "Nokhatha.app");
  const wrong = await bundleProblems(readBundle(app), version);
  if (wrong.length > 0) throw new Error(`${app} is not the package it should be, so do not open it.\n${wrong.join("\n")}`);
  console.log(`\nMade ${app}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[nokhatha] ${error.message}`);
    process.exitCode = 1;
  });
}
