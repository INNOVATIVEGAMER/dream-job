import type { DatabaseSync } from 'node:sqlite'

import { ACTIVE_STATUSES, REFERRAL_STATUSES } from '../../shared/types'
import type { JobRow } from '../../shared/types'
import { LEFT_REASONS, MESSAGE_TRIES } from '../../shared/routine'
import type { AskCompany, LeftJob, LeftNote, LeftQuestion, LeftReason, SiteAccount } from '../../shared/routine'
import { now, questionKey } from './database'
import { JOB_FROM, JOB_ROW, toRow } from './jobs'

type LeftRow = { runId: number | null; at: string; reason: string; need: string; questions: string; tries: number; noteLink: string | null }

const LEFT = 'l.run_id AS runId, l.at, l.reason, l.need, l.questions, l.tries, l.link AS noteLink'

const listed = (statuses: readonly string[]): string => statuses.map(one => `'${one}'`).join(', ')

function questionsOf(text: string): LeftQuestion[] {
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? (parsed as LeftQuestion[]) : []
  } catch {
    return []
  }
}

/** What a run did, counted from its history. */
export type RunCount = { messages: number; messageCompanies: number; requests: number; requestCompanies: number; accepted: number }

/** What the daily routine keeps of its own: the jobs it left for the user, and messages that would not go. */
export class RoutineStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Notes what is left to do on a job. A job left before counts one more try. */
  leave(jobId: number, note: LeftNote, runId: number | null): void {
    this.db
      .prepare(
        `INSERT INTO left_jobs (job_id, run_id, at, reason, need, questions, link) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (job_id) DO UPDATE SET run_id = excluded.run_id, at = excluded.at, reason = excluded.reason, need = excluded.need,
           questions = excluded.questions, link = excluded.link, tries = left_jobs.tries + 1`,
      )
      .run(jobId, runId, now(), note.reason, note.need.trim().slice(0, 300), JSON.stringify((note.questions ?? []).map(one => ({ question: one.question.trim().slice(0, 300), hint: one.hint }))), note.link ?? null)
  }

  /** Forgets what was left on a job: it went out, or the user did the rest. */
  clear(jobId: number): void {
    this.db.prepare('DELETE FROM left_jobs WHERE job_id = ?').run(jobId)
  }

  /** Forgets what a try at applying left, but not an application the company wants finished. */
  clearTry(jobId: number): void {
    this.db.prepare("DELETE FROM left_jobs WHERE job_id = ? AND reason <> 'unfinished'").run(jobId)
  }

  /** The jobs left for the user: found ones not applied to, referrals not applied through, and applications still to be finished; every one, or those one routine left. Newest first. */
  left(routineId: number | null = null): Omit<LeftJob, 'hasTab'>[] {
    const answered = this.db.prepare('SELECT 1 FROM answers WHERE question_key = ?')
    return this.db
      .prepare(
        `SELECT ${JOB_ROW}, ${LEFT} FROM left_jobs l JOIN (${JOB_FROM}) ON j.id = l.job_id
         WHERE (j.status = 'found' OR (l.reason = 'unfinished' AND j.status IN (${listed(ACTIVE_STATUSES)}))
           OR (j.status IN (${listed(REFERRAL_STATUSES)}) AND EXISTS (SELECT 1 FROM referrals r WHERE r.job_id = j.id AND r.state = 'new'))) ${routineId === null ? '' : 'AND l.run_id IN (SELECT id FROM runs WHERE parent_id = ? OR id = ?)'} ORDER BY l.at DESC, j.id DESC`,
      )
      .all(...(routineId === null ? [] : [routineId, routineId]))
      .map(raw => {
        const { runId, at, reason, need, questions: asked, tries, noteLink, ...job } = raw as unknown as LeftRow & JobRow
        const questions = questionsOf(asked)
        return {
          job: toRow(job),
          runId,
          at,
          reason: (LEFT_REASONS as readonly string[]).includes(reason) ? (reason as LeftReason) : 'other',
          need,
          link: noteLink,
          questions,
          isAnswered: questions.length > 0 && questions.every(one => !!answered.get(questionKey(one.question))),
          tries: Number(tries),
        }
      })
  }

  /** What a run's history says it did. */
  count(runId: number): RunCount {
    const one = (kind: string, more = ''): { n: number; companies: number } =>
      this.db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT company_id) AS companies FROM activity WHERE run_id = ? AND kind = ? AND undone_at IS NULL ${more}`).get(runId, kind) as { n: number; companies: number }
    const messages = one('outreach')
    const requests = one('request-sent')
    return {
      messages: Number(messages.n),
      messageCompanies: Number(messages.companies),
      requests: Number(requests.n),
      requestCompanies: Number(requests.companies),
      accepted: Number(one('connected', "AND from_state = 'requested'").n),
    }
  }

  /** Requests accepted since a moment, however the app learned of them. */
  acceptedSince(at: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'connected' AND from_state = 'requested' AND undone_at IS NULL AND at >= ?").get(at) as { n: number }
    return Number(row.n)
  }

  requestsSince(at: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'request-sent' AND at >= ?").get(at) as { n: number }
    return Number(row.n)
  }

  messagesSince(at: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM outreach WHERE sent >= ?').get(at) as { n: number }
    return Number(row.n)
  }

  /**
   * Who could still be asked for a referral, by company: connections who work
   * there now, were never asked about anything and don't wait for an answer of
   * the user's, and its jobs that wait for a referral, or for word on an
   * application, whose posting isn't closed. `canAsk` holds each job to the user's own rules, such as the years
   * it asks.
   */
  askPool(canAsk: (job: JobRow) => boolean): AskCompany[] {
    const jobs = this.db
      .prepare(
        `SELECT ${JOB_ROW}, (SELECT COUNT(*) FROM outreach o WHERE o.job_id = j.id) AS asked FROM ${JOB_FROM}
         WHERE j.status IN ('asking', 'applied', 'outreached') AND COALESCE(j.posting_state, '') <> 'closed' AND c.never_show = 0 ORDER BY j.id`,
      )
      .all()
    const companies = new Map<number, AskCompany>()
    for (const raw of jobs) {
      const { asked, ...rest } = raw as unknown as JobRow & { asked: number }
      const job = toRow(rest)
      if (!canAsk(job)) continue
      const company = companies.get(job.companyId) ?? { companyId: job.companyId, jobs: [], people: [] }
      company.jobs.push({ id: job.id, sent: Number(asked), score: job.score ?? 0, isWaiting: job.applyOn !== null })
      companies.set(job.companyId, company)
    }
    const taken = new Set<number>()
    for (const row of this.db
      .prepare(
        `SELECT p.id, ps.company_id AS companyId FROM people p JOIN positions ps ON ps.person_id = p.id AND ps.current = 1
         WHERE p.state = 'connected' AND NOT EXISTS (SELECT 1 FROM outreach o WHERE o.person_id = p.id)
           AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.person_id = p.id AND r.state = 'waiting')
           AND COALESCE((SELECT t.tries FROM message_tries t WHERE t.person_id = p.id), 0) < ?
         ORDER BY COALESCE((SELECT t.tries FROM message_tries t WHERE t.person_id = p.id), 0), p.id`,
      )
      .all(MESSAGE_TRIES)) {
      const { id, companyId } = row as { id: number; companyId: number }
      const company = companies.get(companyId)
      // Someone at two of these companies is asked once.
      if (!company || taken.has(id)) continue
      taken.add(id)
      company.people.push(id)
    }
    return [...companies.values()].filter(company => company.people.length)
  }

  /** Counts a message that would not go to someone, so the next routine starts with others. `isFinal`: never try them again. */
  missed(personId: number, why: string, isFinal = false): void {
    this.db
      .prepare(
        `INSERT INTO message_tries (person_id, tries, last, why) VALUES (?, ?, ?, ?)
         ON CONFLICT (person_id) DO UPDATE SET tries = message_tries.tries + excluded.tries, last = excluded.last, why = excluded.why`,
      )
      .run(personId, isFinal ? MESSAGE_TRIES : 1, now(), why.slice(0, 300))
  }

  /** Companies where people were looked for since a moment, and nobody was found to ask. */
  lookedSince(at: string): Set<number> {
    return new Set(this.db.prepare('SELECT id FROM companies WHERE looked >= ?').all(at).map(row => Number((row as { id: number }).id)))
  }

  /**
   * Companies the user applied to where the app has reached nobody yet, the
   * newest application first: where requests go once today's are done.
   */
  unreached(): number[] {
    return this.db
      .prepare(
        `SELECT j.company_id AS companyId, MAX(j.id) AS newest FROM jobs j JOIN companies c ON c.id = j.company_id
         WHERE j.status IN (${ACTIVE_STATUSES.map(() => '?').join(', ')}) AND c.never_show = 0 AND COALESCE(j.posting_state, '') <> 'closed'
           AND NOT EXISTS (SELECT 1 FROM positions ps WHERE ps.company_id = j.company_id AND ps.current = 1)
         GROUP BY j.company_id ORDER BY newest DESC`,
      )
      .all(...ACTIVE_STATUSES)
      .map(row => Number((row as { companyId: number }).companyId))
  }
}

/** Whether a site took the app's password: not known yet, it did, or it did not. */
export type AccountState = 'new' | 'works' | 'refused'
type AccountRow = SiteAccount & { secret: string | null; state: AccountState }

/** The accounts the app made on companies' careers sites. A password is kept only locked, with a key the keychain holds. */
export class Accounts {
  constructor(private readonly db: DatabaseSync) {}

  /** Those that let the app in, or may: a password a site refused is nothing to show. */
  list(): SiteAccount[] {
    return this.db.prepare("SELECT id, host, email, how, made, used FROM accounts WHERE state <> 'refused' ORDER BY used DESC, id DESC").all().map(row => ({ ...row }) as SiteAccount)
  }

  byHost(host: string): AccountRow | null {
    const row = this.db.prepare('SELECT id, host, email, how, made, used, secret, state FROM accounts WHERE host = ?').get(host)
    return row ? ({ ...row } as AccountRow) : null
  }

  get(id: number): AccountRow | null {
    const row = this.db.prepare('SELECT id, host, email, how, made, used, secret, state FROM accounts WHERE id = ?').get(id)
    return row ? ({ ...row } as AccountRow) : null
  }

  /** Keeps an account. A new password is not known to work until the site takes it; one the site refused is not kept beside a Google sign-in. */
  save(entry: { host: string; email: string; how: SiteAccount['how']; secret: string | null }): void {
    const at = now()
    this.db
      .prepare(
        `INSERT INTO accounts (host, email, how, secret, made, used, state) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (host) DO UPDATE SET email = excluded.email, how = excluded.how, used = excluded.used, state = excluded.state,
           secret = COALESCE(excluded.secret, CASE WHEN accounts.state = 'refused' THEN NULL ELSE accounts.secret END)`,
      )
      .run(entry.host, entry.email, entry.how, entry.secret, at, at, entry.secret ? 'new' : 'works')
  }

  /** The site let the app in with it. */
  works(host: string): void {
    this.db.prepare("UPDATE accounts SET state = 'works' WHERE host = ?").run(host)
  }

  /** The site did not take the app's password: it is not used or shown again. `isUntried`: only one that never worked. */
  refuse(host: string, isUntried = false): void {
    this.db.prepare(`UPDATE accounts SET state = 'refused' WHERE host = ? AND secret IS NOT NULL ${isUntried ? "AND state = 'new'" : ''}`).run(host)
  }

  touch(host: string): void {
    this.db.prepare('UPDATE accounts SET used = ? WHERE host = ?').run(now(), host)
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
  }
}
