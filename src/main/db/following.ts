import { bare, dueAfter, followUpText, isDue, isYours, MOST_FOLLOW_UPS, STEP_KINDS } from '../../shared/following'
import type { FollowedJob, NextStep } from '../../shared/following'
import { firstName } from '../../shared/referral'
import { localDay } from '../../shared/routine'
import type { JobRow, Outreach, Reply, Status } from '../../shared/types'
import type { ActivityLog } from './activity'
import type { Conversations, Replies } from './conversations'
import type { Jobs } from './jobs'
import type { OutreachStore } from './outreach'
import type { People } from './people'
import type { Referrals } from './referrals'

type Cause = { runId?: number | null; emailId?: number | null }

/** The statuses a job moves between as people help: before them nobody was asked, after them the company has it. */
const MOVING: readonly Status[] = ['asking', 'applied', 'outreached', 'following', 'referred']

export type FollowingDeps = {
  jobs: Jobs
  people: People
  outreach: OutreachStore
  referrals: Referrals
  conversations: Conversations
  replies: Replies
  activity: ActivityLog
  clock?: () => Date
}

/**
 * Jobs where someone is helping and a step is still open: what is open on
 * each, and where that puts the job. Nothing here is a state of its own: a
 * step comes from the asks, the answers waiting to be sent and the referral
 * link, and "gone quiet" is a follow-up date that has passed.
 */
export class Following {
  constructor(private readonly deps: FollowingDeps) {}

  private now(): Date {
    return this.deps.clock?.() ?? new Date()
  }

  private today(): string {
    return localDay(this.now())
  }

  /** The open steps of a job, the most pressing first. Nobody is waited on for a job that someone there called closed or on hold. */
  steps(jobId: number): NextStep[] {
    const { jobs, people, outreach, referrals, conversations, replies } = this.deps
    const job = jobs.row(jobId)
    if (!job) return []
    const steps: NextStep[] = []
    const waiting = replies.forJob(jobId)
    const isOver = conversations.isCalledClosed(jobId)
    for (const reply of waiting) steps.push(this.ofReply(reply))
    const referral = referrals.open(jobId)
    for (const ask of outreach.forJob(jobId)) {
      // Referred, and not applied to yet: the company's email may bring a link.
      if (!ask.next && ask.state === 'referred' && job.applyOn !== null && !referral && !isOver) {
        const text = `${ask.name} referred you. The company's email may bring a link`
        steps.push({ kind: 'wait', jobId, name: ask.name, askId: null, replyId: null, text, short: 'Referred you, no link yet', on: null, from: null, quote: null, since: conversations.lastFrom(ask.personId), followUps: 0 })
      }
      if (!ask.next) continue
      const base = { jobId, name: ask.name, askId: ask.id, replyId: null, followUps: ask.followUps, since: conversations.lastFrom(ask.personId) }
      if (ask.next.who === 'you') {
        steps.push({ ...base, kind: 'todo', text: ask.next.text, short: ask.next.text, on: null, from: null, quote: null })
        continue
      }
      // An answer or a follow-up to them stands for what they are waited on for.
      if (isOver || waiting.some(reply => reply.personId === ask.personId)) continue
      const { on, from, quote } = ask.next
      steps.push({ ...base, kind: isDue(on, this.today()) ? 'quiet' : 'wait', text: `${ask.name} ${ask.next.text}`, short: bare(ask.next.text), on, from, quote })
    }
    if (referral) {
      const name = referral.name || (referral.personId ? (people.get(referral.personId)?.name ?? '') : '')
      const text = `Apply through ${name ? `${firstName(name)}'s` : 'the'} referral link`
      steps.push({ kind: 'link', jobId, name, askId: null, replyId: null, text, short: text, on: referral.applyBy, from: null, quote: null, since: referral.at, followUps: 0 })
    }
    return steps.sort((a, b) => STEP_KINDS.indexOf(a.kind) - STEP_KINDS.indexOf(b.kind) || (a.on ?? '').localeCompare(b.on ?? ''))
  }

  private ofReply(reply: Reply): NextStep {
    const { conversations } = this.deps
    const first = firstName(reply.name)
    const said = reply.conversationId ? conversations.get(reply.conversationId) : null
    const text = { question: said?.note || `${first} asked you something`, referral: `Ask ${first} to add the referral to your application`, 'follow-up': `Follow up with ${reply.name}` }[reply.kind]
    return {
      kind: reply.kind === 'follow-up' ? 'quiet' : 'reply',
      jobId: reply.jobId!,
      name: reply.name,
      askId: reply.askId,
      replyId: reply.id,
      text,
      short: text,
      on: reply.kind === 'follow-up' ? reply.due : null,
      from: null,
      quote: null,
      since: reply.personId ? conversations.lastFrom(reply.personId) : null,
      followUps: reply.followUps,
    }
  }

