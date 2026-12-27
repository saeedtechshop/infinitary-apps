import { describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ packaged: false, packageJson: "{}" }));
vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return electron.packaged;
    },
    getAppPath: () => "/app",
  },
}));
vi.mock("./userDataDir", () => ({ readPackageJsonAt: () => () => electron.packageJson }));

/** `ownPackage` reads the stamp once a program, so each program here loads it anew. */
async function said(packaged: boolean, packageJson: string): Promise<string> {
  Object.assign(electron, { packaged, packageJson });
  vi.resetModules();
  const { saidByApp } = await import("./ownPackage");
  return saidByApp("Infinitary is already open");
}

/** Which app a program says it is in its output and boxes (docs/nokhatha.md). */
describe("the name a program says as its own", () => {
  it("is Nokhatha's in its package alone", async () => {
    const stamp = JSON.stringify({ infinitaryOwnPackage: true });
    expect(await said(true, stamp)).toBe("Nokhatha is already open");
    // The official package, and pnpm dev whatever its package.json holds.
    expect(await said(true, "{}")).toBe("Infinitary is already open");
    expect(await said(false, stamp)).toBe("Infinitary is already open");
  });
});
