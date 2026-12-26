# Private Homebrew editor trial

**Preparation is not permission to launch.** This is an offline handoff for
[Mac qualification](https://github.com/VaclavKlima/Irodori/issues/251), not
an installer for users. Never publish the handoff, tap, ZIPs, feeds or keys.
Use a fresh disposable **Standard** account on an Apple Silicon Mac with
macOS 27, local APFS, normal Gatekeeper and the Xcode command line tools.
No administrator access, Homebrew setup, account sign-in or real photos are
needed in that account. The private prefix is a Homebrew Tier 3 configuration.

## Prepare without launching

From the integrated 0.3.13 checkout with [native prerequisites](../../docs/install.md#native-prerequisites),
Python 3.12, Node 24, cached npm/Electron and locked Cargo inputs, local
Homebrew tag `7.0.18` and at least 12 GiB free after setup:

```sh
python3.12 scripts/release/linux-sources.py artifacts/desktop-distribution-inputs
node scripts/release/mac-brew-trial.ts
```

Leave all update build variables unset. Do not run another build or verification
at the same time. Record the printed `artifacts/brew-trial-*/IrodoriTrial.tar`
path, SHA-256 and **earliest** expiration. Both transitions must finish within
seven days. Rebuild with new keys if expired. Rebuild normally before using
`out/` again; a trial build is not a development or public package.

- The [builder](mac-brew-trial.ts) reads the pinned Homebrew Git objects
  without copying the checkout, taps or configuration. It downloads Homebrew's
  signed macOS API catalog and the pinned arm64 Ruby 4.0.10 bottle via HTTPS.
  The editor transfers **local** ZIPs, not GitHub assets. The two disposable
  Ed25519 signers stay in memory. Compare the handoff digest over an independent
  trusted channel before running anything from it.
- The three synthetic versions `0.251.1 → 0.251.2 → 0.251.3` are independently
  packaged from the same sources, with real cumulative offline notes plus
  clearly marked trial entries. They do not represent releases or migrations.
  Each uses `io.github.vaclavklima.Irodori.BrewTrial`, the original main entry,
  and the same pinned standalone owner and native companion. The [private
  wrapper](mac-brew-trial-package.py) shares the release seal and extraction
  audits; the public wrapper rejects the private identity.
- The editor expects the account's exact `~/IrodoriTrial` tree. It redirects
  the profile **before** the single-instance lock, rejects profile switches
  and runs no public update transport. Only the exact next signed announcement
  and ZIP are available; the last version sees the same final announcement
  and no forward build. Registration and restart still require explicit user
  actions. The [operator](mac-brew-trial-operator.ts) does not launch an editor,
  enroll it, approve a prompt or issue upgrades.

## Operator handoff — only after separate approval

1. Arrange a private transfer of **only** the newly verified tar. Before
   extraction require `~/IrodoriTrial` to be absent, even as a dangling link.
   Allow at least 13 GiB free with the tar already on disk. Set `archive` to
   its absolute path and `expected` to the independently recorded digest.
   Run as the active Standard user. Stop at any error.

   ```sh
   set -eu
   umask 077
   cd "$HOME"
   test ! -e IrodoriTrial && test ! -L IrodoriTrial || exit 1
   printf '%s  %s\n' "$expected" "$archive" | /usr/bin/shasum -a 256 -c -
   /usr/bin/tar -xf "$archive" -C "$HOME"
   cd "$HOME/IrodoriTrial"
   trial() {
     /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$HOME" \
       "./Library/Application Support/Irodori/homebrew-supervisor/node" operator.mjs "$1"
   }
   trial check
   ```

2. Review the identities and `inputs/0.251.*/Casks/irodori.rb` recipes. Only
   if you approve the isolated `vaclavklima/irodori/irodori` cask, run
   `trial setup-trusted-cask` once. It creates a new local prefix and private
   trust file, installs the first cached ZIP, checks the receipt, strict seal,
   supervisor, inventory and quarantine and stages the second recipe. Keep
   the initial `setup-cache` separate from managed downloads. **Stop before
   opening** unless the attended session is approved and the checks pass.
3. Open only `~/IrodoriTrial/Applications/Irodori (Homebrew)/Irodori.app`
   by its exact path. Record initial OS prompts separately; any initial
   decision belongs to the operator. Check the version and choose **Irodori
   → Homebrew registration… → Register this copy**. Open only the supplied
   `~/IrodoriTrial/Photos` folder. View both photos; select only `sony-zv1.ARW`
   in Editor. Set preview to SDR, change exposure, change contrast, create
   one named checkpoint, undo the contrast change and verify Redo is available.
   Let saves finish. Quit normally, run `trial baseline` and reopen that same
   path. This setup quit must not install anything.
4. If needed, use **About Irodori → Check for updates** to refresh the offer
   after registration. Click **Update & restart** once. Leave the app in front
   and idle. Record click-to-ready time, any prompts, executable path, version,
   automatic reopening, restored RAW selection, SDR, edits, checkpoint and
   Undo/Redo availability. Confirm **What’s new** opens once and stays open
   across an app switch. Dismiss it deliberately. Do not change edits.
5. After the first successful relaunch, while 0.251.2 is still open, run
   `trial next` in Terminal. It checks the completed transaction and stages
   the last local recipe. This simulates a tap refresh, **not** a restart or
   a second consent. Manually check for updates, repeat step 4, then check
   that 0.251.3 offers no newer version. Quit normally and run `trial report`.
   It compares the closed catalog, workspace, history, cursors, checkpoint
   and preference evidence to the baseline and checks the originals. Record
   the observed results separately; the report cannot establish the prompts,
   focus or click count.

**Stop on unexpected prompts, repeat approval, unverified paths, extra clicks,
timeouts or ambiguity.** Do not remove quarantine, change security settings,
use `sudo`, run another upgrade, reopen an older editor or remove recovery
files. Save any open work. Preserve both trees, profile, logs and journal for
[manual review](../../docs/desktop-update-research.md#private-homebrew-supervisor).
The inventory compares contents, types, link targets and executable status;
quarantine is required on all non-links. This is not a production publisher
or runtime audit, network isolation, or proof of HTTPS delivery.

After review, quit all trial processes. Verify only the known trial files
are present, record retained sizes and free space, and remove the disposable
account's trial tree and the exact transferred and build archives. Never
delete a user profile, normal prefix, manual copy or unrelated shared file.

## Disk rehearsal — December 20, 2026

Apple M4 Pro, macOS 27.2.1 (26B131), APFS, Gatekeeper enabled. A disposable
disk harness used the extracted kit's tagged Homebrew 7.0.18, portable
Ruby 4.0.10, local catalog, signed recipes, ZIPs and supervisor pins. The
harness supplied the scratch paths and called the commands itself. The
operator's read-only `check` passed; its other commands refused this account.

| Private build |   ZIP bytes | Cached fetch | Install or upgrade |
| ------------- | ----------: | -----------: | -----------------: |
| 0.251.1       | 821,279,104 | During setup |           16.364 s |
| 0.251.2       | 821,279,139 |      1.130 s |           35.813 s |
| 0.251.3       | 821,279,154 |      1.415 s |           28.170 s |

Both transfers used the trial's streaming transport and the normal download
verifier. Each installed tree matched its 16,624-entry extracted inventory,
quarantine on non-links, arm64 identity, strict seal, supervisor admission
file and real cask receipt. These are command timings under concurrent
machine load, **not** click-to-ready measurements. No Standard-account
setup, registration, editor launch, migration or supervisor-driven restart
was attempted on these packages. The [background targets](../../docs/testing.md#homebrew-supervisor)
tested the hidden editor and the detached transaction separately (1,258
passed, 0 failed, 36 Linux-only RAW skips in 181.79 s). The final build
also remaps Rust paths and bounds the trial ZIP stream; the transfer test
and package checks passed after those changes.

## Attended trial — December 26, 2026

**Both supervised upgrades reopened the editor.** The operator confirmed
that What’s New opened automatically on both 0.251.2 and 0.251.3, with no
additional macOS security prompts after the initial Gatekeeper warning
and approval of 0.251.1. Gatekeeper stayed enabled. This was a fresh kit
from `9ba6a20` built in the Standard account on the same M4 Pro, macOS
27.2.1 (26B131), APFS, with private Homebrew 7.0.18. It did not reuse the
December 20 archives or keys.

- `trial check` and `trial setup-trusted-cask` passed. The first registration
  attempt left no marker. Repeating registration and keeping the editor in
  front succeeded; the reason for the first result is unknown. Ordinary
  quit left 0.251.1 installed. `trial baseline` passed before reopening.
- 0.251.1 → 0.251.2 and, after `trial next`, 0.251.2 → 0.251.3 used signed
  local ZIPs. Each new process ran at the exact trial path with the expected
  arm64 code hash. The installed seal, 16,624-entry inventory, quarantine
  on non-links, cask receipt and tap commit matched. Registration and the
  successful launch marker advanced after health. Neither attempt left a
  pending ZIP, shortcut, backup, guard, journal or install lock. The final
  signed revision contained only 0.251.3, so there was no newer build.
- After normal quit, `trial report` matched the baseline. Both originals,
  the edit history and the `Before update` checkpoint had unchanged hashes.
  The editor retained only `sony-zv1.ARW` as the active selection, SDR,
  Exposure +0.50 and Contrast 0. The RAW history cursor was at index 1 of
  three snapshots, with Contrast +20 available to redo. SQLite `quick_check`
  returned `ok` for both the catalog (34) and folder settings (22).
- Before teardown, `du -sk` measured 5,243,312 KiB in the trial tree,
  including 2,441,088 KiB of inputs and 802,880 KiB of initial setup cache.
  These were not pending update downloads. The separate build tar occupied
  2,598,332 KiB. Both the tar and the disposable installation were removed
  from the Standard account after verification. Free space increased by
  2.48 GiB and 5.01 GiB respectively.

We did not time the restarts or confirm whether What’s New stayed open
across app switching. The local recipe refresh, disposable keys and unchanged
storage formats do not qualify production HTTPS delivery, publisher trust,
migration or rollback. [Mac release qualification](https://github.com/VaclavKlima/Irodori/issues/224)
remains open.
