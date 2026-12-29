// Compiled into a disposable test directory only. Replace the external cask
// and LaunchServices boundaries, not process observation, the journal, APFS
// snapshots, startup admission or the real owner/installer conversation.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { dirname, join, relative, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { superviseBrew } from '../src/main/desktop-updates/homebrew/supervisor'
import { frames } from '../src/main/desktop-updates/homebrew/channel'
import { brewQuarantine } from '../src/main/desktop-updates/homebrew/installer'

const root = resolve('../../../../..')
assert.match(root, /\/irodori-supervisor-[A-Za-z0-9]{6}$/)
const home = join(root, 'home')
const prefix = join(root, 'prefix')
const profile = join(home, 'Library/Application Support/Irodori')
assert.equal(process.cwd(), join(profile, 'homebrew-supervisor'))
const bundle = join(home, 'Applications/Irodori (Homebrew)/Irodori.app')
const room = join(prefix, 'Caskroom/irodori')
const meta = join(room, '.metadata')
const receipt = join(meta, 'INSTALL_RECEIPT.json')
const plan = JSON.parse(readFileSync('case.json', 'utf8'))
const record = (line: string) => appendFileSync('events', `${line}\n`)
const quarantine = (path: string) =>
  execFileSync('/usr/bin/xattr', [
    '-w',
    'com.apple.quarantine',
    '0081;6b27b7d4;;12345678-9abc-4def-8123-456789abcdef',
    path,
  ])
const dispatch = createServer((connection) => {
  launch(connection).catch((error) => record(`editor: ${error.message}`))
})
async function launch(connection: import('node:net').Socket) {
  record('dispatch')
  if (plan.launch === 'denied') return connection.end('-1')
  if (plan.launch === 'unknown') return connection.end('0')
  if (plan.launch === 'wrong-peer') return connection.end(String(process.pid))
  const early = plan.launch === 'early-exit'
  const editor = spawn(join(bundle, 'Contents/MacOS/Irodori'), [early ? 'early-exit' : 'editor'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 12_000,
  })
  editor.stderr.on('data', (data) => record(`editor: ${String(data).trim()}`))
  editor.once('exit', (code, signal) => record(`editor exit ${code ?? signal}`))
  await once(editor, 'spawn')
  connection.end(String(editor.pid))
  const messages = frames(editor.stdout)
  const first = await messages.next()
  if (first.done) return
  if (early) {
    assert.equal(first.value.event, 'started')
    return editor.stdin.end('\n')
  }
  assert.equal(first.value.event, 'allowed')
  assert.equal(first.value?.version, '1.2.4')
  assert(existsSync('data.guard'))
  assert(existsSync('previous.app'))
  assert(existsSync('previous.receipt'))
  assert.equal(
    JSON.parse(readFileSync(join(profile, 'homebrew-enrollment.json'), 'utf8')).version,
    '1.2.3',
  )
  record('granted')
  if (plan.launch === 'lost-health') return editor.stdin.end()
  if (plan.launch === 'cleanup') writeFileSync('cleanup-0', 'unrelated', { mode: 0o600 })
  if (plan.launch === 'terminal')
    writeFileSync('transaction.completed', 'unrelated', { mode: 0o600 })
  editor.stdin.end(
    `${JSON.stringify({ event: 'healthy', grant: plan.launch === 'stale' ? '0'.repeat(32) : first.value.grant, library: true, workspace: true, helpers: plan.launch !== 'bad-health' })}\n`,
  )
  const result = await messages.next()
  if (result.value?.event === 'healthy') record('acknowledged')
}

async function run() {
  // The actual editor PID is the signed non-GUI fixture, not the test runner.
  dispatch.listen('dispatch.sock')
  await once(dispatch, 'listening')
  try {
    await superviseBrew(
      {
        home,
        prefix,
        key: plan.key,
        pid: plan.pid,
        async verifyBundle(path) {
          assert.equal(path, bundle)
          // Quarantine is real on the ZIP and refusal fixtures. The local
          // admission stand-in must not prompt the desktop for OS approval.
          if (plan.launch === 'denied' || plan.launch === 'unknown') await brewQuarantine(path)
          else assert(existsSync(join(path, 'Contents/MacOS/Irodori')))
        },
        async prepare(action, cache) {
          assert.equal(cache, join(profile, 'homebrew-cache'))
          if (plan.fault === 'lost-owner' && existsSync('transaction')) {
            const stop = createConnection('interrupt.sock')
            await once(stop, 'close')
            record('interrupted')
          }
          const execute = async () => {
            if (action === 'fetch') {
              record('fetch')
              const downloads = join(cache, 'downloads')
              const archive = join(
                downloads,
                readdirSync(downloads).find((s) => s.endsWith('.zip'))!,
              )
              quarantine(archive)
              const shortcut = join(cache, 'Cask/irodori--1.2.4.zip')
              mkdirSync(dirname(shortcut), { mode: 0o700, recursive: true })
              symlinkSync(relative(dirname(shortcut), archive), shortcut)
              return true
            }
            assert.equal(action, 'upgrade')
            assert(
              existsSync('transaction') &&
                existsSync('previous.app') &&
                existsSync('previous.receipt'),
            )
            assert.throws(() => process.kill(plan.pid, 0))
            record('upgrade')
            assert(existsSync('cask.running'))
            if (plan.fault === 'before') return false
            renameSync(bundle, join(root, 'replaced.app'))
            renameSync(join(root, 'new/Irodori.app'), bundle)
            if (plan.launch === 'denied' || plan.launch === 'unknown') quarantine(bundle)
            if (plan.fault === 'mixed') return false
            for (const dir of [room, meta]) renameSync(join(dir, '1.2.3'), join(dir, '1.2.4'))
            const tab = JSON.parse(readFileSync(receipt, 'utf8'))
            tab.source.version = '1.2.4'
            writeFileSync(receipt, JSON.stringify(tab))
            return plan.fault !== 'after'
          }
          const recheck = async () => {
            assert(!existsSync('cask.running'))
            if (action === 'upgrade' && plan.fault === 'runtime') throw Error('runtime changed')
          }
          return { recheck, execute }
        },
      },
      process.argv[2] === '--recover'
        ? 'recover'
        : process.argv[2] === '--cleanup'
          ? 'cleanup'
          : 'editor',
    )
    record('done')
  } finally {
    dispatch.close()
  }
}
run().catch((error) => {
  record(`stopped: ${error.message}`)
  process.exitCode = 1
})
