import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/Controls'
import {
  defaultEditTransferGroups,
  editTransferGroups,
  type EditTransferGroup,
} from '../../../shared/edit-transfer'
import type { EditingPreset, PresetRevisionRequest } from '../../../shared/presets'
import {
  AGENT_PRESET_INSTRUCTIONS_LIMIT,
  type AgentPreset,
  type AgentPresetImage,
} from '../../../shared/agent-presets'
import type { AgentPresetDraft, AgentPresetCapture } from '../../../shared/agent-preset-draft'
import { authoredGainMap } from '../../../shared/lens'
import styles from './ExportDialog.module.css'
import dialogStyles from './PresetDialog.module.css'
import { DEFAULT_PRESET_APPEARANCE, type PresetAppearance } from '../../../shared/preset-appearance'
import { PresetAppearancePicker } from './PresetAppearancePicker'
import { AgentPresetSettings } from './AgentPresetSettings'
import { AgentPresetReference, type ReferenceChange } from './AgentPresetReference'

export type PresetDialogAction =
  | { mode: 'new'; photoId: string }
  | { mode: 'update'; photoId: string; preset: EditingPreset }
  | { mode: 'details' | 'delete'; preset: EditingPreset }
  | { mode: 'new-agent' }
  | { mode: 'draft-agent'; draft: AgentPresetDraft }
  | { mode: 'edit-agent' | 'duplicate-agent' | 'delete-agent'; preset: AgentPreset }

const titles = {
  new: 'New preset',
  update: 'Update preset',
  details: 'Edit preset details',
  delete: 'Delete preset',
  'new-agent': 'New agent preset',
  'draft-agent': 'Review agent preset',
  'edit-agent': 'Edit agent preset',
  'duplicate-agent': 'Duplicate agent preset',
  'delete-agent': 'Delete agent preset',
}

function approvedCapture(change: ReferenceChange): AgentPresetCapture | null | undefined {
  if (!change) return change
  const { photoId, expectedRevision, sha256 } = change.image
  return {
    photoId,
    expectedRevision,
    sha256,
    includeReference: change.includeReference,
    includeSettings: change.includeSettings,
  }
}

