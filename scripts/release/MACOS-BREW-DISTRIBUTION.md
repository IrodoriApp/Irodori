# Mac distribution preparation

**Private, local review only.** [#257](https://github.com/VaclavKlima/Irodori/issues/257)
does not enable distribution. The existing [manual ZIP](../../docs/install.md#macos-download)
and Linux download are unchanged. Mac releases through 0.3.14 cannot enroll.
Do not rebuild a public tag for deployment, publish these candidates, or add
a live tap. The [offline trial](MACOS-BREW-TRIAL.md) is a different channel.

The [publisher](mac-brew-distribution.ts) stages three separate trees. The
first two are previews of the intended GitHub repositories, **not** a single
directory to publish. The ZIP and its matching sources belong to the versioned
release, not the tap, Pages or supervisor.

| Output              | Contents                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pages/`            | Exact signed manual v1 feed at `updates/desktop-v1.signed` and the [project site](README.md#github-distribution) files                                                                        |
| `homebrew-irodori/` | Proposed `VaclavKlima/homebrew-irodori` tree: one `Casks/irodori.rb`, retained signed identities, explicitly signed forward transitions if any, Git byte-preservation rules                   |
| `first-install/`    | Independent `first-install.signed` and the external, pinned `supervisor/` kit. No trust file, registration, installation or activation. Keep private pending distribution and license review. |

## Trust and keys

Use an offline signing host, a reviewed copy of the tooling and **two
independently generated Ed25519 key pairs**. The discovery signer describes
releases. The enrollment signer identifies the cask and code, approves
individual upgrades and signs first-install reviews. Neither key grants
user consent. These signatures are not Apple notarization.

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
for role in desktop enrollment; do
  openssl genpkey -algorithm ED25519 -aes-256-cbc -out "$SECURE/$role.pem"
  openssl pkey -in "$SECURE/$role.pem" -pubout -outform DER -out "$TRUST/$role.der"
  shasum -a 256 "$TRUST/$role.der"
done
```

Keep the original fingerprints and highest signed revision/digest off the
distribution hosts. Compare both fingerprints over a second trusted channel
before building or verifying. Never bootstrap trust from a tap, feed, ZIP,
or downloaded kit. Only the signing commands below consume unencrypted
PKCS#8, via stdin. Never use a rehearsal key for production.

For planned [discovery rotation](README.md#sign-verify-then-publish) use a
bridge build. Enrollment and supervisor pins are single-policy: do not
silently replace them or rotate them via the feed. Stop managed offers and
require an independently authenticated setup change for a different kit or
enrollment key. On compromise stop signing and distribution, retain evidence
and require trusted out-of-band replacement. Do not lower revision floors.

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
space, Gatekeeper, fixed prefix, Homebrew revision, wrapper and Ruby pins,
destinations, profile locks and recorded version/revision. It prints a plan,
not consent. A newer manual app may never have opened the profile; both must
qualify and the plan includes changes since the last successful launch when
known. Review every intervening migration warning and the exact
destination. A refusal leaves the ZIP copy, settings and Homebrew untouched.
Never use a blind `brew tap`, `brew install`, `curl | sh` or a tap-wide trust
decision to bootstrap an installation.

**Stop here.** [Mac qualification #224](https://github.com/VaclavKlima/Irodori/issues/224)
still requires the following before a public rollout:

1. Establish publisher identity and independent distribution of trust and the
   verifier. Review supervisor redistribution, the complete Homebrew/Ruby
   runtime and private API catalog. A commit and two executable hashes alone
   do not authenticate the entire execution environment.
2. With explicit operator consent, provision only the reviewed kit and exact
   `vaclavklima/irodori/irodori` cask in fresh locations. The installer must
   revalidate all inputs at use, preserve quarantine, isolate Homebrew's cache
   and trust, retain its extraction sandbox and stop on conflicts. Verify the
   receipt, seal, supervisor admission and signed installed inventory before
   opening the exact copy. Never adopt or overwrite a manual copy or profile.
3. Keep macOS approval and [Register this copy](../../docs/desktop-update-research.md#homebrew-enrollment)
   separate. Qualify an authenticated tap refresh without executing unverified
   Ruby, replacing the registered tap directory, or relying on a user to run
   `brew update`. The offline owner deliberately disables Homebrew auto-update.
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
