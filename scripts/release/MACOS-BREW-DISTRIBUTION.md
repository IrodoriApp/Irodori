# Mac distribution preparation

**Private, local review only.** [Staging #257](https://github.com/VaclavKlima/Irodori/issues/257)
and [setup and refresh #258](https://github.com/VaclavKlima/Irodori/issues/258)
do not enable distribution. The existing [manual ZIP](../../docs/install.md#macos-download)
and Linux download are unchanged. Mac releases through 0.3.14 cannot enroll.
Do not rebuild a public tag for deployment, publish these candidates, or add
a live tap. The [offline trial](MACOS-BREW-TRIAL.md) is a different channel.

The [publisher](mac-brew-distribution.ts) stages three separate trees. The
first two are previews of the intended GitHub repositories, **not** a single
directory to publish. The ZIP and its matching sources belong to the versioned
release, not the tap, Pages or supervisor.

| Output              | Contents                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pages/`            | Signed manual v1 feed at `updates/desktop-v1.signed`, matching signed Mac evidence in `updates/homebrew-v1.json` and the [project site](README.md#github-distribution) files                  |
| `homebrew-irodori/` | Proposed `VaclavKlima/homebrew-irodori` tree: one `Casks/irodori.rb`, retained signed identities, explicitly signed forward transitions if any, Git byte-preservation rules                   |
| `first-install/`    | Independent `first-install.signed` and the external, pinned `supervisor/` kit. No trust file, registration, installation or activation. Keep private pending distribution and license review. |

## Trust and keys

Use an offline signing host, a reviewed copy of the tooling and **three
independently generated Ed25519 key pairs**. The discovery signer describes
releases. The enrollment signer identifies the cask and code, approves
individual upgrades and signs first-install reviews. The Setup signer
authenticates the **outer installer ZIP** before any code from it runs.
None of these keys grants user consent or Apple notarization.

The owner supplies encrypted private storage outside any checkout, staging
tree, shell history, chat or CI. For example, on an offline host with
OpenSSL 3, create each key once in a **new private directory** on encrypted
storage; use distinct passphrases at the interactive prompts. Use separate
backups and verify restoration and fingerprints before use. Never put a
passphrase on the command line. In these examples `SECURE`, `TRUST`, `WORK`
and `OUT` are separate absolute paths, not secrets; `TRUST` contains only
independently reviewed public inputs. Use a shell with `pipefail`, no tracing.

```sh
set -eu -o pipefail
umask 077
mkdir "$SECURE" "$TRUST"
for role in desktop enrollment setup; do
  openssl genpkey -algorithm ED25519 -aes-256-cbc -out "$SECURE/$role.pem"
  openssl pkey -in "$SECURE/$role.pem" -pubout -outform DER -out "$TRUST/$role.der"
  shasum -a 256 "$TRUST/$role.der"
done
```

Keep the original fingerprints and highest signed revision/digest off the
distribution hosts. Compare all three fingerprints over a second trusted channel
before building or verifying. Never bootstrap trust from a tap, feed, ZIP,
or downloaded kit. Only the signing commands below consume unencrypted
PKCS#8, via stdin. Never use a rehearsal key for production.

For planned [discovery rotation](README.md#sign-verify-then-publish) use a
bridge build. Enrollment and supervisor pins are single-policy: do not
silently replace them or rotate them via the feed. Stop managed offers and
require an independently authenticated setup change for a different kit or
enrollment key. Distribute a new Setup pin independently of the downloads,
not through a signed update. On compromise stop signing and distribution,
retain evidence and require trusted out-of-band replacement. Do not lower
revision floors.

## Offline manual Setup bridge

The [transitional build #261](https://github.com/VaclavKlima/Irodori/issues/261)
is a **separate manual editor**, not the shared or trial build. Existing
downloads cannot authenticate it. A future rollout needs a new, reviewed
release **before** the first managed version. Include both in the signed
history and qualify the forward path from the bridge. Do not replace the
published 0.3.14 ZIP. The steps below are for local rehearsal only.

Use the [Mac build prerequisites](README.md#apple-silicon-download) and
the [independently reviewed public inputs](#trust-and-keys). Prepare
`desktop.json` with the [config command](README.md#provision-a-release-build).
Use the **same** policy and key set for the subsequent signed Setup.
Leave all other update variables unset. Use a verified source cache and
new build and output directories:

```sh
IRODORI_PRIVATE_SETUP_BRIDGE="$TRUST" \
  npm run package:desktop -- --mac-candidate "$WORK/bridge-build"
python3.12 -B scripts/release/mac-setup-bridge.py \
  "$WORK/bridge-build/Irodori-darwin-arm64" "$WORK/cache" "$WORK/bridge" "$TRUST"
```

Only `desktop.json`, `enrollment.der` and `setup.der` supply trust. The
build rejects reused keys and mixed channels. It embeds the public policy
in main, **not** in the renderer or preload. `out/main/setup-bridge.json`
is a packaging cross-check, not a runtime configuration file. The
[private wrapper](mac-setup-bridge.py) checks the policy before and after
the standard sealing and extraction checks. The public wrapper rejects
this channel. Rebuild normally before reusing `out/`.

**First trust decision:** independently authenticate the exact bridge ZIP
and its issuer **before opening it**. A checksum on the same release page,
the app's own claim or an ad-hoc code seal cannot establish that identity.
Stop if there is no independently authenticated reference. Confirm browser
quarantine, first-launch approval and a usable independent check with an
operator before public rollout. Never disable Gatekeeper or clear quarantine.

### Verify a later Setup download

1. In a designated test account only, use the authenticated manual bridge
   at `~/Applications/Irodori.app` with its standard profile. No managed
   installation or pending transaction may already own the profile.
2. Keep the [original Setup ZIP and signature](#authenticate-setup-before-opening)
   together, with their original names. Disable automatic browser extraction.
   Do not open the ZIP or any expanded app. Choose **Irodori → Verify Irodori
   Setup…**, select the ZIP and choose **Verify**. Canceling the picker
   does nothing. No Terminal, separate Node installation or network is needed.
3. If verification fails, **do not open Setup**. Get a fresh matching pair
   for this macOS major and check the clock. On success review the version
   and migration warnings. **Done** is the default. **Show in Finder**
   rechecks the files and profile before revealing the ZIP, not the app.
   This is a point-in-time check: verify again if either file changes or
   the review expires. It is not notarization or permission to install.
4. Only for a separately approved [first installation](#recipient-workflow-for-an-approved-private-trial),
   back up folders, quit the editor and use the exact verified ZIP. Setup
   repeats its preflight. Installation, macOS approval and manual registration
   of the **new** copy remain separate decisions.

The [main-process verifier](../../src/main/desktop-update-setup.ts) authenticates
the signature and streams the whole ZIP against its signed size and SHA-256
before inspecting any member. The system ZIP reader receives a checked
descriptor and reads six fixed, bounded metadata entries into memory. No
entry is written to disk or run. The signed release list must select a newer
compatible build. The independently signed first-install review, cask identity,
discovery digest, runtime pins, validity window and embedded policy must all
agree. Only the normal revision, digest and expiry barrier can advance, not
the launch marker, opt-out, skip or registration. No online check starts.
This does not test the installed Homebrew runtime or guarantee the package
will install; those checks belong to Setup.

## Prepare one shared candidate

Use the [Apple Silicon prerequisites](README.md#apple-silicon-download),
Node 24+, Python 3.12, Xcode tools, cached locked Rust dependencies and a
clean, independently reviewed source tree. Use an assigned, newer stable
`VERSION`, a complete changelog and matching source links. For a rehearsal
use a disposable **copy** of the source tree, disposable keys and synthetic
version and notes, not an actual tag. Never use `0.251.1`–`0.251.3`.
`FLOOR` is the minimum trusted revision for this build; `REVISION` is
the new signing revision, strictly above the last signed one and at least
`FLOOR`. Leave all unrelated update variables unset.

```sh
mkdir "$WORK"
node scripts/release/desktop-feed.ts config "$FLOOR" "$TRUST/desktop.der" "$TRUST/desktop.json"
node scripts/release/mac-brew-supervisor.ts "$TRUST/desktop.json" "$TRUST/enrollment.der" "$WORK/kit"
shasum -a 256 "$WORK/kit/node" "$WORK/kit/owner.mjs" "$WORK/kit/irodori-brew"
```

**Stop and review** the three binaries/scripts and hashes against the
independent build record. After approval, copy the exact reviewed
`pins.json` to a new `$TRUST/pins.json`. Do not take this file from a
recipient's kit. Reuse the approved kit across compatible builds; a changed
owner, Node or native binary needs a new provisioning decision.

```sh
python3.12 scripts/release/linux-sources.py "$WORK/cache"
IRODORI_DESKTOP_UPDATE_CONFIG="$TRUST/desktop.json" \
IRODORI_HOMEBREW_PUBLIC_KEY="$TRUST/enrollment.der" \
IRODORI_PRIVATE_BREW_SUPERVISOR="$TRUST/pins.json" \
IRODORI_PRIVATE_BREW_SHARED=1 \
  npm run package:desktop -- --mac-candidate "$WORK/build"
INPUT="$WORK/input"
python3.12 -B scripts/release/mac-brew-candidate.py "$WORK/build/Irodori-darwin-arm64" \
  "$WORK/cache" "$INPUT" "$TRUST/desktop.json" "$TRUST/pins.json"
cp -R "$WORK/kit" "$INPUT/kit"
chmod 700 "$INPUT/kit"
```

The [private wrapper](mac-brew-candidate.py) shares the ordinary package
identity, source, notice, signature and extraction checks. The public wrapper
still rejects supervisor builds. The extra build switch allows manual use
only at `~/Applications/Irodori.app` with a normal profile and no managed
state. The exact `~/Applications/Irodori (Homebrew)/Irodori.app` path still
requires supervisor admission before opening application data. A moved
copy, isolated profile, missing kit or pending transaction must not bypass
that gate. Never open a rehearsal against a real profile. Rebuild normally
before reusing `out/`.

## Sign and stage

Complete the [release checks](README.md#prepare-and-qualify) separately.
Review the exact ZIP SHA-256, arm64 CDHash, minimum macOS version, migration
floor, licensing, sources and bundle inventory. Do not infer qualification
from a checksum next to a download. For private rehearsal use local bytes
only. Keep `unpacked/Irodori.app`, the **complete** `inventory.json` with
`REVISION` and every listed archive in `INPUT`. The newest Mac entry must
be this ZIP; older manual and Linux entries stay intact. The cask currently
requires Apple Silicon and macOS 26.0. Stop on any discrepancy.

```sh
openssl pkey -in "$SECURE/desktop.pem" | node scripts/release/desktop-feed.ts sign \
  "$INPUT/inventory.json" "$TRUST/desktop.der" "$INPUT/desktop-v1.signed"
node scripts/release/desktop-feed.ts verify "$INPUT/desktop-v1.signed" "$TRUST/desktop.json" "$INPUT"
openssl pkey -in "$SECURE/enrollment.pem" | node scripts/release/mac-brew-enrollment.ts \
  "$TRUST/desktop.json" "$TRUST/enrollment.der" "$VERSION" "$ZIP_SHA256" "$ARM64_CDHASH" "$INPUT/tap"
```

For the **first** release there is no upgrade signature. For later releases
restore prior immutable `Identities/*.signed` from the last approved private
record, not from GitHub. Compare the full set before signing. For each
approved managed `FROM`, separately run the [transition signer](README.md#homebrew-upgrade-authorization)
using `$INPUT/tap`, `$INPUT` as the archives directory, and the same
enrollment key pipe. Do not copy stale `Upgrades` files. Refreshes need
a higher revision, fresh transitions and a new first-install review, even
when the ZIP is unchanged. The feed alone never authorizes a restart.

```sh
tool=scripts/release/mac-brew-distribution.ts
node "$tool" review "$TRUST" "$INPUT" "$VERSION"
```

Review the **printed record**, including the exact feed digest and expiry,
version, URL, ZIP, CDHash, inventory, keys, runtime pins and every tap path
and digest. Compare the approved source versions and migration warnings.
Set `REVIEW_SHA256` from that independent review, not an automatic pipe.

```sh
openssl pkey -in "$SECURE/enrollment.pem" | node "$tool" sign \
  "$TRUST" "$INPUT" "$VERSION" "$REVIEW_SHA256"
node "$tool" stage "$TRUST" "$INPUT" "$VERSION" "$OUT"
node "$tool" verify "$TRUST" "$INPUT" "$VERSION" "$OUT"
```

Each publisher step reconstructs the record and checks the signed inputs
again. The [inventory check](mac-brew-inventory.py) compares every ZIP
entry with the strictly signed extraction: relative path, type, link target,
executable bit and content hash. It rejects missing parents, escaping links,
case collisions and unsafe modes. The first-install signer covers the exact
record, not a command, secret or local path. `stage` requires a new output
directory and writes the signed completion file last. Discard incomplete
output; never merge it into an existing directory. `verify` only needs the
exact Mac ZIP in `INPUT`, the independent public trust set and all three
staged trees, with original private modes. It checks the archive without
extracting it and never runs downloaded code.

## First-install review

This is an operator procedure for a future approved test, **not a shipping
installer**. Use trusted tools independently of the files under review.
Finish saving, quit all copies, back up the entire photo folder and review
[shared edits](../../docs/install.md#before-upgrading) on all devices.
Supply the current manual version explicitly, or `new` only if no prior
copy or profile exists. Review copies outside the standard location manually.

```sh
node "$tool" preflight "$TRUST" "$INPUT" "$VERSION" "$OUT" "$CURRENT"
```

This repeats `verify`, then checks the console user, product OS version,
space, Gatekeeper, fixed prefix, [Homebrew runtime](#runtime-inventory),
destinations, profile locks and recorded version/revision. It prints a plan,
not consent. A newer manual app may never have opened the profile; both must
qualify and the plan includes changes since the last successful launch when
known. Review every intervening migration warning and the exact
destination. A refusal leaves the ZIP copy, settings and Homebrew untouched.
Never use a blind `brew tap`, `brew install`, `curl | sh` or a tap-wide trust
decision to bootstrap an installation.

### Runtime inventory

The [reviewed pins](../../src/main/desktop-update-brew-runtime-pins.ts)
are part of the signed first-install record. The editor and supervisor
reject a refresh with different pins. Rebuild and re-review the owner and
Setup when changing them. Do not learn new pins from the recipient’s machine.

To reproduce the inventory, export `bin/brew` and `Library/Homebrew` from
the exact pinned 7.0.18 commit into a fresh private `PREFIX`. Verify the
arm64 bottle SHA-256 against both `rubyDigest` and that commit’s
`Library/Homebrew/vendor/portable-ruby-arm64-darwin` before unpacking it in
`$PREFIX/Library/Homebrew/vendor`. Create `portable-ruby/current` there as
a relative link to `4.0.10`. With an absolute, canonical prefix, run:

```sh
/usr/bin/python3 -IB scripts/release/mac-brew-inventory.py "$PREFIX" --runtime 4.0.10
```

Compare the count and hash with `brewRuntimePins.inventory`. The check
reads the wrapper, Homebrew sources, vendored code and selected Ruby tree,
including Git-ignored files. It hashes paths, entry types, owner permission
bits, literal link targets and file contents. Group/world writes, special
files and hard-linked files are refused. The standard admin-writable `bin`
container is allowed, not an admin-writable wrapper. Inactive versioned
Ruby directories and unrelated packages are not inputs.

Setup checks before and after consent. Setup and the worker check before
probing Homebrew and again before install, fetch or upgrade. They use a
system-only PATH and decline a Homebrew-provided Git or curl that the pinned
version would probe separately. A mismatch stops the operation; **do not**
uninstall tools or reset the user's prefix. Use the manual path if no
transaction has started. Otherwise preserve the lock and follow the
[recovery rules](../../docs/desktop-update-research.md#private-homebrew-supervisor).
This is a point-in-time comparison, not a lock on a mutable prefix, an
audit of other taps, Git configuration, caches or system tools, or permission
to redistribute the runtime.

## Private Setup app

The [packager](mac-brew-setup-package.ts) builds a **separate, offline**
`Irodori Setup.app`. It does not install or open it. Build on the target
macOS major version with Swift and the pinned Homebrew installation.
In addition to the signed stage, supply the original Homebrew **signed**
catalog for this OS in `INPUT`, not a parsed cache or payload sidecar.
Use `arm64_tahoe` for 26 or `arm64_golden_gate` for 27. Use an empty
destination. For example, on macOS 27:

```sh
catalog=packages.arm64_golden_gate.jws.json
test ! -e "$INPUT/$catalog" &&
  curl -q --fail --proto '=https' --max-time 90 --max-filesize 40000000 --compressed \
    "https://formulae.brew.sh/api/internal/$catalog" -o "$INPUT/$catalog"
node scripts/release/mac-brew-setup-package.ts \
  "$TRUST" "$INPUT" "$VERSION" "$OUT" "$REVIEW_SHA256" "$WORK/setup"
```

The builder copies only named public trust files, verified stage files,
the exact Mac ZIP, catalog, independently built verifier and runtime, app
icon and notices. It embeds the approved review digest, ad-hoc signs Setup,
archives it, then verifies the extracted seal and embedded distribution.
The [installer](mac-brew-setup.ts) verifies the Homebrew JWS against the
pinned `homebrew-1` key, OS tag and a seven-day age limit. The earlier of
catalog or feed expiry limits setup. A refresh of either requires rebuilding
and rechecking the installer. This is **not Apple notarization**. Never
distribute the build tree.

### Authenticate Setup before opening

The shared packager writes `Irodori-Setup-VERSION-private.zip.review`
after rechecking the extracted seal, distribution and signed catalog.
Review the **outer** ZIP and this record independently: exact SHA-256,
byte count, version, macOS major, first-install `REVIEW_SHA256`, discovery
revision and the overlap of feed and catalog validity. Neither the trial
channel nor the manual ZIP is eligible. The [signing tool](mac-brew-setup-signature.ts)
checks the approved record and archive bytes, not the contents of the
installer. Do not automatically pipe the packager's digest to it.

On the matching OS and architecture, set `SETUP_REVIEW_SHA256` from that
separate approval. Use an independently verified checkout and Node 24+:

```sh
tool=scripts/release/mac-brew-setup-signature.ts
openssl pkey -in "$SECURE/setup.pem" | node "$tool" sign \
  "$TRUST" "$WORK/setup" "$VERSION" "$REVIEW_SHA256" "$SETUP_REVIEW_SHA256"
```

Only the exact ZIP and adjacent `.zip.signed` file travel to a private
`DOWNLOAD` directory. The latter is a 64-byte signature followed by the
canonical `irodori-setup-macos-arm64-v1` record. **Before extracting
or opening anything**, use the [trusted bridge](#verify-a-later-setup-download)
or this independent CLI check. For the CLI, separately obtain the verifier,
approved version, first-install review digest and public `TRUST` directory
(`desktop.json`, `enrollment.der`, `setup.der`). Never take these from the
download or the embedded media. Disable automatic extraction in the browser.

```sh
node scripts/release/mac-brew-setup-signature.ts verify \
  "$TRUST" "$DOWNLOAD" "$VERSION" "$REVIEW_SHA256"
```

The verifier checks the separate Setup signature before decoding, rejects
an expired record or a revision below the trusted floor, and checks the
exact file without extracting or launching it. Stop on any error or if
the archive changes afterwards. Never clear quarantine. This is a private
operator check, not an automatic Finder check or an established public
channel for delivering the verifier or publisher identity.

### Recipient workflow for an approved private trial

This section describes the **shared** candidate. For a separate Standard
account without its own `/opt/homebrew`, use only the [offline Setup trial](MACOS-BREW-TRIAL.md).
Do not grant access to another user's Homebrew installation.

1. Use only a designated Apple Silicon test account with local APFS, the
   reviewed `/opt/homebrew` 7.0.18 checkout, portable Ruby 4.0.10, Apple
   command-line tools (including `/usr/bin/python3`), Gatekeeper and enough
   space for setup, the ZIP and a 6 GiB reserve. After the operator's
   [independent verification](#authenticate-setup-before-opening), the
   Setup app itself needs no external Node or Terminal. Setup will **not**
   install Homebrew or request administrator access. Don't use a normal
   account for synthetic releases.
2. Verify the installer independently, back up shared folders and quit
   Irodori everywhere. Open **Irodori Setup** and review the current and
   offered versions, location, cask and warnings. Setup checks the normal
   `~/Applications/Irodori.app` and last successful profile launch; if it
   cannot establish a supported starting version, stop. Check any other
   manual copies separately. **Cancel** is the default. Only **Install**
   answers this review. A closed pipe, stale or partial response is not consent.
3. Setup repeats verification, takes the installation lock, creates only
   fresh managed locations and a local tap without a remote. The only trust
   entry is `vaclavklima/irodori/irodori` in the supervisor's private XDG
   configuration. It checks the recipe and cache before invoking Homebrew
   with auto-update and network transports disabled, keeping Homebrew's own
   extraction sandbox. It verifies the receipt, strict seal, supervisor
   admission, quarantine and signed inventory before retiring the setup ZIP
   from its private cache. It never writes the enrollment or launch marker.
   The manual copy is not moved, adopted or replaced.
4. On success, open **only** `~/Applications/Irodori (Homebrew)/Irodori.app`
   and respect macOS approval. Use **Irodori → Homebrew registration… →
   Register this copy** separately. If setup stops after acquiring the lock,
   keep the lock, tap, profile, cache and receipt for review. Do not retry
   blindly, remove the lock or launch a partially installed app.

## Authenticated tap refresh

For each new signed discovery revision stage both Pages files together.
Only the **registered shared build**, after selecting a compatible,
non-skipped offer, requests the second file. The endpoint is fixed and
identical across versions. It is not a Git pull, `brew update` or a request
for an archive. The bounded JSON is only a container: the [verifier](../../src/main/desktop-update-brew-feed.ts)
checks the independent signed review, target identity, exact discovery
digest and lifetime, supervisor and runtime pins, file hashes and detached
authorization from the installed identity. No stale recipe fallback for a
failed refresh. A valid discovery alone can still show manual instructions.

Only after a user action and ZIP verification does the editor recheck
registration, saved revision and tap identity, acquire the installation
lock, store the immutable identity and digest-named evidence, then atomically
rename the reconstructed cask into place. It never replaces the registered
directory, accepts arbitrary Ruby or invokes Git. The local Git HEAD stays
at the setup snapshot; the working recipe advances independently. Homebrew
may warn that this local tap has no `origin`. Do not add a remote, reset
the tap, run a separate upgrade or modify its working files. Canceling a
download after publication can leave verified metadata, not permission to
install. The offline owner rechecks evidence and the signed installed
inventory before relaunch and admission. No pending download implies restart.

## Public release gates

**Stop here.** [Mac qualification #224](https://github.com/VaclavKlima/Irodori/issues/224)
still requires the following before a public rollout:

1. Establish publisher identity and independent authentication of the first
   [manual bridge](#offline-manual-setup-bridge). Review supervisor
   redistribution, external tool and cache inputs, the private API catalog
   and concurrent changes to the runtime.
   A signed ZIP and a matching runtime inventory do not establish these.
2. Qualify the actual downloaded Setup app, native confirmation, cancellation,
   OS approval and [registration](../../docs/desktop-update-research.md#homebrew-enrollment)
   with a designated operator. Verify the published digest, permissions,
   migration warnings, conflict handling and profile preservation.
3. Qualify the two-file HTTPS service, runtime and catalog changes, concurrent
   Homebrew activity and recovery from an interrupted setup or tap refresh.
4. Test two actual forward HTTPS upgrades, restart and health, What's New,
   migration, interruption, recovery and bounded cleanup. No silent install
   on quit. No release, live service or launch is authorized by staging.

## Local evidence — December 26, 2026

Apple M4 Pro, macOS 27.2.1 (26B131), Gatekeeper enabled. Local integration
`95b5d1b` combines `57899c2` (0.3.14) and `5be5c2a` (updater and trial).
No product or lockfile version change. The normal candidate passed the
Mac wrapper; the default main bundle had no discovery pins, registration,
trial transport or supervisor. The wrapper rejected the shared candidate.

- A disposable source copy used **synthetic** `0.257.1` with local notes
  and two in-memory keys. The private wrapper checked 26 arm64 binaries
  (maximum minimum OS 26.0), the nested seal, 14,039 regular files, helper
  checksums, model, notices and sources. HEIC and native mask probes passed.
  The ZIP was 821,359,303 bytes. Revision 27, recipe, identity, supervisor,
  first-install review, stage and verification passed. Verification from a
  ZIP-only input directory also passed after the signing process exited.
- A disposable harness used the read-only plan, staged files, a new local
  tap and the verified cache in an isolated Homebrew 7.0.18 / Ruby 4.0.10
  prefix. The first attempt stopped at a nested sandbox denial before
  installation. After checking both destinations were empty and rechecking
  the inputs, the cask installed with Homebrew’s own extraction sandbox
  in 12.975 s. Receipt, CDHash, admission, non-link quarantine and installed
  inventory matched `16625:b48fa9867992d59f7abb49f5143a6306a60ebd70516719a6874736d78960341f`.
  This was **not** the host preflight, a deployed installer, a launch or
  registration. The synthetic version, signatures and URLs are not releases.
- `npm run verify` with the [supervisor targets](../../docs/testing.md#homebrew-supervisor)
  plus `desktop-update-distribution`, `heic`, `native-hdr-mask-capability`,
  `export-encoder-selection`, `saved-fit-queue`, `fit-reopen` and
  `resource-settings`: all ten stages passed, 1,322 passed, 0 failed in
  181.55 s; exit 2 for 36 [Linux-only](https://github.com/VaclavKlima/Irodori/issues/223)
  `native-raw-executable` skips. The first attempt lacked process inspection
  and used a symlinked temporary path; all five failures passed individually
  with `ps` available and a canonical temporary path before the combined
  rerun. The hidden editor checked two simulated restarts with a real Sony
  RAW, restored edits and both releases’ notes. After tightening profile
  migration and curl checks, all six distribution cases, typecheck, focused
  lint, formatting and verification of the full staged ZIP passed again.

### Private setup and refresh rehearsal

Same Mac, no public deployment. Two synthetic editor builds `0.258.1` and
`0.258.2` used disposable in-memory keys and revisions 28 and 29. Both
passed the private wrapper; the public wrapper refused both. A first
rehearsal copy with a 0755 kit was rejected; restoring 0700 passed review.

- The real setup operation with extracted media and a harness confirmation
  installed the first 821,361,903-byte ZIP in a fresh private home and prefix.
  Review took 2.501 s and the confirmed operation 22.746 s, including the
  second review, receipt, admission, seal, quarantine and signed 16,625-entry
  inventory. Cancel left the destinations empty; a repeated install was
  refused. No editor launch, registration or change to the host Homebrew.
- The signed 3,465-byte refresh authorized the 821,361,908-byte second ZIP.
  A local disk harness supplied the response streams and wrote the verified
  tap contents without a Git update. Real pinned Homebrew used the cache
  (`fetch` 0.939 s, `upgrade` 16.288 s). The directory identity remained
  stable and the new receipt, seal, quarantine, admission and 16,625-entry
  inventory matched. These are command timings, not click-to-ready timings.
- The [13-target background selection](../../docs/testing.md#homebrew-distribution-staging)
  passed all seven stages, including actual automatic refresh on a signed
  non-GUI fixture with simulated Homebrew and two hidden editor restarts
  with simulated installation. 1,299 passed, 0 failed in 159.41 s; exit 2
  for 36 Linux-only RAW skips. After tightening the setup reply and profile
  recheck, all seven distribution cases passed, the 900,953,932-byte Setup
  ZIP passed extraction and verification, and cancel and changed-profile
  refusal preserved an isolated 0.3.14 manual copy and opt-out.
  No foreground Setup UI, LaunchServices, real account or HTTPS upgrade
  was exercised. The private releases are not for use or publication.

### Setup signature and runtime rehearsal

[Local verification #260](https://github.com/VaclavKlima/Irodori/issues/260),
M4 Pro, macOS 27.2.1 (26B131), APFS, Gatekeeper enabled:

- The tagged 7.0.18 sources and verified 4.0.10 arm64 bottle produced
  5,751 entries (53,834,091 file bytes). The inventory matched an independent
  reconstruction from the Git objects and bottle, the disposable checkout
  and a read-only scan of the active host runtime. Only the disposable
  prefix ran Homebrew. It rejected a changed script, extra Ruby library
  and new `brew.env`. Changing the runtime during Setup confirmation
  stopped the install before any profile, tap or receipt was created.
- A real Swift Setup bundle carried an **inert** 1.2.4 editor and owner,
  disposable keys and the signed macOS 27 catalog. A separate verifier
  checked the 45,587,208-byte ZIP with just its signature and independent
  trust inputs before extraction. The seal, first-install digest, revision
  6 and validity interval matched. With harness confirmation, the real
  cask installation took 5.531 s including review. The 13-entry fixture,
  quarantine, receipt, admission, cache cleanup and runtime recheck passed.
  No launch or registration. The real detached owner was built and its
  pins and embedded inventory checked separately.
- `npm run verify` with `desktop-update-distribution`, `desktop-update-handoff`,
  `desktop-update-supervisor`, `desktop-update-enrollment`, `desktop-update-brew`,
  `desktop-releases` and `desktop-updates` passed all four stages in 87.77 s:
  1,263 passed, 0 failed, 36 [Linux-only RAW skips](https://github.com/VaclavKlima/Irodori/issues/223)
  (exit 2). The supervisor refusal after backup preserved the old receipt
  without starting a writer. These checks do not qualify a downloaded
  installer, a production signer or two live HTTPS upgrades.

### Offline bridge rehearsal

[Bridge #261](https://github.com/VaclavKlima/Irodori/issues/261), same Mac,
Gatekeeper enabled. A private derivative of the 0.3.14 tree used three
disposable public pins and a revision floor of 5. No version, tag, public
ZIP, installed app or Homebrew change.

- The private wrapper sealed and re-extracted the 821,354,375-byte manual
  ZIP. It checked 26 arm64 binaries (maximum minimum OS 26.0), 14,039
  regular files, helper checksums, sources and notices. Pins matched in
  main and were absent from preload and renderer. The ordinary wrapper
  refused the bridge; a different trust floor failed private packaging.
  The normal rebuild had no private menu, pins or Setup ZIP reader.
- The standalone CLI and the bridge verifier accepted the same quarantined
  45,587,097-byte Swift Setup ZIP for **synthetic** 1.2.4, revision 8,
  with an inert editor and owner and the signed macOS 27 catalog. The menu
  harness used test doubles for Electron and Finder. Cancel, Done, one
  reveal on concurrent clicks and refusal after a file swap passed.
  No visible launch, actual Finder selection, installation or registration.
- `npm run verify` with the seven [#260 targets](#setup-signature-and-runtime-rehearsal)
  plus `desktop-updates-ui`, `app-identity`, `desktop-integration` and
  `sunflower-fidelity`: 110/110 requested cases passed. Including routine
  checks, all six stages passed in 122.24 s, 1,278 passed, zero failures.
  Exit 2 for 36 [Linux-only RAW skips](https://github.com/VaclavKlima/Irodori/issues/223).
  The [first download and attended checks](#public-release-gates) are still open.
