import { useEffect, useRef, useState } from 'react'
import type {
  AgentPreset,
  AgentPresetImage,
  AgentPresetSource,
} from '../../../shared/agent-presets'
import type { AgentPresetDraft } from '../../../shared/agent-preset-draft'
import { Button } from './ui/Controls'
import styles from './ExportDialog.module.css'
import dialogStyles from './PresetDialog.module.css'

function Preview({ image }: { image: AgentPresetImage }) {
  return (
    <figure className={dialogStyles.preview}>
      <img
        alt="SDR reference preview"
        draggable={false}
        src={`data:image/jpeg;base64,${image.data}`}
      />
      <figcaption>
        SDR · {image.width} × {image.height} · Photo revision {image.expectedRevision}
      </figcaption>
    </figure>
  )
}

export function AgentPresetPhotoDialog({
  capture,
  onClose,
  onWrite,
  onDraftInConsole,
}: {
  capture: () => Promise<AgentPresetImage>
  onClose: () => void
  onWrite: (draft: AgentPresetDraft) => void
  onDraftInConsole: (source: AgentPresetSource) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<Promise<AgentPresetImage> | null>(null)
  const [image, setImage] = useState<AgentPresetImage>()
  const [error, setError] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
    request.current ??= capture()
    void request.current.then(setImage, (error) => setError(String(error)))
  }, [capture])
  function close() {
    dialog.current?.close()
    onClose()
  }
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="create-from-photo-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header>
        <h2 id="create-from-photo-title">Create from current photo</h2>
      </header>
      <div className={styles.body}>
        {error ? (
          <p role="alert">{error}</p>
        ) : image ? (
          <Preview image={image} />
        ) : (
          <p role="status">Rendering the confirmed edit…</p>
        )}
        <p>
          Write your own instructions locally or ask Console to draft them. When you submit the
          request in Console, online Codex receives the edit settings and this SDR preview with
          photo metadata removed.
        </p>
        <p>You can review the instructions and choose whether to save a local reference.</p>
      </div>
      <footer>
        <Button onClick={close}>Cancel</Button>
        <div>
          <Button
            disabled={!image}
            onClick={() => {
              if (!image) return
              dialog.current?.close()
              onWrite({
                name: '',
                instructions: '',
                image,
                includeReference: false,
                includeSettings: false,
              })
            }}
          >
            Write instructions
          </Button>
          <Button
            variant="primary"
            disabled={!image}
            onClick={() => {
              if (!image) return
              close()
              onDraftInConsole({ photoId: image.photoId, expectedRevision: image.expectedRevision })
            }}
          >
            Draft in Console
          </Button>
        </div>
      </footer>
    </dialog>
  )
}

// Undefined keeps the stored copy. Null explicitly removes it at Save.
export type ReferenceChange =
  Pick<AgentPresetDraft, 'image' | 'includeReference' | 'includeSettings'> | null | undefined

export function AgentPresetReference({
  preset,
  disabled,
  rendering,
  capture,
  change,
  onChange,
  onBusy,
}: {
  preset?: AgentPreset
  disabled: boolean
  rendering: boolean
  capture?: () => Promise<AgentPresetImage>
  change: ReferenceChange
  onChange: (value: ReferenceChange) => void
  onBusy: (busy: boolean) => void
}) {
  const replaceButton = useRef<HTMLButtonElement>(null)
  const [saved, setSaved] = useState<AgentPresetImage>()
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const retained = change === undefined && preset?.reference
  const image = retained ? saved : change?.image
  const hasReference = !!(retained || change?.includeReference)
  useEffect(() => {
    if (!preset?.reference) return
    let current = true
    void window.irodori
      .getAgentPresetReference({ presetId: preset.id, expectedPresetRevision: preset.revision })
      .then((image) => {
        if (current) setSaved(image)
      })
      .catch((error) => {
        if (current) setReadError(String(error))
      })
    return () => {
      current = false
    }
  }, [preset])

  async function replace() {
    if (!capture || rendering || disabled) return
    onBusy(true)
    setError('')
    try {
      onChange({ image: await capture(), includeReference: true, includeSettings: false })
    } catch (error) {
      setError(String(error))
    } finally {
      onBusy(false)
    }
  }

  return (
    <section className={dialogStyles.reference} aria-label="Visual reference">
      {image && <Preview image={image} />}
      {retained &&
        !saved &&
        (readError ? <p role="alert">{readError}</p> : <p role="status">Reading reference…</p>)}
      {rendering && <p role="status">Rendering the confirmed edit…</p>}
      {error && <p role="alert">{error}</p>}
      {preset ? (
        <div className={dialogStyles.referenceActions}>
          <Button
            ref={replaceButton}
            disabled={!capture || disabled || rendering}
            aria-description={
              !capture ? 'Open a photo and finish editing to add a reference.' : undefined
            }
            onClick={() => void replace()}
          >
            {hasReference ? 'Replace with current photo' : 'Use current photo'}
          </Button>
          {hasReference && (
            <Button
              disabled={disabled || rendering}
              onClick={() => {
                setError('')
                onChange(preset.reference ? null : undefined)
                replaceButton.current?.focus()
              }}
            >
              Remove reference
            </Button>
          )}
          {preset.reference && change !== undefined && (
            <Button
              disabled={disabled || rendering}
              onClick={() => {
                setError('')
                onChange(undefined)
                replaceButton.current?.focus()
              }}
            >
              Keep saved reference
            </Button>
          )}
        </div>
      ) : (
        change && (
          <label>
            <input
              type="checkbox"
              checked={change.includeReference}
              disabled={disabled}
              onChange={(event) =>
                onChange({
                  ...change,
                  includeReference: event.target.checked,
                  includeSettings: false,
                })
              }
            />
            Save visual reference
          </label>
        )
      )}
      {change && (
        <label>
          <input
            type="checkbox"
            checked={change.includeSettings}
            disabled={disabled || !change.includeReference}
            onChange={(event) => onChange({ ...change, includeSettings: event.target.checked })}
          />
          Include reference settings
        </label>
      )}
      {image?.settings && (retained || change?.includeSettings) && (
        <div>
          <p>Read-only settings for context</p>
          <dl role="region" aria-label="Reference settings" data-selectable-text tabIndex={0}>
            {Object.entries(image.settings).map(([key, value]) => (
              <div key={key}>
                <dt>
                  {key === 'exposureEv' ? 'Exposure (EV)' : key[0].toUpperCase() + key.slice(1)}
                </dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {change === null ? (
        <p>Saving will remove the local reference and its settings.</p>
      ) : (
        <p>
          A saved SDR copy stays on this device even if the original is removed. Online Codex
          receives it when you ask Console to inspect the reference.
        </p>
      )}
    </section>
  )
}
