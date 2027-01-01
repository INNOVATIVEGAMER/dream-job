/**
 * Asking first: a new job at a bigger company waits some days for a referral
 * before the app applies to it, since an application sent first can keep a
 * referral from counting. Until when it waits, and why.
 */

import type { Company, JobRow, OutreachState } from './types'

/** Days a job waits with nobody helping, unless Settings says otherwise. */
export const ASK_DAYS = 5
/** Days from the day it was found that a job waits at most while someone is helping. */
export const HELPING_DAYS = 14
/** Days the company's email may take after someone says they referred the user. */
export const REFERRED_DAYS = 3
/** Companies where a referral comes often enough to wait for: at a startup it hardly ever does. */
export const WAITING_STAGES: readonly string[] = ['scaleup', 'large']

/**
 * Why a wait ends when it does: the days are over (`days`), the user picked
 * the day (`you`), someone is helping (`helping`) or referred them with no
 * link yet (`referred`), the posting closes (`closes`), nobody is left to ask
 * (`nobody`), or a referral link is here to apply through (`link`).
 */
export const WAIT_REASONS = ['days', 'you', 'helping', 'referred', 'closes', 'nobody', 'link'] as const
export type WaitReason = (typeof WAIT_REASONS)[number]

/** Where a job not applied to yet stands. */
export type Wait = {
  /** YYYY-MM-DD in local time, when the routine applies with no referral: never before the next one runs. Null while a referral link waits. */
  on: string | null
  from: WaitReason
  /** The wait is over: a routine that runs today applies. */
  isDue: boolean
  /** The next routine applies, whenever that is. */
  isNext: boolean
  /** The last day to apply, when the posting gives one. */
  closesOn: string | null
  /** Connection requests sent there since the job was found, and how many of those people accepted. */
  requests: number
  accepted: number
  /** Requests there still without an answer. */
  out: number
  /** Connected there and not asked about anything yet. */
  toAsk: number
  asked: { name: string; state: OutreachState }[]
  /** Whether the daily routine is on: with it off, nothing is asked or applied to by itself. */
  isRoutineOn: boolean
}

/** A job in Asking first as its tab lists it. */
export type AskingJob = { job: JobRow; stage: Company['stage']; wait: Wait }

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** How many were asked: "2 people asked". */
export function askedText({ asked, from }: Wait): string {
  if (asked.length) return `${count(asked.length, 'person', 'people')} asked`
  return from === 'nobody' ? 'Nobody to ask' : 'Nobody asked yet'
}

/** What came of it so far: "1 cannot refer, 2 have not replied. 6 requests still out". */
export function soFarText({ asked, from, out, toAsk }: Wait): string {
  if (asked.length) {
    const silent = asked.filter(one => one.state === 'sent').length
    const no = asked.filter(one => one.state === 'declined' || one.state === 'left').length
    const answered = asked.length - silent - no
    const said = silent === asked.length ? 'No reply yet' : [no ? `${no} cannot refer` : '', answered ? `${answered} replied` : '', silent ? `${silent} ${silent === 1 ? 'has' : 'have'} not replied` : ''].filter(Boolean).join(', ')
    return [said, out ? `${count(out, 'request', 'requests')} still out` : ''].filter(Boolean).join('. ')
  }
  if (toAsk) return `${toAsk} connected already, asked in the next routine`
  if (out) return `${count(out, 'request', 'requests')} sent`
  return from === 'nobody' ? 'LinkedIn shows nobody who could refer you' : 'Requests go out in the next routine'
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Beside the date: "In 4 days", "In the next routine", or why it is sooner. */
export function whenText({ on, from, isNext }: Pick<Wait, 'on' | 'from' | 'isNext'>, today: string): string {
  if (on === null) return 'Through the referral link'
  if (isNext) return 'In the next routine'
  if (from === 'closes') return 'A day before it closes'
  const days = Math.round((Date.parse(on) - Date.parse(today)) / DAY_MS)
  return days === 1 ? 'Tomorrow' : `In ${days} days`
}
