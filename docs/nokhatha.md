# Nokhatha, this fork's own package

Nokhatha is this fork's own Mac package of Infinitary, for one person's daily use in place of the official app.
It opens the official app's data folder, `<appData>/infinitary`, so the person's projects, tasks and sign-ins are there at once.
Only one of the two apps is ever open on it.

`electron-builder.nokhatha.yml` is the overlay that makes it: its own name, its own identifier `local.nokhatha`, its own icon, and the stamp `infinitaryOwnPackage` in the packaged `package.json`.
It carries no development stamp, so it is the release flavor (`src/main/userDataDir.ts`) and every folder and saved-secret name is the official app's.
What it does its own way reads that stamp through `ownPackage()` (`src/main/ownPackage.ts`) or `HostAppInfo.ownPackage`; without the stamp, as in every official package and in `pnpm dev`, nothing changes.

## Make the package

```
pnpm install --frozen-lockfile
pnpm package:nokhatha
```

The app is then `dist/nokhatha/mac-universal/Nokhatha.app`.
The command installs nothing: copy that app to `/Applications` while Nokhatha is closed.

It needs Node 24, the pnpm `package.json` pins, and Go at the version of `tailscale-helper/go.mod` or newer.
It checks them first, names each one that is missing or of another version, and then builds nothing.
It changes no installed version.
`node scripts/package-nokhatha.mjs --check` does that check alone.
On a Mac whose own Node is another version, `nix shell nixpkgs#nodejs_24 --command pnpm package:nokhatha` gives the command Node 24 for that one run.

`scripts/package-nokhatha.mjs` takes its steps from the `package:mac` line of `package.json` and exchanges the overlay, so a step upstream adds there is in Nokhatha too; it stops when that line no longer has the pieces it exchanges.
The version is the newest release tag behind the commit.
This fork holds no tags of its own, so fetch the upstream project's tags into the working copy first (`git fetch https://github.com/infinitary-labs/infinitary-apps.git --tags`).
Last, it reads the made bundle back and refuses one with another identifier, name or version, with no stamp, or with a development stamp.

It signs with this Mac's own certificate, `Infinitary Local Dev`, exactly as `pnpm package:mac` does, so it reaches the signing keychain and the user's keychain search list (`docs/local-code-signing.md`).
`scripts/sign-nokhatha-mac.mjs` is its signing hook and proves the signature under Nokhatha's identifier.
It runs under Hardened Runtime (`hardenedRuntime: true` in `electron-builder.nokhatha.yml`).
`packaging/nokhatha/entitlements.plist` adds `com.apple.security.cs.disable-library-validation` to the release's two entitlements, because a local certificate has no Apple team and library validation would refuse the Electron Framework, so the app would exit at launch.

## One app at a time

Chromium's single-instance lock is a file inside the data folder, so it holds between two bundles with different identifiers.
The second of the two to start is refused the folder.
Three things the lock cannot do are Nokhatha's own (`src/main/ownPackageStart.ts`):

- **It looks before it opens.**
  Nokhatha does not start while the official app's window or its run with no window has the folder, while launchd holds the official app's job (`com.getinfinitary.infinitary.run`), or while that job is set to start at login or at boot.
  While launchd holds that job, it starts the official app's run again about ten seconds after each end, and that run would take the folder as soon as Nokhatha let it go.
  One box says which of these it found and what to do.
  Where macOS cannot name the program that holds the folder, the box names both apps.
  While the box is open, a stop signal or a quit request, a log out's included, ends Nokhatha at once.
  Nokhatha only asks launchd, and never changes the official app's job.
- **It says why the official app did not open.**
  The official app ends without a word when the lock refuses it, so Nokhatha says it over its own window.
- **It sets up no background of its own.**
  Nokhatha's first mate runs in its window: `workContext` gives it no service manager, and it refuses `run`, `work`, `start-at-boot` and `reset`.
  Two apps that each keep a launchd job on one folder would take it from each other.

So the first mate and crew work while Nokhatha is open, and closing its window leaves it working in the Dock.
Quitting it ends them, and launchd does not start it again after a crash.
Start at login is Nokhatha's own login item, which macOS keeps by the bundle's identifier.
The official app's is its launchd job, or a login item of its own where it could not set that job up, which macOS shows to no other app.
So turn Start at login off in the official app before turning it on here; with both on, the folder's lock still lets only one of them run, and Nokhatha says which.

