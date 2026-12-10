import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

import { FUNDED_PLACES, FUNDED_STAGES, isFundingSource, MESSAGE_STATES, raisedRange, ROUND_LABELS, RULE_REASONS } from '../../shared/funded'
import type {
  EmailSource,
  FundedDetail,
  FundedMessage,
  FundedMessageRow,
  FundedPerson,
  FundedPlace,
  FundedQuery,
  FundedRow,
  FundedRun,
  FundedStage,
  FundingSource,
  MessageChannel,
  MessageEdit,
  MessageFact,
  MessageState,
  RoundLabel,
  RuleReason,
} from '../../shared/funded'
import type { ActivityLog } from './activity'
import type { Companies } from './companies'
import { linkKey } from '../../shared/links'
import { companyKey, now, today } from './database'

const ROW = `f.company_id AS companyId, c.name, f.stage, f.starred, f.place, f.about, f.round, f.raised, f.announced, f.source, f.location, f.roles, f.score,
  f.rule_reason AS ruleReason, f.rule_line AS ruleLine, f.updated`

const FROM = 'funded f JOIN companies c ON c.id = f.company_id'

const PERSON = `p.id, p.company_id AS companyId, p.name, p.title, p.email, p.email_source AS emailSource, p.email_note AS emailNote,
  p.linkedin_url AS linkedinUrl, p.person_id AS personId`

const MESSAGE = `m.id, m.person_id AS personId, m.company_id AS companyId, m.kind, m.channel, m.to_address AS "to", m.subject, m.body, m.facts,
  m.state, m.created, m.sent`

const MESSAGE_ROW = `${MESSAGE}, c.name AS company, p.name AS person, p.title, p.email_source AS emailSource, p.email_note AS emailNote,
  p.linkedin_url AS linkedinUrl, f.round, f.raised, f.announced`

const MESSAGE_FROM = `funded_messages m JOIN funded_people p ON p.id = m.person_id JOIN companies c ON c.id = m.company_id
  JOIN funded f ON f.company_id = m.company_id`

const oneOf = <T extends string>(all: readonly T[], value: unknown, fallback: T): T => ((all as readonly unknown[]).includes(value) ? (value as T) : fallback)

