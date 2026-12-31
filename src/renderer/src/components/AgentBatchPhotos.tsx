import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CheckSquare, Square } from 'lucide-react'
import type {
  AgentBatchOutcome,
  AgentBatchPhoto,
  AgentBatchResult,
} from '../../../shared/agent-preset-batch'
import { COLLECTION_CHUNK_SIZE } from '../../../shared/collections'
import { currentCollectionPolicy } from '../collections/controller'
import { collectionWindow, gridLayout, revealNearest } from '../collections/layout'
import { isBatchTarget } from '../hooks/useAgentPresetBatch'
import { useCollection } from '../hooks/useCollection'
import { useCollectionThumbnails } from '../hooks/useCollectionThumbnails'
import { CollectionThumbnail } from './CollectionThumbnail'
import { matchesSearch } from './preset-description'
import { Button } from './ui/Controls'
import styles from './AgentBatchDialog.module.css'

type Photo = AgentBatchPhoto | AgentBatchResult
const statuses: Record<AgentBatchOutcome, string> = {
  waiting: 'Waiting',
  working: 'In progress',
  completed: 'Completed',
  unchanged: 'Unchanged',
  skipped: 'Skipped',
  conflicted: 'Conflicted',
  partial: 'Partially edited',
  failed: 'Failed',
  interrupted: 'Interrupted',
  excluded: 'Excluded',
  remaining: 'Outside sample',
}

function describe(photo: Photo) {
  if ('outcome' in photo)
    return [statuses[photo.outcome], photo.message].filter(Boolean).join(' · ')
  if (photo.completed) return 'Already completed'
  return photo.unavailable ?? 'Eligible'
}

const rowHeight = 48

export function AgentBatchPhotos({
  id,
  photos,
  sample,
}: {
  id: string
  photos: Photo[]
  sample?: { selected: Set<string>; limit: number; toggle: (id: string) => void }
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [height, setHeight] = useState(300)
  const [top, setTop] = useState(0)
  const [direction, setDirection] = useState<-1 | 1>(1)
  const filtered = useMemo(
    () => (query ? photos.filter((photo) => matchesSearch(photo.filename, query)) : photos),
    [photos, query],
  )
  const layout = useMemo(() => gridLayout(filtered.length, 1, rowHeight), [filtered.length])
  const view = useMemo(
    () =>
      collectionWindow(
        layout,
        top,
        height,
        direction,
        currentCollectionPolicy().lookahead,
        filtered.length ? [active] : [],
        true,
      ),
    [layout, top, height, direction, active, filtered.length],
  )
  const { controller, records, loading, error } = useCollection<Photo>()
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height))
    observer.observe(viewport.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    controller.configure(id + ':' + query, filtered.length, async (offset) => ({
      records: filtered.slice(offset, offset + COLLECTION_CHUNK_SIZE),
    }))
  }, [controller, id, filtered, query])
  useEffect(() => controller.setWindow(view), [controller, view])
  useCollectionThumbnails(records, view, (photo) =>
    'thumbnailUrl' in photo ? photo.thumbnailUrl : undefined,
  )

  const current = filtered[active]
  function canToggle(photo: Photo) {
    return (
      sample &&
      isBatchTarget(photo) &&
      (sample.selected.has(photo.photoId) || sample.selected.size < sample.limit)
    )
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!current || event.altKey || event.metaKey || event.ctrlKey) return
    const page = Math.max(1, Math.floor(height / rowHeight))
    const keys: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      PageDown: active + page,
      PageUp: active - page,
      Home: 0,
      End: filtered.length - 1,
    }
    if (event.key === ' ' && sample) {
      event.preventDefault()
      if (!event.repeat && canToggle(current)) sample.toggle(current.photoId)
    } else if (Object.hasOwn(keys, event.key)) {
      event.preventDefault()
      const index = Math.max(0, Math.min(filtered.length - 1, keys[event.key]))
      setActive(index)
      revealNearest(event.currentTarget, layout.top(index), rowHeight)
    }
  }

  return (
    <section className={styles.photos}>
      <input
        type="search"
        aria-label="Search batch photos"
        placeholder="Search filenames"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
          setTop(0)
          viewport.current!.scrollTop = 0
        }}
      />
      {error && (
        <p role="alert">
          {error} <Button onClick={() => controller.retry()}>Retry</Button>
        </p>
      )}
      <div
        ref={viewport}
        role="listbox"
        aria-label="Batch photos"
        aria-multiselectable={Boolean(sample)}
        aria-activedescendant={current && 'batch-photo-' + current.photoId}
        aria-busy={loading}
        tabIndex={0}
        className={styles.list}
        onKeyDown={navigate}
        onScroll={(event) => {
          const offset = event.currentTarget.scrollTop
          setDirection(offset < top ? -1 : 1)
          setTop(offset)
        }}
      >
        {!filtered.length && <p role="status">No matching photos</p>}
        <div style={{ height: layout.height }}>
          {Array.from(new Set([...view.overscan, ...(view.pinned ?? [])])).map((index) => {
            // A report keeps its original order. Read live outcomes even for cached rows.
            const photo = filtered[index]
            const position = { top: layout.top(index), height: rowHeight }
            if (records.get(index)?.photoId !== photo.photoId)
              return (
                <div key={index} className={styles.row} style={position} role="status">
                  Loading photo…
                </div>
              )
            const selected = sample ? sample.selected.has(photo.photoId) : active === index
            const Mark = selected ? CheckSquare : Square
            return (
              <div
                key={photo.photoId}
                id={'batch-photo-' + photo.photoId}
                className={styles.row}
                style={position}
                role="option"
                aria-posinset={index + 1}
                aria-setsize={filtered.length}
                aria-selected={selected}
                aria-disabled={sample && !canToggle(photo)}
                data-active={active === index}
                title={photo.filename + ' · ' + describe(photo)}
                onClick={() => {
                  viewport.current?.focus({ preventScroll: true })
                  setActive(index)
                  if (canToggle(photo)) sample?.toggle(photo.photoId)
                }}
              >
                {sample && <Mark size={15} aria-hidden="true" />}
                {'thumbnailUrl' in photo && photo.thumbnailUrl && (
                  <span className={styles.thumbnail}>
                    <CollectionThumbnail url={photo.thumbnailUrl} />
                  </span>
                )}
                <div>
                  <strong>{photo.filename}</strong>
                  <span>{describe(photo)}</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div
        key={current?.photoId}
        className={styles.detail}
        tabIndex={0}
        role="region"
        aria-label="Photo details"
        data-selectable-text
      >
        {current && (
          <>
            <strong>{current.filename}</strong> · {describe(current)}
          </>
        )}
      </div>
    </section>
  )
}
