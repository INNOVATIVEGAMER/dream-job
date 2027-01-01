import type { ConnectOptions, HuntOptions, ReferralOptions } from '../../shared/api'
import type { FundedDetail, FundingHuntOptions } from '../../shared/funded'
import { isUndisclosed, UNDISCLOSED_WHY } from '../../shared/referral'
import type { Ask } from '../../shared/routine'
import { ACTIVE_STATUSES, CHECK_STATUSES, HUNT_PORTALS, REQUESTS_PER_COMPANY } from '../../shared/types'
import type { Store } from '../db/store'
import type { Company, Job, Status } from '../../shared/types'
import { onePlan } from '../runs/engine'
import type { RunEngine, RunHow } from '../runs/engine'
import { APPLY_MINUTES, applyPlan } from './apply'
import { emailSpec } from './email'
import { fundingPlan } from './funding'
import { huntPlan, plannedSearches } from './hunt'
import { outreachPlan, rewriteSpec } from './outreach'
import { checkPostingsPlan, isCheckable } from './postings'
import { checkSpec, connectPlan, peoplePlan, referralPlan } from './referral'
import { repliesSpec } from './replies'
import { resumeText } from './resume'
import { sendSpec, sendSteps } from './send'

/** The jobs connection requests can be for: found, or still in play after applying. */
const REQUEST_STATUSES: readonly Status[] = ['found', ...ACTIVE_STATUSES]

/**
 * Starts the flows. Each returns the new run's id at once; the run carries on
 * in the engine and shows on the run screen.
 */
export class Flows {
  constructor(
    private readonly engine: RunEngine,
    private readonly store: Store,
    private readonly resumePath: string,
  ) {}

  async hunt(options: HuntOptions, how?: RunHow): Promise<number> {
    const settings = this.store.settings.portals()
    const portals = options.portals.filter(portal => HUNT_PORTALS.includes(portal) && settings[portal].enabled)
    if (portals.length === 0) throw new Error('Pick at least one portal that is turned on in Settings, Portals.')
    const prefs = this.store.settings.preferences()
    if (prefs.targetRoles.length === 0) throw new Error('Add the roles you want in Settings, Preferences first.')
    if (portals.includes('linkedin') && plannedSearches(prefs).length === 0) throw new Error('Turn on at least one work mode in Settings, Preferences.')
    return this.engine.start(huntPlan(this.store, portals, options.window), how)
  }

  /**
   * Applies to found jobs, and to any with a referral to apply through: one
   * session per job, 5 at a time. A job still waiting for a referral waits no
   * longer. Jobs that can't be applied to are left out;
   * with none left, it says why. It never stops for the user, unless `how`
   * says they are there for it.
   */
  async apply(jobIds: number[], how: RunHow = { isAlone: true, maxMinutes: APPLY_MINUTES }): Promise<number> {
    if (!this.store.settings.profile().name.trim()) throw new Error('Fill in your profile in Settings first.')
    let rows: Job[] = []
    let firstProblem: string | null = null
    for (const id of new Set(jobIds)) {
      const row = this.store.jobs.get(id)
      const problem = !row
        ? 'That job is no longer in the tracker.'
        : this.store.referrals.open(id)
          ? null
          : row.status !== 'found' && !row.applyOn
            ? `${row.company} is at ${row.status}, not found: apply works on found jobs.`
            : !row.link && !row.portalLink
              ? `${row.company} has no link to the posting. Add one on the job, then apply.`
              : null
      if (problem) firstProblem ??= problem
      else rows.push(row!)
    }
    if (rows.length === 0) throw new Error(firstProblem ?? 'Pick at least one found job.')
    if (how.isAlone) {
      // One whose submit was pressed with nothing to show it went is never sent again before the user has looked.
      const unsure = new Set(this.store.routine.left().filter(one => one.reason === 'unconfirmed').map(one => one.job.id))
      const sure = rows.filter(row => !unsure.has(row.id))
      if (sure.length === 0) throw new Error(`${rows.length === 1 ? `${rows[0]!.company} may have your application already` : 'Those companies may have your applications already'}. Check under Left for you first.`)
      rows = sure
    }
    // Read once for the run: every session gets the resume's text with the profile, so facts it states are never asked.
    const resume = await resumeText(this.resumePath)
    // With another run going this one does not start, and nothing may change.
    if (!this.engine.isBusy()) for (const row of rows) if (row.applyOn && !this.store.referrals.open(row.id)) this.store.asking.end(row.id)
    return this.engine.start(applyPlan(this.store, rows, resume, !!how.isAlone), how)
  }

