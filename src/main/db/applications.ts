import type { DatabaseSync } from 'node:sqlite'

import { answerOf } from '../../shared/form'
import type { Application, ApplicationForm, FormField, JobLogin, LoginKind } from '../../shared/types'
import { now } from './database'

const COLUMNS = 'id, job_id AS jobId, run_id AS runId, lane, sent, route, by_user AS byUser, reviewed AS isReviewed, referred_by AS referredBy, url, title, fields'

type Row = Omit<Application, 'byUser' | 'isReviewed' | 'fields'> & { lane: string | null; byUser: number; isReviewed: number; fields: string }

function fieldsOf(text: string): FormField[] {
  try {
    const fields: unknown = JSON.parse(text)
    return Array.isArray(fields) ? (fields as FormField[]) : []
  } catch {
    return []
  }
}

const toApplication = ({ lane: _lane, ...row }: Row): Application => ({ ...row, byUser: row.byUser === 1, isReviewed: row.isReviewed === 1, fields: fieldsOf(row.fields) })

/** How an earlier application answered one question. */
export type PastAnswer = { jobId: number; sent: string; question: string; answer: string; isWritten: boolean }

/**
 * Every application that went out, each with its form as it was sent: the
 * questions, and the answer each field held when the last button was pressed.
 */
export class Applications {
  constructor(private readonly db: DatabaseSync) {}

  /**
   * Keeps an application that went out. Each answer is saved as it went: one
   * the user set stands in for what the page held, so nothing is left pending.
   */
  add(entry: { jobId: number; runId: number | null; lane: string | null; route: string; byUser: boolean; referredBy?: string | null; form: ApplicationForm | null }): number {
    const fields = (entry.form?.fields ?? []).map(field => ({ ...field, value: answerOf(field), isOnPage: false, isStuck: false }))
    const result = this.db
      .prepare('INSERT INTO applications (job_id, run_id, lane, sent, route, by_user, reviewed, referred_by, url, title, fields) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)')
      .run(entry.jobId, entry.runId, entry.lane, entry.form?.sent ?? now(), entry.route, entry.byUser ? 1 : 0, entry.referredBy ?? null, entry.form?.url ?? '', entry.form?.title ?? '', JSON.stringify(fields))
    return Number(result.lastInsertRowid)
  }

  /** A job's applications, newest first. Usually one. */
  forJob(jobId: number): Application[] {
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM applications WHERE job_id = ? ORDER BY id DESC`)
      .all(jobId)
      .map(row => toApplication({ ...row } as Row))
  }

  /** The forms a run sent, by the session each went out in. */
  forRun(runId: number): Map<string, ApplicationForm> {
    const forms = new Map<string, ApplicationForm>()
    for (const row of this.db.prepare(`SELECT ${COLUMNS} FROM applications WHERE run_id = ? ORDER BY id`).all(runId)) {
      const { lane } = row as Row
      const application = toApplication({ ...row } as Row)
      if (lane === null) continue
      forms.set(lane, { url: application.url, title: application.title, page: 0, fields: application.fields, sent: application.sent })
    }
    return forms
  }

  /**
   * How earlier applications answered questions that hold every one of these
   * words, newest first: what was said about notice period, or pay, last time.
   * `isUsersOnly` leaves out what Claude filled in on forms nobody read.
   */
  answers(words: string, limit = 40, isUsersOnly = false): PastAnswer[] {
    const wanted = words.toLowerCase().split(/\s+/).filter(Boolean)
    if (wanted.length === 0) return []
    const found: PastAnswer[] = []
    for (const row of this.db.prepare(`SELECT ${COLUMNS} FROM applications ORDER BY id DESC LIMIT 500`).all()) {
      const application = toApplication({ ...row } as Row)
      for (const field of application.fields) {
        const question = field.label.toLowerCase()
        if (!field.value.trim() || !wanted.every(word => question.includes(word))) continue
        // Theirs: on a form they read before it went, or an answer they set themselves.
        if (isUsersOnly && !application.isReviewed && field.by !== 'you') continue
        found.push({ jobId: application.jobId, sent: application.sent, question: field.label, answer: field.value, isWritten: field.isWritten })
        if (found.length >= limit) return found
      }
    }
    return found
  }
}

/**
 * How each application got into its site, one row per job, run and site. The
 * password itself stays with the account, locked: here is only which one.
 */
export class Logins {
  constructor(private readonly db: DatabaseSync) {}

  /** Notes how a run signed in for a job. The last way it did on a site stands, and going without an account never replaces one. */
  save(entry: { jobId: number; runId: number | null; host: string; how: LoginKind; email: string | null; hasFailed?: boolean }): void {
    this.db
      .prepare(
        `INSERT INTO job_logins (job_id, run_id, host, how, email, failed, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (job_id, run_id, host) ${
           entry.how === 'none' ? 'DO NOTHING' : 'DO UPDATE SET how = excluded.how, email = COALESCE(excluded.email, job_logins.email), failed = excluded.failed, at = excluded.at'
         }`,
      )
      .run(entry.jobId, entry.runId, entry.host, entry.how, entry.email, entry.hasFailed ? 1 : 0, now())
  }

  /**
   * An application a run sent to a site: whatever sign-in failed on the way
   * was not needed. With no other, Chrome was still signed in to the app's
   * account there, or the site asked for none.
   */
  sent(jobId: number, runId: number, host: string): void {
    this.db.prepare('DELETE FROM job_logins WHERE job_id = ? AND run_id = ? AND failed = 1').run(jobId, runId)
    if (this.db.prepare('SELECT 1 FROM job_logins WHERE job_id = ? AND run_id = ?').get(jobId, runId)) return
    const account = this.db.prepare("SELECT how, email FROM accounts WHERE host = ? AND state <> 'refused'").get(host) as { how: LoginKind; email: string } | undefined
    this.save({ jobId, runId, host, how: account?.how ?? 'none', email: account?.email ?? null })
  }

  /** A job's sign-ins, newest first. */
  forJob(jobId: number): JobLogin[] {
    return this.db
      .prepare(
        `SELECT l.id, l.run_id AS runId, l.host, l.how, l.email, l.failed AS hasFailed, l.at, CASE WHEN a.secret IS NOT NULL AND a.state <> 'refused' THEN a.id END AS accountId
         FROM job_logins l LEFT JOIN accounts a ON a.host = l.host AND l.how IN ('password', 'reset') WHERE l.job_id = ? ORDER BY l.at DESC, l.id DESC`,
      )
      .all(jobId)
      .map(raw => {
        const row = raw as Omit<JobLogin, 'hasFailed'> & { hasFailed: number }
        return { ...row, hasFailed: Boolean(row.hasFailed) }
      })
  }
}
