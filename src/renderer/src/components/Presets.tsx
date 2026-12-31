import type { AgentBatchController } from '../hooks/useAgentPresetBatch'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button, TabPanel, Tabs } from './ui/Controls'
import {
  isAgentPresetSource,
  type AgentPreset,
  type AgentPresetImage,
  type AgentPresetSource,
} from '../../../shared/agent-presets'
import {
  DEFAULT_PRESET_WORKSPACE,
  type EditingPreset,
  type PresetPanelWorkspace,
  type PresetWorkspace,
} from '../../../shared/presets'
import { PresetDialog, type PresetDialogAction } from './PresetDialog'
import { AgentPresetPhotoDialog } from './AgentPresetReference'
import styles from './Presets.module.css'
import { usePresetBrowser } from './usePresetBrowser'
import { describeGroup, describeLink, groupLabel, matchesSearch } from './preset-description'

const categories = [
  { id: 'settings', label: 'Settings' },
  { id: 'agent', label: 'Agent' },
] as const
type Category = (typeof categories)[number]['id']
interface PresetProps {
  active: boolean
  photoId: string | null
  selectionCount: number
  batch: AgentBatchController
  blocked: boolean
  captureAgentSource: () => Promise<AgentPresetImage>
  onDraftInConsole: (source: AgentPresetSource) => void
  onUseAgentPreset: (preset: AgentPreset, reference?: AgentPresetImage) => void
  onApply: (preset: EditingPreset, selection: boolean) => Promise<void>
}

export function Presets({
  state,
  onState,
  ...props
}: PresetProps & {
  state: PresetPanelWorkspace
  onState: (state: PresetPanelWorkspace) => void
}) {
  const category = state.category ?? 'settings'
  const latest = useRef(state)
  useLayoutEffect(() => {
    latest.current = state
  })
  const update = useCallback(
    (patch: Partial<PresetPanelWorkspace>) => {
      latest.current = { ...latest.current, ...patch }
      onState(latest.current)
    },
    [onState],
  )
  const updateAgent = useCallback((agent: PresetWorkspace) => update({ agent }), [update])
  const { selectedId, search, anchor } = state
  return (
    <section className={styles.panel} aria-label="Presets">
      <Tabs
        label="Preset category"
        items={categories}
        value={category}
        onChange={(category) => update({ category })}
      />
      {categories.map(({ id }) => (
        <TabPanel key={id} id={id} active={category === id}>
          <PresetCollection
            {...props}
            active={props.active && category === id}
            category={id}
            state={
              id === 'agent'
                ? (state.agent ?? DEFAULT_PRESET_WORKSPACE)
                : { selectedId, search, anchor }
            }
            onState={id === 'agent' ? updateAgent : update}
          />
        </TabPanel>
      ))}
    </section>
  )
}

