import type { DatabaseSync } from 'node:sqlite'

import { REFERRAL_STATUSES } from '../../shared/types'
import type { Referral, ReferralState } from '../../shared/types'
import { now } from './database'

type Row = Omit<Referral, 'email'> & { subject: string | null; sender: string | null; date: string | null; emailLink: string | null }

/**
 * Referrals that came with a link of their own to apply through, one per
 * job. The link carries the referral, so it is kept and opened exactly as
 * the email gave it.
 */
export class Referrals {
  constructor(private readonly db: DatabaseSync) {}

  get(jobId: number): Referral | null {
    const row = this.db
      .prepare(
        `SELECT r.job_id AS jobId, r.person_id AS personId, r.name, r.link, r.apply_by AS applyBy, r.at, r.state, r.tried, r.note,
           e.subject, e.sender, e.date, e.link AS emailLink, (SELECT l.need FROM left_jobs l WHERE l.job_id = r.job_id AND r.state = 'new') AS need
         FROM referrals r LEFT JOIN emails e ON e.id = r.email_id WHERE r.job_id = ?`,
      )
      .get(jobId) as Row | undefined
    if (!row) return null
    const { subject, sender, date, emailLink, ...rest } = row
    return { ...rest, email: emailLink ? { subject: subject ?? '', from: sender ?? '', date: date ?? '', link: emailLink } : null }
  }

  /** The referral a job can be applied through now: its link is unused, and the job is where a referral still helps. */
  open(jobId: number): Referral | null {
    const referral = this.get(jobId)
    if (referral?.state !== 'new') return null
    const { status } = this.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId) as { status: string }
    return (REFERRAL_STATUSES as readonly string[]).includes(status) ? referral : null
  }

  /** Every job with a referral to apply through, the newest first. */
  openJobs(): number[] {
    return this.db
      .prepare(
        `SELECT r.job_id AS id FROM referrals r JOIN jobs j ON j.id = r.job_id
         WHERE r.state = 'new' AND j.status IN (${REFERRAL_STATUSES.map(() => '?').join(', ')}) ORDER BY r.at DESC`,
      )
      .all(...REFERRAL_STATUSES)
      .map(row => Number((row as { id: number }).id))
  }

  /** Keeps a referral's link. A newer one takes the place of one not used yet; once one was used, it stands. Answers whether it was kept. */
  save(entry: { jobId: number; personId: number | null; name: string; link: string; applyBy: string | null; emailId: number | null }): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO referrals (job_id, person_id, name, link, apply_by, email_id, at, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'new')
         ON CONFLICT (job_id) DO UPDATE SET person_id = excluded.person_id, name = excluded.name, link = excluded.link, apply_by = excluded.apply_by,
           email_id = excluded.email_id, at = excluded.at WHERE referrals.state = 'new'`,
      )
      .run(entry.jobId, entry.personId, entry.name, entry.link, entry.applyBy, entry.emailId, now())
    return Number(result.changes) === 1
  }

  /** What applying through it came to. */
  settle(jobId: number, state: Exclude<ReferralState, 'new'>, note: string): void {
    this.db.prepare('UPDATE referrals SET state = ?, tried = ?, note = ? WHERE job_id = ?').run(state, now(), note.trim().slice(0, 300), jobId)
  }

  /** A run tried it, and it is still to be used. */
  tried(jobId: number): void {
    this.db.prepare('UPDATE referrals SET tried = ? WHERE job_id = ?').run(now(), jobId)
  }

  /** Forgets one that came from an email, when that email's change is undone and nothing went through it. */
  undo(jobId: number, emailId: number): void {
    this.db.prepare("DELETE FROM referrals WHERE job_id = ? AND email_id = ? AND state = 'new'").run(jobId, emailId)
  }
}
