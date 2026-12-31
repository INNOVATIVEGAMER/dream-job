import { isDue } from '../../../shared/following'
import type { NextStep, StepKind } from '../../../shared/following'
import { localDay } from '../../../shared/routine'
import { day } from './format'

/** Whose move a step is, as its badge says. */
export const MOVE: Record<StepKind, { label: string; variant: 'warning' | 'information' | 'secondary' }> = {
  reply: { label: 'Your move', variant: 'warning' },
  todo: { label: 'Your move', variant: 'warning' },
  quiet: { label: 'Gone quiet', variant: 'warning' },
  link: { label: 'Dream Job', variant: 'information' },
  wait: { label: 'Waiting', variant: 'secondary' },
}

/** When a follow-up is due, in a few words: "Due since 13 Dec", "Due today" or "Follow up 5 Jan". */
export function dueText(on: string | null): { text: string; isLate: boolean } {
  if (!on) return { text: '', isLate: false }
  const today = localDay(new Date())
  if (!isDue(on, today)) return { text: `Follow up ${day(on)}`, isLate: false }
  return { text: on === today ? 'Due today' : `Due since ${day(on)}`, isLate: true }
}

/** A step beside the name of whoever it is with: what is open, and by when. */
export function stepLines(step: NextStep): { what: string; when: string; isLate: boolean } {
  const { kind, short, on, since } = step
  switch (kind) {
    case 'reply':
      return { what: short, when: since ? `Wrote ${day(since)}, reply ready` : 'Reply ready', isLate: false }
    case 'todo':
      return { what: short, when: since ? `Asked ${day(since)}` : '', isLate: false }
    case 'quiet': {
      const { text, isLate } = dueText(on)
      return { what: since ? `No word since ${day(since)}` : 'No word yet', when: isLate ? `Follow-up ${text.replace('Due', 'due')}` : 'A follow-up is ready', isLate }
    }
    case 'link':
      return { what: short, when: on ? `Apply by ${day(on)}` : 'First in the next routine', isLate: false }
    case 'wait':
      return { what: short, when: dueText(on).text, isLate: false }
  }
}
