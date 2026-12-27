import { afterEach, describe, expect, it, vi } from "vitest";
import { inLanguage } from "./i18n/current";
import * as m from "./i18n/messages.generated";
import { CATALOG_LANGUAGES } from "./i18n/messages.generated";
import { said, wordSaid } from "./i18n/said";
import { inOwnName, OWN_PACKAGE_ATTRIBUTE, ownPackagePage } from "./ownPackage";

/**
 * The name Nokhatha's own words take (docs/nokhatha.md): the welcome and
 * Reset say it in every language, and the official app and `pnpm dev`, whose
 * pages carry no mark, read the catalog as it is.
 */

const LANGUAGES = CATALOG_LANGUAGES.filter((tag) => !tag.endsWith("-XA") && !tag.endsWith("-XB"));
const home = "Mac mini";
const WELCOME_AND_RESET = [
  () => m.shellGateHomeTitle(),
  () => m.settingsGeneralReset(),
  () => m.settingsGeneralResetDescription(),
  () => m.settingsGeneralResetDescriptionBoth({ home }),
  () => m.settingsGeneralResetQuestion(),
  () => m.settingsGeneralResetQuestionBoth({ home }),
  () => m.settingsGeneralResetDeletes(),
  () => m.settingsGeneralResetDeletesBoth(),
  () => m.resetConfirmReason(),
  () => m.resetConfirmReasonMac(),
  () => m.resetConfirmReasonBoth({ home }),
  () => m.resetConfirmReasonBothMac({ home }),
  () => m.resetCouldNotStartTitle(),
  () => m.resetCouldNotStartNext(),
  () => m.resetHeldMessage(),
  () => m.resetHeldDetail(),
];
const RESULTS = ["feedResetRemovalRemoved", "feedResetRemovalStayed"] as const;

/** A window's page, marked as Nokhatha's preload marks it or not. */
const page = (own: boolean) =>
  vi.stubGlobal("document", {
    documentElement: { hasAttribute: (name: string) => own && name === OWN_PACKAGE_ATTRIBUTE },
  });

afterEach(() => vi.unstubAllGlobals());

describe("Nokhatha's name on the welcome and the Reset path", () => {
  it.each(LANGUAGES)("is said in %s, and the official words are as they were", (language) => {
    inLanguage(language, () => {
      for (const words of WELCOME_AND_RESET) {
        const official = words();
        expect(official).toContain("Infinitary");
        expect(inOwnName(official, false)).toBe(official);
        expect(inOwnName(official, true)).toContain("Nokhatha");
        expect(inOwnName(official, true)).not.toContain("Infinitary");
      }
      // The warning names the official app, whose work the reset erases too.
      expect(m.settingsGeneralResetShared()).toContain("Infinitary");
    });
  });

  it("is what a reset's result lines say on its own pages alone", () => {
    for (const name of RESULTS) {
      expect(ownPackagePage()).toBe(false);
      page(false);
      expect(wordSaid(said(name, { name: "Studio" }))).toContain("Infinitary");
      page(true);
      expect(wordSaid(said(name, { name: "Studio" }))).toContain("Nokhatha");
      expect(wordSaid(said(name, { name: "Studio" }))).not.toContain("Infinitary");
      vi.unstubAllGlobals();
    }
  });
});
