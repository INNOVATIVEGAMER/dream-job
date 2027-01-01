/** The daily routine: its settings, its steps, and what it leaves for the user. */

import { ASK_DAYS } from './asking'
import type { Conversation, JobRow, LaneStatus, Reply, RunStatus } from './types'

/** The steps, in the order they run. */
export const ROUTINE_STEPS = ['email', 'accepted', 'replies', 'referral', 'hunt', 'apply', 'connect'] as const
export type RoutineStepKey = (typeof ROUTINE_STEPS)[number]

export const ROUTINE_STEP_NAMES: Record<RoutineStepKey, string> = {
  email: 'Check email',
  accepted: 'Refresh connections',
  replies: 'Read replies',
  referral: 'Referral messages',
  hunt: 'Hunt',
  apply: 'Apply',
  connect: 'Connection requests',
}

export type RoutineSettings = {
  enabled: boolean
  /** When it starts, HH:MM in local time. */
  time: string
  /** Connection requests a day at most, those sent by hand included. */
  requestsPerDay: number
  /** New jobs at bigger companies wait for a referral before they are applied to. */
  askFirst: boolean
  /** How many days they wait with nobody helping. */
  askDays: number
}

export const DEFAULT_ROUTINE: RoutineSettings = { enabled: false, time: '09:00', requestsPerDay: 100, askFirst: true, askDays: ASK_DAYS }

/** Referral messages a routine sends beyond one for each person who accepted since the last. */
export const MESSAGES_FROM_BEFORE = 10
/** Referral messages to one company in one routine, at most. */
export const MESSAGES_PER_COMPANY = 2
/** A message that would not go this many times is not tried again. */
export const MESSAGE_TRIES = 3

/** One step of a routine: the run that did it, and what it came to. */
export type RoutineStep = {
  key: RoutineStepKey
  status: LaneStatus
  runId: number | null
  started: string | null
  ended: string | null
  result: string | null
}

export type RoutineState = {
  id: number
  status: RunStatus
  started: string
  ended: string | null
  result: string | null
  steps: RoutineStep[]
}

/** Why the routine left a job for the user. */
export const LEFT_REASONS = ['captcha', 'no-answer', 'account', 'code', 'identity', 'page', 'unconfirmed', 'unfinished', 'failed', 'other'] as const
export type LeftReason = (typeof LEFT_REASONS)[number]

export const LEFT_REASON_NAMES: Record<LeftReason, string> = {
  captcha: 'CAPTCHA',
  'no-answer': 'No saved answer',
  account: 'Needs a sign-in',
  code: 'Emailed code',
  identity: 'Asks for an ID',
  page: "Page can't be read",
  unconfirmed: 'Not confirmed',
  unfinished: 'Not finished',
  failed: "Didn't finish",
  other: 'Not applied',
}

export type LeftQuestion = { question: string; hint: string }

/** What is left to do on one job, as a session notes it. */
export type LeftNote = { reason: LeftReason; need: string; questions?: LeftQuestion[]; link?: string }

/** A job with something left to do: one a run could not apply to, or an application an email says is not finished. */
export type LeftJob = {
  job: JobRow
  runId: number | null
  at: string
  reason: LeftReason
  /** What is left to do, in one line. */
  need: string
  /** Where to do it, such as the email that asks for it. */
  link: string | null
  questions: LeftQuestion[]
  /** Every question it was left for has a saved answer now. */
  isAnswered: boolean
  /** How many routines tried it. */
  tries: number
  /** Its filled form is still open in a Chrome tab. */
  hasTab: boolean
}

/** A conversation a routine read, with the job it is about, whether that person was asked for a referral, and the answer waiting for the user. */
export type ReadReply = { conversation: Conversation; job: JobRow | null; isAsked: boolean; reply: Reply | null }

/** `tried` is every job its apply step took on, `applied` those that went out, `replies` the conversations it read. */
export type RoutineDetail = { routine: RoutineState; tried: JobRow[]; applied: JobRow[]; left: LeftJob[]; replies: ReadReply[] }

/** An account the app made on a company's careers site, signed in to with Google, or was the user's and got a new password from the app. */
export type SiteAccount = { id: number; host: string; email: string; how: 'password' | 'google' | 'reset'; made: string; used: string }

