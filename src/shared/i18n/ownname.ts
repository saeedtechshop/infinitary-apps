/**
 * Nokhatha's name, and the catalog's words under it (../ownPackage.ts). It
 * sits beside said.ts, which the message scripts load outside the app, so
 * that module reaches nothing outside this folder.
 */
// i18n-exempt: an app's own name
export const OWN_NAME = "Nokhatha";

/** The mark its preload puts on each of its pages' documents. */
export const OWN_PACKAGE_ATTRIBUTE = "data-own-package";

/** Whether this is one of its windows' pages; false outside a page. */
export function ownPackagePage(): boolean {
  const { document } = globalThis as {
    document?: { documentElement: { hasAttribute(name: string): boolean } | null };
  };
  return document?.documentElement?.hasAttribute(OWN_PACKAGE_ATTRIBUTE) === true;
}

/**
 * The app's own words under its name, for the few a person reads as theirs:
 * the welcome, Reset and the lines it writes in its output. The catalog keeps
 * one set of words, in every language "Infinitary" is never translated, and
 * the official app reads them as they are.
 */
export function inOwnName(words: string, own: boolean = ownPackagePage()): string {
  // i18n-exempt: the two apps' own names
  return own ? words.replaceAll("Infinitary", OWN_NAME) : words;
}