function parseList<T>(value: unknown): T[] {
  if (typeof value !== 'string' || !value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

const toRow = (row: unknown): FundedRow => {
  const value = row as Omit<FundedRow, 'starred' | 'place'> & { source: string; round: string; stage: string; ruleReason: string | null; starred: unknown; place: unknown }
  return {
    ...value,
    stage: oneOf(FUNDED_STAGES, value.stage, 'shortlisted'),
    // SQLite gives the star as 0 or 1.
    starred: Boolean(value.starred),
    place: (FUNDED_PLACES as readonly unknown[]).includes(value.place) ? (value.place as FundedPlace) : null,
    round: oneOf(ROUND_LABELS, value.round, 'not-stated'),
    source: isFundingSource(value.source) ? value.source : 'techcrunch',
    ruleReason: value.ruleReason ? oneOf(RULE_REASONS, value.ruleReason, 'other') : null,
  }
}

const toPerson = (row: unknown): FundedPerson => ({ ...(row as FundedPerson) })

const toMessage = (row: unknown): FundedMessage => {
  const value = row as Omit<FundedMessage, 'facts'> & { facts: string }
  return { ...value, state: oneOf(MESSAGE_STATES, value.state, 'draft'), facts: parseList<MessageFact>(value.facts) }
}

/** A round in a few words, as it sits under a person's name: "Seed, $4.2M, 18 Nov". */
function roundLine(row: { round: string; raised: string; announced: string | null }): string {
  const names: Record<string, string> = { 'pre-seed': 'Pre-seed', seed: 'Seed', 'series-a': 'Series A', 'series-b': 'Series B', later: 'Later round' }
  return [names[row.round] ?? '', row.raised, row.announced ?? ''].filter(Boolean).join(', ')
}

const toMessageRow = (row: unknown): FundedMessageRow => {
  const { raised, announced, ...rest } = row as Omit<FundedMessageRow, 'facts'> & { facts: string; raised: string; announced: string | null }
  return { ...rest, ...toMessage(rest), round: roundLine({ round: rest.round, raised, announced }) }
}

/** A startup a funding hunt keeps. */
export type NewFunded = {
  name: string
  about: string
  round: RoundLabel
  raised: string
  announced: string | null
  investors: string
  /** The source's own words about the round. */
  line: string
  source: FundingSource
  sourceLink: string | null
  location: string
  place: FundedPlace
  roles: string
  website: string | null
  careersUrl: string | null
  headcount: string | null
  score: number
  scoreReasons: string[]
}

/** A startup a funding hunt rules out, with the source's own words that did it. */
export type RuledOut = { name: string; about: string; source: FundingSource; sourceLink: string | null; round: RoundLabel; line: string; reason: RuleReason }

export type NewPerson = {
  companyId: number
  name: string
  title: string
  email: string | null
  emailSource: EmailSource | null
  emailNote: string
  linkedinUrl: string | null
}

export type NewMessage = {
  personId: number
  kind: 'first' | 'follow-up'
  channel: MessageChannel
  to: string | null
  subject: string
  body: string
  facts: MessageFact[]
}

/** The states a message waits on the user in. */
const PENDING: readonly MessageState[] = ['draft', 'approved']
/** The states a message has gone out in, whatever came back. */
const OUT: readonly MessageState[] = ['sent', 'requested', 'bounced', 'replied']

/**
 * Funded startups: what a funding hunt kept of a company, the people there to
 * write to, and each message to them. The company itself is the tracker's own
 * record, so a job it posts later lands on the same page. A startup's stage
 * follows its messages, until the user closes it or rules it out.
 */
export class Funded {
  constructor(
    private readonly db: DatabaseSync,
    private readonly companies: Companies,
    private readonly activity: ActivityLog,
  ) {}

  private rows(where: string, params: SQLInputValue[], order = 'f.score DESC, f.updated DESC'): FundedRow[] {
    return this.db.prepare(`SELECT ${ROW} FROM ${FROM} WHERE ${where} ORDER BY ${order}`).all(...params).map(toRow)
  }

  row(companyId: number): FundedRow | null {
    return this.rows('f.company_id = ?', [companyId])[0] ?? null
  }

  /** The funded startup with this name, however it is spelled. */
  byName(name: string): FundedRow | null {
    const company = this.companies.byName(name)
    return company ? this.row(company.id) : null
  }

  /** Every startup a hunt has seen, newest first: a hunt is told these so it doesn't read them again. */
  names(limit = 400): string[] {
    return this.db
      .prepare(`SELECT c.name FROM ${FROM} ORDER BY f.added DESC LIMIT ?`)
      .all(limit)
      .map(row => (row as { name: string }).name)
  }

  /** The announcements earlier hunts recorded a startup from, as link keys: a hunt marks these on a listing. */
  sourceKeys(): Set<string> {
    return new Set(
      this.db
        .prepare('SELECT source_link AS link FROM funded WHERE source_link IS NOT NULL')
        .all()
        .map(row => linkKey((row as { link: string }).link)),
    )
  }

  private note(companyId: number, text: string, runId: number | null = null, toState: string | null = null): void {
    this.activity.add({ kind: 'funded', companyId, text, runId, toState })
  }

  private touch(companyId: number): void {
    this.db.prepare('UPDATE funded SET updated = ? WHERE company_id = ?').run(now(), companyId)
  }

  /** Keeps a startup a hunt shortlisted. The company is created when the tracker doesn't have it. */
  addShortlisted(entry: NewFunded, runId: number | null): number {
    const companyId = this.companies.resolve(entry.name, 'startup')
    this.companies.setLinks(companyId, { website: entry.website, headcount: entry.headcount })
    this.db
      .prepare(
        `INSERT INTO funded (company_id, stage, about, round, raised, announced, investors, line, source, source_link, location, place, roles, careers_url,
           careers_checked, score, score_reasons, run_id, added, updated)
         VALUES (?, 'shortlisted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        companyId,
        entry.about.trim(),
        entry.round,
        entry.raised.trim(),
        entry.announced,
        entry.investors.trim(),
        entry.line.trim(),
        entry.source,
        entry.sourceLink,
        entry.location.trim(),
        entry.place,
        entry.roles.trim(),
        entry.careersUrl,
        entry.careersUrl ? now() : null,
        entry.score,
        JSON.stringify(entry.scoreReasons),
        runId,
        today(),
        now(),
      )
    this.note(companyId, `Shortlisted by a funding hunt, score ${entry.score}`, runId, 'shortlisted')
    return companyId
  }

  /** Keeps a startup a hunt ruled out, so the next hunt knows it and the user can bring it back. */
  addRuledOut(entry: RuledOut, runId: number | null): number {
    const companyId = this.companies.resolve(entry.name, 'startup')
    this.db
      .prepare(
        `INSERT INTO funded (company_id, stage, about, round, source, source_link, rule_reason, rule_line, run_id, added, updated)
         VALUES (?, 'ruled-out', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(companyId, entry.about.trim(), entry.round, entry.source, entry.sourceLink, entry.reason, entry.line.trim(), runId, today(), now())
    return companyId
  }

  /**
   * The filters as SQL over a startup's own row. Ruled-out startups carry no
   * star, score, amount or place worth filtering by, so there only the reason
   * counts; everywhere else the reason doesn't.
   */
  private filtered(query: FundedQuery): { where: string; params: SQLInputValue[] } {
    const where: string[] = []
    const params: SQLInputValue[] = []
    if (query.stage === 'ruled-out') {
      if (query.reason) {
        where.push('f.rule_reason = ?')
        params.push(query.reason)
      }
    } else {
      if (query.starred !== null) where.push(`f.starred = ${query.starred ? 1 : 0}`)
      if (query.minScore !== null) {
        where.push('f.score >= ?')
        params.push(query.minScore)
      }
      // Each list empty, or holding every choice, filters nothing.
      if (query.places.length > 0 && query.places.length < FUNDED_PLACES.length) {
        where.push(`f.place IN (${query.places.map(() => '?').join(', ')})`)
        params.push(...query.places)
      }
    }
    return { where: where.map(one => ` AND ${one}`).join(''), params }
  }

  /** Whether what a startup raised, as written, is in one of the ranges asked for. */
  private inRange(query: FundedQuery, raised: string): boolean {
    return query.stage === 'ruled-out' || query.raised.length === 0 || query.raised.includes(raisedRange(raised))
  }

  list(query: FundedQuery): FundedRow[] {
    const search = query.search.trim().toLowerCase()
    const filters = this.filtered(query)
    const where = `${search ? ' AND (lower(c.name) LIKE ? OR lower(f.about) LIKE ?)' : ''}${filters.where}`
    const params: SQLInputValue[] = [...(search ? [`%${search}%`, `%${search}%`] : []), ...filters.params]
    const rows =
      query.stage === 'review'
        ? this.rows(`f.company_id IN (SELECT company_id FROM funded_messages WHERE state IN ('draft', 'approved'))${where}`, params)
        : this.rows(`f.stage = ?${where}`, [query.stage, ...params], query.stage === 'ruled-out' ? 'f.updated DESC' : 'f.score DESC, f.updated DESC')
    return rows.filter(row => this.inRange(query, row.raised))
  }

  /** Stars startups or takes the star off, to come back to them. A mark for the user: it moves nothing. */
  setStarred(companyIds: readonly number[], starred: boolean): void {
    const unique = [...new Set(companyIds)]
    if (unique.length === 0) return
    this.db.prepare(`UPDATE funded SET starred = ? WHERE company_id IN (${unique.map(() => '?').join(', ')})`).run(starred ? 1 : 0, ...unique)
  }

  /** Startups in each stage. To review counts every startup with an email waiting for the user, wherever else it stands. */
  counts(): Record<FundedStage, number> {
    const counts = Object.fromEntries(FUNDED_STAGES.map(stage => [stage, 0])) as Record<FundedStage, number>
    for (const row of this.db.prepare('SELECT stage, COUNT(*) AS n FROM funded GROUP BY stage').all()) {
      const { stage, n } = row as { stage: string; n: number }
      if ((FUNDED_STAGES as readonly string[]).includes(stage)) counts[stage as FundedStage] = Number(n)
    }
    counts.review = Number(
      (this.db.prepare("SELECT COUNT(DISTINCT company_id) AS n FROM funded_messages WHERE state IN ('draft', 'approved')").get() as { n: number }).n,
    )
    return counts
  }

  /** Startups still in play: shortlisted, written to, or replied. */
  pipelineCount(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM funded WHERE stage IN ('shortlisted', 'review', 'sent', 'replied')").get() as { n: number }).n)
  }

  /** What one funding hunt added, as it left them: a startup the user has since moved shows where it is now. */
  byRun(runId: number): FundedRun {
    const mine = this.rows('f.run_id = ?', [runId], 'f.score DESC, c.name COLLATE NOCASE')
    return { shortlisted: mine.filter(row => row.ruleReason === null), ruledOut: mine.filter(row => row.ruleReason !== null) }
  }

  /** Moves a startup at the user's word: ruled out, closed, or back to where its messages put it. */
  setStage(companyId: number, stage: 'shortlisted' | 'closed' | 'ruled-out', why = ''): void {
    const row = this.row(companyId)
    if (!row) throw new Error('That startup is no longer in Funded.')
    if (stage === 'shortlisted') {
      this.db.prepare("UPDATE funded SET stage = 'shortlisted', rule_reason = NULL, rule_line = NULL, updated = ? WHERE company_id = ?").run(now(), companyId)
      this.restage(companyId)
      this.note(companyId, row.stage === 'ruled-out' ? 'Shortlisted by you' : 'Reopened by you', null, 'shortlisted')
      return
    }
    if (row.stage === stage) return
    if (stage === 'ruled-out') {
      this.db
        .prepare("UPDATE funded SET stage = 'ruled-out', rule_reason = 'other', rule_line = ?, updated = ? WHERE company_id = ?")
        .run(why.trim() || 'Ruled out by you', now(), companyId)
      // Emails written and not yet sent go with it.
      this.db.prepare("UPDATE funded_messages SET state = 'skipped' WHERE company_id = ? AND state IN ('draft', 'approved')").run(companyId)
    } else {
      this.db.prepare("UPDATE funded SET stage = 'closed', updated = ? WHERE company_id = ?").run(now(), companyId)
    }
    this.note(companyId, stage === 'ruled-out' ? `Ruled out by you${why.trim() ? `: ${why.trim()}` : ''}` : why.trim() || 'Closed by you', null, stage)
  }

  /** Closes a startup that never wrote back, for the email check. */
  close(companyId: number, text: string, runId: number | null): void {
    this.db.prepare("UPDATE funded SET stage = 'closed', updated = ? WHERE company_id = ?").run(now(), companyId)
    this.note(companyId, text, runId, 'closed')
  }

  /** Works out where a startup stands from its messages. One the user closed or ruled out stays there. */
  restage(companyId: number): void {
    const row = this.row(companyId)
    if (!row || row.stage === 'closed' || row.stage === 'ruled-out') return
    const states = this.db
      .prepare('SELECT state FROM funded_messages WHERE company_id = ?')
      .all(companyId)
      .map(one => (one as { state: string }).state)
    const stage: FundedStage = states.includes('replied')
      ? 'replied'
      : states.some(state => state === 'sent' || state === 'requested' || state === 'bounced')
        ? 'sent'
        : states.some(state => state === 'draft' || state === 'approved')
          ? 'review'
          : 'shortlisted'
    if (stage !== row.stage) this.db.prepare('UPDATE funded SET stage = ?, updated = ? WHERE company_id = ?').run(stage, now(), companyId)
  }

  /** What its careers page showed, in a few words. */
  setRoles(companyId: number, roles: string, careersUrl: string | null): void {
    this.db
      .prepare('UPDATE funded SET roles = ?, careers_url = COALESCE(?, careers_url), careers_checked = ?, updated = ? WHERE company_id = ?')
      .run(roles.trim(), careersUrl, now(), now(), companyId)
  }

  detail(companyId: number): FundedDetail | null {
    const row = this.db
      .prepare(
        `SELECT ${ROW}, f.investors, f.line, f.source_link AS sourceLink, f.careers_url AS careersUrl, f.careers_checked AS careersChecked,
           f.score_reasons AS scoreReasons FROM ${FROM} WHERE f.company_id = ?`,
      )
      .get(companyId) as (Record<string, unknown> & { scoreReasons: string | null }) | undefined
    if (!row) return null
    const people = this.people(companyId).map(person => ({ ...person, message: this.latestFor(person.id) }))
    return {
      ...toRow(row),
      investors: String(row['investors'] ?? ''),
      line: String(row['line'] ?? ''),
      sourceLink: (row['sourceLink'] as string | null) ?? null,
      careersUrl: (row['careersUrl'] as string | null) ?? null,
      careersChecked: (row['careersChecked'] as string | null) ?? null,
      scoreReasons: parseList<string>(row.scoreReasons),
      people,
    }
  }

  /* ---------------------------------------------------------------- people */

  people(companyId: number): FundedPerson[] {
    return this.db.prepare(`SELECT ${PERSON} FROM funded_people p WHERE p.company_id = ? ORDER BY p.id`).all(companyId).map(toPerson)
  }

  person(id: number): FundedPerson | null {
    const row = this.db.prepare(`SELECT ${PERSON} FROM funded_people p WHERE p.id = ?`).get(id)
    return row ? toPerson(row) : null
  }

  /**
   * Keeps someone at a startup. Someone already kept there by that name is
   * brought up to date: an address or a profile found now fills one missing,
   * and a published address replaces a likely one.
   */
  savePerson(entry: NewPerson, runId: number | null): { id: number; isNew: boolean } {
    const key = companyKey(entry.name)
    if (!key) throw new Error('A person needs a name.')
    const known = this.db.prepare('SELECT id FROM funded_people WHERE company_id = ? AND name_key = ?').get(entry.companyId, key) as { id: number } | undefined
    if (known) {
      const before = this.person(Number(known.id))!
      const takeEmail = !!entry.email && (!before.email || (before.emailSource === 'likely' && entry.emailSource === 'published'))
      this.db
        .prepare('UPDATE funded_people SET title = ?, email = ?, email_source = ?, email_note = ?, linkedin_url = ? WHERE id = ?')
        .run(
          entry.title.trim() || before.title,
          takeEmail ? entry.email : before.email,
          takeEmail ? entry.emailSource : before.emailSource,
          takeEmail ? entry.emailNote : before.emailNote,
          entry.linkedinUrl ?? before.linkedinUrl,
          before.id,
        )
      return { id: before.id, isNew: false }
    }
    const result = this.db
      .prepare(
        `INSERT INTO funded_people (company_id, name, name_key, title, email, email_source, email_note, linkedin_url, added)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(entry.companyId, entry.name.trim(), key, entry.title.trim(), entry.email, entry.emailSource, entry.emailNote.trim(), entry.linkedinUrl, today())
    const id = Number(result.lastInsertRowid)
    this.note(entry.companyId, `Found ${entry.name.trim()}${entry.title.trim() ? `, ${entry.title.trim()}` : ''}`, runId)
    this.touch(entry.companyId)
    return { id, isNew: true }
  }

  /** An address that bounced is dropped, so nothing is sent to it again. */
  dropEmail(personId: number, note: string): void {
    this.db.prepare('UPDATE funded_people SET email = NULL, email_source = NULL, email_note = ? WHERE id = ?').run(note, personId)
  }

  /** Ties someone to their row in People, once a LinkedIn request went to them. */
  linkPerson(id: number, personId: number): void {
    this.db.prepare('UPDATE funded_people SET person_id = ? WHERE id = ?').run(personId, id)
  }

  /* ---------------------------------------------------------------- messages */

  private messageRows(where: string, params: SQLInputValue[], order = 'm.created DESC, m.id DESC'): FundedMessageRow[] {
    return this.db.prepare(`SELECT ${MESSAGE_ROW} FROM ${MESSAGE_FROM} WHERE ${where} ORDER BY ${order}`).all(...params).map(toMessageRow)
  }

  message(id: number): FundedMessageRow | null {
    return this.messageRows('m.id = ?', [id])[0] ?? null
  }

  /** The newest message to someone that wasn't skipped. */
  latestFor(personId: number): FundedMessage | null {
    const row = this.db.prepare(`SELECT ${MESSAGE} FROM funded_messages m WHERE m.person_id = ? AND m.state != 'skipped' ORDER BY m.id DESC LIMIT 1`).get(personId)
    return row ? toMessage(row) : null
  }

  /** Whether someone already has a message of this kind that wasn't skipped. */
  hasMessage(personId: number, kind: 'first' | 'follow-up'): boolean {
    return this.db.prepare("SELECT 1 FROM funded_messages WHERE person_id = ? AND kind = ? AND state != 'skipped'").get(personId, kind) !== undefined
  }

  /** Keeps a message Claude wrote, to wait for the user. */
  addMessage(entry: NewMessage, runId: number | null): number {
    const person = this.person(entry.personId)
    if (!person) throw new Error('That person is no longer kept.')
    const result = this.db
      .prepare(
        `INSERT INTO funded_messages (person_id, company_id, kind, channel, to_address, subject, body, facts, state, created, run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(person.id, person.companyId, entry.kind, entry.channel, entry.to, entry.subject.trim(), entry.body.trim(), JSON.stringify(entry.facts), now(), runId)
    this.restage(person.companyId)
    this.touch(person.companyId)
    return Number(result.lastInsertRowid)
  }

  /** The user's own changes to a message that hasn't gone. */
  editMessage(id: number, edit: MessageEdit): void {
    const message = this.message(id)
    if (!message) throw new Error('That email is no longer kept.')
    if (!(PENDING as readonly string[]).includes(message.state) && message.state !== 'skipped') throw new Error('That email has already gone.')
    this.db
      .prepare('UPDATE funded_messages SET to_address = ?, subject = ?, body = ? WHERE id = ?')
      .run(edit.to !== undefined ? edit.to.trim() || null : message.to, edit.subject ?? message.subject, edit.body ?? message.body, id)
  }

  /** Approves, skips or reopens a message that hasn't gone. */
  decide(id: number, state: 'draft' | 'approved' | 'skipped'): void {
    const message = this.message(id)
    if (!message) throw new Error('That email is no longer kept.')
    if ((OUT as readonly string[]).includes(message.state)) throw new Error('That email has already gone.')
    if (message.state === state) return
    this.db.prepare('UPDATE funded_messages SET state = ? WHERE id = ?').run(state, id)
    this.restage(message.companyId)
    if (state === 'approved') this.note(message.companyId, `You approved the ${message.kind === 'follow-up' ? 'follow-up' : message.channel === 'email' ? 'email' : 'message'} to ${message.person}`)
    this.touch(message.companyId)
  }

  /** Records a message that went, or the LinkedIn request that goes before it. */
  markOut(id: number, state: 'sent' | 'requested', runId: number | null, threadId: string | null = null): void {
    const message = this.message(id)
    if (!message) throw new Error('That email is no longer kept.')
    this.db
      .prepare('UPDATE funded_messages SET state = ?, sent = COALESCE(sent, ?), thread_id = COALESCE(?, thread_id), sent_run_id = ? WHERE id = ?')
      .run(state, now(), threadId, runId, id)
    this.restage(message.companyId)
    const what =
      state === 'requested'
        ? `Connection request sent to ${message.person}, who has no email`
        : message.channel === 'linkedin'
          ? `LinkedIn message sent to ${message.person}`
          : `${message.kind === 'follow-up' ? 'Followed up with' : 'Emailed'} ${message.person}`
    this.note(message.companyId, what, runId, 'sent')
    this.touch(message.companyId)
  }

  /** Records what came back: a reply, or a bounce. */
  markBack(id: number, state: 'replied' | 'bounced', text: string, cause: { runId?: number | null; emailId?: number | null } = {}): void {
    const message = this.message(id)
    if (!message) throw new Error('That email is no longer kept.')
    this.db.prepare('UPDATE funded_messages SET state = ? WHERE id = ?').run(state, id)
    this.restage(message.companyId)
    this.activity.add({ kind: 'funded', companyId: message.companyId, text, runId: cause.runId ?? null, emailId: cause.emailId ?? null, toState: state })
    this.touch(message.companyId)
  }

  /** Everything waiting on the user, to review first, then what they approved: the closest startups first. */
  review(): FundedMessageRow[] {
    return this.messageRows("m.state IN ('draft', 'approved')", [], "m.state = 'draft' DESC, f.score DESC, m.created ASC, m.id ASC")
  }

  /** What the user approved and hasn't gone: the send run's list, the closest startups first, so a day's emails go to them. */
  approved(): FundedMessageRow[] {
    return this.messageRows("m.state = 'approved'", [], 'f.score DESC, m.created ASC, m.id ASC')
  }

  /** Every first message that went, for the Sent and Replied stages, with where its follow-up stands. The filters are held to each message's startup. */
  out(query: FundedQuery & { stage: 'sent' | 'replied' }): FundedMessageRow[] {
    const wanted = query.search.trim().toLowerCase()
    const filters = this.filtered(query)
    const raised = new Map(
      query.raised.length > 0
        ? this.db
            .prepare('SELECT company_id AS id, raised FROM funded WHERE stage = ?')
            .all(query.stage)
            .map(row => [Number((row as { id: number }).id), String((row as { raised: string }).raised)] as const)
        : [],
    )
    return this.messageRows(`m.kind = 'first' AND m.state IN ('sent', 'requested', 'bounced', 'replied') AND f.stage = ?${filters.where}`, [query.stage, ...filters.params], 'm.sent DESC, m.id DESC')
      .filter(row => !wanted || row.company.toLowerCase().includes(wanted) || row.person.toLowerCase().includes(wanted))
      .filter(row => this.inRange(query, raised.get(row.companyId) ?? ''))
      .map(row => {
        const follow = this.db.prepare("SELECT state FROM funded_messages WHERE person_id = ? AND kind = 'follow-up' AND state != 'skipped' ORDER BY id DESC LIMIT 1").get(row.personId) as
          | { state: string }
          | undefined
        return { ...row, followUp: follow ? oneOf(MESSAGE_STATES, follow.state, 'draft') : null }
      })
  }

  /** What one send run sent, in the order it went. */
  sentByRun(runId: number): FundedMessageRow[] {
    return this.messageRows('m.sent_run_id = ?', [runId], 'm.sent ASC, m.id ASC')
  }

  /** Emails that went today, for the daily number. */
  sentToday(): number {
    const since = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString()
    return this.db
      .prepare("SELECT sent FROM funded_messages WHERE channel = 'email' AND state IN ('sent', 'replied', 'bounced') AND sent >= ?")
      .all(since)
      .filter(row => today(new Date((row as { sent: string }).sent)) === today()).length
  }

  /** Emails still waiting on an answer, for the email check: each with who it went to. */
  awaiting(): FundedMessageRow[] {
    return this.messageRows("m.state IN ('sent', 'requested')", [], 'm.sent ASC')
  }

  /** The Gmail thread a message went in, when the send read one. */
  threadOf(id: number): string | null {
    return (this.db.prepare('SELECT thread_id AS threadId FROM funded_messages WHERE id = ?').get(id) as { threadId: string | null } | undefined)?.threadId ?? null
  }
}

export type { MessageChannel }
