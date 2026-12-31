import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from './ui/Controls'
import type {
  LocalAgentPreset,
  AgentPresetPage,
  AgentPresetSummary,
} from '../../../shared/agent-presets'
import type {
  EditingPreset,
  PresetPage,
  PresetQuery,
  PresetSummary,
  PresetWorkspace,
} from '../../../shared/presets'
import { isCollectionChanged } from '../../../shared/collections'
import { CollectionRefresh, currentCollectionPolicy } from '../collections/controller'
import { collectionWindow, gridLayout, revealNearest } from '../collections/layout'
import { useCollection } from '../hooks/useCollection'
import styles from './Presets.module.css'
import { PresetIcon } from './PresetIcon'
import { presetAppearanceLabel } from '../../../shared/preset-appearance'

import { groupLabel, matchesSearch } from './preset-description'

const rowHeight = 44

/** One continuous list for both inspector tabs and the transient Settings link chooser. */
export function usePresetBrowser(
  category: 'settings' | 'agent' | 'link',
  active: boolean,
  state: PresetWorkspace,
  onState: (state: PresetWorkspace) => void,
  sourceCheckPhotoId?: string | null,
) {
  const picking = category === 'link'
  const agent = category === 'agent'
  const list = useCallback(
    (query: PresetQuery) =>
      agent ? window.irodori.listAgentPresets(query) : window.irodori.listPresets(query),
    [agent],
  )
  const latest = useRef(state),
    activeRef = useRef(active)
  useLayoutEffect(() => {
    latest.current = state
    activeRef.current = active
  })
  const change = useCallback(
    (patch: Partial<PresetWorkspace>) => {
      const next = { ...latest.current, ...patch }
      latest.current = next
      onState(next)
    },
    [onState],
  )
  const [summary, setSummary] = useState<{
      page: PresetPage | AgentPresetPage
      search: string
    } | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('')
  const page = summary?.search === state.search ? summary.page : null
  const [details, setDetails] = useState<{
    preset: EditingPreset | LocalAgentPreset
    storeRevision: number
  } | null>(null)
  const currentPreset =
    details?.preset.id === state.selectedId && details.storeRevision === page?.storeRevision
      ? details.preset
      : null
  const selected = currentPreset?.kind === 'preset' ? currentPreset : null
  const agentPreset =
    currentPreset?.kind === 'agent-preset' && matchesSearch(currentPreset.name, state.search)
      ? currentPreset
      : null
  const reading = !!state.selectedId && !currentPreset
  const viewport = useRef<HTMLDivElement>(null),
    pendingFocus = useRef<string | null>(null),
    restore = useRef(true)
  const [top, setTop] = useState(0),
    [height, setHeight] = useState(160),
    [direction, setDirection] = useState<-1 | 1>(1)
  const [refresh] = useState(() => new CollectionRefresh(async () => {}))
  const stale = useCallback(
    (error: unknown) => {
      if (!isCollectionChanged(error)) return false
      void refresh.request().catch(() => {})
      return true
    },
    [refresh],
  )
  const collection = useCollection<PresetSummary | AgentPresetSummary>(stale)
  useEffect(() => {
    let current = true
    refresh.resume()
    refresh.setWork(async () => {
      const search = latest.current.search
      setLoading(true)
      setError('')
      try {
        const page = await list({
          search,
          anchorId: latest.current.anchor?.id,
        })
        if (!current || search !== latest.current.search) return
        restore.current = true
        setSummary({ page, search })
      } catch (error) {
        if (current) setError(String(error))
      } finally {
        if (current) setLoading(false)
      }
    })
    const unsubscribe = window.irodori.onLibraryEvent((event) => {
      if (agent && event.presetsChanged && latest.current.selectedId) {
        // A linked Settings revision can change independently of the Agent store.
        setDetails(null)
        void refresh.request()
      } else if (agent ? event.agentPresetsChanged : event.presetsChanged) void refresh.request()
    })
    return () => {
      current = false
      refresh.close()
      unsubscribe()
    }
  }, [agent, list, refresh])
  useEffect(() => {
    void refresh.request()
  }, [state.search, refresh])
  // Reopening a folder can change the local ID of a protected source without
  // changing the saved Agent Preset revision.
  useEffect(() => {
    let current = true
    if (!state.selectedId || !page) return
    const storeRevision = page.storeRevision
    const request = agent
      ? window.irodori.getAgentPreset(state.selectedId)
      : window.irodori.getPreset(state.selectedId)
    void request
      .then((preset) => {
        if (current) setDetails({ preset, storeRevision })
      })
      .catch((error) => {
        if (current) {
          if (String(error).includes('preset is unavailable')) change({ selectedId: null })
          else setError(String(error))
        }
      })
    return () => {
      current = false
    }
  }, [agent, state.selectedId, page, change, sourceCheckPhotoId])
  const layout = useMemo(() => gridLayout(page?.total ?? 0, 1, rowHeight), [page?.total])
  const visibleWindow = useMemo(
    () =>
      collectionWindow(
        layout,
        top,
        height,
        direction,
        currentCollectionPolicy().lookahead,
        [],
        active,
      ),
    [layout, top, height, direction, active],
  )
  useEffect(() => {
    if (!page) return
    const search = state.search,
      revision = page.storeRevision
    collection.controller.configure(`${search}:${revision}`, page.total, async (offset) => ({
      records:
        offset === 0
          ? page.presets
          : (
              await list({
                search,
                offset,
                expectedStoreRevision: revision,
              })
            ).presets,
    }))
  }, [collection.controller, page, state.search, list])
  useEffect(() => {
    collection.controller.setWindow(visibleWindow)
  }, [collection.controller, visibleWindow])
  useLayoutEffect(() => {
    if (!active || !viewport.current || !page) return
    if (restore.current) {
      const anchor = latest.current.anchor
      const index = page.anchorIndex ?? Math.min(anchor?.index ?? 0, Math.max(0, page.total - 1))
      viewport.current.scrollTop = layout.top(index) + (anchor?.inset ?? 0)
      setTop(viewport.current.scrollTop)
      restore.current = false
    }
  }, [active, page, layout])
  // A keyboard jump can cross a page boundary. Focus only after the row mounts.
  useLayoutEffect(() => {
    const id = pendingFocus.current
    if (!id) return
    const list = viewport.current
    if (!active || !list || state.selectedId !== id) {
      pendingFocus.current = null
      return
    }
    const row = list.querySelector<HTMLButtonElement>(`[data-preset-id="${id}"]`)
    if (!row) return
    pendingFocus.current = null
    row.focus({ preventScroll: true })
  })
  useLayoutEffect(() => {
    // The value review can shrink the list after selection.
    const list = viewport.current
    const row = document.activeElement
    if (list && row instanceof HTMLButtonElement && list.contains(row))
      revealNearest(list, row.offsetTop, rowHeight)
  }, [currentPreset])
  useEffect(() => {
    if (!viewport.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height > 0) setHeight(entry.contentRect.height)
    })
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [])
  function scroll(scrollTop: number) {
    setDirection(scrollTop < top ? -1 : 1)
    setTop(scrollTop)
    const index = layout.first(scrollTop),
      row = collection.records.get(index)
    if (row)
      change({
        anchor: { id: row.id, index, inset: scrollTop - layout.top(index) },
      })
  }
  async function navigate(index: number) {
    if (index < 0 || index >= (page?.total ?? 0)) return
    const origin = document.activeElement
    try {
      const row = await collection.controller.get(index)
      if (
        !row ||
        !activeRef.current ||
        latest.current.search !== state.search ||
        document.activeElement !== origin
      )
        return
      pendingFocus.current = row.id
      change({ selectedId: row.id })
      if (viewport.current) scroll(revealNearest(viewport.current, layout.top(index), rowHeight))
    } catch (error) {
      setError(String(error))
    }
  }

  const search = (
    <input
      className={styles.search}
      type="search"
      aria-label={
        agent ? 'Search agent presets' : picking ? 'Search Settings presets' : 'Search presets'
      }
      placeholder={
        agent ? 'Search agent presets' : picking ? 'Search Settings presets' : 'Search presets'
      }
      value={state.search}
      maxLength={500}
      onChange={(event) => {
        restore.current = true
        change({ search: event.target.value, anchor: null, ...(picking && { selectedId: null }) })
      }}
    />
  )
  const rows = (
    <div
      className={styles.list}
      ref={viewport}
      role="listbox"
      aria-label={agent ? 'Saved agent presets' : picking ? 'Settings presets' : 'Saved presets'}
      aria-busy={loading || collection.loading}
      tabIndex={0}
      data-cache-records={collection.records.size}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          pendingFocus.current = null
      }}
      onScroll={(event) => scroll(event.currentTarget.scrollTop)}
      onKeyDown={(event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const index =
          [...collection.records].find(([, p]) => p.id === latest.current.selectedId)?.[0] ?? -1
        void navigate(
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? (page?.total ?? 0) - 1
              : Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)),
        )
      }}
    >
      {loading && !page && <p role="status">Loading presets…</p>}
      {page?.total === 0 && !loading && (
        <p>
          {state.search
            ? 'No matching presets.'
            : agent
              ? 'No agent presets yet. Choose New… to write editing instructions.'
              : picking
                ? 'No Settings presets yet. Create one in Presets → Settings.'
                : 'No presets yet. Save edits from a photo with New…'}
        </p>
      )}
      <div style={{ height: layout.height, position: 'relative' }}>
        {visibleWindow.overscan.map((index) => {
          const row = collection.records.get(index)
          return row ? (
            <button
              type="button"
              role="option"
              aria-selected={state.selectedId === row.id}
              aria-description={presetAppearanceLabel(row.appearance)}
              title={`${row.name} · ${presetAppearanceLabel(row.appearance)}`}
              data-preset-id={row.id}
              className={styles.row}
              key={row.id}
              tabIndex={state.selectedId === row.id ? 0 : -1}
              style={{ top: layout.top(index) }}
              onClick={() => change({ selectedId: row.id })}
            >
              <PresetIcon appearance={row.appearance} />
              <div className={styles.rowText}>
                <strong>{row.name}</strong>
                <span>
                  {'groups' in row
                    ? row.groups.map(groupLabel).join(' · ')
                    : presetAppearanceLabel(row.appearance)}
                </span>
              </div>
            </button>
          ) : (
            <div
              className={styles.row}
              key={index}
              style={{ top: layout.top(index) }}
              role="status"
            >
              Loading preset…
            </div>
          )
        })}
      </div>
    </div>
  )
  const feedback = (error || collection.error) && (
    <p className={styles.error} role="alert">
      {error || collection.error}{' '}
      <Button
        onClick={() => {
          collection.controller.retry()
          void refresh.request()
        }}
      >
        Retry presets
      </Button>
    </p>
  )
  return {
    search,
    rows,
    feedback,
    change,
    viewport,
    reading,
    loading,
    agentPreset,
    selected,
    page,
    setError,
    refresh,
  }
}
