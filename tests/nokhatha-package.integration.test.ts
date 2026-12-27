import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type MadeBundle,
  neededTools,
  readBundle,
  releaseVersion,
  toolOutput,
} from "../scripts/package-nokhatha.mjs";
import { OWN_PACKAGE } from "../src/shared/ownPackage";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 15_000 });

/**
 * The parts of Nokhatha's package that a real program answers (docs/nokhatha.md):
 * the command's own start, a made bundle read back, git's view of the saved
 * formats, and the signing hook with stand-in signing tools. Nothing here
 * packages an app, signs with a real tool or reaches a keychain.
 */

const root = join(__dirname, "..");
const script = join(root, "scripts", "package-nokhatha.mjs");

// The command itself, with tools of other versions first on its path. `--check` ends it before any
// step whatever it finds, so a mistake here could never package or sign.
it.skipIf(process.platform !== "darwin")(
  "stops before any step, with each version in its words",
  () => {
    const tools = scratchDir("nokhatha-test-tools-");
    const says = (name: string, words: string) =>
      writeFileSync(join(tools, name), `#!/bin/sh\necho "${words}"\n`, { mode: 0o755 });
    says("pnpm", "12.4.2");
    says("go", "go version go1.20 darwin/arm64");
    const result = spawnSync(process.execPath, [script, "--check"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${tools}${delimiter}/usr/bin${delimiter}/bin` },
    });
    expect(result.status).toBe(1);
    const go = neededTools(root).go;
    expect(result.stderr).toContain(
      `pnpm ${neededTools(root).pnpm} is needed. This is pnpm 12.4.2.`,
    );
    expect(result.stderr).toContain(`Go ${go} or newer is needed. This is Go 1.20.`);
    expect(result.stderr).toContain("Nothing was built, and no installed version was changed");
    expect(result.stdout).toBe("");
  },
);

it.skipIf(process.platform !== "darwin")("reads both from the bundle itself", async () => {
  const made: MadeBundle = {
    identifier: OWN_PACKAGE.bundleId,
    name: OWN_PACKAGE.name,
    displayName: OWN_PACKAGE.name,
    version: "0.8.19",
    packageJson: { version: "0.8.19", infinitaryOwnPackage: true },
  };
  const app = join(scratchDir("nokhatha-test-made-"), "Nokhatha.app");
  const resources = join(app, "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  const key = (name: string, value: string) => `<key>${name}</key><string>${value}</string>`;
  writeFileSync(
    join(app, "Contents", "Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict>${key("CFBundleIdentifier", OWN_PACKAGE.bundleId)}${key("CFBundleName", "Nokhatha")}${key("CFBundleDisplayName", "Nokhatha")}${key("CFBundleShortVersionString", "0.8.19")}</dict></plist>`,
  );
  const require = createRequire(import.meta.url);
  const builder = createRequire(require.resolve("electron-builder/package.json"));
  const asar = createRequire(builder.resolve("app-builder-lib/package.json"))("@electron/asar");
  const content = scratchDir("nokhatha-test-content-");
  writeFileSync(join(content, "package.json"), JSON.stringify(made.packageJson));
  await asar.createPackage(content, join(resources, "app.asar"));
  expect(readBundle(app)).toEqual(made);
});

/** The file that decides each saved format: a change to one is a change to what is on disk. */
const SAVED_FORMATS = [
  "src/core/storage/db.ts",
  "src/core/storage/migrations.ts",
  "src/core/storage/knowledgeStore.ts",
  "src/core/storage/savedDataCompatibility.ts",
];

describe("going back to the official app", () => {
  const tag = toolOutput(root, "git", [
    "describe",
    "--tags",
    "--abbrev=0",
    "--match",
    "v[0-9]*",
    "--exclude",
    "*-*",
    "HEAD",
  ]);

  // A build on top of a release that saves its record another way could not be gone back from.
  it.skipIf(!tag)("saves the record as the release it is built from does", () => {
    expect(releaseVersion(root)).toBe(tag?.slice(1));
    const changed = execFileSync(
      "git",
      ["-C", root, "diff", "--name-only", String(tag), "--", ...SAVED_FORMATS],
      {
        encoding: "utf8",
      },
    );
    expect(changed).toBe("");
  });
});

describe.skipIf(process.platform !== "darwin")("the signing hook", () => {
  /**
   * Run with the stand-in `security` and `codesign` of tests/local-codesign.test.ts, named by the
   * settings the signing code reads and first on the path electron-builder's signer searches.
   */
  it("signs with the local certificate and proves Nokhatha's own identifier", () => {
    const dir = scratchDir("nokhatha-test-sign-");
    const fixtures = join(root, "tests", "fixtures", "local-codesign");
    const tools = join(dir, "tools");
    mkdirSync(tools);
    for (const name of ["security", "codesign"]) {
      cpSync(join(fixtures, `${name}.sh`), join(tools, name));
      chmodSync(join(tools, name), 0o755);
    }
    execFileSync(
      "/usr/bin/openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-sha256",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=Infinitary Local Dev",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "local-codesign.cert.pem"),
      ],
      { stdio: "ignore" },
    );
    writeFileSync(join(dir, "secret"), "test-secret\n", { mode: 0o600 });
    writeFileSync(join(dir, "local-codesign.p12"), "bundle");
    const keychain = join(dir, "infinitary-local.keychain-db");
    writeFileSync(keychain, "");
    const searchList = join(dir, "search-list");
    writeFileSync(searchList, "/Users/test/Library/Keychains/login.keychain-db\n");
    writeFileSync(join(dir, "verify-count"), "0");
    const app = join(dir, "Nokhatha.app");
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    cpSync("/usr/bin/true", join(app, "Contents", "MacOS", "Nokhatha"));
    const codesignLog = join(dir, "codesign.log");
    const source = `
      const { sign } = await import(${JSON.stringify(join(root, "scripts", "sign-nokhatha-mac.mjs"))});
      await sign({ app: ${JSON.stringify(app)}, platform: "darwin", version: "43.0.0", strictVerify: false, preAutoEntitlements: false, optionsForFile: () => ({ entitlements: ${JSON.stringify(join(dir, "none.plist"))}, hardenedRuntime: false }) }, {});
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: [tools, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
        INFINITARY_LOCAL_CODESIGN_DIR: dir,
        INFINITARY_SECURITY_BIN: join(tools, "security"),
        INFINITARY_CODESIGN_BIN: join(tools, "codesign"),
        INFINITARY_FAKE_SECURITY_LOG: join(dir, "security.log"),
        INFINITARY_FAKE_CODESIGN_LOG: codesignLog,
        INFINITARY_FAKE_SEARCH_LIST: searchList,
        INFINITARY_FAKE_SECURITY_MODE: "signing",
        INFINITARY_FAKE_KEYCHAIN: keychain,
        INFINITARY_FAKE_VERIFY_COUNT: join(dir, "verify-count"),
        INFINITARY_FAKE_REQUIREMENT: 'identifier "local.nokhatha"',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const calls = readFileSync(codesignLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    const signed = calls.filter((args) => args.includes("--sign"));
    expect(signed.length).toBeGreaterThan(0);
    for (const args of signed) expect(args).toContain("Infinitary Local Dev");
    const proofs = calls.filter((args) => args.some((arg) => arg.includes("certificate leaf")));
    expect(proofs.length).toBeGreaterThan(0);
    for (const args of proofs) {
      expect(args.join(" ")).toContain('identifier "local.nokhatha" and certificate leaf');
      expect(args.join(" ")).not.toContain("com.getinfinitary");
    }
    // The person's search list is as it was.
    expect(readFileSync(searchList, "utf8")).toBe(
      "/Users/test/Library/Keychains/login.keychain-db\n",
    );
  });
});