  /** Every job in Following up with its steps: yours first, then what the app does, then those waited on, the nearest date first. */
  list(): FollowedJob[] {
    const rank = (one: FollowedJob): number => (one.steps[0] ? STEP_KINDS.indexOf(one.steps[0].kind) : STEP_KINDS.length)
    return this.deps.jobs
      .withStatuses(['following'])
      .map(job => ({ job, steps: this.steps(job.id) }))
      .sort((a, b) => rank(a) - rank(b) || (a.steps[0]?.on ?? '').localeCompare(b.steps[0]?.on ?? '') || a.job.company.localeCompare(b.job.company))
  }

  /**
   * Puts a job where its open steps say it is. Referred once someone did and
   * no link of theirs waits; following up while anyone is helping; back to
   * outreached when nobody is. One not applied to yet goes back to asking
   * first instead, and is never referred before it is. A job past these stays.
   * `text` is the line for its history, in place of what the step says.
   */
  settle(jobId: number, cause: Cause = {}, text?: string): void {
    const { jobs, outreach, referrals } = this.deps
    const job = jobs.row(jobId)
    if (!job || !MOVING.includes(job.status)) return
    const steps = this.steps(jobId)
    const asks = outreach.forJob(jobId)
    const referred = asks.find(ask => ask.state === 'referred')
    const referral = referrals.get(jobId)
    const isReferred = !!referred || referral?.state === 'applied'
    // A link not used yet, or one the site refused, leaves the referral undone.
    const isUndone = steps.some(step => step.kind === 'link') || (referral?.state === 'refused' && steps.length > 0 && !referred)
    let to: Status = job.status
    if (job.applyOn !== null) to = isUndone || steps.length ? 'following' : 'asking'
    else if (isUndone) to = 'following'
    else if (isReferred) to = 'referred'
    // Set to referred by hand, with nobody named: yours to change.
    else if (job.status === 'referred') to = 'referred'
    else if (steps.length) to = 'following'
    else if (job.status === 'following') to = asks.length ? 'outreached' : 'applied'
    if (to === job.status) return
    jobs.setStatus(jobId, to, { ...cause, text: text ?? this.reason(to, steps, referred?.name ?? referral?.name ?? '') })
  }

  private reason(to: Status, steps: NextStep[], by: string): string {
    if (to === 'referred') return `Referred by ${by || 'someone there'}`
    if (to === 'asking') return 'Nobody is helping with it now: asking goes on'
    if (to !== 'following') return 'Nobody is helping with it now'
    const step = steps[0]!
    const what = { reply: `${step.name} waits for your reply`, todo: `${step.name} waits for something from you`, quiet: `${step.name} has gone quiet`, link: step.text, wait: step.text }[step.kind]
    return `Following up: ${what}`
  }

  /* ---------------------------------------------------------------- what the user does */

  private ask(askId: number): Outreach {
    const ask = this.deps.outreach.get(askId)
    if (!ask) throw new Error('That ask is no longer kept.')
    return ask
  }

  /** The date a follow-up is due, as you set it: it stands until they write again. One written already comes back then. */
  setDate(askId: number, on: string): void {
    const ask = this.ask(askId)
    if (ask.next?.who !== 'them') throw new Error('Nothing is waited on there.')
    this.deps.outreach.setNext(askId, { ...ask.next, on, from: 'you', quote: null }, ask.followUps)
    if (!isDue(on, this.today())) this.deps.replies.putAside(ask.personId)
    this.settle(ask.jobId)
  }

  /** You did what only you could do: now it is their move. */
  done(askId: number): void {
    const { outreach, people, activity, jobs } = this.deps
    const ask = this.ask(askId)
    if (ask.next?.who !== 'you') return
    const name = people.get(ask.personId)?.name ?? 'Someone'
    outreach.setNext(askId, { who: 'them', text: 'will get back to you', on: dueAfter(this.now()), from: 'days', quote: null }, ask.followUps)
    activity.add({ kind: 'outreach', jobId: ask.jobId, personId: ask.personId, companyId: jobs.row(ask.jobId)?.companyId ?? null, text: `You did what ${name} asked: ${ask.next.text}` })
    this.settle(ask.jobId)
  }

