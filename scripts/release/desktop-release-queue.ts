// A draft in a separate private repository survives either computer going
// offline. GitHub is transport only: never execute a job or trust its checksum.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import { desktopAsset } from '../../src/main/desktop-releases.ts'

interface Request {
  version: string
  request: Buffer
}

interface Draft {
  tag_name: string
  draft: boolean
  body: string
  assets: { name: string; size: number; digest: string; state: string }[]
}

const prefix = 'irodori-linux-v'
const tag = (plan: Request) => prefix + plan.version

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
      timeout: 30 * 60_000,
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
    if (draft) {
      assert(
        draft.body.trim() === plan.request.toString().trim(),
        'Queued request differs from the local plan. Check the commit and platform selection.',
      )
      assert(draft.assets.length <= 1, 'Unexpected private queue assets.')
    }
    return draft
  }

  function result(plan: Request, archive: string, sha256: string) {
    const asset = find(plan)?.assets[0]
    assert(asset, 'Linux result not available yet. Keep the existing session and resume later.')
    assert(
      asset.state === 'uploaded' && asset.name === archive && asset.digest === `sha256:${sha256}`,
      'Incomplete or conflicting Linux upload. Do not replace it.',
    )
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
    enqueue(plan: Request) {
      if (!find(plan)) {
        const body = JSON.stringify({
          draft: true,
          tag_name: tag(plan),
          name: tag(plan),
          body: plan.request.toString().trim(),
        })
        gh([...api, '--method', 'POST', `${path}/releases`, '--input', '-'], undefined, body)
        assert(find(plan), 'Could not confirm the private request. Inspect the queue.')
      }
      console.log('Linux request saved in the private queue.')
    },
    send(plan: Request, dir: string, item: { archive: string; size: number; sha256: string }) {
      const draft = find(plan)
      assert(draft, 'No matching private request.')
      if (!draft.assets.length)
        gh(['release', 'upload', tag(plan), ...repository, item.archive], dir)
      assert(result(plan, item.archive, item.sha256).size === item.size, 'Wrong upload size.')
      console.log('Linux archive in private staging. Compare the digest independently on the Mac.')
    },
  }
}
