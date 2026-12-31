import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import type { Vault } from '../scripts/release/mac-release-vault'

// No external provider, account or real key directory in these tests.
export const account = 'a'.repeat(26)
export const vault = 'v'.repeat(26)
export const filename = 'irodori-signing.json'

export function fixture() {
  const passwords = new Map<string, Buffer>()
  const calls: string[][] = []
  const prompts: string[] = []
  const documents = new Map<string, Buffer>()
  const returned: Buffer[] = []
  const provider: Vault = {
    account,
    vault,
    approve: async (summary, word) => {
      prompts.push(`${summary}\n${word}`)
      return true
    },
    run(args) {
      calls.push(args)
      const [kind, command] = args
      if (kind === 'read') {
        assert.equal(command, '--no-newline')
        assert.match(
          args[2],
          /^op:\/\/v{26}\/Irodori (TEST )?(desktop|enrollment|setup) [a-f0-9]{64}\/password$/,
        )
        const key = passwords.get(args[2].split('/')[3])
        if (!key) return null
        const value = Buffer.from(key)
        returned.push(value)
        return value
      }
      assert.equal(args[args.indexOf('--vault') + 1], vault)
      if (command === 'list') {
        assert(args.includes('--include-archive'))
        assert(args.includes('--format=json'))
        return Buffer.from(JSON.stringify([...(kind === 'item' ? passwords : documents).keys()]))
      }
      if (kind === 'document' && command === 'get') {
        const item = documents.get(args[2])
        if (!item) return null
        return Buffer.from(item)
      }
      assert.equal(command, 'create')
      const title = args[args.indexOf('--title') + 1]
      if (kind === 'item') {
        assert(args.includes('--category=Login'))
        assert(args.includes('--generate-password=letters,digits,48'))
        passwords.set(title, Buffer.from(randomBytes(24).toString('hex')))
      } else {
        assert.equal(kind, 'document')
        // The real CLI does not treat Node's child-process socket as piped input.
        const path = args[2]
        assert(isAbsolute(path))
        assert.equal(basename(path), filename)
        assert.equal(statSync(dirname(path)).mode & 0o777, 0o700)
        assert.equal(statSync(path).mode & 0o777, 0o600)
        documents.set(title, readFileSync(path))
      }
      return Buffer.from('created')
    },
  }
  return { provider, calls, prompts, passwords, documents, returned }
}