  /**
   * Checks found and applied jobs against the page their application goes to:
   * each keeps the company's apply page as its link, closed found jobs are
   * marked dead, and closed applied ones get a note. With no ids, all of them.
   */
  async checkPostings(jobIds: number[], how?: RunHow): Promise<number> {
    const ids = jobIds.length ? [...new Set(jobIds)] : this.store.jobs.withStatuses(CHECK_STATUSES).map(row => row.id)
    const rows = ids.map(id => this.store.jobs.get(id)).filter((row): row is Job => !!row && isCheckable(row))
    if (rows.length === 0) throw new Error('Pick found or applied jobs with a posting to check.')
    return this.engine.start(checkPostingsPlan(this.store, rows), how)
  }

  async connect(options: ConnectOptions): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings, Portals.')
    const picked = [...new Set(options.companyIds)].map(id => this.store.companies.get(id)).filter((company): company is Company => !!company)
    const companies = picked.filter(company => !!this.store.connectJob(company.id))
    // A client a recruiting firm doesn't name: nobody at the company hiring can be found, so no requests go.
    const undisclosed = picked.filter(company => isUndisclosed(company.name))
    // Companies whose every job asks too many years: nobody there would ever be asked, so no requests go.
    const tooSenior = picked.filter(
      company => !isUndisclosed(company.name) && !this.store.connectJob(company.id) && this.store.jobs.forCompany(company.id).some(row => REQUEST_STATUSES.includes(row.status)),
    )
    if (companies.length === 0) {
      if (undisclosed.length && tooSenior.length) throw new Error('Nobody at those companies would be asked for a referral: each hides who is hiring, or every job there asks more than a year past your experience. No requests sent.')
      if (undisclosed.length) throw new Error(`${undisclosed.length === 1 ? undisclosed[0]!.name : 'Those companies'}: ${UNDISCLOSED_WHY}. No requests sent.`)
      if (tooSenior.length) throw new Error(`${tooSenior.length === 1 ? `Every job at ${tooSenior[0]!.name} asks` : 'Every job at those companies asks'} more than a year past your experience, so you won't ask anyone there for a referral. No requests sent.`)
      throw new Error('Pick a company with a found or applied job: requests point at one.')
    }
    return this.engine.start(connectPlan(this.store, companies, options.perCompany, { tooSenior: tooSenior.length, undisclosed: undisclosed.length }))
  }

  /** Reads the user's LinkedIn connections at each company, so its people and their statuses are current. */
  async refreshPeople(companyIds: number[]): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings, Portals.')
    const companies = [...new Set(companyIds)].map(id => this.store.companies.get(id)).filter(company => company !== null)
    if (companies.length === 0) throw new Error('Those companies are no longer in the tracker.')
    return this.engine.start(peoplePlan(this.store, companies))
  }

  /** The referral message about one job, to the people picked: each must be connected, work at its company now, and not have been asked about it. */
  async referral(options: ReferralOptions): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings, Portals.')
    const referral = this.store.settings.referral()
    if (!referral.template.trim()) throw new Error('Save your referral message in Settings first.')
    if (options.resume && !this.store.settings.resume()) throw new Error('The message attaches your resume: add it in Settings first, or send it without.')
    const job = this.store.jobs.row(options.jobId)
    if (!job) throw new Error('That job is no longer in the tracker.')
    if (isUndisclosed(job.company)) throw new Error(`${job.role} at ${job.company}: ${UNDISCLOSED_WHY}, so the app doesn't ask.`)
    const block = this.store.askBlock(job)
    if (block) throw new Error(`${job.role} at ${job.company}: ${block}. Asking for more than a year past your experience costs you credibility, so the app doesn't ask.`)
    const personIds = [...new Set(options.personIds)].filter(id => {
      const person = this.store.people.get(id)
      return person?.state === 'connected' && this.store.people.currentCompanies(id).includes(job.companyId) && !this.store.outreach.find(job.id, id)
    })
    if (personIds.length === 0) throw new Error(`Pick someone connected at ${job.company} who hasn't been asked about this job.`)
    return this.engine.start(referralPlan(this.store, { asks: personIds.map(personId => ({ jobId: job.id, personId })), resume: options.resume }))
  }

  /** The referral message to several people, each about the job picked for them: the daily routine's spread. */
  async referralSpread(asks: Ask[], how: RunHow): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings.')
    const referral = this.store.settings.referral()
    if (!referral.template.trim()) throw new Error('No referral message is saved in Settings.')
    if (referral.attachResume && !this.store.settings.resume()) throw new Error('The message attaches your resume, and there is none in Settings.')
    if (asks.length === 0) throw new Error('Nobody is waiting to be asked.')
    return this.engine.start(referralPlan(this.store, { asks, resume: referral.attachResume }), how)
  }

  /** Connection requests at these companies, in this order, until `requests` have gone in all: the daily routine's. */
  async connectUpTo(companyIds: number[], requests: number, how: RunHow): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings.')
    const companies = [...new Set(companyIds)].map(id => this.store.companies.get(id)).filter((company): company is Company => !!company && !!this.store.connectJob(company.id))
    if (companies.length === 0) throw new Error('No company left to send requests at.')
    return this.engine.start(connectPlan(this.store, companies, REQUESTS_PER_COMPANY, undefined, { left: requests, spent: "Today's requests have all gone" }), how)
  }

  /** Reads the newest emails in Gmail and moves the tracker on; `count` overrides the setting for one check. */
  async email(options: { count?: number } = {}, how?: RunHow): Promise<number> {
    const settings = this.store.settings.email()
    if (!settings.enabled) throw new Error('Gmail is turned off in Settings, Portals.')
    const count = options.count && [25, 50, 100].includes(options.count) ? options.count : settings.count
    return this.engine.start(onePlan(emailSpec(this.store, count)), how)
  }

  /** The check when the app opens, when the user turned it on: at most once a day, and only when nothing else runs. */
  async emailOnOpen(): Promise<void> {
    const settings = this.store.settings.email()
    if (!settings.enabled || !settings.checkOnOpen || !this.store.settings.isSetUp() || this.engine.isBusy()) return
    const last = this.store.runs.last('email')
    if (last && Date.now() - new Date(last.started).getTime() < 20 * 60 * 60 * 1000) return
    await this.email().catch(() => undefined)
  }

  /** A funding hunt: one session per source, shortlisting the startups that fit and ruling out the rest. */
  async fundingHunt(options: FundingHuntOptions): Promise<number> {
    const profile = this.store.settings.profile()
    if (!profile.headline.trim() && profile.roles.length === 0) throw new Error('Fill in your profile in Settings first: the hunt scores every startup against it.')
    if (this.store.settings.funded().want.length === 0) throw new Error('Say what kinds of company you want in Settings, Funded outreach first: the hunt scores every startup against them.')
    return this.engine.start(fundingPlan(this.store, [...new Set(options.sources)], options.window))
  }

  /** Finds the people at each funded startup and writes each a first message: one session per startup, 5 at a time. */
  async outreach(companyIds: number[]): Promise<number> {
    if (!this.store.settings.profile().name.trim()) throw new Error('Fill in your profile in Settings first.')
    const startups: { company: Company; funded: FundedDetail }[] = []
    for (const id of new Set(companyIds)) {
      const company = this.store.companies.get(id)
      const funded = this.store.funded.detail(id)
      if (company && funded && funded.stage !== 'ruled-out' && funded.stage !== 'closed') startups.push({ company, funded })
    }
    if (startups.length === 0) throw new Error('Pick startups that are still in Funded: shortlisted, or written to.')
    // The closest to the user's own work go first, whatever order they were picked in.
    startups.sort((a, b) => (b.funded.score ?? 0) - (a.funded.score ?? 0))
    return this.engine.start(outreachPlan(this.store, startups))
  }

  /** Sends what the user approved: emails from Gmail one at a time, and LinkedIn requests and messages for people with no address. */
  async sendApproved(): Promise<number> {
    const steps = sendSteps(this.store)
    if (steps.length === 0) throw new Error('Nothing is approved yet. Approve an email first.')
    const settings = this.store.settings.funded()
    const hasEmail = steps.some(step => step.tool === 'gmail_send_email')
    if (hasEmail && !this.store.settings.email().enabled) throw new Error('Gmail is turned off in Settings, Gmail.')
    if (hasEmail && this.store.funded.sentToday() >= settings.perDay && steps.every(step => step.tool === 'gmail_send_email')) {
      throw new Error(`Today's ${settings.perDay} emails have gone. What you approved goes tomorrow.`)
    }
    if (steps.some(step => step.tool !== 'gmail_send_email') && !this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings, and some of these go by LinkedIn.')
    if (settings.attachResume && !this.store.settings.resume()) throw new Error('These attach your resume: add it in Settings first, or turn that off in Settings, Funded outreach.')
    return this.engine.start(onePlan(sendSpec(this.store, steps)))
  }

  /** Writes one message again, with the user's note on what to change. */
  async rewrite(messageId: number, note: string): Promise<number> {
    const message = this.store.funded.message(messageId)
    if (!message || (message.state !== 'draft' && message.state !== 'approved')) throw new Error('That email has gone, or is no longer kept.')
    const company = this.store.companies.get(message.companyId)
    const funded = this.store.funded.detail(message.companyId)
    if (!company || !funded) throw new Error('That startup is no longer in Funded.')
    return this.engine.start(onePlan(rewriteSpec(this.store, message, company, funded, note)))
  }

  /** Reads what people wrote on LinkedIn since the last look. Nothing is sent: answers wait for the user. */
  async replies(how: RunHow = {}): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings, Portals.')
    return this.engine.start(onePlan(repliesSpec(this.store)), how)
  }

  async checkAccepted(how?: RunHow): Promise<number> {
    if (!this.store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings, Portals.')
    if (this.store.people.stateCounts().requested === 0) throw new Error('Nobody has a request out: send connection requests first.')
    return this.engine.start(onePlan(checkSpec(this.store)), how)
  }
}
