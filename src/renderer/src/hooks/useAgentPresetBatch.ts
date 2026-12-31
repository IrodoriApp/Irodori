import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentBatchMode,
  AgentBatchPhoto,
  AgentBatchResult,
  AgentBatchPlan,
  AgentBatchReport,
} from '../../../shared/agent-preset-batch'
import type { AgentPreset } from '../../../shared/agent-presets'

export function isBatchTarget(photo: AgentBatchPhoto | AgentBatchResult) {
  return !('outcome' in photo) && !photo.completed && !photo.unavailable
}

type BatchView =
  | { kind: 'preparing' }
  | { kind: 'review'; plan: AgentBatchPlan; mode: AgentBatchMode }
  | { kind: 'report' }
  | { kind: 'error'; message: string }

export function useAgentPresetBatch(selection: () => Promise<string[]>) {
  const [view, setView] = useState<BatchView | null>(null)
  const [report, setReport] = useState<AgentBatchReport | null>(null)
  const [readError, setReadError] = useState('')
  const generation = useRef(0)
  useEffect(() => {
    let current = true
    const unsubscribe = window.irodori.onAgentPresetBatch((value) => {
      current = false
      setReadError('')
      setReport(value)
    })
    void window.irodori.getAgentPresetBatch().then(
      (value) => {
        if (current) setReport(value)
      },
      (error) => {
        if (current) setReadError(String(error))
      },
    )
    return () => {
      current = false
      unsubscribe()
    }
  }, [])

  const counts = useMemo(() => {
    let completed = 0,
      remaining = 0,
      excluded = 0
    for (const { outcome } of report?.photos ?? []) {
      if (outcome === 'completed' || outcome === 'unchanged') completed++
      else if (outcome === 'excluded') excluded++
      else remaining++
    }
    return { completed, remaining, excluded }
  }, [report])

  function show(next: BatchView | null) {
    generation.current++
    setView(next)
  }

  async function prepare(
    mode: AgentBatchMode,
    source: Pick<AgentPreset, 'id' | 'revision'> | AgentBatchReport,
  ) {
    show({ kind: 'preparing' })
    const ticket = generation.current
    try {
      const currentSelection = await selection()
      if (generation.current !== ticket) return
      // Continuing a trial uses the original selection, even after navigation or a restart.
      const previous = 'presetId' in source
      const preset = previous ? await window.irodori.getAgentPreset(source.presetId) : source
      if (generation.current !== ticket) return
      const plan = await window.irodori.prepareAgentPresetBatch({
        presetId: preset.id,
        expectedPresetRevision: preset.revision,
        photoIds: previous ? [] : currentSelection,
        ...(previous && { previousBatchId: source.id }),
      })
      if (generation.current === ticket) show({ kind: 'review', mode, plan })
    } catch (error) {
      if (generation.current === ticket) show({ kind: 'error', message: String(error) })
    }
  }

  return {
    view,
    report,
    counts,
    readError,
    begin: (preset: Pick<AgentPreset, 'id' | 'revision'>, mode: AgentBatchMode) =>
      prepare(mode, preset),
    review: (plan: AgentBatchPlan, mode: AgentBatchMode) => show({ kind: 'review', plan, mode }),
    continueRemaining: (report: AgentBatchReport) => prepare('selection', report),
    showReport: () => show({ kind: 'report' }),
    close: () => show(null),
  }
}

export type AgentBatchController = ReturnType<typeof useAgentPresetBatch>