## Updates

Nokhatha has no updater: `createElectronHost` gives it no macOS update driver, and Settings says that it is updated by building it again.
No control of it leads to the official app's downloads: the Version row has no button, the app menu and command search have no Check for updates, and the core opens no releases page.
It asks no release feed, names no release as its own, and leaves the official app's release notes record as it is.
The official updater replaces the bundle it runs from and the cask of its own name, so it never reaches Nokhatha.
A computer that Nokhatha sets up gets the published release of the same version, never a copy of Nokhatha.

## Reset

Reset in Settings → General, and on the screen shown when Nokhatha cannot open, works as `docs/reset.md` says, on the one folder both apps keep.
So it erases the official app's projects, tasks, sign-ins and settings too, and the question says so before the person confirms.
It also clears what that page lists outside the folder under the official app's names, such as its preferences, caches and logs.
It erases `before-nokhatha/` with the folder, so no copy to go back to stays.
Nokhatha's own macOS preference and saved window files, named `local.nokhatha`, stay.

## The copy to go back to

Before Nokhatha first opens the record, and again before a build that would change how the record is saved, it keeps a copy in `before-nokhatha/` inside the data folder.
It is `keepRecordBeforeSourceRun`, the copy a run from source keeps (`docs/saved-data-compatibility.md`, "A run from source"), in a folder of its own, so the copy of an earlier `pnpm dev` never stands in for it.
When the copy cannot be kept, Nokhatha says so and does not open the record.

This fork adds no database migration and changes no saved format, so the official release it is built from opens the folder after it: quit Nokhatha, then open the official app.
That release knows no Forgejo: it reads a Forgejo project as a plain Git host, so a merge there pushes to the project's main branch and reads no checks (`docs/saved-data-compatibility.md`, "Forgejo projects").
A build from a newer release can move the record past what an older official app opens.
Then quit both apps, and in the data folder delete the files ending in `-wal` and `-shm` beside `firstmate.db` and `knowledge/knowledge.db`, copy the files of `before-nokhatha/` over the ones there, and open the older app.
Work done since that copy is not in it.

The other way round needs care too: a newer official release that opens the folder can move the record past what Nokhatha opens, and Nokhatha then says so and opens nothing.
Build Nokhatha from that release first.

## What macOS asks again

macOS keeps a permission against the app's identifier and signature, so what it gave the official app does not carry over.
The grants Nokhatha gets outlive a rebuild, because its signature names the certificate and not the build.

- **Notifications, the microphone, the local network, other apps' data and Start at login** are asked for again, or turned on again, once.
- **Protected Secrets** are Keychain items the official app made (`src/main/host/nativeSecrets.ts`), so macOS asks for the login password the first time Nokhatha reads one.
  A person who keeps no Secrets is never asked.
- **The Claude sign-in** stays: it is read from the account's own folder, or through Apple's `security` tool (`src/main/host/claudeKeychainTool.ts`), which does not look at the app's identity.
  Only the native fallback reader can make macOS ask.
- **GitHub and other project hosts** stay: their sign-ins are files in the data folder (`src/core/forge/`, `docs/forge.md`).

## Its name and icon

The bundle, the menu, the Dock and the window's title say Nokhatha.
So do the welcome, the Reset path and the lines it writes in its output: each takes the catalog's words under Nokhatha's name (`inOwnName`, `src/shared/i18n/ownname.ts`).
Reset's warning about the official app is a catalog message, in every language.
Its own sentences are English and outside the shared catalog (`src/main/ownPackageStart.ts`, `src/shared/ownPackage.ts`).
The other translated texts of the app still say Infinitary, and its pages still show the official mark.

The icon's art is `packaging/nokhatha/icon.svg`, a full 824 px square; the render adds the rounded body and the margin.
To change it, replace that file and run:

```
pnpm exec electron scripts/render-nokhatha-icon.mjs
```

## On a new upstream release

Move this fork's commits onto the new release tag, then run the tests that hold this page:

```
pnpm exec vitest run nokhatha-package ownPackage
pnpm build
pnpm exec playwright test tests/e2e/nokhatha.spec.ts --no-deps
```

The journeys open both apps on a throwaway home.
To prove them against an official release's own code, build that release's tag in another folder and name it in `INFINITARY_E2E_OFFICIAL_BUILD`.