  /** A follow-up to send now, before its date or once it is due: the one written already, or a plain one to change. */
  followUpNow(askId: number): void {
    const { outreach, people, jobs, replies, conversations } = this.deps
    const ask = this.ask(askId)
    const person = people.get(ask.personId)
    const job = jobs.get(ask.jobId)
    if (!person || !job || ask.next?.who !== 'them') throw new Error('Nothing is waited on there.')
    if (replies.isWaiting(person.id) || replies.bringBack(person.id)) return
    outreach.setNext(askId, ask.next, ask.followUps)
    replies.add({ kind: 'follow-up', personId: person.id, jobId: job.id, conversationId: conversations.withPerson(person.id)?.id ?? null, draft: followUpText({ name: person.name, role: job.role, reqId: job.reqId }), resume: false }, null)
  }

  /** An answer went to someone: it is their move now, unless they gave a later date. A follow-up counts. */
  sent(reply: Pick<Reply, 'kind' | 'personId' | 'jobId'>): void {
    const { outreach } = this.deps
    const ask = reply.jobId && reply.personId ? outreach.find(reply.jobId, reply.personId) : null
    if (!ask || ask.state === 'declined' || ask.state === 'left' || (ask.state === 'referred' && reply.kind !== 'referral')) return
    const text = reply.kind === 'referral' ? 'will add the referral to your application' : (ask.next?.who === 'them' && ask.next.text) || 'will get back to you'
    this.waitFor(ask, text, this.now(), ask.followUps + (reply.kind === 'follow-up' ? 1 : 0))
    if (reply.jobId) this.settle(reply.jobId)
  }

  /** The user wrote to them on LinkedIn itself: the same as sending it from here, and no follow-up waits any more. */
  wroteByHand(personId: number, at: Date | string, cause: Cause = {}): void {
    const { outreach, replies } = this.deps
    for (const ask of outreach.forPerson(personId)) {
      if (ask.next?.who !== 'them') continue
      this.waitFor(ask, ask.next.text, at, ask.followUps + (isDue(ask.next.on, localDay(new Date(at))) ? 1 : 0))
      this.settle(ask.jobId, cause)
    }
    replies.drop('follow-up', { personId, conversationId: null })
  }

  private waitFor(ask: Outreach, text: string, at: Date | string, followUps: number): void {
    const counted = dueAfter(at)
    const kept = ask.next?.who === 'them' && ask.next.on && ask.next.on > counted ? ask.next : null
    this.deps.outreach.setNext(ask.id, { who: 'them', text, on: kept?.on ?? counted, from: kept?.from ?? 'days', quote: kept?.quote ?? null }, followUps)
  }

  /* ---------------------------------------------------------------- what the routine does */

  /** Everyone whose follow-up date has come, with nothing written to them yet, on jobs still open. Those put aside until today come back by themselves. */
  private overdue(): { ask: Outreach; job: JobRow }[] {
    const { jobs, outreach, replies, people, conversations } = this.deps
    return outreach.open().flatMap(ask => {
      const job = jobs.row(ask.jobId)
      if (!job || job.status !== 'following' || conversations.isCalledClosed(job.id)) return []
      if (ask.next?.who !== 'them' || !isDue(ask.next.on, this.today()) || replies.isWaiting(ask.personId)) return []
      return people.get(ask.personId)?.state === 'connected' ? [{ ask, job }] : []
    })
  }

  /** Who a follow-up is to be written to now. */
  due(): { ask: Outreach; job: JobRow }[] {
    return this.overdue().filter(({ ask }) => ask.followUps < MOST_FOLLOW_UPS && !this.deps.replies.bringBack(ask.personId))
  }

  /** Leaves alone everyone who did not answer the last follow-up: with nobody else helping, their job goes back to outreached. Answers how many. */
  giveUp(cause: Cause): number {
    const { outreach, people, activity } = this.deps
    const quiet = this.overdue().filter(({ ask }) => ask.followUps >= MOST_FOLLOW_UPS)
    for (const { ask, job } of quiet) {
      const name = people.get(ask.personId)?.name ?? 'Someone'
      outreach.setNext(ask.id, null)
      if (ask.state === 'helping') outreach.setState(ask.id, 'replied')
      activity.add({ kind: 'outreach', jobId: job.id, personId: ask.personId, companyId: job.companyId, fromState: ask.state, toState: 'replied', text: `${name} did not answer ${MOST_FOLLOW_UPS} follow-ups`, ...cause })
      this.settle(job.id, cause)
    }
    return quiet.length
  }

  /** The steps that are the user's, over every job they are on. */
  yours(): NextStep[] {
    const jobs = new Set([...this.deps.jobs.withStatuses(['following']).map(job => job.id), ...this.deps.replies.waiting().flatMap(reply => (reply.jobId ? [reply.jobId] : []))])
    return [...jobs].flatMap(jobId => this.steps(jobId)).filter(isYours).sort((a, b) => STEP_KINDS.indexOf(a.kind) - STEP_KINDS.indexOf(b.kind) || (a.on ?? '').localeCompare(b.on ?? ''))
  }
}
