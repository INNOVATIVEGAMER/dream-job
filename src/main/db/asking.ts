import type { DatabaseSync } from 'node:sqlite'

import { HELPING_DAYS, REFERRED_DAYS, WAITING_STAGES } from '../../shared/asking'
import type { AskingJob, Wait, WaitReason } from '../../shared/asking'
import { addDays, isDay } from '../../shared/following'
import { isUndisclosed } from '../../shared/referral'
import { localDay, MESSAGE_TRIES, nextRoutine } from '../../shared/routine'
import type { JobRow } from '../../shared/types'
import type { ActivityLog } from './activity'
import type { Companies } from './companies'
import type { Conversations } from './conversations'
import type { Jobs } from './jobs'
import type { OutreachStore } from './outreach'
import type { Referrals } from './referrals'
import type { SettingsStore } from './settings'

type Cause = { runId?: number | null; emailId?: number | null }

/** Days before a job was found that a look for people there still stands for it. */
const LOOK_STANDS_DAYS = 7

export type AskingDeps = {
  jobs: Jobs
  companies: Companies
  outreach: OutreachStore
  referrals: Referrals
  conversations: Conversations
  activity: ActivityLog
  settings: SettingsStore
  askBlock: (job: JobRow) => string | null
  clock?: () => Date
}

/**
 * Jobs that wait for a referral before the app applies. One date on the job,
 * `apply_on`, says it is not applied to yet; the rest is worked out from who
 * was asked, what they said and what the posting gives, so it is never stale.
 */
export class Asking {
  constructor(
    private readonly db: DatabaseSync,
    private readonly deps: AskingDeps,
  ) {}

  private now(): Date {
    return this.deps.clock?.() ?? new Date()
  }

  private today(): string {
    return localDay(this.now())
  }

  /** Whether a job just found is worth waiting with: at a bigger company that is named, and that the app would ask about, while the routine runs. */
  private isWorthIt(job: JobRow): boolean {
    const { settings, companies } = this.deps
    const routine = settings.routine()
    if (!routine.enabled || !routine.askFirst || !settings.portals().linkedin.enabled || !settings.referral().template.trim()) return false
    const company = companies.get(job.companyId)
    return !!company && !company.neverShow && !isUndisclosed(company.name) && WAITING_STAGES.includes(company.stage) && !this.deps.askBlock(job)
  }

  /** A job a hunt just found: it waits when a referral may still come. Answers whether it does. */
  found(jobId: number, runId: number | null): boolean {
    const job = this.deps.jobs.row(jobId)
    if (job?.status !== 'found' || !this.isWorthIt(job)) return false
    this.begin(jobId, { runId }, 'Asking first: a referral may still come here')
    return true
  }

  /** Starts a wait from today, whatever the company: a hunt's, or one the user sets by hand. */
  begin(jobId: number, cause: Cause = {}, text = 'You set it to wait for a referral'): void {
    const { jobs, settings } = this.deps
    this.db.prepare("UPDATE jobs SET apply_on = ?, apply_from = 'days' WHERE id = ?").run(addDays(this.today(), settings.routine().askDays), jobId)
    jobs.setStatus(jobId, 'asking', { ...cause, text })
  }

  /** The day to apply with no referral, as the user picked it: it stands. */
  setDate(jobId: number, on: string): void {
    const result = this.db.prepare("UPDATE jobs SET apply_on = ?, apply_from = 'you', updated_at = ? WHERE id = ? AND apply_on IS NOT NULL").run(on, new Date().toISOString(), jobId)
    if (Number(result.changes) !== 1) throw new Error('That job is not waiting for a referral any more.')
  }

  /** The last day to apply, as the posting states it. */
  setCloses(jobId: number, closesOn: string): void {
    if (isDay(closesOn)) this.db.prepare('UPDATE jobs SET closes_on = ? WHERE id = ?').run(closesOn, jobId)
  }

  /** Someone who says they referred the user in the company's own way, when no link came of it: the form is told who. */
  referrer(jobId: number): { name: string; personId: number } | null {
    if (this.deps.referrals.get(jobId)) return null
    const ask = this.deps.outreach.forJob(jobId).find(one => one.state === 'referred')
    return ask ? { name: ask.name, personId: ask.personId } : null
  }

