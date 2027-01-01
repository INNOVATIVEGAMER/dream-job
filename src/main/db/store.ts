import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

import type { CompanyEdit, JobDetail, JobEdit } from '../../shared/api'
import { dueAfter } from '../../shared/following'
import type { NextMove, NextStep } from '../../shared/following'
import { cleanLink } from '../../shared/links'
import { askBlock, experienceFit, experienceMonths } from '../../shared/profile'
import { addReferralText, APPLIED_BEFORE, isSameName, isUndisclosed } from '../../shared/referral'
import { nextRoutine } from '../../shared/routine'
import type { ReadReply } from '../../shared/routine'
import { ACTIVE_STATUSES, EMPLOYERS, EXPERIENCE_FITS, SOURCES, STAGES, TRACKER_VIEWS, VIEW_STATUSES, WORK_MODES } from '../../shared/types'
import type {
  Application,
  CompanyDetail,
  CompanyList,
  CompanyPerson,
  CompanyQuery,
  ChatMessage,
  CompanyRow,
  EmailChange,
  EmailRunDetail,
  EmailSummary,
  HomeSummary,
  JobRow,
  Meaning,
  NeedsYou,
  NewJob,
  Outreach,
  OutreachState,
  PersonState,
  RunState,
  Status,
  TrackerView,
} from '../../shared/types'
import { ActivityLog } from './activity'
import { Applications, Logins } from './applications'
import { Asking } from './asking'
import { Chats } from './chats'
import { Companies, furthest, NeverShow } from './companies'
import { Conversations, Replies } from './conversations'
import type { ReadConversation } from './conversations'
import { now, openDatabase } from './database'
import { Emails } from './emails'
import { Following } from './following'
import { Funded } from './funded'
import { changeLine, JOB_FROM, JOB_ROW, Jobs, toRow } from './jobs'
import { OutreachStore } from './outreach'
import { People } from './people'
import { Referrals } from './referrals'
import { Accounts, RoutineStore } from './routine'
import { Runs } from './runs'
import { SettingsStore } from './settings'

/** Where an ask stands once its conversation came to this; null for one that says nothing about a referral. */
const ASK_AFTER: Record<Meaning, OutreachState | null> = {
  referred: 'referred',
  helping: 'helping',
  replied: 'replied',
  // They answered, and the job itself is over.
  filled: 'replied',
  declined: 'declined',
  left: 'left',
  opportunity: null,
  scam: null,
  other: null,
}

/** People waiting for the user that Home lists by name. */
const PEOPLE_SHOWN = 5

/** "23 Nov", as a message says it. */
const dayText = (at: string): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/**
 * Everything the app keeps, in one database with one owner (the main
 * process), and one object per kind of record. What spans several of them,
 * such as a company's page or recording a referral ask, lives here.
 */
export class Store {
  readonly companies: Companies
  readonly activity: ActivityLog
  readonly jobs: Jobs
  readonly people: People
  readonly outreach: OutreachStore
  readonly emails: Emails
  readonly runs: Runs
  readonly settings: SettingsStore
  readonly neverShow: NeverShow
  readonly chats: Chats
  readonly applications: Applications
  readonly logins: Logins
  readonly referrals: Referrals
  readonly conversations: Conversations
  readonly replies: Replies
  readonly following: Following
  readonly asking: Asking
  readonly funded: Funded
  readonly routine: RoutineStore
  readonly accounts: Accounts

  private constructor(private readonly db: DatabaseSync) {
    this.companies = new Companies(db)
    this.activity = new ActivityLog(db)
    this.jobs = new Jobs(db, this.companies, this.activity)
    this.people = new People(db, this.companies, this.activity)
    this.outreach = new OutreachStore(db)
    this.emails = new Emails(db)
    this.runs = new Runs(db)
    this.settings = new SettingsStore(db)
    this.neverShow = new NeverShow(this.companies)
    this.chats = new Chats(db)
    this.applications = new Applications(db)
    this.logins = new Logins(db)
    this.referrals = new Referrals(db)
    this.conversations = new Conversations(db)
    this.replies = new Replies(db)
    this.following = new Following(this)
    this.asking = new Asking(db, this)
    this.funded = new Funded(db, this.companies, this.activity)
    this.routine = new RoutineStore(db)
    this.accounts = new Accounts(db)
  }

  static open(path: string): Store {
    return new Store(openDatabase(path))
  }

  private isWriting = false

