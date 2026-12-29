// A draft in a separate private repository survives either computer going
// offline. GitHub is transport only: never execute a job or trust its checksum.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktopAsset } from '../../src/main/desktop-releases.ts'

interface Request {
  version: string
  request: Buffer
}

interface Draft {
  id: number
  tag_name: string
  draft: boolean
  body: string
  assets: { name: string; size: number; digest: string; state: string }[]
}

interface Candidate {
  archive: string
  size: number
  sha256: string
}

const prefix = 'irodori-linux-v'
const tag = (plan: Request) => prefix + plan.version

function checkDraft(plan: Request, draft: Draft) {
  assert(
    Number.isSafeInteger(draft.id) &&
      draft.id > 0 &&
      draft.draft === true &&
      draft.tag_name === tag(plan),
    'Invalid private draft identity.',
  )
  assert(
    draft.body.trim() === plan.request.toString().trim(),
    'Queued request differs from the local plan. Check the commit and platform selection.',
  )
  assert(
    Array.isArray(draft.assets) && draft.assets.length <= 1,
    'Unexpected private queue assets.',
  )
}

function checkAsset(
  asset: Draft['assets'][number],
  archive: string,
  sha256: string,
  size?: number,
) {
  assert(
    asset.state === 'uploaded' && asset.name === archive && asset.digest === `sha256:${sha256}`,
    'Incomplete or conflicting Linux upload. Do not replace it.',
  )
  if (size !== undefined) assert(asset.size === size, 'Wrong upload size.')
}

// Keep gh diagnostics, authenticated URLs and arbitrary response bodies out
// of release reports. Only the explicit queue subcommands reach this code.
function gh(args: string[], cwd?: string, input?: string) {
  try {
    return execFileSync('gh', args, {
      cwd,
      input,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: args[0] === 'api' ? 30_000 : 30 * 60_000,
      maxBuffer: 2 * 1024 ** 2,
    })
  } catch {
    throw Error(
      'GitHub exchange failed. Check access and inspect the private queue before retrying.',
    )
  }
}

export function privateQueue() {
  const repo = process.env.IRODORI_RELEASE_QUEUE
  assert(
    repo &&
      /^VaclavKlima\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo) &&
      repo.toLowerCase() !== 'vaclavklima/irodori',
    'Set IRODORI_RELEASE_QUEUE to a separate private VaclavKlima/REPO.',
  )
  const path = `repos/${repo}`
  const repository = ['--repo', `github.com/${repo}`]
  const api = ['api', '--hostname', 'github.com']
  const info = JSON.parse(gh([...api, path]))
  assert(
    info.full_name === repo &&
      info.private === true &&
      info.visibility === 'private' &&
      info.fork === false &&
      info.archived === false &&
      info.permissions?.push === true,
    'Use a writable, private, non-fork coordination repository.',
  )

  function jobs(): Draft[] {
    const releases: Draft[] = JSON.parse(gh([...api, `${path}/releases?per_page=100`]))
    assert(Array.isArray(releases) && releases.length < 100, 'Review and retire old queue entries.')
    const tags = new Set<string>()
    for (const draft of releases) {
      assert(
        draft.draft === true && draft.tag_name.startsWith(prefix),
        'Not a dedicated draft queue.',
      )
      assert(!tags.has(draft.tag_name), 'Duplicate requests. Inspect the private queue.')
      tags.add(draft.tag_name)
    }
    return releases
  }

  function find(plan: Request) {
    const draft = jobs().find((entry) => entry.tag_name === tag(plan))
    if (draft) checkDraft(plan, draft)
    return draft
  }

  function byId(plan: Request, id: number) {
    const draft: Draft = JSON.parse(gh([...api, `${path}/releases/${id}`]))
    checkDraft(plan, draft)
    assert(draft.id === id, 'Conflicting private draft identity. Inspect the queue.')
    return draft
  }

  function hasUpload(draft: Draft, item: Candidate) {
    if (!draft.assets.length) return false
    checkAsset(draft.assets[0], item.archive, item.sha256, item.size)
    return true
  }

  // The releases list can lag a successful POST or upload. Require the exact
  // draft by ID and a unique listing. Retry missing data only, never a write.
  async function confirm(plan: Request, id: number, item?: Candidate) {
    for (const wait of [0, 250, 750, 1500, 3000]) {
      if (wait) await delay(wait)
      const direct = byId(plan, id)
      const confirmed = !item || hasUpload(direct, item)
      const listed = find(plan)
      if (!listed) continue
      assert(listed.id === id, 'Conflicting private draft identity. Inspect the queue.')
      if ((!item || hasUpload(listed, item)) && confirmed) return
    }
    throw Error('Could not confirm the write. Inspect the private draft before retrying.')
  }

  function result(plan: Request, archive: string, sha256: string) {
    const asset = find(plan)?.assets[0]
    assert(asset, 'Linux result not available yet. Keep the existing session and resume later.')
    checkAsset(asset, archive, sha256)
    return {
      size: asset.size,
      async download(destination: string) {
        gh([
          'release',
          'download',
          tag(plan),
          ...repository,
          '--pattern',
          archive,
          '--output',
          destination,
        ])
      },
    }
  }

  return {
    result,
    list() {
      const entries = jobs()
      if (!entries.length) console.log('No private build requests.')
      for (const draft of entries) {
        const { version, commit, selection, schema, repository } = JSON.parse(draft.body)
        const name = basename(desktopAsset(version, 'linux').url)
        assert(
          schema === 'irodori-release-request-v1' &&
            repository === 'VaclavKlima/Irodori' &&
            draft.tag_name === prefix + version &&
            /^[a-f0-9]{40}$/.test(commit) &&
            ['linux', 'both'].includes(selection),
          'Invalid private request.',
        )
        const [asset] = draft.assets
        const uploaded =
          draft.assets.length === 1 && asset.name === name && asset.state === 'uploaded'
        const state = !draft.assets.length
          ? 'pending'
          : uploaded
            ? 'uploaded, review required'
            : 'inspect incomplete upload'
        console.log(`${version} · ${commit} · ${selection} · Linux ${state}`)
      }
    },
    async enqueue(plan: Request) {
      if (!find(plan)) {
        const body = JSON.stringify({
          draft: true,
          tag_name: tag(plan),
          name: tag(plan),
          body: plan.request.toString().trim(),
        })
        const created: Draft = JSON.parse(
          gh([...api, '--method', 'POST', `${path}/releases`, '--input', '-'], undefined, body),
        )
        checkDraft(plan, created)
        await confirm(plan, created.id)
      }
      console.log('Linux request saved in the private queue.')
    },
    async send(plan: Request, dir: string, item: Candidate) {
      const draft = find(plan)
      assert(draft, 'No matching private request.')
      // On an operator retry the listing may still show an empty draft.
      if (!hasUpload(draft, item) && !hasUpload(byId(plan, draft.id), item))
        gh(['release', 'upload', tag(plan), ...repository, item.archive], dir)
      await confirm(plan, draft.id, item)
      console.log('Linux archive in private staging. Compare the digest independently on the Mac.')
    },
  }
}
