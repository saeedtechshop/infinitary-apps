#!/usr/bin/env node
// electron-builder's `mac.sign` hook for electron-builder.nokhatha.yml: this
// Mac's own local certificate, as scripts/sign-local-mac.mjs signs the dev
// app, proved under Nokhatha's own identifier. A grant macOS gives it (a
// Keychain "Always Allow", the microphone) is kept against that identifier
// and certificate, so it outlives every rebuild and is never the dev app's or
// the official app's (docs/nokhatha.md, "What macOS asks again").
import { OWN_PACKAGE } from "../src/shared/ownPackage.ts";
import { designatedRequirement } from "./local-codesign.mjs";
import { signLocally } from "./sign-local-mac.mjs";

export const sign = (configuration) =>
  signLocally(configuration, (identity) =>
    designatedRequirement(identity.certificateSha1, OWN_PACKAGE.bundleId),
  );

export default sign;
