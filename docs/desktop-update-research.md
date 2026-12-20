# Desktop updates: architecture and release gates

**Decision:** keep installation manual for ZIP and portable downloads. For
explicitly managed Apple Silicon installs, qualify Homebrew Cask instead of
replacing a signed app bundle ourselves. Never silently adopt an existing
copy, install Homebrew, claim a user's downloads or require administrator access.
[Bazzite](https://github.com/VaclavKlima/Irodori/issues/223) has a separate
installation decision. Windows is not a supported download.

The [published 0.3.11 builds](https://github.com/VaclavKlima/Irodori/releases/tag/v0.3.11)
on both platforms predate the updater. They require a first manual upgrade.
Their release notes describe the folder-aware Console, not the experimental
updater that once used the same version locally. No live feed, production
key, public cask or in-app installation is enabled by this work.

## What is maintained

- **Release tooling** derives cumulative highlights and migration warnings
  from the [changelog](../CHANGELOG.md). Only numbered releases enter
  offline notes and the [signed v1 inventory](../scripts/release/README.md#signed-desktop-metadata-v1).
  V1 describes the exact manual packages. It cannot authorize installation.
- **Electron main** owns [discovery](desktop-integration.md#optional-update-discovery),
  freshness, trusted keys, device preferences and the highest compatible
  stable build. Checks never download packages. Only a trusted action can
  open one of the selected build's versioned GitHub links.
- **Renderer and preload** implement the [optional header action](design/update-placement.md)
  and [offline What's New](using-irodori.md#check-for-updates-and-read-release-notes).
  Release notes survive app switches. First launch without a prior version
  establishes a baseline. No renderer-supplied paths, URLs, keys or commands.
- **Verification** keeps three boundaries separate: [isolated editor tests](testing.md#desktop-updates)
  exercise the managed UI and real saves with an inert installer; the
  [offline Rust fixture](../native/irodori-update-helper/README.md) exercises
  transaction and recovery rules on disposable files; the [Homebrew probe](testing.md#homebrew-download-only)
  verifies an actual HTTPS download and a quarantined cache hit. Neither the
  probe nor the fixture ships in the editor.

## Homebrew enrollment

[Enrollment #242](https://github.com/VaclavKlima/Irodori/issues/242) registers
an **already installed** copy. It does not install Homebrew, add or trust a tap,
run `brew`, download an offer, or change the manual v1 workflow. The proposed
tap is not live. No current public package can enroll.

1. **Before a first transition**, check the exact release and [shared-folder
   warnings](install.md#before-upgrading), back up the entire folder, finish
   saving and quit the ZIP copy on all devices. Never start an older editor
   on migrated settings. Wait if the new version is older than the installed
   version, lacks compatible sources, or the destination or cask is occupied.
2. The future setup must use a reviewed Homebrew installation and the exact
   `vaclavklima/irodori/irodori` cask with an explicit per-user app directory,
   `~/Applications/Irodori (Homebrew)`. Do not adopt, move, overwrite or delete
   a manual copy. The cask and download must be authenticated **before**
   Homebrew evaluates anything. The checks here cannot secure that initial
   installation retroactively. Open the managed copy at its exact path, not
   by bundle ID. Respect all macOS approval decisions.
3. In a [separately provisioned build](../scripts/release/README.md#homebrew-registration-files),
   choose **Irodori → Homebrew registration…**. This native command is absent
   from ordinary ZIP, development and isolated-profile launches. Review the
   version and location. **Cancel** is the default. **Register this copy**
   records an opt-in for this installation only. Use the same command to
   **Forget registration** without affecting the cask or application data.

[Main](../src/main/desktop-update-brew.ts) checks the active desktop owner,
normal profile, direct Caskroom link, exact tap, explicit destination and
single app-only receipt. It compares the recipe byte for byte with signed
evidence and checks both the running process and the on-disk bundle against
the installed version’s signed code identity. A newer signed recipe may
coexist with the old identity. No Ruby is evaluated. On confirmation, the
checks run again before changing `homebrew-enrollment.json` in the profile.
That file is a local preference bound to file identities and receipt bytes,
**not a credential or permission to replace anything**.

If evidence disagrees, registration stops. Preserve the app, receipt and
profile. Investigate missing or altered files before retrying. An external
reinstall or restored profile can invalidate the binding. After independent
review and with Irodori closed, retain a copy of the old registration file
outside the profile before explicitly registering afresh. Do not repair a
receipt by hand or delete migration backups. An eventual managed upgrade must
advance the binding only after successful health checks.

## Private Homebrew handoff

[#243](https://github.com/VaclavKlima/Irodori/issues/243) connects the existing
update controls and shutdown coordinator to an **optional main-process owner**.
The public entry does not provide one. Even a provisioned build with a registered
copy and two signed identities needs a [separately approved transition](../scripts/release/README.md#homebrew-upgrade-authorization)
for the exact discovery revision and starting version.

- [The editor](../src/main/desktop-update-brew-installer.ts) checks without
  transferring anything. An explicit action stages one ZIP under the profile’s
  private `homebrew-cache/downloads`. The size, SHA-256, file identity, cask
  shortcut and quarantine must agree after offline `brew fetch`. A fresh check
  can recover a verified download, never restart consent. Unknown files or a
  pending installation lock prevent cleanup. The same-volume 6 GiB reserve is
  a qualification floor, not a measured production space bound.
- [The installation owner](../src/main/desktop-update-brew-owner.ts) locks the
  attempt and subscribes to process exit before saves. It needs both the
  attempt-specific drain receipt and independent exit, within the original
  restart deadline. It rechecks the saved revision, registration, app, receipt,
  signed transition, ZIP and quarantine around backup. Only then may Homebrew
  upgrade the named cask without quitting another app. Verify the resulting
  receipt, strict arm64 seal and quarantine even on command success. On
  uncertainty preserve evidence and stop; never retry the command blindly.

The supervisor contract is exercised in isolation. There is **no shipping
supervisor**. Production still needs an independent native process, pinned
offline Homebrew environment, protected extraction and complete inventory,
durable recovery across both app and receipt, relaunch, health and retirement.
Do not treat the TypeScript handoff as a recovery journal or ship the Rust fixture.

## Consent and recovery

The following are acceptance criteria for a **future managed installer**,
not claims about the released app.

1. Verify ownership, platform, architecture, runtime, installed version,
   revision, expiry and package identity. Require independent archive
   authentication in addition to discovery. Use the exact versioned URL,
   restrict redirects, bound bytes and time, and recheck space and trust
   before switching. Allow at most one pending package. Preserve quarantine,
   validate the full inventory, nested code, helpers and notices, and leave
   all macOS approval decisions to the operator.
2. One explicit **Update & restart** can cover a routine transfer for up
   to ten minutes. New work, user input, blur, suspend or document loss
   cancels restart. A verified download is not consent. If any intervening
   release migrates data, show every warning before download and again
   before a separate **Restart & update**. In particular, versions before
   0.3.9 cannot read upgraded edits. [Back up shared folders first](install.md#before-upgrading).
3. Require a fresh, exclusive handoff bound to this installation, offer,
   document, profile and process. Recheck the two-minute final deadline,
   active work and [confirmed saves](shutdown.md). Require both a successful
   drain receipt and independent OS evidence of exit. Ordinary quit, EOF,
   a save retry or task completion never permits replacement.
4. Journal the app and receipt before replacement. Verify the installed
   result independently of command status and relaunch the exact copy.
   Restore a verified backup only on definite failure **before** allowing
   data access. Mark that boundary before opening the catalog or writable
   settings. Never replay a switch or roll back an executable against
   possibly migrated data. Preserve ambiguous state for manual recovery.
5. Require a matching health acknowledgement after workspace restoration
   and essential helper checks. Only then retire the previous build.
   Reclaim owned staging on cancellation, failure, supersession or expiry;
   retry interrupted cleanup without touching running, unrelated or user
   files. Migration backups are not disposable installer files.

## Evidence and limits

December 2026, Apple M4 Pro, macOS 27.2.1, APFS, Gatekeeper enabled:

- [Direct bundle exchange](https://github.com/VaclavKlima/Irodori/issues/224)
  failed at Gatekeeper relaunch. The original required an explicit repair.
  [Stock Sparkle](https://github.com/VaclavKlima/Irodori/issues/230) did
  not preserve quarantine, and [Finder](https://github.com/VaclavKlima/Irodori/issues/229)
  required manual installation. None is a fallback for a failed cask update.
- [Two private editor upgrades](https://github.com/VaclavKlima/Irodori/issues/237)
  via isolated Homebrew 7.0.18 reopened automatically after one initial
  approval. Both retained quarantine on all 16,623 entries, RAW edits, five
  history snapshots, checkpoint, workspace, SDR preference and originals.
  Download event to ready: 52.183 s and 39.248 s with **local ZIPs**.
  Simulated launcher non-dispatch restored the preceding app and receipt;
  that does not prove recovery after ambiguous dispatch or data access.
- [Download qualification](https://github.com/VaclavKlima/Irodori/issues/238)
  verified the real 0.3.6 ZIP through the private cache without installing
  it. A separate benchmark reduced median full verification from 4.080 to
  2.688 s per private bundle, not per restart. The experiments used
  disposable keys and do not establish production publisher identity.
- [Handoff qualification](https://github.com/VaclavKlima/Irodori/issues/243)
  exercised one actual Homebrew 7.0.18 upgrade of inert fixtures, 1.2.3 → 1.2.4.
  The ZIP stream was local; the harness supplied registration and observed a
  separate test process exit. Both the replacement and independent APFS backup
  matched their receipts, files, modes and arm64 signatures, with quarantine on
  9/9 entries each. Neither was launched. [Regression tests](testing.md#homebrew-handoff)
  cover the running copy separately with a simulated cask operation.

[Cleanup #240](https://github.com/VaclavKlima/Irodori/issues/240) retired the
direct adapter and account-specific handoff tools. The pre-cleanup worktree
is preserved in the original local clone on `archive/desktop-update-research-240`
(`da21d08`). Inspect it with `git show archive/desktop-update-research-240:docs/desktop-update-research.md`;
do not merge it into the release branch or publish its trial builds.

**Next gate:** [Mac qualification #224](https://github.com/VaclavKlima/Irodori/issues/224#issuecomment-7875873859)
needs a reviewed first install, publisher and Homebrew trust, verified
enrollment with a real cask, newer authenticated releases, attended upgrades
from HTTPS, interruption and recovery checks, and bounded post-health
cleanup. Existing ZIPs alone do not establish any of these.
