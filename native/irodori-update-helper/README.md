# Desktop update transaction

The default binary is the disposable transaction model for #226 and the Bazzite
selector research in #223. **Do not ship it.** Its only entry is `--fixture-v1`.
It makes no network requests and has no Electron integration or real installer. See
[desktop update research](../../docs/desktop-update-research.md) for the
delivery decisions.

Run `npm run verify -- --target desktop-update-helper` from the repository
root on a Unix host with Node 24, Rust 1.89+ and the locked Cargo dependencies
cached. The harness builds with `--locked --offline`. It supplies disposable
keys, a private installation, simulated process and clock observations, and
one bounded stdin/stdout conversation per invocation. The synthetic Win32
target tests the same policy, not Windows support.

## What the fixture checks

- **Stage:** Authenticate the signed offer and archive independently. Require
  the enrolled target, a forward version, freshness, space and a monotonic
  revision. Extract only four fixed text files into a reserved version
  directory. Nothing extracted is executed.
- **Switch:** `Later` keeps the candidate, not consent. Require a fresh
  `RestartAndUpdate` ticket, a successful first save and drain, and independent
  evidence of exclusive exit. Recheck both trees and atomically replace the
  `current` file under the installation lock.
- **Recover:** Reconcile the durable journal, selector, hashes and directory
  identities. Never replay a switch. Restore only after a definite launch
  failure before the data grant. Persist a separate guard before simulated
  migration; uncertain launch or interrupted migration requires manual recovery.
- **Clean up:** Retire the old tree only after a matching health receipt.
  Discard and interrupted cleanup may remove only verified inactive files.
  Unknown residue or a running copy stops cleanup. Ten successive upgrades
  are compared with clean installations, including file contents and modes.

## Apple Silicon companion

`--features mac-supervisor --bin irodori-brew` builds the private macOS
companion only. It shares the [journal envelope, ticket, phases, rollback
rule and guarded health challenge](src/lifecycle.rs) and [private control
files](src/control.rs) with the selector. It does not link the simulated OS,
fixture commands, fault injection or rehearsal entry. The separate
`brew-rehearsal` example substitutes a temporary root and test dispatch.

The [private packaged trial](../../scripts/release/rehearsal/README.md)
builds `--features mac-trial --bin irodori-brew` instead. It uses the same
real dispatch and admission, but pins the `IrodoriTrial` subtree of the
account home, its local prefix and the `.BrewTrial` bundle identifier.
No runtime relocation switch or simulated dispatch is available in that binary.

- `watch` holds the native lease, observes the original process with
  `EVFILT_PROC`, and owns the durable journal, backups, exact-URL launch
  and restoration. Only the detached owner runs the approved cask operation.
- `admit` is a child of the editor. The private socket binds the peer to
  the expected helper and editor process. The grant is never a launch
  argument. A second ordinary launch cannot substitute for the candidate.
- `cleanup` retries only terminal retirement. `recover` is an independent,
  operator-initiated reconciliation, not a second installer. Neither
  accepts a path, command, package URL or verification key. Unknown state
  fails closed. Never use a fixture binary against an installation.
- The native lease covers the entire cleanup. `transaction.completed`
  survives until the exact profile lock removal is durable. `admit`,
  `cleanup` and `recover` can finish this step without replaying a switch.
  A lock without its journal or terminal proof is never cleared automatically.

See the [protocol and recovery limits](../../docs/desktop-update-research.md#private-homebrew-supervisor)
and [focused tests](../../docs/testing.md#homebrew-supervisor).
