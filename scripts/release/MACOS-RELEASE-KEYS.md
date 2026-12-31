# Mac release keys and recovery

This is the **owner-operated** alternative to [offline key custody](MACOS-BREW-DISTRIBUTION.md#trust-and-keys).
It uses the same three Ed25519 roles, public policy and signature formats.
It does not publish, install, notarize or authorize a rollout. No Irodori
user needs 1Password.

**Losing the Mac:** passphrases alone cannot restore keys. The recovery set
is three generated Login items (password fields only) **and one Document**
containing all three individually encrypted PKCS#8 keys. You also need the
original public policy digest from an independent record to verify the set.
`create` alone is not a backup. Complete `backup`, check sync on another
device and prove recovery before using the public keys.

**Trade-off:** the signing Mac is online. Malware running as the owner or
someone with full vault access could obtain both halves. A second vault in
the same account is not an independent security boundary. Keep FileVault
enabled, review the tooling and Node runtime separately from the build,
and do not run builds or agents in the signing session. Keep the offline
workflow instead if the Mac or the account cannot be trusted.

## Rehearse first

1. Make sure you can sign in **without this Mac**. Secure a printed
   [Emergency Kit](https://support.1password.com/emergency-kit/) with the
   Secret Key, access to the account password, and an independent
   [second factor](https://support.1password.com/two-factor-authentication/).
   For individual or family accounts, keep a [recovery code](https://support.1password.com/recovery-codes/)
   off-device too. It requires email access and does not turn off 2FA.
2. On Apple Silicon install [1Password CLI](https://developer.1password.com/docs/cli/get-started/)
   with `brew install 1password-cli`. Enable **Settings → Developer →
   Integrate with 1Password CLI** in the Mac app. Touch ID is optional.
   The helper checks the Homebrew `op` executable's Developer ID signature.
3. Create an **empty, unshared** vault, e.g. `Irodori Test`. Check access
   yourself. From the root of a reviewed checkout in a fresh macOS Terminal,
   use Node 24+ directly, without tracing, debug flags or `NODE_OPTIONS`.
   No npm install is needed. Run `op account list` privately and set
   `ACCOUNT_ID` to the 26-character account or user ID. Then run
   `op vault list --account "$ACCOUNT_ID"` and set `TEST_VAULT_ID` to the
   26-character ID of the empty test vault.
   Never paste the output, passphrases, keys or recovery materials into chat.

```sh
keys=scripts/release/mac-release-keys.ts
node "$keys" rehearse "$ACCOUNT_ID" "$TEST_VAULT_ID"
```

Check the IDs at each prompt. `CREATE`, `BACKUP` and `RESTORE` exercise the
actual vault, remove the temporary encrypted originals and recover to a
fresh directory. Return cancels the next operation. The tool removes local
test copies on normal completion or error. It **never deletes vault items**:
verify sync on another trusted device, then review and retire the four
`Irodori TEST` items yourself. No release signature is made.

If a rehearsal stops after `CREATE`, the three test Logins may remain
without a usable Document. Even if a Document appears, a failed read-back
does not prove recovery. Leave those items alone and use a **new empty
test vault** for a fresh rehearsal, updating `TEST_VAULT_ID`. Archived
items count as existing items. Do not run production `create` or `restore`
to continue a rehearsal. Report just the failed step, not the IDs or secrets.

## Create and back up once

Only for a **new** identity after separate approval. Use a different empty,
unshared vault (`VAULT_ID`), and the agreed positive minimum revision `FLOOR`.
Never run `create` to recover an existing identity. Run one step at a time:

```sh
node "$keys" create "$ACCOUNT_ID" "$VAULT_ID" "$FLOOR"
node scripts/release/mac-bridge-trust.ts pins "$HOME/.irodori-signing/trust"
```

Compare the two policy digests and record the full **Policy SHA-256**,
floor and named public fingerprints independently of the Mac, vault and
distribution hosts. Keep the highest signed revision, its digest, previous
identities and approved supervisor pins separately too. Set `POLICY_SHA256`
from this record, not from a download or a replacement machine.

```sh
node "$keys" backup "$ACCOUNT_ID" "$VAULT_ID" "$POLICY_SHA256"
node "$keys" check "$ACCOUNT_ID" "$VAULT_ID" "$POLICY_SHA256"
```

`backup` verifies every role before upload, creates one new Document from
a private, temporary copy of the encrypted file and reads it back byte for
byte. The copy is removed even if upload fails. `check` uses just the synced items
and your recorded digest, without opening local key files or writing keys.
Check the four items from a second trusted device; a same-Mac read-back
does not prove independent access. Keep the generated titles unchanged.
After a timeout check the vault before doing anything else. Never replace
an existing Document to resolve a mismatch.

## Prove recovery without 1Password

The Emergency Kit helps recover the **account**, not the signing keys.
Keep an independent, legible offline record of the `desktop`, `enrollment`
and `setup` Login passwords, labelled by role, in a secure place **separate**
from the encrypted backup. Never put them in a command, clipboard history,
script, screenshot or chat. Keep the original public policy record separately.

On the signing Mac choose a mounted, encrypted removable volume that
supports private file permissions. Check the volume and replace the drive
name below. Copy only the encrypted file into a **new** private directory.
If the directory already exists or any command fails, stop and inspect it;
do not overwrite the backup or rerun `create`.

```sh
BACKUP="/Volumes/YOUR_ENCRYPTED_DRIVE/Irodori Recovery"
(
  set -eu
  umask 077
  file=irodori-signing.json
  mkdir -m 700 "$BACKUP"
  cp -n "$HOME/.irodori-signing/$file" "$BACKUP/$file"
  cmp "$HOME/.irodori-signing/$file" "$BACKUP/$file"
)
```

Eject and reconnect the volume. On a trusted, disconnected Apple Silicon
Mac with Node 24+, Homebrew OpenSSL (`/opt/homebrew/bin/openssl`) and
the reviewed tools, use a fresh Terminal. Set `BACKUP` to the reconnected
directory and `POLICY_SHA256` from the **original independent record**.
Choose a new `TRUST` directory outside the backup, signing directory and
checkout. Run:

```sh
TRUST="$HOME/Irodori Release Trust"
node scripts/release/mac-release-keys.ts offline-check "$BACKUP" "$POLICY_SHA256" "$TRUST"
```

Type each separately recorded password **only** at its hidden OpenSSL
passphrase prompt, one role at a time. This does not call `op`, require
the original Mac, sign anything, or write private keys. It checks each
encrypted key, derives its public key and matches all roles and the
revision floor against the supplied policy **before** creating `TRUST`.
No network connection is needed. The command does not disconnect the Mac
or verify that your chosen volume is encrypted or physically separate.

After success, eject the backup. Independently compare the output of
`node scripts/release/mac-bridge-trust.ts pins "$TRUST"` with the original
record. Only `desktop.json`, `desktop.der`, `enrollment.der` and `setup.der`
belong in this handoff. Use this `TRUST` for the
[manual bridge build](MACOS-BREW-DISTRIBUTION.md#offline-manual-setup-bridge).
If the vault is lost, the backup's three `keys` fields remain standard
encrypted PKCS#8 PEM strings for the [offline procedure](MACOS-BREW-DISTRIBUTION.md#prove-recovery-before-signing).
The public handoff alone cannot sign or replace the lost vault.

## Sign a reviewed release

For the **manual desktop feed only**, the [Finder signer](MACOS-FEED-SIGNER.md)
can replace the typed `SIGN` challenge with an explicit native approval.
After configuring it, keep that feed on one signer. Do not mix its revision
record with separate CLI or offline signatures. The instructions below still
apply to other roles and to a Mac without the Finder signer.

Use only the verified public files in the independent `TRUST` directory.
Keep the encrypted parent directory out of all checkouts, builds and staging.
Follow the [distribution review](MACOS-BREW-DISTRIBUTION.md) unchanged.
For each signing command omit the private-key pipe or stdin redirection
and append `--1password "$ACCOUNT_ID" "$VAULT_ID" "$POLICY_SHA256"`. Example:

```sh
node scripts/release/mac-bridge-trust.ts sign "$TRUST" "$POLICY_SHA256" \
  "$RECORDS" "$VERSION" "$REVIEW_SHA256" \
  --1password "$ACCOUNT_ID" "$VAULT_ID" "$POLICY_SHA256"
```

This also applies to `desktop-feed.ts sign`, `mac-brew-enrollment.ts`,
`mac-brew-upgrade.ts`, `mac-brew-distribution.ts sign` and
`mac-brew-setup-signature.ts sign`. Without the flag they retain offline
stdin signing. No service token, automatic fallback or scheduled sign-in.
Compare the role, release, revision where applicable and exact payload
digest against the reviewed inputs. Type the displayed `SIGN` challenge
only for that operation. An [unlocked CLI session](https://developer.1password.com/docs/cli/app-integration-security/)
is not release approval. The signer checks the backup against the local
file and requests only that role's password. Reverify the signed outputs.
Publishing still needs separate approval.

## Replace a lost Mac

1. Pause releases. Follow [1Password's lost-device procedure](https://support.1password.com/lost-device/),
   deauthorize the missing device and secure the account. Replace your
   Emergency Kit if its Secret Key changed. If the Mac was unlocked or key
   exposure is plausible, **stop**: recovery does not revoke a copied key.
   Follow the [independent replacement procedure](MACOS-BREW-DISTRIBUTION.md#prove-recovery-before-signing).
2. On a clean trusted replacement, sign in, enable CLI integration and
   obtain the same reviewed tools, IDs and independent policy record.
   Run `check` first, then:

   ```sh
   node "$keys" restore "$ACCOUNT_ID" "$VAULT_ID" "$POLICY_SHA256"
   node scripts/release/mac-bridge-trust.ts pins "$HOME/.irodori-signing/trust"
   ```

3. The tool derives all three public keys and verifies the policy **before**
   creating a new private directory. It will not overwrite a working set.
   Compare the named pins and floor with your record. Recover the release
   history and last signed revision separately. Never lower the floor,
   reuse a revision, or regenerate missing keys as a shortcut.
