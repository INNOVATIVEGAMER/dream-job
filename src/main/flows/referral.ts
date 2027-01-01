import { z } from 'zod'

import type { Ask } from '../../shared/routine'
import { AT_ONCE, PORTALS } from '../../shared/types'
import type { Company, Job, Portal } from '../../shared/types'
import { browserTools, REFUSE } from '../browser/tools'
import type { Store } from '../db/store'
import { CompanyPage } from '../portals/company-page'
import { linkedinTools } from '../portals/linkedin'
import { linkedinNetworkTools } from '../portals/linkedin-network'
import type { EmptySearches, MessagePlan, RequestBudget, RequestTally } from '../portals/linkedin-network'
import type { PostingRead } from '../portals/common'
import { onePlan } from '../runs/engine'
import type { FlowSpec, RunPlan } from '../runs/engine'
import { huntTools, portalIdOf, READ_BY } from '../portals'

const Output = z.object({ summary: z.string().describe('One or two sentences on what this run did') })
type Answer = z.infer<typeof Output>

const handOver = (tools: ReturnType<typeof browserTools>): ReturnType<typeof browserTools> => tools.filter(tool => tool.name === 'hand_to_user')

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** How many people at a company have a request out or are connected, by current position. */
const knownAt = (store: Store, companyId: number): number => {
  const counts = store.people.counts([companyId]).get(companyId)
  return counts ? counts.connected + counts.requested : 0
}

/** How a job's posting is read where it was found: the portal, and what its read_job takes. Null when it was found elsewhere. */
function readingOf(job: Job | null): { portal: Portal; call: string } | null {
  const portal = PORTALS.find(one => one === job?.portal)
  if (!job || !portal) return null
  const id = portalIdOf(portal, job.portalLink)
  const how = READ_BY[portal] === 'id' ? id && `job id ${id}` : job.portalLink && `link ${job.portalLink}`
  return how ? { portal, call: `${portal}_read_job (${how})` } : null
}

/**
 * Blank connection requests at one company the user found or applied to:
 * the wide end of the referral track. Nobody gets words from the user until
 * they accept. Each run reaches people the user doesn't know yet, so another
 * click at the same company means more people there.
 */
export function connectSpec(store: Store, company: Company, perCompany: number, empties: EmptySearches, budget?: RequestBudget): FlowSpec<Answer> {
  const prefs = store.settings.preferences()
  const profile = store.settings.profile()
  const picked = store.connectJob(company.id)
  const job = picked ? store.jobs.get(picked.id) : null
  const reading = readingOf(job)
  const before = knownAt(store, company.id)
  // Both kept over a session that starts again: its company never gets more than its share, and its page is found once.
  const tally: RequestTally = { sent: 0, recruiters: 0 }
  const page = new CompanyPage(store, company, job)

  return {
    flow: 'connect',
    title: 'Connection requests',
    laneTitle: company.name,
    subtitle: job ? job.role : `Up to ${perCompany}`,
    portal: 'linkedin',
    system: [
      'This run sends blank LinkedIn connection requests to people at a company the user is applying to or has applied to, so that once they accept, the user\'s approved referral message can go to them.',
      'A request never carries a note: linkedin_send_blank_request never adds one. Nothing in this run writes to anyone.',
      '',
      `The company: ${company.name}${company.linkedinUrl ? ` (LinkedIn page ${company.linkedinUrl})` : ''}. At most ${perCompany} new requests.`,
      job ? `The job: ${job.status === 'found' || job.applyOn !== null ? 'about to apply for' : 'applied for'} "${job.role}".${job.notes ? ` Notes on it: ${job.notes.slice(0, 1200)}` : ''}` : '',
      '',
      'Steps:',
      reading ? `1. ${reading.call}: what the company does, and on LinkedIn its page and hiring team. If it does not open, go on without it.` : '1. The notes above are all there is of the posting.',
      '2. linkedin_find_people with keywords for the kind of work the job is, loading more when too few come back. Companies share names: when it says the page is not yet known to be theirs, settle that first, as it tells you. If you cannot tell, send nothing, and say in your summary which pages it could be.',
      `3. Pick the people who could speak for the user there: those doing the same kind of work as the job, those who lead them, at most three recruiters, and a small company's founder. Skip students, interns, and anyone whose headline says they have left or are looking for work.`,
      `   ${perCompany} is a limit, never a target: two people who fit are better than ten who don't. IT support, IT consultants, sales, office, finance, HR other than recruiters, and headlines that don't say what someone does are left out, even when nobody else is there.`,
      '4. linkedin_send_blank_request for each. Someone already connected or already pending is recorded, not sent.',
      'If LinkedIn says the invitation limit is reached, stop sending at once and finish.',
      '',
      `The user's field: ${prefs.targetRoles.join('; ') || profile.headline}. Headline: ${profile.headline}.`,
    ]
      .filter(line => line !== '' || true)
      .join('\n'),
    prompt: 'Send the connection requests.',
    tools: ctx => {
      const heard = (read: PostingRead): void => page.heard(read)
      const readers = reading && reading.portal !== 'linkedin' ? huntTools(ctx, reading.portal, { window: 'week', onSearch: () => undefined }, heard).filter(tool => tool.name === `${reading.portal}_read_job`) : []
      return [...readers, ...linkedinTools(ctx, { onRead: heard }), ...linkedinNetworkTools(ctx, { connect: company, perCompany, tally, page, budget, empties }), ...handOver(browserTools(ctx, REFUSE.connect))]
    },
    output: Output,
    finish: (answer, ctx) => {
      const sent = knownAt(store, company.id) - before
      if (page.isRead && !page.slug) ctx.count('unsure')
      // LinkedIn was read and there was nobody to ask: it is left alone for a while. Signed out, or cut short by a limit, it is tried again.
      if (page.isRead && sent === 0 && !ctx.halted()) store.companies.setLooked(company.id)
      return `${sent > 0 ? `${plural(sent, 'person', 'people')} added` : 'Nobody new'}. ${answer.summary}`
    },
    maxTurns: 150,
  }
}