export function PresetDialog({
  action,
  captureAgentSource,
  onClose,
  onSaved,
}: {
  action: PresetDialogAction
  captureAgentSource?: () => Promise<AgentPresetImage>
  onClose: () => void
  onSaved: (preset: EditingPreset | AgentPreset | null) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    cancel = useRef<HTMLButtonElement>(null),
    nameInput = useRef<HTMLInputElement>(null)
  const preset = 'preset' in action ? action.preset : undefined
  const draft = action.mode === 'draft-agent' ? action.draft : undefined
  const existing = action.mode === 'edit-agent' ? action.preset : undefined
  const deleting = action.mode === 'delete' || action.mode === 'delete-agent'
  const writing = action.mode === 'new-agent' || !!existing || !!draft
  const duplicating = action.mode === 'duplicate-agent'
  const [settingsPreset, setSettingsPreset] = useState<PresetRevisionRequest | null | undefined>(
    draft?.settingsPreset,
  )
  const [reference, setReference] = useState<ReferenceChange>(draft)
  const [rendering, setRendering] = useState(false)
  const withPreview = !!(reference || existing?.reference)
  const [name, setName] = useState(duplicating ? '' : (preset?.name ?? draft?.name ?? ''))
  const [instructions, setInstructions] = useState(
    preset?.kind === 'agent-preset' ? preset.instructions : (draft?.instructions ?? ''),
  )
  const [appearance, setAppearance] = useState<PresetAppearance>(
    preset?.appearance ?? { ...DEFAULT_PRESET_APPEARANCE },
  )
  const [groups, setGroups] = useState<EditTransferGroup[]>(
    preset?.kind === 'preset' ? preset.definition.groups : [...defaultEditTransferGroups],
  )
  const [available, setAvailable] = useState<EditTransferGroup[]>([])
  const [loading, setLoading] = useState('photoId' in action)
  const [saving, setSaving] = useState(false),
    [error, setError] = useState('')
  const photoId = 'photoId' in action ? action.photoId : null
  useEffect(() => {
    dialog.current?.showModal()
    if (deleting) cancel.current?.focus()
    else {
      nameInput.current?.focus()
      nameInput.current?.select()
    }
  }, [deleting])
  function close() {
    dialog.current?.close()
    onClose()
  }
  useEffect(() => {
    if (!photoId) return
    let current = true
    void Promise.all([window.irodori.getEdits(photoId), window.irodori.getLensSettings(photoId)])
      .then(([edits, lens]) => {
        if (!current) return
        const allowed = editTransferGroups
          .filter((g) =>
            g.id === 'white-balance'
              ? !!edits.whiteBalanceProfile &&
                !edits.referenceWhiteBalance &&
                !authoredGainMap(edits)
              : g.id === 'lens'
                ? !lens.fixed && Object.values(lens.profile).some(Boolean)
                : true,
          )
          .map((g) => g.id)
        setAvailable(allowed)
        setGroups((groups) => groups.filter((group) => allowed.includes(group)))
      })
      .catch((error) => {
        if (current) setError(String(error))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [photoId])
  async function save() {
    if (saving || rendering) return
    setSaving(true)
    setError('')
    try {
      if (action.mode === 'new-agent' || action.mode === 'draft-agent') {
        onSaved(
          await window.irodori.createAgentPreset(
            { name, instructions, appearance, ...(settingsPreset && { settingsPreset }) },
            approvedCapture(reference) ?? undefined,
          ),
        )
      } else if (preset?.kind === 'agent-preset') {
        const identity = { presetId: preset.id, expectedPresetRevision: preset.revision }
        if (deleting) {
          await window.irodori.deleteAgentPreset(identity)
          onSaved(null)
        } else if (duplicating) {
          onSaved(await window.irodori.duplicateAgentPreset({ ...identity, name }))
        } else {
          onSaved(
            await window.irodori.updateAgentPreset(
              {
                ...identity,
                name,
                instructions,
                appearance,
                ...(settingsPreset !== undefined && { settingsPreset }),
              },
              approvedCapture(reference),
            ),
          )
        }
      } else if (action.mode === 'delete') {
        await window.irodori.deletePreset({
          presetId: action.preset.id,
          expectedPresetRevision: action.preset.revision,
        })
        onSaved(null)
      } else if (action.mode === 'details') {
        onSaved(
          await window.irodori.updatePreset({
            presetId: action.preset.id,
            expectedPresetRevision: action.preset.revision,
            name,
            appearance,
          }),
        )
      } else {
        const source = { mode: 'photo' as const, photoId: photoId!, groups }
        onSaved(
          action.mode === 'new'
            ? await window.irodori.createPreset({ name, source, appearance })
            : await window.irodori.updatePreset({
                presetId: action.preset.id,
                expectedPresetRevision: action.preset.revision,
                name,
                source,
                appearance,
              }),
        )
      }
      close()
    } catch (error) {
      setError(String(error))
      setSaving(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className={`${styles.dialog} ${dialogStyles.dialog} ${withPreview ? dialogStyles.withPreview : ''}`}
      aria-labelledby="preset-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) close()
      }}
    >
      <form
        className={dialogStyles.form}
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <header>
          <h2 id="preset-dialog-title">{titles[action.mode]}</h2>
        </header>
        <div
          className={`${styles.body} ${dialogStyles.body}`}
          aria-busy={loading || saving || rendering}
        >
          {action.mode === 'delete-agent' ? (
            <p className={dialogStyles.confirmation}>
              Delete “{action.preset.name}”
              {action.preset.reference ? ' and its saved reference' : ''}? Your photo edits will
              stay unchanged.
            </p>
          ) : action.mode === 'delete' ? (
            <p>Delete “{preset!.name}”? Applied photo edits and accepted tasks are retained.</p>
          ) : (
            <div className={styles.form}>
              {duplicating && (
                <p className={dialogStyles.confirmation}>
                  Choose a new name for a copy of “{action.preset.name}”.
                  {action.preset.reference && ' The copy will keep its own visual reference.'}
                  {action.preset.settingsPreset &&
                    ' The copy will link to the same Settings preset.'}
                </p>
              )}
              <label>
                Name
                <input
                  ref={nameInput}
                  aria-label="Preset name"
                  value={name}
                  maxLength={100}
                  required
                  readOnly={saving}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              {writing && (
                <label>
                  Instructions
                  <textarea
                    className={dialogStyles.instructions}
                    rows={8}
                    placeholder="Describe the look to keep and what to adjust for each photo."
                    value={instructions}
                    maxLength={AGENT_PRESET_INSTRUCTIONS_LIMIT}
                    required
                    readOnly={saving}
                    onChange={(event) => setInstructions(event.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {writing && (
            <AgentPresetSettings
              preset={existing}
              change={settingsPreset}
              onChange={setSettingsPreset}
              disabled={saving}
            />
          )}
          {!deleting && !duplicating && (
            <PresetAppearancePicker
              value={appearance}
              name={name}
              disabled={saving}
              onChange={setAppearance}
            />
          )}
          {(draft || existing) && (
            <AgentPresetReference
              preset={existing}
              capture={captureAgentSource}
              disabled={saving}
              rendering={rendering}
              onBusy={setRendering}
              change={reference}
              onChange={setReference}
            />
          )}
          {photoId && (
            <>
              <p>
                Save confirmed settings from the current photo. Choose the complete groups to
                include.
              </p>
              <div className={styles.form} role="group" aria-label="Included preset settings">
                {editTransferGroups.map((group) => (
                  <label key={group.id} className={styles.checkbox}>
                    <input
                      type="checkbox"
                      checked={groups.includes(group.id)}
                      disabled={loading || saving || !available.includes(group.id)}
                      onChange={(event) =>
                        setGroups(
                          event.target.checked
                            ? [...groups, group.id]
                            : groups.filter((id) => id !== group.id),
                        )
                      }
                    />
                    {group.label}
                  </label>
                ))}
              </div>
              <p>
                Crop, white balance and lens corrections require an explicit choice.
                Camera-dependent groups need compatible photographs.
              </p>
            </>
          )}
          {loading && <p role="status">Reading available settings…</p>}
        </div>
        {error && (
          <p className={dialogStyles.error} role="alert">
            {error}
          </p>
        )}
        <footer>
          <span />
          <div>
            <Button ref={cancel} disabled={saving} onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={deleting ? 'danger' : 'primary'}
              disabled={
                saving ||
                rendering ||
                loading ||
                (!deleting && !name.trim()) ||
                (writing && !instructions.trim()) ||
                (!!photoId && !groups.length)
              }
            >
              {saving ? 'Saving…' : deleting ? 'Delete preset' : 'Save preset'}
            </Button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
