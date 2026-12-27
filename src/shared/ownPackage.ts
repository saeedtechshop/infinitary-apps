/**
 * Nokhatha: this fork's own Mac package of Infinitary, for one person's daily
 * use in place of the official app and on the same data folder
 * (docs/nokhatha.md). `electron-builder.nokhatha.yml` stamps the packaged
 * package.json with `OWN_PACKAGE_KEY`, which is all that tells it from a
 * release: it has no development stamp, so it is the release flavor and opens
 * the release's folder under the release's saved-secret names
 * (src/shared/userDataFolders.ts). What it does its own way reads this file,
 * so the change stays small enough to make again on each upstream release.
 */
import { inOwnName, OWN_NAME, OWN_PACKAGE_ATTRIBUTE, ownPackagePage } from "./i18n/ownname.ts";

export const OWN_PACKAGE_KEY = "infinitaryOwnPackage";

export const OWN_PACKAGE = {
  /** The name a person sees: the bundle, the menu, the Dock and the window. */
  name: OWN_NAME,
  /** Its bundle id: `local.` is no one's domain, as this package never leaves the Mac that made it. */
  bundleId: "local.nokhatha",
} as const;

/** The mark main puts on each of its windows' arguments, which the preload puts on the document. */
export const OWN_PACKAGE_ARGUMENT = "--fm-own-package";
export { inOwnName, OWN_PACKAGE_ATTRIBUTE, ownPackagePage };

/**
 * Where it keeps the copy of the record to go back to: a folder of its own
 * beside `pnpm dev`'s, so a copy an earlier run from source kept never stands
 * in for the one from before this package first opened the record.
 */
export const OWN_PACKAGE_COPY_DIR = "before-nokhatha";

/** Why it offers no update, in place of the official feed's answer. */
export const OWN_PACKAGE_UPDATES =
  // i18n-exempt: one person's own package, whose words stay out of the shared catalog
  "Nokhatha is your own build of Infinitary, so it never updates itself. To move it to a newer release, build it again from that release.";

/** Whether a package.json carries the stamp; one that cannot be read carries none. */
export function hasOwnPackageStamp(readAppPackageJson: () => string): boolean {
  try {
    const parsed: unknown = JSON.parse(readAppPackageJson());
    return (
      typeof parsed === "object" && parsed !== null && Reflect.get(parsed, OWN_PACKAGE_KEY) === true
    );
  } catch {
    return false;
  }
}