/** Connection requests: one session per company, 5 at a time, each in its own tab. */
export function connectPlan(store: Store, companies: Company[], perCompany: number, left: { tooSenior: number; undisclosed: number } = { tooSenior: 0, undisclosed: 0 }, budget?: RequestBudget): RunPlan {
  const before = companies.reduce((sum, company) => sum + knownAt(store, company.id), 0)
  const empties: EmptySearches = { inRow: 0 }
  const sessions = companies.map(company => connectSpec(store, company, perCompany, empties, budget))
  const skipped = [
    left.undisclosed ? `. ${plural(left.undisclosed, 'company', 'companies')} skipped: who is hiring isn't named` : '',
    left.tooSenior ? `. ${plural(left.tooSenior, 'company', 'companies')} skipped: every job there asks too many years` : '',
  ].join('')
  if (sessions.length === 1) return onePlan({ ...sessions[0]!, subtitle: `${sessions[0]!.subtitle}${skipped}` })
  return {
    flow: 'connect',
    title: 'Connection requests',
    subtitle: `${plural(companies.length, 'company', 'companies')}, up to ${perCompany} each, one session per company${skipped}`,
    portal: 'linkedin',
    sessions,
    atOnce: AT_ONCE,
    unit: 'Companies done',
    finish: (_outcomes, halted) => {
      const sent = companies.reduce((sum, company) => sum + knownAt(store, company.id), 0) - before
      return `${sent > 0 ? `${plural(sent, 'person', 'people')} added` : 'Nobody new'} across ${plural(companies.length, 'company', 'companies')}.${halted ? ` ${halted}: the rest did not start.` : ''}`
    },
  }
}

/** Reads the newest connections and moves whoever accepted to connected. */
export function checkSpec(store: Store): FlowSpec<Answer> {
  const before = store.people.stateCounts()
  return {
    flow: 'connect',
    title: 'Check who accepted',
    subtitle: `${plural(before.requested, 'request')} out`,
    portal: 'linkedin',
    system: 'This run checks who accepted the user\'s connection requests. Call linkedin_list_new_connections once, then finish with what it found.',
    prompt: 'Check who accepted.',
    tools: ctx => [...linkedinNetworkTools(ctx, { check: true }), ...handOver(browserTools(ctx, REFUSE.referral))],
    output: Output,
    finish: answer => {
      const accepted = store.people.stateCounts().connected - before.connected
      return `${accepted > 0 ? `${accepted} newly connected` : 'Nobody new accepted'}. ${answer.summary}`
    },
    maxTurns: 12,
  }
}

/**
 * The user's approved referral message, word for word, to the people picked,
 * each about the job they are picked for. The app fills the slots and types
 * it; Claude only goes down the list. Each message that goes is an Outreach row.
 */
export function referralSpec(store: Store, plan: MessagePlan): FlowSpec<Answer> {
  const asks = plan.asks.flatMap(ask => {
    const job = store.jobs.get(ask.jobId)
    const person = store.people.get(ask.personId)
    return job && person ? [{ ...ask, job, person }] : []
  })
  if (asks.length === 0) throw new Error('Those jobs or people are no longer in the tracker.')
  const jobs = [...new Map(asks.map(ask => [ask.job.id, ask.job])).values()]
  const only = jobs.length === 1 ? jobs[0]! : null
  const sent = (): number => plan.asks.filter(ask => store.outreach.find(ask.jobId, ask.personId)).length
  const before = sent()
  return {
    flow: 'referral',
    title: 'Referral messages',
    laneTitle: only ? only.company : `${plural(asks.length, 'message')}`,
    subtitle: only ? `${plural(asks.length, 'person', 'people')}, about ${only.role}` : `About ${plural(jobs.length, 'job')}`,
    portal: 'linkedin',
    jobId: only?.id ?? null,
    system: [
      `This run sends the user's approved referral message${plan.resume ? ', with their resume,' : ''} to people who accepted their connection requests, each about a job at their company.`,
      'Call linkedin_send_referral_message for each person below, one at a time, in this order. You write nothing: the app knows which job each is asked about, fills the slots and types the approved wording itself.',
      'If a send is refused, go on to the next person. If LinkedIn signs out, hand_to_user, then carry on.',
      '',
      ...asks.map(ask => `- person ${ask.personId}: ${ask.person.name}, ${ask.person.headline}. About "${ask.job.role}" at ${ask.job.company}`),
    ].join('\n'),
    prompt: 'Send the referral messages.',
    tools: ctx => [...linkedinNetworkTools(ctx, { message: plan }), ...handOver(browserTools(ctx, REFUSE.referral))],
    output: Output,
    finish: answer => `${sent() - before} of ${plural(asks.length, 'message')} sent. ${answer.summary}`,
    maxTurns: 20 + asks.length * 8,
  }
}

