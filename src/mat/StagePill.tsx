import { ChevronDown } from '@/components/icons'
import { PROC_NONE, STAGE } from './stage'
import type { StageId, SubStage } from './stage'

/** One symbol per stage, read left to right as the material moves (D-108): the submission as a document (blank, being
 * revised, approved), then the order, the factory, the packed box, the truck, and the box arriving and checked in.
 * They are coolicons line glyphs like every other icon in the app: one 2 px stroked path on a 24 grid, in currentColor. */
export type ChipStage = StageId | 'none'

const DOC = 'M19 9L13 3H7C5.89543 3 5 3.89543 5 5V19C5 20.1046 5.89543 21 7 21H17C18.1046 21 19 20.1046 19 19V9ZM13 3V7C13 8.10457 13.8954 9 15 9H19'
const BOX = 'M4 8V18C4 19.1046 4.89543 20 6 20H18C19.1046 20 20 19.1046 20 18V8L19 6C18.3871 4.77427 17.6129 4 17 4H7C6.38713 4 5.61287 4.77427 5 6L4 8ZM20 8H4'
const GLYPH: Record<ChipStage, string> = {
  notsub: DOC,
  review: 'M12 7V12H17M3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12Z',
  revise: `${DOC}M9 18V16L13 12L15 14L11 18H9Z`,
  approved: `${DOC}M9 15L11 17L15 13`,
  notreq: 'M14 15L17 12L14 9M8 15L11 12L8 9M3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12Z',
  none: 'M20.8892 10.5921C21.0369 11.5249 21.0369 12.4751 20.8892 13.4079M19.2811 17.2901C18.726 18.0541 18.0541 18.726 17.2901 19.2811M13.4079 20.8892C12.4751 21.0369 11.5249 21.0369 10.5921 20.8892M6.70993 19.2811C5.94588 18.726 5.27396 18.0541 4.71885 17.2901M3.1108 13.4079C2.96307 12.4751 2.96307 11.5249 3.1108 10.5921M4.71885 6.70993C5.27396 5.94588 5.94588 5.27396 6.70993 4.71885M10.5921 3.1108C11.5249 2.96307 12.4751 2.96307 13.4079 3.1108M17.2901 4.71885C18.0541 5.27396 18.726 5.94588 19.2811 6.70993',
  ordered: 'M3 4C3.75188 4 4.54887 4.79699 5 6L8 14C8.45113 15.203 9.24812 16 10 16H17C17.8816 16 18.7061 15.1754 19 14L20 10C20.254 8.9841 19.7619 8 19 8H6M8 20C8 20.5523 8.44772 21 9 21C9.55228 21 10 20.5523 10 20C10 19.4477 9.55228 19 9 19C8.44772 19 8 19.4477 8 20ZM17 20C17 20.5523 17.4477 21 18 21C18.5523 21 19 20.5523 19 20C19 19.4477 18.5523 19 18 19C17.4477 19 17 19.4477 17 20Z',
  production: 'M3 21H21M5 21V5C5 3.89543 5.89543 3 7 3C8.10457 3 9 3.89543 9 5V12L14 9V12L19 9V21M8 16H8.01M12 16H12.01M16 16H16.01',
  waiting: BOX,
  shipping: 'M5 18C3.89543 18 3 17.1046 3 16M5 18C5 19.1046 5.89543 20 7 20C8.10457 20 9 19.1046 9 18M5 18C5 16.8954 5.89543 16 7 16C8.10457 16 9 16.8954 9 18M9 18H13M3 5H11C12.1046 5 13 5.89543 13 7V8M13 8V12M13 8H16C16.6403 8 17.3597 8.35971 18 9L20 11C20.6403 11.6403 21 12.3597 21 13V16C21 17.1046 20.1046 18 19 18M13 12V18M13 12H20M13 18H15M19 18C19 19.1046 18.1046 20 17 20C15.8954 20 15 19.1046 15 18M19 18C19 16.8954 18.1046 16 17 16C15.8954 16 15 16.8954 15 18M3 9H9M3 13H7',
  partial: `${BOX}M15 14L12 17L9 14M12 17V11`,
  onsite: `${BOX}M9 14L11 16L15 12`,
}

export const stageLabel = (stage: ChipStage) => stage === 'none' ? PROC_NONE.label : STAGE[stage].label

export function StageIcon({ stage, size = 16 }: { stage: ChipStage; size?: number }) {
  return <svg className="mi-sicon" data-stage={stage} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={GLYPH[stage]}/></svg>
}

/** A stage as a capsule (D-102, D-108): a solid fill of the stage hue with the white line symbol and a white label. */
export function StagePill({ stage, label, caret }: { stage: ChipStage; label?: string; caret?: boolean }) {
  return <span className="mi-stage" data-stage={stage}><StageIcon stage={stage} size={19}/><span>{label ?? stageLabel(stage)}</span>{caret && <ChevronDown className="mi-caret" size={11} aria-hidden="true"/>}</span>
}

/** Maps a workbook submission status value to its stage capsule colour and icon, matching `submissionOf`. */
export function msStatusStage(status: string): SubStage {
  if (/^approved/i.test(status)) return 'approved'
  if (/^(not required|not submit\s+exist in bp0?2)/i.test(status)) return 'notreq'
  if (/revise|reject/i.test(status)) return 'revise'
  if (/under review/i.test(status)) return 'review'
  return 'notsub'
}
