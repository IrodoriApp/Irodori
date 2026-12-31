import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import {
  AGENT_BATCH_SAMPLE_LIMIT,
  type AgentBatchAttachment,
  type AgentBatchMode,
  type AgentBatchPlan,
  type AgentBatchReport,
} from '../../../shared/agent-preset-batch'
import { AGENT_PRESET_INSTRUCTIONS_LIMIT } from '../../../shared/agent-preset-limits'
import { type AgentBatchController, isBatchTarget } from '../hooks/useAgentPresetBatch'
import { AgentBatchPhotos } from './AgentBatchPhotos'
import { describeLink } from './preset-description'
import { Button, IconButton } from './ui/Controls'
import shared from './ExportDialog.module.css'
import styles from './AgentBatchDialog.module.css'

type Attach = (attachment: AgentBatchAttachment, plan: AgentBatchPlan) => void

function Review({
  plan,
  mode,
  onAttach,
  close,
}: {
  plan: AgentBatchPlan
  mode: AgentBatchMode
  onAttach: Attach
  close: () => void
}) {
  const [selected, setSelected] = useState(new Set<string>())
  const [instructions, setInstructions] = useState('')
  const { preset, reference, photos } = plan
  const trial = mode === 'sample'
  const targets = photos.filter(isBatchTarget)
  const count = trial ? selected.size : targets.length
  const completed = photos.filter((photo) => photo.completed).length
  const excluded = photos.length - targets.length - completed
  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else if (next.size < AGENT_BATCH_SAMPLE_LIMIT) next.add(id)
      return next
    })
  }
  function attach() {
    const photoIds = targets
      .filter((photo) => !trial || selected.has(photo.photoId))
      .map((photo) => photo.photoId)
    close()
    onAttach(
      {
        attachmentId: crypto.randomUUID(),
        planId: plan.id,
        presetId: preset.id,
        expectedPresetRevision: preset.revision,
        mode,
        photoIds,
        ...(instructions.trim() && { instructions }),
      },
      plan,
    )
  }
  return (
    <>
      <p className={styles.counts} role="status">
        {targets.length} eligible · {excluded} excluded · {completed} already completed
      </p>
      <div className={styles.columns}>
        <AgentBatchPhotos
          id={plan.id}
          photos={photos}
          sample={trial ? { selected, limit: AGENT_BATCH_SAMPLE_LIMIT, toggle } : undefined}
        />
        <section className={styles.summary}>
          <div className={styles.preview} tabIndex={0} data-selectable-text>
            <strong>
              {preset.name} · Revision {preset.revision}
            </strong>
            {reference && (
              <figure>
                <img src={'data:image/jpeg;base64,' + reference.data} alt="Saved SDR reference" />
                <figcaption>Saved SDR reference{reference.settings && ' with settings'}</figcaption>
              </figure>
            )}
            {preset.settingsPreset && (
              <p>Linked settings · {describeLink(preset.settingsPreset)}</p>
            )}
            <h3>Saved instructions</h3>
            <p className={styles.instructions}>{preset.instructions}</p>
          </div>
          <label>
            Temporary instructions
            <textarea
              value={instructions}
              rows={4}
              placeholder="Optional changes for this run only"
              maxLength={AGENT_PRESET_INSTRUCTIONS_LIMIT}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
        </section>
      </div>
      <div className={styles.note}>
        {trial && (
          <p>
            Choose up to {AGENT_BATCH_SAMPLE_LIMIT} photos with a click or Space. Trial edits are
            real and undoable. The rest wait for your review.
          </p>
        )}
        <p>
          Your next Console prompt starts online work. Codex inspects each photo’s preview and
          settings, adapts the look and reviews the result.
        </p>
      </div>
      <footer>
        <strong role="status">
          {count} {count === 1 ? 'photo' : 'photos'} to edit
        </strong>
        <div>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!count} onClick={attach}>
            {trial ? 'Attach sample' : 'Attach selection'}
          </Button>
        </div>
      </footer>
    </>
  )
}

