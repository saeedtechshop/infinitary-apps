import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { OWN_PACKAGE_COPY_DIR, OWN_PACKAGE_UPDATES } from "@shared/ownPackage";
import { checksUpdates } from "@shared/update";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { DATABASE_VERSION, openDatabase, readDatabaseSnapshot } from "./storage/db";
import { recordPersistedFormat } from "./storage/savedDataCompatibility";
import { keepRecordBeforeSourceRun, SOURCE_RUN_COPY_DIR } from "./storage/sourceRunCopy";
import { createInstalledUpdateChecker } from "./update/updateChecker";

/** What the core does its own way in Nokhatha, this fork's own package (docs/nokhatha.md). */

describe("the copy Nokhatha keeps before it opens the record", () => {
  const keep = (dir: string) => keepRecordBeforeSourceRun(dir, copyFileSync, OWN_PACKAGE_COPY_DIR);
  const version = (folder: string) =>
    readDatabaseSnapshot(
      join(folder, "firstmate.db"),
      (db) =>
        (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v,
    );

  it("is its own, though an earlier pnpm dev kept one", () => {
    const dir = scratchDir("nokhatha-test-copy-");
    openDatabase(dir).close();
    recordPersistedFormat(dir);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBe(join(dir, SOURCE_RUN_COPY_DIR));
    expect(keep(dir)).toBe(join(dir, OWN_PACKAGE_COPY_DIR));
    // One is enough while nothing about how the record is saved changes.
    expect(keep(dir)).toBeNull();
  });

  it("is kept again before a build that changes how the record is saved", () => {
    const dir = scratchDir("nokhatha-test-copy-older-");
    openDatabase(dir, DATABASE_VERSION - 1).close();
    recordPersistedFormat(dir);
    const kept = keep(dir) as string;
    expect(version(kept)).toBe(DATABASE_VERSION - 1);
    expect(keep(dir)).toBe(kept);
    openDatabase(dir).close();
    expect(keep(dir)).toBeNull();
    expect(version(kept)).toBe(DATABASE_VERSION - 1);
  });

  it("throws when the disk cannot hold it, leaving no half copy to mistake for one", () => {
    const dir = scratchDir("nokhatha-test-copy-full-");
    openDatabase(dir).close();
    const full = () => {
      throw new Error("ENOSPC: no space left on device");
    };
    expect(() => keepRecordBeforeSourceRun(dir, full, OWN_PACKAGE_COPY_DIR)).toThrow("ENOSPC");
    expect(existsSync(join(dir, OWN_PACKAGE_COPY_DIR))).toBe(false);
    expect(readdirSync(dir)).toContain("firstmate.db");
  });
});

describe("updates in Nokhatha", () => {
  it("leads to no releases page, whatever asks", async () => {
    const opened: string[] = [];
    const checkerFor = (ownPackage: boolean) =>
      createInstalledUpdateChecker({
        app: {
          version: "0.8.19",
          packaged: true,
          userDataDir: scratchDir("nokhatha-test-releases-"),
          platform: "darwin",
          ownPackage,
        },
        openExternal: (url) => void opened.push(url),
        env: {},
        // An official copy whose installation is unconfirmed keeps the page as its way on.
        macDriver: { installation: { kind: "unknown" } } as never,
      });
    const own = checkerFor(true);
    expect(await own.getStatus()).toMatchObject({ releaseUrl: null });
    await own.openReleasePage();
    expect(opened).toEqual([]);

    const official = checkerFor(false);
    const { releaseUrl } = await official.getStatus();
    expect(releaseUrl).toContain("https://");
    await official.openReleasePage();
    expect(opened).toEqual([releaseUrl]);
  });

  it("offers no official release, installs none, and asks no feed", async () => {
    const asked: string[] = [];
    const updates = createInstalledUpdateChecker({
      app: {
        version: "0.8.19",
        packaged: true,
        userDataDir: scratchDir("nokhatha-test-updates-"),
        platform: "darwin",
        ownPackage: true,
      },
      openExternal: () => {},
      env: {},
      fetchImpl: async (input) => {
        asked.push(String(input));
        throw new Error("no feed is asked");
      },
    });
    for (const status of [await updates.getStatus(), await updates.checkNow()]) {
      expect(status).toMatchObject({
        currentVersion: "0.8.19",
        latestVersion: null,
        updateAvailable: false,
        upgradeCommand: "",
        problem: OWN_PACKAGE_UPDATES,
      });
      expect(checksUpdates(status)).toBe(false);
    }
    expect(await updates.install()).toEqual({
      ok: false,
      problem: OWN_PACKAGE_UPDATES,
    });
    expect(asked).toEqual([]);
  });
});
