/**
 * Following up: someone at a company is helping, and a step is still open.
 * What each open step is, whose move it is, and when a follow-up is due.
 */

import { firstName } from './referral'
import { localDay } from './routine'
import type { JobRow } from './types'

/** Days with no word before a follow-up is due, when they gave no date themselves. */
export const FOLLOW_UP_DAYS = 5
/** Follow-ups to one person at most: after as many with no answer they are left alone. */
export const MOST_FOLLOW_UPS = 2
/** The furthest off a date they give may be, in days: past that it was misread. */
export const FURTHEST_DAYS = 120

/** Where a follow-up date comes from: their own words, the days counted, or you. */
export const DATE_SOURCES = ['words', 'days', 'you'] as const
export type DateSource = (typeof DATE_SOURCES)[number]

/** What is open with someone who was asked. `you`: something only the user can do. `them`: they said they would do something. */
export type NextMove = {
  who: 'you' | 'them'
  /** What it is: for the user, "Email your resume to ..."; for them, what follows their name, such as "is checking with the team". */
  text: string
  /** YYYY-MM-DD in local time, when a follow-up is due. Null while it is the user's move. */
  on: string | null
  from: DateSource | null
  /** Their words the date rests on. */
  quote: string | null
}

/**
 * An open step on a job, in the order they matter: a reply or follow-up that
 * waits for you to send it (`reply`, `quiet`), something only you can do
 * (`todo`), a referral link to apply through (`link`), and someone who is on it (`wait`).
 */
export const STEP_KINDS = ['reply', 'todo', 'quiet', 'link', 'wait'] as const
export type StepKind = (typeof STEP_KINDS)[number]

export type NextStep = {
  kind: StepKind
  jobId: number
  name: string
  askId: number | null
  replyId: number | null
  /** What is open, with whose name it needs: "Sana Rao is checking with the team". */
  text: string
  /** The same beside their name: "Checking with the team". */
  short: string
  on: string | null
  from: DateSource | null
  quote: string | null
  /** When they last wrote, or the link came. */
  since: string | null
  /** Follow-ups sent since they last wrote. */
  followUps: number
}

/** A job in Following up, with its open steps, yours first. */
export type FollowedJob = { job: JobRow; steps: NextStep[] }

/** Whether a step is the user's to do. */
export const isYours = (step: Pick<NextStep, 'kind'>): boolean => step.kind === 'reply' || step.kind === 'todo' || step.kind === 'quiet'

/** What follows a name, standing by itself: "is checking with the team" as "Checking with the team". */
export function bare(text: string): string {
  const rest = text.replace(/^is (?=\w+ing\b)/, '')
  return rest.charAt(0).toUpperCase() + rest.slice(1)
}

const dayOf = (day: string): Date => new Date(`${day}T12:00:00`)

/** The day so many days after another, both YYYY-MM-DD in local time. */
export function addDays(day: string, days: number): string {
  const at = dayOf(day)
  at.setDate(at.getDate() + days)
  return localDay(at)
}

export const isDay = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dayOf(value).getTime()) && localDay(dayOf(value)) === value

/** When a follow-up is due, counted from a moment something was last said. */
export const dueAfter = (at: Date | string): string => addDays(localDay(new Date(at)), FOLLOW_UP_DAYS)

/** A follow-up is due on its day, not after it. */
export const isDue = (on: string | null, today: string): boolean => on !== null && on <= today

/**
 * The follow-up date from the last day they named: the day after it. Refused,
 * with why, when that day lies before they wrote it or far off.
 */
export function dateGiven(day: string, written: Date | string): string | { error: string } {
  if (!isDay(day)) return { error: `${day} is not a date. Give it as YYYY-MM-DD.` }
  const wrote = localDay(new Date(written))
  if (day < wrote) return { error: `${day} is before they wrote it, on ${wrote}.` }
  if (day > addDays(wrote, FURTHEST_DAYS)) return { error: `${day} is more than ${FURTHEST_DAYS} days after they wrote it: read it again.` }
  return addDays(day, 1)
}

/** A plain follow-up, for when the user wants one now and nothing is written yet. */
export function followUpText(of: { name: string; role: string; reqId: string | null }): string {
  return `Hi ${firstName(of.name)}, hope you're doing well! Any news on the referral for the ${of.role} role${of.reqId ? ` (${of.reqId})` : ''}?\n\nHappy to send anything else you need.`
}

/** The first email address in a step, to copy. */
export const addressIn = (text: string): string | null => text.match(/[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[a-z]{2,}/i)?.[0] ?? null