/** People each referral session messages: a long list goes out in batches. */
const MESSAGE_BATCH = 10

/**
 * Referral messages: one session per batch of people, one batch after
 * another, so messages never go from several tabs at once.
 */
export function referralPlan(store: Store, plan: MessagePlan): RunPlan {
  const batches: Ask[][] = []
  for (let i = 0; i < plan.asks.length; i += MESSAGE_BATCH) batches.push(plan.asks.slice(i, i + MESSAGE_BATCH))
  const sessions = batches.map((asks, i) => ({ ...referralSpec(store, { ...plan, asks }), ...(batches.length > 1 ? { laneTitle: `Batch ${i + 1}` } : {}) }))
  if (sessions.length === 1) return onePlan(sessions[0]!)
  const jobIds = [...new Set(plan.asks.map(ask => ask.jobId))]
  const job = jobIds.length === 1 ? store.jobs.row(jobIds[0]!) : null
  const sent = (): number => plan.asks.filter(ask => store.outreach.find(ask.jobId, ask.personId)).length
  const before = sent()
  return {
    flow: 'referral',
    title: 'Referral messages',
    subtitle: `${plural(plan.asks.length, 'person', 'people')}${job ? `, about ${job.role}` : `, about ${plural(jobIds.length, 'job')}`}, ${MESSAGE_BATCH} a session`,
    portal: 'linkedin',
    jobId: job?.id ?? null,
    sessions,
    atOnce: 1,
    unit: 'Batches done',
    finish: (_outcomes, halted) => `${sent() - before} of ${plural(plan.asks.length, 'message')} sent.${halted ? ` ${halted}: the rest did not start.` : ''}`,
  }
}

/**
 * One company's people brought up to date: the user's LinkedIn connections
 * there are recorded as working there and connected, and requests they
 * accepted move to connected.
 */
export function peopleSpec(store: Store, company: Company): FlowSpec<Answer> {
  const counts = (): { requested: number; connected: number } => store.people.counts([company.id]).get(company.id) ?? { connected: 0, requested: 0 }
  const before = counts()
  return {
    flow: 'connect',
    title: `People at ${company.name}`,
    laneTitle: company.name,
    subtitle: `${plural(before.connected, 'connection')}, ${plural(before.requested, 'request')} sent`,
    portal: 'linkedin',
    system: [
      `This run brings the user's people at ${company.name} up to date.`,
      'Call linkedin_company_connections once, then finish with what it found. If LinkedIn is signed out, hand_to_user with what "sign-in", then call it again.',
    ].join('\n'),
    prompt: 'Refresh the people at this company.',
    tools: ctx => [...linkedinNetworkTools(ctx, { people: company }), ...handOver(browserTools(ctx, REFUSE.connect))],
    output: Output,
    finish: answer => {
      const connected = counts().connected - before.connected
      return `${connected > 0 ? plural(connected, 'more connection') : 'No new connections'}. ${answer.summary}`
    },
    maxTurns: 12,
  }
}

/** People brought up to date at several companies: one session per company, 5 at a time, each in its own tab. */
export function peoplePlan(store: Store, companies: Company[]): RunPlan {
  if (companies.length === 1) return onePlan(peopleSpec(store, companies[0]!))
  const connectedAt = (): number => companies.reduce((sum, company) => sum + (store.people.counts([company.id]).get(company.id)?.connected ?? 0), 0)
  const before = connectedAt()
  return {
    flow: 'connect',
    title: 'Refresh connections',
    subtitle: `${plural(companies.length, 'company', 'companies')}, one session per company`,
    portal: 'linkedin',
    sessions: companies.map(company => peopleSpec(store, company)),
    atOnce: AT_ONCE,
    unit: 'Companies done',
    finish: (_outcomes, halted) => {
      const connected = connectedAt() - before
      return `${connected > 0 ? plural(connected, 'more connection') : 'No new connections'} across ${plural(companies.length, 'company', 'companies')}.${halted ? ` ${halted}: the rest did not start.` : ''}`
    },
  }
}