function Report({
  batch,
  report,
  close,
  canAttach,
}: {
  batch: AgentBatchController
  report: AgentBatchReport
  close: () => void
  canAttach: boolean
}) {
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const { completed, remaining, excluded } = batch.counts
  const running = report.status === 'running'
  async function stop() {
    setError('')
    setStopping(true)
    try {
      await window.irodori.cancelAgentPresetBatch(report.id)
    } catch (error) {
      setError(String(error))
      setStopping(false)
    }
  }
  return (
    <>
      <div className={styles.report}>
        <strong data-selectable-text>
          {report.name} · Revision {report.revision}
        </strong>
        <p>
          {report.mode === 'sample' ? 'Sample' : 'Selection'} {report.status}
        </p>
      </div>
      <p className={styles.counts} role="status">
        {completed} completed · {remaining} remaining · {excluded} excluded
      </p>
      <AgentBatchPhotos id={report.id} photos={report.photos} />
      {running ? (
        <p>Stop keeps confirmed edits and prevents Codex from starting another photo.</p>
      ) : (
        remaining > 0 && (
          <p>
            Check the results and edit the preset if needed. Review remaining uses the latest saved
            preset and the original selection, excluding completed photos. Nothing resumes
            automatically.
          </p>
        )
      )}
      {!running && remaining > 0 && !canAttach && (
        <p>Open a photo in Editor to continue this batch.</p>
      )}
      {error && (
        <p role="alert" data-selectable-text>
          {error}
        </p>
      )}
      <footer>
        <span>Use Undo or Redo on each photo to change its edits.</span>
        <div>
          <Button onClick={close}>Close</Button>
          {running ? (
            <Button variant="danger" disabled={stopping} onClick={() => void stop()}>
              {stopping ? 'Stopping…' : 'Stop'}
            </Button>
          ) : (
            remaining > 0 && (
              <Button
                variant="primary"
                disabled={!canAttach}
                onClick={() => void batch.continueRemaining(report)}
              >
                Review remaining
              </Button>
            )
          )}
        </div>
      </footer>
    </>
  )
}

export function AgentBatchDialog({
  batch,
  onAttach,
  canAttach,
}: {
  batch: AgentBatchController
  onAttach: Attach
  canAttach: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { view, report } = batch
  const open = !!view
  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])
  if (!view) return null
  function close() {
    dialog.current?.close()
    batch.close()
  }
  const title =
    view.kind === 'review'
      ? view.mode === 'sample'
        ? 'Try on sample'
        : 'Use on selection'
      : view.kind === 'report'
        ? 'Batch report'
        : 'Prepare batch'
  const expanded = (view.kind === 'review' && canAttach) || (view.kind === 'report' && !!report)
  return (
    <dialog
      ref={dialog}
      className={shared.dialog + ' ' + styles.batch}
      data-expanded={Boolean(expanded)}
      aria-labelledby="agent-batch-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header>
        <h2 id="agent-batch-title">{title}</h2>
        <IconButton icon={X} label="Close dialog" onClick={close} />
      </header>
      {view.kind === 'review' && canAttach && (
        <Review
          key={view.plan.id}
          plan={view.plan}
          mode={view.mode}
          onAttach={onAttach}
          close={close}
        />
      )}
      {view.kind === 'report' && report && (
        <Report canAttach={canAttach} key={report.id} batch={batch} report={report} close={close} />
      )}
      {!expanded && (
        <>
          {view.kind === 'preparing' ? (
            <p role="status">Checking the preset and selected photos…</p>
          ) : (
            <p role="alert" data-selectable-text tabIndex={0}>
              {view.kind === 'error'
                ? view.message
                : view.kind === 'review'
                  ? 'Open a photo in Editor and request a new selection review.'
                  : batch.readError || 'No recent batch.'}
            </p>
          )}
          <footer>
            <Button onClick={close}>{view.kind === 'preparing' ? 'Cancel' : 'Close'}</Button>
          </footer>
        </>
      )}
    </dialog>
  )
}