  /** Where a job's wait stands, or null for a job that waits for nothing. */
  wait(jobId: number): Wait | null {
    const { jobs, outreach, referrals, conversations, companies, settings, activity } = this.deps
    const row = this.db.prepare('SELECT company_id AS companyId, found, apply_on AS applyOn, apply_from AS applyFrom, closes_on AS closesOn FROM jobs WHERE id = ?').get(jobId) as
      | { companyId: number; found: string; applyOn: string | null; applyFrom: string | null; closesOn: string | null }
      | undefined
    const job = jobs.row(jobId)
    if (!row?.applyOn || !job) return null
    const today = this.today()
    const asks = outreach.forJob(jobId)
    const people = this.peopleAt(row.companyId)
    // Counted from the morning it was found, in local time as its date is.
    const since = new Date(`${row.found}T00:00:00`).toISOString()
    const sent = this.db.prepare("SELECT DISTINCT person_id AS id FROM activity WHERE kind = 'request-sent' AND company_id = ? AND at >= ?").all(row.companyId, since).map(one => Number((one as { id: number }).id))
    const base = {
      closesOn: row.closesOn,
      requests: sent.length,
      accepted: sent.filter(id => people.connected.has(id)).length,
      out: people.requested,
      toAsk: people.toAsk,
      asked: asks.map(ask => ({ name: ask.name, state: ask.state })),
      isRoutineOn: settings.routine().enabled,
    }
    if (referrals.open(jobId)) return { ...base, on: null, from: 'link', isDue: false, isNext: false }

    const isOver = conversations.isCalledClosed(jobId)
    const referrer = this.referrer(jobId)
    const isHelped = job.status === 'following' && !isOver
    const looked = companies.lookedAt(row.companyId)
    const hasLooked = sent.length > 0 || (looked !== null && localDay(new Date(looked)) >= addDays(row.found, -LOOK_STANDS_DAYS))
    const isNobodyLeft = isOver || (hasLooked && !people.requested && !people.toAsk && !asks.some(ask => ask.state === 'sent'))

    let [on, from]: [string, WaitReason] = [row.applyOn, 'days']
    if (row.applyFrom === 'you') from = 'you'
    else if (referrer) {
      const told = activity.forJob(jobId).find(one => one.kind === 'outreach' && one.personId === referrer.personId && one.toState === 'referred')?.at
      ;[on, from] = [addDays(localDay(told ? new Date(told) : this.now()), REFERRED_DAYS), 'referred']
    } else if (isHelped) [on, from] = [[row.applyOn, addDays(row.found, HELPING_DAYS)].sort().at(-1)!, 'helping']
    else if (isNobodyLeft) [on, from] = [today, 'nobody']
    // A day to spare before it closes, whoever is helping.
    if (row.closesOn && addDays(row.closesOn, -1) < on) [on, from] = [addDays(row.closesOn, -1), 'closes']
    const next = nextRoutine(settings.routine(), settings.routineClock(), this.now())
    const nextDay = next ? localDay(next) : today
    return { ...base, on: on < nextDay ? nextDay : on, from, isDue: on <= today, isNext: !!next && on <= nextDay }
  }

  /** Who the user knows at a company: requests without an answer, connections, and those of them never asked about anything. */
  private peopleAt(companyId: number): { requested: number; connected: Set<number>; toAsk: number } {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.state, EXISTS (SELECT 1 FROM outreach o WHERE o.person_id = p.id) AS asked, COALESCE((SELECT t.tries FROM message_tries t WHERE t.person_id = p.id), 0) AS tries
         FROM people p JOIN positions ps ON ps.person_id = p.id AND ps.current = 1 WHERE ps.company_id = ?`,
      )
      .all(companyId) as { id: number; state: string; asked: number; tries: number }[]
    const connected = rows.filter(one => one.state === 'connected')
    return {
      requested: rows.filter(one => one.state === 'requested').length,
      connected: new Set(connected.map(one => Number(one.id))),
      toAsk: connected.filter(one => !one.asked && one.tries < MESSAGE_TRIES).length,
    }
  }

  /** Every job not applied to yet, those someone is helping with included. */
  private waiting(): JobRow[] {
    return this.deps.jobs.withStatuses(['asking', 'following']).filter(job => job.applyOn !== null)
  }

  /** The jobs in Asking first, the nearest date first. */
  list(): AskingJob[] {
    const { jobs, companies } = this.deps
    return jobs
      .withStatuses(['asking'])
      .flatMap(job => {
        const wait = this.wait(job.id)
        return wait ? [{ job, stage: companies.get(job.companyId)!.stage, wait }] : []
      })
      .sort((a, b) => (a.wait.on ?? '').localeCompare(b.wait.on ?? '') || a.job.company.localeCompare(b.job.company))
  }

  /** The companies of waiting jobs where nobody was sent a request for them yet, the nearest date first. */
  toReach(): number[] {
    return [...new Set(this.list().filter(({ wait }) => !wait.requests && wait.from !== 'nobody').map(({ job }) => job.companyId))]
  }

  /** Waiting jobs whose posting was not read today: one that closes meanwhile is known the same day. */
  toRead(): number[] {
    const today = this.today()
    return this.waiting().filter(({ id }) => {
      const checked = this.deps.jobs.get(id)?.postingChecked
      return !checked || localDay(new Date(checked)) < today
    }).map(job => job.id)
  }

  /** Ends every wait that is over, so the jobs are applied to like any other found one. With asking first turned off, all of them but those with a referral link. */
  endDue(cause: Cause): number[] {
    const isOn = this.deps.settings.routine().askFirst
    return this.waiting().flatMap(({ id }) => {
      const wait = this.wait(id)
      if (!wait || wait.from === 'link' || (isOn && !wait.isDue)) return []
      this.end(id, cause, isOn ? this.why(id, wait) : 'Asking first is turned off: it is applied to now')
      return [id]
    })
  }

  /** Puts a job back in found, to be applied to now. */
  end(jobId: number, cause: Cause = {}, text = 'You chose not to wait for a referral'): void {
    this.deps.jobs.setStatus(jobId, 'found', { ...cause, text })
  }

  private why(jobId: number, { from, closesOn }: Wait): string {
    const day = (on: string): string => new Date(`${on}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    switch (from) {
      case 'nobody':
        return 'Nobody there can refer you: it is applied to now'
      case 'closes':
        return `The posting closes on ${day(closesOn!)}: it is applied to now`
      case 'referred':
        return `No email came of ${this.referrer(jobId)?.name ?? 'the'}'s referral: it is applied to now, naming them`
      case 'helping':
        return `No referral in ${HELPING_DAYS} days: it is applied to now`
      case 'you':
        return 'The day you picked came with no referral: it is applied to now'
      default:
        return 'Nobody could refer you in time: it is applied to now'
    }
  }
}
