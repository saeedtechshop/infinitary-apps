import { hasOwnPackageStamp, inOwnName } from "@shared/ownPackage";
import { app } from "electron";
import { readPackageJsonAt } from "./userDataDir";

let own: boolean | undefined;

/**
 * Whether this program is Nokhatha, this fork's own package
 * (src/shared/ownPackage.ts), read once from its own package.json. What it
 * says and does at its start is ./ownPackageStart.ts's.
 */
export function ownPackage(): boolean {
  // No `app` outside Electron, as in a unit test of a module that says a name.
  own ??= app?.isPackaged === true && hasOwnPackageStamp(readPackageJsonAt(app.getAppPath()));
  return own;
}

/** The app's own words as this program says them (`inOwnName`). */
export function saidByApp(words: string): string {
  return inOwnName(words, ownPackage());
}