/* ------------------------------------------------------------------ */
/* When it runs                                                        */
/* ------------------------------------------------------------------ */

export const isTime = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)

/** When the computer is woken for a routine at `time`: a minute before. */
export function wakeTime(time: string): string {
  const [hours = 0, minutes = 0] = time.split(':').map(Number)
  const at = (hours * 60 + minutes + 24 * 60 - 1) % (24 * 60)
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`
}

/** When macOS wakes the computer by itself each day: for the routine, or at a time something else set. */
export type WakeState = { at: string | null; other: string | null }

/** The day a moment falls on, YYYY-MM-DD in local time. */
export function localDay(at: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** What the timer goes by: when it was last switched on or given a time, and the last day it started a routine. */
export type RoutineClock = { since: string | null; lastDay: string | null }

function slotOn(day: Date, time: string): Date {
  const [hours = 0, minutes = 0] = time.split(':').map(Number)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes)
}

/** Whether today's time is still ahead of being used: not started today, and not already past when the time was set. */
function isOpen(slot: Date, clock: RoutineClock): boolean {
  return clock.lastDay !== localDay(slot) && (!clock.since || slot.getTime() > Date.parse(clock.since))
}

/**
 * Whether the routine should start now: today's time has come and it hasn't
 * started today. A time missed while the computer slept counts, later the
 * same day; one already past when it was set waits for tomorrow.
 */
export function isDue(settings: RoutineSettings, clock: RoutineClock, now: Date): boolean {
  if (!settings.enabled || !isTime(settings.time)) return false
  const slot = slotOn(now, settings.time)
  return now >= slot && isOpen(slot, clock)
}

/** When the routine starts next, or null when it is off. */
export function nextRoutine(settings: RoutineSettings, clock: RoutineClock, now: Date): Date | null {
  if (!settings.enabled || !isTime(settings.time)) return null
  const today = slotOn(now, settings.time)
  if (isOpen(today, clock)) return today > now ? today : now
  return slotOn(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), settings.time)
}

/* ------------------------------------------------------------------ */
/* Who gets a referral message                                         */
/* ------------------------------------------------------------------ */

/** A company with people to ask: its jobs, with the messages each has had and whether it waits for a referral, and who is still to ask. */
export type AskCompany = { companyId: number; jobs: { id: number; sent: number; score: number; isWaiting: boolean }[]; people: number[] }

export type Ask = { jobId: number; personId: number }

/**
 * Who to message today, spread out: companies take turns, those with a job
 * that waits for a referral first, then the one with the fewest messages so
 * far, at most `perCompany` each. At a company with several jobs each message
 * is about one that waits, or the one with the fewest so far. Who accepted
 * last plays no part.
 */
export function spreadAsks(companies: readonly AskCompany[], count: number, perCompany = MESSAGES_PER_COMPANY): Ask[] {
  const pool = companies
    .filter(company => company.jobs.length && company.people.length)
    .map(company => ({
      jobs: company.jobs.map(job => ({ ...job })),
      people: [...company.people],
      today: 0,
      sent: company.jobs.reduce((sum, job) => sum + job.sent, 0),
      best: Math.max(...company.jobs.map(job => job.score)),
      isWaiting: company.jobs.some(job => job.isWaiting),
      id: company.companyId,
    }))
  const asks: Ask[] = []
  while (asks.length < count) {
    const next = pool
      .filter(company => company.people.length && company.today < perCompany)
      .sort((a, b) => Number(b.isWaiting) - Number(a.isWaiting) || a.today - b.today || a.sent - b.sent || b.best - a.best || a.id - b.id)[0]
    if (!next) break
    const job = [...next.jobs].sort((a, b) => Number(b.isWaiting) - Number(a.isWaiting) || a.sent - b.sent || b.score - a.score || a.id - b.id)[0]!
    asks.push({ jobId: job.id, personId: next.people.shift()! })
    job.sent++
    next.sent++
    next.today++
  }
  return asks
}

/** Whether a routine tries a job it left before again: once its questions all have answers, or a second time after a page or session that failed. */
export function canRetry(left: Pick<LeftJob, 'reason' | 'tries' | 'isAnswered'>): boolean {
  if (left.reason === 'no-answer') return left.isAnswered
  return (left.reason === 'page' || left.reason === 'failed') && left.tries < 2
}