function PresetCollection({
  category,
  active,
  photoId,
  selectionCount,
  batch,
  blocked,
  captureAgentSource,
  onDraftInConsole,
  onUseAgentPreset,
  state,
  onState,
  onApply,
}: PresetProps & {
  category: Category
  state: PresetWorkspace
  onState: (state: PresetWorkspace) => void
}) {
  const agent = category === 'agent'
  const browser = usePresetBrowser(
    category,
    active,
    state,
    onState,
    agent && active ? photoId : null,
  )
  const { agentPreset, selected, page, reading, loading, setError, viewport, change, refresh } =
    browser
  const link = agentPreset?.settingsPreset
  const linkIssue =
    link?.status === 'changed'
      ? 'Settings changed · Edit to review'
      : link?.status === 'missing'
        ? 'Settings missing · Edit to relink or detach'
        : link && agentPreset && photoId && isAgentPresetSource(agentPreset, photoId)
          ? 'Choose another photo to protect the reference'
          : undefined
  const [action, setAction] = useState<
      PresetDialogAction | { mode: 'from-photo'; capture: () => Promise<AgentPresetImage> } | null
    >(null),
    [applying, setApplying] = useState(false)
  const batchBlocked =
    !agentPreset ||
    !selectionCount ||
    !active ||
    applying ||
    loading ||
    (link && link.status !== 'current') ||
    batch.report?.status === 'running'
  const attachment = useRef<AgentPreset | null>(null)
  useLayoutEffect(() => {
    // Discard a delayed reference even if the user switches away and back.
    return () => {
      attachment.current = null
    }
  }, [
    active,
    photoId,
    blocked,
    agentPreset?.id,
    agentPreset?.revision,
    link?.status,
    link?.revision,
    action,
  ])
  async function apply(selection: boolean) {
    if (!selected || applying) return
    setApplying(true)
    setError('')
    try {
      await onApply(selected, selection)
    } catch (error) {
      setError(String(error))
    } finally {
      setApplying(false)
    }
  }
  async function attachAgentPreset() {
    if (!active || !photoId || !agentPreset || linkIssue || blocked || applying) return
    attachment.current = agentPreset
    setApplying(true)
    setError('')
    try {
      const reference = agentPreset.reference
        ? await window.irodori.getAgentPresetReference({
            presetId: agentPreset.id,
            expectedPresetRevision: agentPreset.revision,
          })
        : undefined
      if (attachment.current === agentPreset) onUseAgentPreset(agentPreset, reference)
    } catch (error) {
      if (attachment.current === agentPreset) setError(String(error))
    } finally {
      attachment.current = null
      setApplying(false)
    }
  }
  const photoUnavailable = !photoId
    ? 'Open a photo in Editor.'
    : blocked
      ? 'Finish the current edit first.'
      : undefined
  const attachHint =
    linkIssue ??
    photoUnavailable ??
    (!agentPreset
      ? 'Select an agent preset.'
      : 'Attach to your next Console prompt for this photo.')
  return (
    <>
      <header>
        {browser.search}
        <Button
          disabled={!agent && (!photoId || blocked)}
          onClick={() => {
            if (agent) setAction({ mode: 'new-agent' })
            else if (photoId) setAction({ mode: 'new', photoId })
          }}
        >
          + New…
        </Button>
        {agent && (batch.report || batch.readError) && (
          <Button onClick={batch.showReport} title="Open the latest photo batch report">
            Report…
          </Button>
        )}
      </header>
      {browser.rows}
      {agent ? (
        <div className={styles.instructions}>
          {reading ? (
            <p role="status">Reading preset…</p>
          ) : agentPreset ? (
            <>
              <h3 title={agentPreset.name}>
                <strong>{agentPreset.name}</strong>
                <span>
                  {agentPreset.reference && 'SDR reference · '}Revision {agentPreset.revision}
                </span>
              </h3>
              {link && (
                <p
                  className={styles.link}
                  role="status"
                  title={describeLink(link)}
                  data-warning={!!linkIssue}
                >
                  {linkIssue ?? `Start with ${describeLink(link)}`}
                </p>
              )}
              <div
                key={agentPreset.id}
                role="region"
                aria-label="Saved instructions"
                data-selectable-text
                tabIndex={0}
              >
                {agentPreset.instructions}
              </div>
            </>
          ) : (
            !!page?.total && <p>Select a preset to read its instructions.</p>
          )}
        </div>
      ) : (
        <details className={styles.included}>
          <summary>
            Included settings{' '}
            <span>{selected ? `${selected.definition.groups.length} groups` : ''}</span>
          </summary>
          {reading ? (
            <p role="status">Reading preset…</p>
          ) : selected ? (
            <>
              <p>
                {selected.name} · Revision {selected.revision}
              </p>
              {selected.definition.groups.map((group) => (
                <div key={group}>
                  <h3>{groupLabel(group)}</h3>
                  <p>{describeGroup(selected, group)}</p>
                </div>
              ))}
            </>
          ) : (
            <p>Select a preset to inspect its saved settings. Selecting changes no photo.</p>
          )}
        </details>
      )}
      {browser.feedback}
      <div className={styles.actions} data-agent={agent}>
        {agent ? (
          <>
            <div className={styles.pair}>
              <Button
                disabled={!photoId || blocked}
                aria-description={photoUnavailable}
                onClick={() => setAction({ mode: 'from-photo', capture: captureAgentSource })}
              >
                Create from current photo
              </Button>
              <Button
                variant="primary"
                disabled={!agentPreset || !photoId || !!linkIssue || blocked || applying || loading}
                aria-busy={applying}
                aria-description={attachHint}
                title={attachHint}
                onClick={() => void attachAgentPreset()}
              >
                {applying ? 'Reading reference…' : 'Use on current photo'}
              </Button>
            </div>
            <div className={styles.pair}>
              <Button
                disabled={batchBlocked}
                onClick={() => agentPreset && void batch.begin(agentPreset, 'sample')}
              >
                Try on sample
              </Button>
              <Button
                disabled={batchBlocked}
                onClick={() => agentPreset && void batch.begin(agentPreset, 'selection')}
              >
                Use on selection
              </Button>
            </div>
            <div>
              <Button
                disabled={!agentPreset}
                onClick={() =>
                  agentPreset && setAction({ mode: 'edit-agent', preset: agentPreset })
                }
              >
                Edit…
              </Button>
              <Button
                disabled={!agentPreset}
                onClick={() =>
                  agentPreset && setAction({ mode: 'duplicate-agent', preset: agentPreset })
                }
              >
                Duplicate…
              </Button>
              <Button
                variant="danger"
                disabled={!agentPreset}
                onClick={() =>
                  agentPreset && setAction({ mode: 'delete-agent', preset: agentPreset })
                }
              >
                Delete…
              </Button>
            </div>
          </>
        ) : (
          <>
            <Button
              variant="primary"
              disabled={!selected || !photoId || blocked || reading || applying}
              onClick={() => void apply(false)}
            >
              Apply to current photo
            </Button>
            <Button
              disabled={!selected || !selectionCount || blocked || reading || applying}
              onClick={() => void apply(true)}
            >
              Apply to selection · {selectionCount} {selectionCount === 1 ? 'photo' : 'photos'}
            </Button>
            <div>
              <Button
                disabled={!selected || reading || applying}
                onClick={() => selected && setAction({ mode: 'details', preset: selected })}
              >
                Edit details…
              </Button>
              <Button
                disabled={!selected || !photoId || blocked || reading || applying}
                onClick={() =>
                  selected && photoId && setAction({ mode: 'update', preset: selected, photoId })
                }
              >
                Update…
              </Button>
              <Button
                variant="danger"
                disabled={!selected || reading || applying}
                onClick={() => selected && setAction({ mode: 'delete', preset: selected })}
              >
                Delete…
              </Button>
            </div>
          </>
        )}
      </div>
      {action?.mode === 'from-photo' ? (
        <AgentPresetPhotoDialog
          capture={action.capture}
          onClose={() => setAction(null)}
          onWrite={(draft) => setAction({ mode: 'draft-agent', draft })}
          onDraftInConsole={onDraftInConsole}
        />
      ) : (
        action && (
          <PresetDialog
            action={action}
            captureAgentSource={photoId && !blocked ? captureAgentSource : undefined}
            onClose={() => {
              setAction(null)
              if (document.activeElement === document.body) viewport.current?.focus()
            }}
            onSaved={(preset) => {
              if (preset?.kind === 'agent-preset') {
                change({
                  selectedId: preset.id,
                  search: matchesSearch(preset.name, state.search) ? state.search : '',
                  anchor: { id: preset.id, index: 0, inset: 0 },
                })
              } else {
                change({ selectedId: preset?.id ?? null })
                if (!preset) requestAnimationFrame(() => viewport.current?.focus())
              }
              void refresh.request()
            }}
          />
        )
      )}
    </>
  )
}
