import { join } from 'node:path'
import { loadBundledSelectionGraph } from './model'

export const AUTOMATIC_SELECTION_ID = 'eomt-small-coco-sky-birefnet-background-fp32-v2'
export const automaticSelectionGraphs = {
  sky: {
    bytes: 96_025_697,
    sha256: 'dd16a542f7693a595c276eb0acf390582a3a01d1e9819aeb46aec257da9bba83',
  },
  background: {
    bytes: 199_681_624,
    sha256: '50a57872cc739192446da2a934159f957c81af8b5a161dfda8e3daa51660ca67',
  },
} as const

export function loadAutomaticSelectionGraph(directory: string, selection: 'sky' | 'background') {
  return loadBundledSelectionGraph(
    join(directory, 'automatic'),
    selection,
    AUTOMATIC_SELECTION_ID,
    automaticSelectionGraphs[selection],
  )
}
