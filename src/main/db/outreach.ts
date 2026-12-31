import type { DatabaseSync } from 'node:sqlite'

import { DATE_SOURCES } from '../../shared/following'
import type { NextMove } from '../../shared/following'
import { OUTREACH_STATES } from '../../shared/types'
import type { JobOutreach, Outreach, OutreachState } from '../../shared/types'
import { now } from './database'

const COLUMNS = `o.id, o.job_id AS jobId, o.person_id AS personId, o.message, o.resume, o.state, o.sent, o.follow_ups AS followUps,
  o.next_who AS nextWho, o.next_text AS nextText, o.next_on AS nextOn, o.next_from AS nextFrom, o.next_quote AS nextQuote`

export const isOutreachState = (value: string): value is OutreachState => (OUTREACH_STATES as readonly string[]).includes(value)

type Row = Omit<Outreach, 'resume' | 'next'> & { resume: number; nextWho: string | null; nextText: string | null; nextOn: string | null; nextFrom: string | null; nextQuote: string | null }

function toOutreach(row: unknown): Outreach {
  const { nextWho, nextText, nextOn, nextFrom, nextQuote, ...rest } = row as Row
  const next: NextMove | null =
    nextWho === 'you' || nextWho === 'them' ? { who: nextWho, text: nextText ?? '', on: nextOn, from: DATE_SOURCES.find(one => one === nextFrom) ?? null, quote: nextQuote } : null
  return { ...rest, resume: Boolean(rest.resume), next }
}

/**
 * Outreach: each referral message, joining one job and one person at its
 * company. A row exists only once a message has gone, never changes after,
 * and you set where the ask stands.
 */
export class OutreachStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Records a message that went, `at` a time or now. One per job and person: a second one about the same job is refused. */
  add(entry: { jobId: number; personId: number; message: string; resume: boolean; at?: string }): number {
    if (this.find(entry.jobId, entry.personId)) throw new Error('That person was already asked about this job.')
    const result = this.db
      .prepare("INSERT INTO outreach (job_id, person_id, message, resume, state, sent) VALUES (?, ?, ?, ?, 'sent', ?)")
      .run(entry.jobId, entry.personId, entry.message, entry.resume ? 1 : 0, entry.at ?? now())
    return Number(result.lastInsertRowid)
  }

  get(id: number): Outreach | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM outreach o WHERE o.id = ?`).get(id)
    return row ? toOutreach(row) : null
  }

  find(jobId: number, personId: number): Outreach | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM outreach o WHERE o.job_id = ? AND o.person_id = ?`).get(jobId, personId)
    return row ? toOutreach(row) : null
  }

  /** Every message that went, with the name of who it went to. */
  all(): (Outreach & { name: string })[] {
    return this.db
      .prepare(`SELECT ${COLUMNS}, p.name FROM outreach o JOIN people p ON p.id = o.person_id ORDER BY o.id`)
      .all()
      .map(row => ({ ...toOutreach(row), name: (row as { name: string }).name }))
  }

  /** When the first message went, or null when none has. */
  firstSent(): string | null {
    return (this.db.prepare('SELECT MIN(sent) AS at FROM outreach').get() as { at: string | null }).at
  }

  /** What someone was asked, the newest first. */
  forPerson(personId: number): Outreach[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM outreach o WHERE o.person_id = ? ORDER BY o.sent DESC, o.id DESC`).all(personId).map(toOutreach)
  }

  setState(id: number, state: OutreachState): void {
    const result = this.db.prepare('UPDATE outreach SET state = ? WHERE id = ?').run(state, id)
    if (Number(result.changes) !== 1) throw new Error(`no outreach with id ${id}`)
  }

  /** What is open with someone, or null for nothing. `followUps` starts the count anew, or carries it on. */
  setNext(id: number, next: NextMove | null, followUps = 0): void {
    this.db
      .prepare('UPDATE outreach SET next_who = ?, next_text = ?, next_on = ?, next_from = ?, next_quote = ?, follow_ups = ? WHERE id = ?')
      .run(next?.who ?? null, next?.text ?? null, next?.on ?? null, next?.from ?? null, next?.quote ?? null, next ? followUps : 0, id)
  }

  /** Everyone with something open. */
  open(): Outreach[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM outreach o WHERE o.next_who IS NOT NULL ORDER BY o.next_on, o.id`).all().map(toOutreach)
  }

  /** Who was asked about a job, with whether each still works at its company. */
  forJob(jobId: number): JobOutreach[] {
    return this.db
      .prepare(
        `SELECT ${COLUMNS}, p.name, p.headline, p.profile_url AS profileUrl,
           COALESCE((SELECT ps.current FROM positions ps JOIN jobs j ON j.company_id = ps.company_id WHERE j.id = o.job_id AND ps.person_id = o.person_id), 0) AS current
         FROM outreach o JOIN people p ON p.id = o.person_id WHERE o.job_id = ? ORDER BY o.sent ASC, o.id ASC`,
      )
      .all(jobId)
      .map(row => {
        const { name, headline, profileUrl, current } = row as Pick<JobOutreach, 'name' | 'headline' | 'profileUrl'> & { current: number }
        return { ...toOutreach(row), name, headline, profileUrl, current: Boolean(current) }
      })
  }

  /** Every ask about a company's jobs, by person: what each was asked. */
  forCompany(companyId: number): (Outreach & { role: string })[] {
    return this.db
      .prepare(`SELECT ${COLUMNS}, j.role FROM outreach o JOIN jobs j ON j.id = o.job_id WHERE j.company_id = ? ORDER BY o.sent ASC, o.id ASC`)
      .all(companyId)
      .map(row => ({ ...toOutreach(row), role: (row as { role: string }).role }))
  }

  /** How many asks went about a job. */
  countFor(jobId: number): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM outreach WHERE job_id = ?').get(jobId) as { n: number }).n)
  }
}
