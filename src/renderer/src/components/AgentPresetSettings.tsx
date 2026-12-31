import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentPreset, AgentSettingsLink } from '../../../shared/agent-presets'
import {
  DEFAULT_PRESET_WORKSPACE,
  type PresetRevisionRequest,
  type PresetWorkspace,
} from '../../../shared/presets'
import { Button } from './ui/Controls'
import { usePresetBrowser } from './usePresetBrowser'
import { describeGroup, describeLink, groupLabel } from './preset-description'
import styles from './ExportDialog.module.css'
import dialogStyles from './PresetDialog.module.css'

/** This list has its own search and scroll anchor. Browsing never changes the draft link. */
function SettingsChooser({
  initialId,
  onClose,
}: {
  initialId?: string
  onClose: (choice?: PresetRevisionRequest) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [state, setState] = useState<PresetWorkspace>({
    ...DEFAULT_PRESET_WORKSPACE,
    selectedId: initialId ?? null,
    anchor: initialId ? { id: initialId, index: 0, inset: 0 } : null,
  })
  const { search, rows, selected, reading, loading, feedback } = usePresetBrowser(
    'link',
    true,
    state,
    setState,
  )
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  function close(choice?: PresetRevisionRequest) {
    dialog.current?.close()
    onClose(choice)
  }
  // Keep the search field outside the parent form so Enter cannot save an Agent Preset.
  return createPortal(
    <dialog
      ref={dialog}
      className={`${styles.dialog} ${dialogStyles.chooser}`}
      aria-labelledby="settings-chooser-title"
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <header>
        <h2 id="settings-chooser-title">Choose starting settings</h2>
      </header>
      <div className={`${styles.body} ${dialogStyles.choices}`}>
        {search}
        {rows}
        {feedback}
        {reading ? (
          <p role="status">Reading settings…</p>
        ) : selected ? (
          <div
            className={dialogStyles.values}
            key={selected.id + selected.revision}
            data-selectable-text
            role="region"
            aria-label="Settings preset values"
            tabIndex={0}
          >
            <strong>
              {selected.name} · Revision {selected.revision}
            </strong>
            {selected.definition.groups.map((group) => (
              <div key={group}>
                <h3>{groupLabel(group)}</h3>
                <p>{describeGroup(selected, group)}</p>
              </div>
            ))}
          </div>
        ) : (
          <p>Choose a Settings preset to review its groups and values.</p>
        )}
      </div>
      <footer>
        <Button onClick={() => close()}>Cancel</Button>
        <Button
          variant="primary"
          disabled={!selected || loading || !!feedback}
          onClick={() =>
            selected && close({ presetId: selected.id, expectedPresetRevision: selected.revision })
          }
        >
          {selected ? `Link revision ${selected.revision}` : 'Link preset'}
        </Button>
      </footer>
    </dialog>,
    document.body,
  )
}

export function AgentPresetSettings({
  preset,
  change,
  disabled,
  onChange,
}: {
  preset?: AgentPreset
  change?: PresetRevisionRequest | null
  disabled: boolean
  onChange: (choice: PresetRevisionRequest | null) => void
}) {
  const choose = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [stored, setStored] = useState(preset?.settingsPreset)
  const [review, setReview] = useState<{ choice: PresetRevisionRequest; link: AgentSettingsLink }>()
  const [error, setError] = useState('')
  const link =
    change === undefined ? stored : change && review?.choice === change ? review.link : null
  const attached = change === undefined ? !!stored : !!change
  useEffect(() => {
    if (!attached) return
    let generation = 0
    async function read() {
      const current = ++generation
      try {
        if (change) {
          const selected = await window.irodori.getPreset(change.presetId)
          if (current !== generation) return
          setReview({
            choice: change,
            link: {
              presetId: selected.id,
              name: selected.name,
              revision: selected.revision,
              groups: selected.definition.groups,
              approvedRevision: change.expectedPresetRevision,
              status: selected.revision === change.expectedPresetRevision ? 'current' : 'changed',
            },
          })
        } else if (preset) {
          const saved = await window.irodori.getAgentPreset(preset.id)
          if (current !== generation) return
          if (saved.revision === preset.revision) setStored(saved.settingsPreset)
        }
        setError('')
      } catch (error) {
        if (current === generation) setError(String(error))
      }
    }
    void read()
    const unsubscribe = window.irodori.onLibraryEvent((event) => {
      if (event.presetsChanged) void read()
    })
    return () => {
      generation++
      unsubscribe()
    }
  }, [attached, preset, change])
  return (
    <section className={dialogStyles.starting} aria-label="Starting settings">
      <strong>Starting settings</strong>
      <p>Apply these groups before the agent adapts each photo.</p>
      {link && (
        <p data-selectable-text tabIndex={0} role="region" aria-label="Linked Settings preset">
          {describeLink(link)}
        </p>
      )}
      {error ? (
        <p role="alert">{error} Relink or detach the preset.</p>
      ) : link?.status === 'missing' ? (
        <p role="status">This Settings preset is missing. Relink or detach it before use.</p>
      ) : link?.status === 'changed' ? (
        <p role="status">
          Settings changed since revision {link.approvedRevision}. Review and link the new revision
          before use, or detach the preset.
        </p>
      ) : attached && !link ? (
        <p role="status">Reading settings…</p>
      ) : null}
      <div className={dialogStyles.referenceActions}>
        <Button ref={choose} disabled={disabled} onClick={() => setOpen(true)}>
          {!attached
            ? 'Choose Settings preset…'
            : link?.status === 'missing' || error
              ? 'Relink…'
              : 'Review or replace…'}
        </Button>
        {attached && (
          <Button
            disabled={disabled}
            onClick={() => {
              setError('')
              onChange(null)
              choose.current?.focus()
            }}
          >
            Detach
          </Button>
        )}
      </div>
      {open && (
        <SettingsChooser
          initialId={link?.status === 'missing' ? undefined : link?.presetId}
          onClose={(choice) => {
            if (choice) onChange(choice)
            setOpen(false)
          }}
        />
      )}
    </section>
  )
}