  /** Runs several writes as one: all of them or none. One inside another is part of it. */
  transaction<T>(work: () => T): T {
    if (this.isWriting) return work()
    this.db.exec('BEGIN')
    this.isWriting = true
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.isWriting = false
    }
  }

  /** Why no one may be asked for a referral to this job, by the user's experience now, or null when they may. */
  askBlock(job: Pick<JobRow, 'minYears'>): string | null {
    return askBlock(job.minYears, experienceMonths(this.settings.profile()))
  }

  /**
   * A company's jobs the user may ask about, newest first: none asks more than
   * a year past their experience, and none at a client a recruiting firm doesn't name.
   */
  private askableAt(companyId: number): JobRow[] {
    const company = this.companies.get(companyId)
    if (!company || isUndisclosed(company.name)) return []
    const months = experienceMonths(this.settings.profile())
    return this.jobs.forCompany(companyId).filter(row => !askBlock(row.minYears, months))
  }

  /** The job a referral at this company points at: one that waits for it, or the newest still in play after applying, of those the user may ask about. */
  appliedJob(companyId: number): JobRow | null {
    const askable = this.askableAt(companyId)
    return askable.find(row => row.applyOn !== null) ?? askable.find(row => ACTIVE_STATUSES.includes(row.status)) ?? null
  }

  /**
   * The job connection requests at this company are for: one that waits for a
   * referral, the applied one, or else the newest found one, of those the user may ask about. With none,
   * no requests go there: nobody there would ever be asked.
   */
  connectJob(companyId: number): JobRow | null {
    const askable = this.askableAt(companyId)
    return askable.find(row => row.applyOn !== null) ?? askable.find(row => ACTIVE_STATUSES.includes(row.status)) ?? askable.find(row => row.status === 'found') ?? null
  }

  /* ---------------------------------------------------------------- edits on a page */

  /** One value of a job, changed on its page; the company moves it, the rest is the job's own. */
  editJob(jobId: number, change: JobEdit): void {
    this.transaction(() => {
      if (change.field === 'company') this.moveJob(jobId, change.value)
      else this.jobs.edit(jobId, change)
    })
  }

  /**
   * Moves a job to another company, one in the tracker or a new one, which
   * starts at the old one's stage. Its asks stay with the job; people stay
   * where they work, so the old company keeps them.
   */
  private moveJob(jobId: number, name: string): void {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error(`no job with id ${jobId}`)
    const from = this.companies.get(job.companyId)
    const companyId = this.companies.resolve(name, from?.stage)
    if (companyId === job.companyId) return
    const to = this.companies.get(companyId)
    this.jobs.setCompany(jobId, companyId)
    this.activity.add({ kind: 'edit', jobId, text: `You moved it from ${job.company} to ${to?.name ?? name.trim()}` })
  }

  /** One value of a company, changed on its page, with a line in its history. */
  editCompany(companyId: number, change: CompanyEdit): void {
    const company = this.companies.get(companyId)
    if (!company) throw new Error(`no company with id ${companyId}`)
    const value = change.value.trim()
    this.transaction(() => {
      if (change.field === 'name') {
        if (value === company.name) return
        this.companies.rename(companyId, value)
        this.activity.add({ kind: 'edit', companyId, text: changeLine('the name', company.name, value) })
        return
      }
      const isLink = change.field !== 'headcount'
      if (isLink && value && !/^https?:\/\/\S+$/i.test(value)) throw new Error('Paste the whole link, starting with https://')
      const next = isLink && value ? cleanLink(value) : value
      const before = company[change.field] ?? ''
      if (before === next) return
      this.companies.setDetail(companyId, change.field, next || null)
      const what = { headcount: 'how many people work there', linkedinUrl: 'the LinkedIn page', website: 'the website' }[change.field]
      this.activity.add({ kind: 'edit', companyId, text: changeLine(what, before, next) })
    })
  }

  /* ---------------------------------------------------------------- tracker */

  /** The tracker: one entry per company with jobs in the view, each with those jobs. */
  trackerList(query: CompanyQuery): CompanyList {
    const statuses = VIEW_STATUSES[query.view]
    const where = [`j.status IN (${statuses.map(() => '?').join(', ')})`]
    const params: SQLInputValue[] = [...statuses]
    // Each list empty, or holding every choice, filters nothing.
    const stages = query.stages.filter(stage => (STAGES as readonly string[]).includes(stage))
    if (stages.length && stages.length < STAGES.length) {
      where.push(`c.stage IN (${stages.map(() => '?').join(', ')})`)
      params.push(...stages)
    }
    const portals = query.portals.filter(portal => (SOURCES as readonly string[]).includes(portal))
    if (portals.length && portals.length < SOURCES.length) {
      where.push(`j.portal IN (${portals.map(() => '?').join(', ')})`)
      params.push(...portals)
    }
    const modes = query.modes.filter(mode => (WORK_MODES as readonly string[]).includes(mode))
    if (modes.length && modes.length < WORK_MODES.length) {
      where.push(`j.work_mode IN (${modes.map(() => '?').join(', ')})`)
      params.push(...modes)
    }
    if (query.starred !== null) where.push(`j.starred = ${query.starred ? 1 : 0}`)
    if (query.minScore !== null) {
      where.push('j.score >= ?')
      params.push(query.minScore)
    }
    const search = query.search.trim().toLowerCase()
    if (search) {
      where.push('(lower(c.name) LIKE ? OR lower(j.role) LIKE ?)')
      params.push(`%${search}%`, `%${search}%`)
    }
    // Employer and experience go by the same rules that stop outreach, so they are read here rather than in SQL.
    const employers = query.employers.filter(one => (EMPLOYERS as readonly string[]).includes(one))
    const fits = query.experience.filter(one => (EXPERIENCE_FITS as readonly string[]).includes(one))
    const months = fits.length ? experienceMonths(this.settings.profile()) : null
    const shown = this.db
      .prepare(`SELECT ${JOB_ROW} FROM ${JOB_FROM} WHERE ${where.join(' AND ')} ORDER BY updated DESC, j.id DESC`)
      .all(...params)
      .map(toRow)
      .filter(job => !employers.length || employers.includes(isUndisclosed(job.company) ? 'undisclosed' : 'named'))
      .filter(job => !fits.length || fits.includes(experienceFit(job.minYears, months)))

    const byCompany = new Map<number, JobRow[]>()
    for (const job of shown) byCompany.set(job.companyId, [...(byCompany.get(job.companyId) ?? []), job])
    const ids = [...byCompany.keys()]
    const all = new Map<number, JobRow[]>()
    if (ids.length) {
      for (const row of this.db.prepare(`SELECT ${JOB_ROW} FROM ${JOB_FROM} WHERE j.company_id IN (${ids.map(() => '?').join(', ')})`).all(...ids)) {
        const job = toRow(row)
        all.set(job.companyId, [...(all.get(job.companyId) ?? []), job])
      }
    }
    const people = this.people.counts(ids)

    const companies: CompanyRow[] = ids.map(id => {
      const own = all.get(id) ?? []
      const live = own.filter(job => job.status !== 'discarded')
      const counted = live.length ? live : own
      const company = this.companies.get(id)!
      return {
        id,
        name: company.name,
        stage: company.stage,
        status: live.length ? furthest(live.map(job => job.status)) : 'discarded',
        bestScore: counted.reduce<number | null>((best, job) => (job.score !== null && (best === null || job.score > best) ? job.score : best), null),
        updated: own.reduce((latest, job) => (job.updated > latest ? job.updated : latest), ''),
        jobCount: counted.length,
        people: people.get(id) ?? { connected: 0, requested: 0 },
        neverShow: company.neverShow,
        jobs: byCompany.get(id)!,
      }
    })

    const counts = {} as Record<TrackerView, number>
    for (const view of TRACKER_VIEWS) {
      const set = VIEW_STATUSES[view]
      counts[view] = Number((this.db.prepare(`SELECT COUNT(DISTINCT company_id) AS n FROM jobs WHERE status IN (${set.map(() => '?').join(', ')})`).get(...set) as { n: number }).n)
    }
    const jobCounts = this.jobs.counts()
    const discardedJobs = jobCounts['discarded'] ?? 0
    const totalJobs = Object.values(jobCounts).reduce((sum, n) => sum + n, 0) - discardedJobs
    return { companies, counts, totalCompanies: this.companies.count(), totalJobs, discardedJobs, leftJobs: this.routine.left().length }
  }

  /* ---------------------------------------------------------------- pages */

  /** One company's page: its jobs, everyone who works or worked there with what each was asked, and its history. */
  companyDetail(id: number): CompanyDetail | null {
    const company = this.companies.get(id)
    if (!company) return null
    const asks = this.outreach.forCompany(id)
    const people: CompanyPerson[] = this.people.atCompany(id).map(person => ({
      ...person,
      requested: person.state === 'requested' ? this.activity.requestedOn(person.id) : null,
      asked: asks
        .filter(ask => ask.personId === person.id)
        .map(ask => ({ outreachId: ask.id, jobId: ask.jobId, role: ask.role, state: ask.state, sent: ask.sent })),
    }))
    return { company, jobs: this.jobs.forCompany(id), people, activity: this.activity.forCompany(id), funded: this.funded.detail(id) }
  }

  /** One job's page: the job, its company, its history, who was asked about it, what was sent when applying, and with which sign-in. */
  jobDetail(id: number): JobDetail | null {
    const job = this.jobs.get(id)
    if (!job) return null
    const company = this.companies.get(job.companyId)
    if (!company) return null
    return {
      job,
      company,
      companyJobs: this.jobs.forCompany(company.id).filter(row => row.status !== 'discarded').length,
      people: this.people.counts([company.id]).get(company.id) ?? { connected: 0, requested: 0 },
      activity: this.activity.forJob(id),
      outreach: this.outreach.forJob(id),
      applications: this.applications.forJob(id),
      applied: this.appliedOn(id),
      logins: this.logins.forJob(id),
      referral: this.referrals.get(id),
      conversations: this.conversations.forJob(id),
      replies: this.replies.forJob(id),
      steps: this.following.steps(id),
      wait: this.asking.wait(id),
    }
  }

  /** A job the user adds by hand, at the status they pick. */
  addManual(input: NewJob): number {
    return this.transaction(() => {
      const isWaiting = input.status === 'asking'
      const id = this.jobs.addManual(isWaiting ? { ...input, status: 'found' } : input)
      if (isWaiting) this.asking.begin(id)
      return id
    })
  }

  /** A status the user sets by hand. Asking first gives the job its days to wait. */
  setStatus(jobId: number, status: Status): void {
    this.transaction(() => {
      if (status === 'asking') this.asking.begin(jobId)
      else this.jobs.setStatus(jobId, status)
    })
  }

  /** A past run as its screen showed it, each session with the application form it sent. */
  runState(id: number): RunState | null {
    const state = this.runs.state(id)
    if (!state) return null
    const forms = this.applications.forRun(id)
    return forms.size ? { ...state, lanes: state.lanes.map(lane => ({ ...lane, form: forms.get(lane.key) ?? null })) } : state
  }

  /* ---------------------------------------------------------------- outreach */

  /**
   * Records a referral message that went: its Outreach row, the line in
   * Activity, and the job moving to outreached if this was its first ask.
   */
  recordOutreach(entry: { jobId: number; personId: number; message: string; resume: boolean; at?: string }, runId: number | null): number {
    return this.transaction(() => {
      const job = this.jobs.row(entry.jobId)
      const person = this.people.get(entry.personId)
      if (!job || !person) throw new Error('That job or person is no longer kept.')
      const id = this.outreach.add(entry)
      this.activity.add({ kind: 'outreach', jobId: job.id, personId: person.id, companyId: job.companyId, toState: 'sent', text: `Asked ${person.name} about ${job.role}`, runId })
      if (job.status === 'applied') this.jobs.setStatus(job.id, 'outreached', { runId, text: 'Outreached: the first referral message went' })
      return id
    })
  }

  /** Where a referral ask stands, as you set it. Its job moves with it: someone helping, or a referral. */
  setOutreachState(id: number, state: OutreachState): void {
    this.transaction(() => {
      const ask = this.outreach.get(id)
      if (!ask) throw new Error('That ask is no longer kept.')
      if (ask.state === state) return
      this.moveAsk(ask, state, {}, ': set by you')
      if (state === 'helping') this.outreach.setNext(id, { who: 'them', text: 'is helping with a referral', on: dueAfter(this.lastSaid(ask.personId) ?? new Date()), from: 'days', quote: null })
      this.following.settle(ask.jobId)
    })
  }

  /** When something was last said in the conversation with someone, by either side. */
  private lastSaid(personId: number): string | null {
    return this.conversations.withPerson(personId)?.messages.at(-1)?.at || null
  }

  /** Moves an ask, with a line in its job's history. Whatever was open with them ends with it. */
  private moveAsk(ask: Outreach, state: OutreachState, cause: { runId?: number | null; emailId?: number | null }, ending = ''): void {
    const name = this.people.get(ask.personId)?.name ?? 'Someone'
    const said: Record<OutreachState, string> = {
      sent: `${name}: back to sent`,
      replied: `${name} replied`,
      helping: `${name} is helping`,
      referred: `${name} referred you`,
      declined: `${name} declined`,
      left: `${name} no longer works there`,
    }
    this.outreach.setState(ask.id, state)
    this.outreach.setNext(ask.id, null)
    const companyId = this.jobs.row(ask.jobId)?.companyId ?? null
    this.activity.add({ kind: 'outreach', jobId: ask.jobId, personId: ask.personId, companyId, fromState: ask.state, toState: state, text: `${said[state]}${ending}`, ...cause })
  }

  /* ---------------------------------------------------------------- referrals */

  /**
   * Records a referral an email tells of: the ask that led to it, the link it
   * gives to apply through, and the job moving on: to following up while that
   * link waits, to referred when there is none. A job not applied to yet stays found, so the next routine applies through the link. `text`
   * is the line for its history; "" when there is one already. Answers
   * who referred the user, and whether the link is kept to apply through.
   */
  recordReferral(entry: { jobId: number; name: string; link: string | null; applyBy: string | null; text: string }, cause: { runId: number | null; emailId: number | null }): { name: string; isOpen: boolean } {
    return this.transaction(() => {
      const job = this.jobs.row(entry.jobId)
      if (!job) throw new Error('That job is no longer in the tracker.')
      const asks = this.outreach.forJob(job.id)
      // An email that names nobody is about the one who said they would, when there is only one.
      const named = entry.name ? asks.filter(ask => isSameName(ask.name, entry.name)) : asks.filter(ask => ask.state === 'helping' || ask.state === 'referred')
      const ask = named.length === 1 ? named[0]! : null
      const known = ask || !entry.name ? [] : this.people.atCompany(job.companyId).filter(person => isSameName(person.name, entry.name))
      const person = ask ? { id: ask.personId, name: ask.name } : known.length === 1 ? known[0]! : null
      const name = person?.name ?? entry.name
      if (ask && ask.state !== 'referred') this.moveAsk(ask, 'referred', cause)
      if (entry.link && this.referrals.save({ jobId: job.id, personId: person?.id ?? null, name, link: entry.link, applyBy: entry.applyBy, emailId: cause.emailId })) {
        // What an earlier try left was about another way in.
        this.routine.clearTry(job.id)
      }
      const isKept = job.status === 'found' || job.status === 'interview' || job.status === 'offer'
      const isWaiting = job.applyOn !== null || this.referrals.get(job.id)?.state === 'new'
      const to = job.status === 'discarded' ? 'found' : isKept ? job.status : isWaiting ? 'following' : 'referred'
      if (to !== job.status) this.jobs.setStatus(job.id, to, { ...cause, text: entry.text })
      else if (entry.text) this.activity.add({ kind: 'referral', jobId: job.id, personId: person?.id ?? null, toState: 'new', text: entry.text, ...cause })
      return { name, isOpen: !!entry.link && this.referrals.open(job.id)?.link === entry.link }
    })
  }

  /** What applying through a job's referral came to, with a line in its history. */
  settleReferral(jobId: number, state: 'applied' | 'refused' | 'closed', note: string, runId: number | null): void {
    const referral = this.referrals.get(jobId)
    const job = this.jobs.get(jobId)
    if (!referral || !job) return
    const whose = referral.name ? `${referral.name}'s` : 'the'
    const said = {
      applied: `Applied through ${whose} referral link`,
      refused: note === APPLIED_BEFORE ? `You had already applied, so ${whose} referral has to go on that application` : `${job.company} already had your application, so it did not take the one with ${whose} referral`,
      closed: `${referral.name ? `${referral.name}'s` : 'The'} referral link says the job is closed`,
    }
    this.referrals.settle(jobId, state, note)
    // The company has an application now.
    if (state !== 'closed') this.jobs.endWait(jobId)
    this.activity.add({ kind: 'referral', jobId, personId: referral.personId, toState: state, text: said[state], runId })
    // The site has an application without the referral: the person who gave it can still have it added.
    if (state === 'refused' && referral.personId) {
      const ask = this.outreach.find(jobId, referral.personId)
      if (ask) this.outreach.setState(ask.id, 'helping')
      const applied = this.appliedOn(jobId)
      const draft = addReferralText({
        name: referral.name,
        company: job.company,
        role: job.role,
        reqId: job.reqId,
        me: this.settings.profile().name.trim(),
        email: this.appliedAs(jobId),
        applied: applied ? { day: dayText(applied), date: new Date(applied).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) } : null,
        isRefused: note !== APPLIED_BEFORE,
      })
      this.replies.add({ kind: 'referral', personId: referral.personId, jobId, conversationId: this.conversations.withPerson(referral.personId)?.id ?? null, draft, resume: false }, runId)
    }
    // Closed before it was applied to: there is nothing to go on with.
    if (state !== 'closed' || job.applyOn === null) this.following.settle(jobId, { runId })
  }

  /**
   * A job was just applied to on its own, after people there were asked: it
   * goes on from where they are, as if it had been applied to first.
   */
  afterApplied(jobId: number, runId: number | null): void {
    if (this.jobs.row(jobId)?.status !== 'applied' || !this.outreach.forJob(jobId).length) return
    this.jobs.setStatus(jobId, 'outreached', { runId, text: 'Outreached: people there were asked before it was applied to' })
    this.following.settle(jobId, { runId })
  }

  /** The user applied before the referral came: it has to go on that application, and whoever gave it is asked to put it there. */
  appliedBefore(jobId: number): void {
    this.transaction(() => {
      if (!this.referrals.open(jobId) || !this.appliedOn(jobId)) throw new Error('There is no earlier application, or its referral was used already.')
      this.settleReferral(jobId, 'refused', APPLIED_BEFORE, null)
      this.routine.clearTry(jobId)
    })
  }

  /** The application that went out first, before any referral. */
  private firstSent(jobId: number): Application | undefined {
    return this.applications.forJob(jobId).reverse().find(application => application.referredBy === null)
  }

  /** The email address a job was first applied to with: as its form had it, or the user's own. */
  private appliedAs(jobId: number): string | null {
    return this.firstSent(jobId)?.fields.find(field => /\be-?mail\b/i.test(field.label) && /^\S+@\S+\.\S+$/.test(field.value.trim()))?.value.trim() ?? this.settings.ownEmail()
  }

  /** When a job was first applied to, before any referral: from its application, or its history when that was not kept. */
  appliedOn(jobId: number): string | null {
    const first = this.firstSent(jobId)?.sent
    return first ?? this.activity.forJob(jobId).reverse().find(row => row.kind === 'status' && row.toState === 'applied')?.at ?? null
  }

  /* ---------------------------------------------------------------- LinkedIn conversations */

  /**
   * Keeps a conversation on LinkedIn with what it came to: where the ask stands,
   * the job with it, and the answer written for the user, if one is needed.
   * Someone the user asked by hand gets the ask recorded first, with the
   * user's own message: `ownAsk`, or their first. `open` is what they said
   * they would do, or asked the user for. Answers the job it is about.
   */
  recordConversation(
    entry: { conversation: ReadConversation; ownAsk: ChatMessage | null; meaning: Meaning; note: string; jobId: number | null; nowAt: string | null; open: NextMove | null; answer: { draft: string; resume: boolean } | null },
    runId: number | null,
  ): JobRow | null {
    return this.transaction(() => {
      const { conversation, meaning } = entry
      const { personId, name } = conversation
      const asks = personId ? this.outreach.forPerson(personId) : []
      const next = ASK_AFTER[meaning]
      const asked = asks.find(ask => ask.jobId === entry.jobId) ?? (entry.jobId === null && next ? asks[0] : undefined)
      const place = personId ? this.people.currentCompanies(personId).map(id => this.appliedJob(id)).find(job => job !== null) : null
      const jobId = asked?.jobId ?? entry.jobId ?? (next ? (place?.id ?? null) : null)
      const job = jobId ? this.jobs.row(jobId) : null

      let ask = asked ?? null
      const own = entry.ownAsk ?? conversation.messages.find(message => message.by === 'you')
      if (!ask && next && job && personId && own) ask = this.askedByHand(personId, job.id, own, runId)

      const waits = entry.answer ? ', and asked you something' : ''
      // Once they referred the user, what they say later takes nothing back; "ok" never undoes a promise.
      const moves = !!ask && !!next && ask.state !== next && ask.state !== 'referred' && (next !== 'replied' || ask.state === 'sent')
      if (ask && next && moves) this.moveAsk(ask, next, { runId }, waits)
      else if (waits) this.activity.add({ kind: 'outreach', jobId, personId, companyId: job?.companyId ?? null, text: `${name} asked you something`, runId })
      if (ask && next === 'replied' && ask.state === 'helping') {
        // "Ok" from someone who is on it already: they still are, and the days start anew.
        const said = conversation.messages.at(-1)?.at
        if (ask.next?.who === 'them') this.outreach.setNext(ask.id, { ...ask.next, on: dueAfter(said || new Date()), from: 'days', quote: null })
      } else if (ask && next) this.outreach.setNext(ask.id, next === 'helping' && ask.state !== 'referred' ? entry.open : null)
      if (job && meaning === 'filled') {
        this.jobs.setPosting(job.id, 'closed', `${name} says it is filled`)
        this.activity.add({ kind: 'note', jobId: job.id, personId, text: `${name} says the position is filled`, runId })
      }
      if (personId && meaning === 'left') {
        if (job) this.people.leave(personId, job.companyId, runId, entry.nowAt ?? undefined)
        const there = entry.nowAt ? this.companies.byName(entry.nowAt) : null
        if (there) this.people.join(personId, there.id, runId)
      }

      // What has nothing to do with a job is nobody's business here: only that it was read is kept.
      const isPrivate = meaning === 'other' && !asks.length
      const conversationId = this.conversations.save(isPrivate ? { ...conversation, messages: [] } : conversation, runId)
      this.conversations.judge(conversationId, meaning, isPrivate ? '' : entry.note, jobId)
      if (entry.answer) this.replies.add({ kind: 'question', personId, jobId, conversationId, ...entry.answer }, runId)
      else this.replies.drop('question', { personId, conversationId })
      this.replies.drop('follow-up', { personId, conversationId })
      if (jobId) this.following.settle(jobId, { runId })
      return job
    })
  }

  /** Records an ask the user made on LinkedIn themselves, with their own words and when they wrote them, so nobody is asked again. */
  askedByHand(personId: number, jobId: number, own: ChatMessage, runId: number | null): Outreach | null {
    const at = Number.isNaN(Date.parse(own.at)) ? {} : { at: own.at }
    const resume = /\[file: [^\]]*\.pdf\]/i.test(own.text)
    return this.outreach.get(this.recordOutreach({ jobId, personId, message: own.text.replace(/\n?\[file: [^\]]*\]/g, ''), resume, ...at }, runId))
  }

  /** An answer the user sent from the app: it leaves the list, and joins the conversation. */
  answered(replyId: number, text: string): void {
    this.transaction(() => {
      const reply = this.replies.get(replyId)
      if (!reply) return
      this.replies.edit(replyId, text)
      this.replies.finish(replyId, 'sent')
      if (reply.conversationId) this.conversations.add(reply.conversationId, { by: 'you', at: now(), text })
      this.activity.add({ kind: 'outreach', jobId: reply.jobId, personId: reply.personId, companyId: reply.jobId ? (this.jobs.row(reply.jobId)?.companyId ?? null) : null, text: reply.kind === 'follow-up' ? `You followed up with ${reply.name}` : `You replied to ${reply.name}` })
      // The first word to someone at a company applied to is the ask itself: nobody is asked twice.
      if (reply.jobId && reply.personId && ACTIVE_STATUSES.includes(this.jobs.row(reply.jobId)!.status) && !this.outreach.forPerson(reply.personId).length) {
        this.recordOutreach({ jobId: reply.jobId, personId: reply.personId, message: text, resume: reply.resume }, null)
      }
      this.following.sent(reply)
    })
  }

  /** You will not send an answer: whatever else is open with them stands. */
  dismissReply(replyId: number): void {
    this.transaction(() => {
      const reply = this.replies.get(replyId)
      this.replies.finish(replyId, 'dismissed')
      if (reply?.jobId) this.following.settle(reply.jobId)
    })
  }

  /** Puts a follow-up aside for some more days: it comes back then as it is. */
  waitWithReply(replyId: number): void {
    this.transaction(() => {
      const reply = this.replies.get(replyId)
      if (reply?.kind !== 'follow-up' || reply.askId === null) return
      this.replies.edit(replyId, reply.draft)
      this.following.setDate(reply.askId, dueAfter(new Date()))
    })
  }

  /** How many jobs a run learned of a referral for, from an email or a message. */
  referredBy(runId: number): number {
    return new Set(this.activity.ofRun(runId).filter(row => row.jobId && ((row.kind === 'outreach' && row.toState === 'referred') || (row.kind === 'referral' && row.toState === 'new') || (row.kind === 'status' && (row.toState === 'referred' || (row.toState === 'following' && row.emailId !== null))))).map(row => row.jobId)).size
  }

  /** The conversations a run read, each with its job and the answer that waits for the user. */
  readReplies(runId: number): ReadReply[] {
    const waiting = new Map(this.replies.waiting().map(reply => [reply.conversationId, reply]))
    return this.conversations.ofRun(runId).map(conversation => ({
      conversation,
      job: conversation.jobId ? this.jobs.row(conversation.jobId) : null,
      isAsked: !!conversation.personId && this.outreach.forPerson(conversation.personId).length > 0,
      reply: waiting.get(conversation.id) ?? null,
    }))
  }

  /** You finished an application left for you: the job is applied, or referred when it was for a referral. */
  appliedByHand(jobId: number): void {
    this.transaction(() => {
      if (this.jobs.row(jobId)?.status === 'found') {
        this.jobs.setStatus(jobId, 'applied', { text: 'You finished the application left for you' })
        this.afterApplied(jobId, null)
      }
      if (this.referrals.open(jobId)) this.settleReferral(jobId, 'applied', 'You finished it yourself', null)
      this.routine.clear(jobId)
    })
  }

  /* ---------------------------------------------------------------- email check */

  /** One email check: what it read, and each change it made, joined to its job or person. */
  emailDetail(runId: number): EmailRunDetail | null {
    const run = this.runs.get(runId)
    if (!run || run.flow !== 'email') return null
    const changes: EmailChange[] = []
    for (const row of this.activity.forEmailRun(runId)) {
      const email = row.emailId ? this.emails.get(row.emailId) : null
      // An ask that moved goes with its job's own change.
      if (!email || row.kind === 'outreach') continue
      if (row.jobId) {
        const job = this.jobs.row(row.jobId)
        const status = job?.status ?? ''
        changes.push({
          id: row.id,
          at: row.at,
          kind: 'job',
          targetId: row.jobId,
          title: job?.company ?? 'A job no longer kept',
          subtitle: job?.role ?? '',
          // A job the email added comes from nowhere.
          from: row.kind === 'status' ? (row.fromState ?? '') : status,
          to: row.kind === 'status' ? (row.toState ?? status) : status,
          note: row.text,
          email: email.email,
          undone: row.undone,
        })
      } else if (row.personId) {
        const person = this.people.get(row.personId)
        changes.push({
          id: row.id,
          at: row.at,
          kind: 'person',
          targetId: row.personId,
          title: person?.name ?? 'Someone no longer kept',
          subtitle: row.companyId ? (this.companies.get(row.companyId)?.name ?? '') : '',
          from: row.fromState ?? person?.state ?? '',
          to: row.toState ?? person?.state ?? '',
          note: row.text,
          email: email.email,
          undone: row.undone,
        })
      }
    }
    return { run, ...this.emails.runCounts(runId), changes }
  }

  /** Puts a job or person back as it was before an email check changed it. */
  undoEmailChange(activityId: number): void {
    this.transaction(() => {
      const row = this.activity.get(activityId)
      if (!row || !row.emailId) throw new Error('That change is no longer recorded.')
      if (row.undone) return
      if (row.kind === 'status' && row.jobId && row.fromState) {
        this.jobs.setStatus(row.jobId, row.fromState, { text: `Undid the move to ${row.toState ?? 'a new status'} from an email` })
      } else if (row.kind === 'status' && row.jobId && row.toState === 'found') {
        // The email had added it.
        this.jobs.discard(row.jobId, 'You undid adding it', 'other', null)
      } else if (row.kind === 'connected' && row.personId && row.fromState) {
        this.people.setState(row.personId, row.fromState as PersonState, { undo: true, companyId: row.companyId })
      }
      if (row.jobId) this.undoReferral(row.jobId, row.emailId)
      this.activity.markUndone(activityId)
    })
  }

  /** Takes back the referral an email told of: its link, unless something went through it, and the ask it moved. */
  private undoReferral(jobId: number, emailId: number): void {
    this.referrals.undo(jobId, emailId)
    for (const row of this.activity.forJob(jobId)) {
      if (row.kind !== 'outreach' || row.emailId !== emailId || row.undone || !row.personId || !row.fromState) continue
      const ask = this.outreach.find(jobId, row.personId)
      if (ask) this.outreach.setState(ask.id, row.fromState as OutreachState)
      this.activity.markUndone(row.id)
    }
  }

  private emailSummary(): EmailSummary {
    const last = this.runs.last('email')
    return { lastRunId: last?.id ?? null, lastChecked: last?.started ?? null, moved: last ? this.activity.standingFromRun(last.id) : 0 }
  }

  /* ---------------------------------------------------------------- home */

  home(): HomeSummary {
    const counts = this.jobs.counts()
    const needsYou: NeedsYou[] = []
    const routine = this.settings.routine()

    const left = this.routine.left().length
    if (left) needsYou.push({ id: 'left', icon: 'hand', title: `${left} ${left === 1 ? 'job' : 'jobs'} left for you`, body: 'Applications with a step only you can do', action: { label: 'Open', to: '#/tracker/left' } })
    // People waiting for the user, before anything the app waits for.
    const loose = this.replies.waiting().filter(reply => !reply.jobId).map((reply): NeedsYou => ({
      id: `reply-${reply.id}`,
      icon: 'reply',
      title: `${reply.name} asked you something`,
      body: `${reply.headline}. A reply is ready`,
      action: { label: 'Reply', to: `#/reply/${reply.id}` },
    }))
    // Those about no job first: Following up, where the rest are, does not list them.
    const moves = [...loose, ...this.following.yours().map(step => this.needFor(step))]
    const more = moves.length - PEOPLE_SHOWN
    if (more > 1) moves.splice(PEOPLE_SHOWN, more, { id: 'people-more', icon: 'reply', title: `${more} more people wait for you`, body: 'In Following up', action: { label: 'Open', to: '#/tracker/following' } })
    needsYou.unshift(...moves)
    const last = this.runs.last('routine')
    if (routine.enabled && last?.status === 'failed') {
      needsYou.push({ id: 'routine', icon: 'warning', title: 'The daily routine did not run', body: last.result ?? 'It stopped on an error', action: { label: 'Open', to: '#/routine' } })
    }

    for (const site of this.settings.sites()) {
      if (site.state === 'signed-out') {
        const name = site.site[0]!.toUpperCase() + site.site.slice(1)
        needsYou.push({ id: `site-${site.site}`, icon: 'sign-in', title: `${name} is signed out`, body: "In the app's Chrome", action: { label: 'Sign in', to: '#/settings/accounts' } })
      }
    }

    // Connections at a company you applied to who haven't been asked about its job yet.
    const active = this.jobs.withStatuses(ACTIVE_STATUSES)
    const companyIds = [...new Set(active.map(job => job.companyId))]
    const nobody: string[] = []
    let asks = 0
    for (const companyId of companyIds) {
      const job = this.appliedJob(companyId)
      if (!job) continue
      const here = this.people.atCompany(companyId).filter(person => person.current)
      if (!here.length) {
        if (job.status === 'applied') nobody.push(job.company)
        continue
      }
      const ready = here.filter(person => person.state === 'connected' && !this.outreach.find(job.id, person.id))
      // The daily routine asks them itself.
      if (ready.length && asks < 3 && !routine.enabled) {
        asks++
        needsYou.push({
          id: `ask-${companyId}`,
          icon: 'users',
          title: `${ready.length} connected at ${job.company}, not asked yet`,
          body: `For ${job.role}`,
          action: { label: 'Ask', to: `#/company/${companyId}/ask` },
        })
      }
    }
    if (nobody.length && !routine.enabled) {
      const names = nobody.slice(0, 3).join(', ')
      needsYou.push({
        id: 'nobody',
        icon: 'users',
        title: `${nobody.length} applied ${nobody.length === 1 ? 'company' : 'companies'} with nobody to ask`,
        body: nobody.length > 3 ? `${names} and ${nobody.length - 3} more` : names,
        action: { label: 'Pick', to: '#/tracker/applied' },
      })
    }

    // Jobs the email check moved to interview this week.
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
    for (const job of this.jobs.withStatuses(['interview']).slice(0, 20)) {
      const moved = this.activity.forJob(job.id).find(row => row.kind === 'status' && row.toState === 'interview' && !row.undone)
      if (moved?.emailId && moved.at >= weekAgo && needsYou.filter(need => need.icon === 'chat').length < 3) {
        needsYou.push({ id: `talk-${job.id}`, icon: 'chat', title: `${job.company} wants to talk`, body: `${job.role}: moved to interview by the email check`, action: { label: 'Open', to: `#/job/${job.id}` } })
      }
    }

    // Emails to founders written and waiting, and founders who wrote back.
    const fundedCounts = this.funded.counts()
    const toReview = this.funded.review().filter(message => message.state === 'draft').length
    if (toReview) {
      needsYou.push({
        id: 'funded-review',
        icon: 'envelope',
        title: `${toReview} ${toReview === 1 ? 'email' : 'emails'} to review`,
        body: 'Written to founders: nothing goes until you approve it',
        action: { label: 'Review', to: '#/funded/review' },
      })
    }
    if (fundedCounts.replied) {
      needsYou.push({
        id: 'funded-replied',
        icon: 'chat',
        title: `${fundedCounts.replied} funded ${fundedCounts.replied === 1 ? 'startup' : 'startups'} replied`,
        body: 'Found by the email check',
        action: { label: 'Open', to: '#/funded/replied' },
      })
    }

    if (!this.settings.resume()) {
      needsYou.push({ id: 'resume', icon: 'warning', title: 'Add your resume', body: 'Applications and referral messages attach it', action: { label: 'Add', to: '#/settings/resume' } })
    }

    return {
      counts,
      companyCount: this.companies.count(),
      fundedCount: this.funded.pipelineCount(),
      foundCount: counts['found'] ?? 0,
      needsYou,
      recentRuns: this.runs.recent(4),
      lastHunt: this.runs.last('hunt'),
      email: this.emailSummary(),
      nextRoutine: nextRoutine(routine, this.settings.routineClock(), new Date())?.toISOString() ?? null,
    }
  }

  /** A step of the user's as Home lists it. */
  private needFor(step: NextStep): NeedsYou {
    const job = this.jobs.row(step.jobId)!
    const of = `${job.company}, ${job.role}`
    const base = { id: `step-${step.jobId}-${step.kind}-${step.askId ?? step.replyId}`, action: { label: 'Open', to: `#/job/${job.id}` } }
    if (step.kind === 'todo') return { ...base, icon: 'hand', title: `${step.name} is waiting for you`, body: `${job.company}. ${step.text}` }
    if (step.kind === 'quiet') return { ...base, icon: 'clock', title: `${step.name} has gone quiet`, body: step.replyId ? `${of}. A follow-up is ready` : of, action: { ...base.action, label: 'Follow up' } }
    if (this.replies.get(step.replyId!)?.kind === 'referral') return { ...base, icon: 'reply', title: `${step.name}'s referral is not on your application`, body: `${job.company} already had one from you` }
    return { ...base, icon: 'reply', title: `${step.name} asked you something`, body: `${of}. A reply is ready`, action: { ...base.action, label: 'Reply' } }
  }

  close(): void {
    this.db.close()
  }
}
