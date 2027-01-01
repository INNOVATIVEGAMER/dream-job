import { isUndisclosed } from '../shared/referral'
import { canRetry, isDue, localDay, MESSAGES_FROM_BEFORE, ROUTINE_STEP_NAMES, ROUTINE_STEPS, spreadAsks } from '../shared/routine'
import type { Ask, RoutineDetail, RoutineState, RoutineStep, RoutineStepKey } from '../shared/routine'
import { HUNT_PORTALS } from '../shared/types'
import type { ChromeMode, ClaudeStatus, DataTopic, HuntWindow, RunState, RunStatus } from '../shared/types'
import { now } from './db/database'
import type { Store } from './db/store'
import type { Flows } from './flows'
import { APPLY_MINUTES } from './flows/apply'
import { isCheckable } from './flows/postings'
import type { Awake } from './awake'
import type { Internet } from './internet'
import { PEOPLE_UNREADABLE } from './portals/linkedin-network'
import type { RunEngine, RunHow } from './runs/engine'

/** Sessions at once in a routine: fewer than when the user starts a run, since other work goes on beside it. */
const SESSIONS = 2
/** The longest one session may take, in minutes, other than an application. */
const OTHER_MINUTES = 90
/** A posting not read for this long is read again before anyone is asked about it. */
const POSTING_DAYS = 7
/** A company where nobody was found to ask, or whose LinkedIn page could not be told, is left alone for this long. */
const LOOKED_DAYS = 7
/** Emails the check reads: a routine runs once a day, so more than a check started by hand. */
const EMAILS = 100

/** Minutes before its time from which the computer is kept from going back to sleep. */
const NEAR_MINUTES = 3

/** How long a filled form stays open for the user before a routine closes it. */
const KEPT_HOURS = 12

const HOUR = 60 * 60 * 1000

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What a step came to. `run` is null when there was nothing to start. */
type Outcome = { result: string; run: RunState | null; hasFailed?: boolean }

export type RoutineDeps = {
  store: Store
  engine: RunEngine
  flows: Flows
  internet: Internet
  awake: Awake
  /** The lid is closed: the computer goes back to sleep in a moment. */
  isLidShut: () => Promise<boolean>
  ensureChrome: () => Promise<void>
  chromeMode: () => ChromeMode
  /** Looks at Claude Code afresh and answers what it found. */
  checkClaude: () => Promise<ClaudeStatus>
  /** Keeps the computer from sleeping while a routine runs. */
  keepAwake: (on: boolean) => void
  onState: () => void
  onData: (topics: DataTopic[]) => void
  clock?: () => Date
  /** Between looks at Claude Code when it does not answer, such as right after the computer wakes. */
  retryMs?: number
}

/**
 * The daily routine: the whole search, one step after another, with nobody
 * there. Each step is a run like any other, started through the same flows
 * and kept in history under the routine. A step that fails or has nothing to
 * do never holds up the next; the user stopping a run stops the routine.
 */
export class Routine {
  private state: RoutineState | null = null
  private isStopping = false

  constructor(private readonly deps: RoutineDeps) {}

  /** The routine going now, or the last one since the app opened. */
  current(): RoutineState | null {
    return this.state
  }

  isRunning(): boolean {
    return this.state?.status === 'running'
  }

  /** Called every little while: starts the routine when its time has come and nothing else runs. */
  async tick(): Promise<void> {
    const { store, internet, awake, isLidShut } = this.deps
    // Woken for a moment with its lid closed, the computer is gone again before anything is done.
    if (!awake.isAwake()) return
    // Once found away it is looked for until it is back: the screens say so meanwhile.
    if (internet.isOff && !(await internet.isOn())) return
    // Without internet nothing could be done: the routine keeps its turn, and the next look tries again.
    if (!this.isDue() || (await isLidShut()) || !(await internet.isOn()) || !this.isDue()) return
    // Marked before it starts: whatever happens next, today's has had its turn.
    store.settings.setRoutineClock({ ...store.settings.routineClock(), lastDay: localDay(this.now()) })
    await this.start()
  }

  /** Whether it is about to start, or waits to: the computer should not go back to sleep. */
  isNear(): boolean {
    return this.isDue(new Date(this.now().getTime() + NEAR_MINUTES * 60_000))
  }

  private isDue(at = this.now()): boolean {
    const { store, engine } = this.deps
    return !this.isRunning() && !engine.isBusy() && store.settings.isSetUp() && isDue(store.settings.routine(), store.settings.routineClock(), at)
  }

  /** Starts a routine now and answers its id at once; it carries on in the background. */
  async start(): Promise<number> {
    const { store, engine } = this.deps
    if (this.isRunning()) throw new Error('The daily routine is already running.')
    if (engine.isBusy()) throw new Error('A run is going. Start the routine when it is done, or stop it first.')
    const id = store.runs.start('routine', 'Daily routine', null, null, null, 1)
    engine.hold(id)
    this.isStopping = false
    this.state = {
      id,
      status: 'running',
      started: now(),
      ended: null,
      result: null,
      steps: ROUTINE_STEPS.map(key => ({ key, status: 'queued', runId: null, started: null, ended: null, result: null })),
    }
    for (const step of this.state.steps) store.runs.saveStep(id, step)
    this.changed()
    void this.go(id).catch((error: unknown) => console.error('The daily routine broke off:', error))
    return id
  }

  /** Stops the step going now, and starts no other. */
  async stop(): Promise<void> {
    if (!this.isRunning()) return
    this.isStopping = true
    await this.deps.engine.stop()
  }

  /** One routine with what it applied to and what it left; without an id, the last one. The last one lists every job still left, from any routine. */
  detail(id: number | null): RoutineDetail | null {
    const { store, engine } = this.deps
    const last = store.runs.last('routine')
    const wanted = id ?? last?.id
    if (!wanted) return null
    const routine = this.state?.id === wanted ? this.state : store.runs.routine(wanted)
    if (!routine) return null
    const runOf = (key: RoutineStepKey): number | null => routine.steps.find(step => step.key === key)?.runId ?? null
    const [applyRun, repliesRun] = [runOf('apply'), runOf('replies')]
    const kept = engine.keptJobs()
    return {
      routine,
      tried: applyRun ? store.jobs.ofRun(applyRun) : [],
      applied: applyRun ? store.jobs.appliedByRun(applyRun) : [],
      left: store.routine.left(wanted === last?.id ? null : wanted).map(one => ({ ...one, hasTab: kept.has(one.job.id) })),
      replies: repliesRun ? store.readReplies(repliesRun) : [],
    }
  }

  /* ---------------------------------------------------------------- inside */

  private now(): Date {
    return this.deps.clock?.() ?? new Date()
  }

  /** The start of today in local time, as history keeps times. */
  private midnight(): string {
    const at = this.now()
    return new Date(at.getFullYear(), at.getMonth(), at.getDate()).toISOString()
  }

  private changed(): void {
    this.deps.onState()
    this.deps.onData(['runs', 'routine'])
  }

  private patch(key: RoutineStepKey, patch: Partial<RoutineStep>): void {
    if (!this.state) return
    const steps = this.state.steps.map(step => (step.key === key ? { ...step, ...patch } : step))
    this.state = { ...this.state, steps }
    this.deps.store.runs.saveStep(this.state.id, steps.find(step => step.key === key)!)
    this.changed()
  }

  private async go(id: number): Promise<void> {
    const { engine, internet, keepAwake } = this.deps
    keepAwake(true)
    try {
      const isOnline = await internet.back(() => this.isStopping)
      if (!isOnline && !this.isStopping) return this.end(id, 'failed', 'There was no internet.')
      const problem = this.isStopping ? null : await this.problem()
      if (problem) return this.end(id, 'failed', problem)
      await engine.closeKept(KEPT_HOURS * HOUR)
      let isLost = false
      for (const key of ROUTINE_STEPS) {
        if (!(await this.deps.awake.back(() => this.isStopping))) break
        // A step waits for the internet by itself. Once it gave up, the rest would do the same.
        isLost = !(await internet.back(() => this.isStopping)) && !this.isStopping
        if (isLost || this.isStopping) break
        await this.step(id, key)
      }
      const { steps } = this.state!
      // A step with nothing to do says nothing about whether the routine worked.
      const isFailed = steps.some(step => step.status === 'failed') && steps.every(step => step.status !== 'done' || step.runId === null)
      this.end(id, this.isStopping ? 'stopped' : isFailed ? 'failed' : isLost ? 'stopped' : 'done', null, isLost ? 'The internet went away and did not come back.' : undefined)
    } catch (error) {
      this.end(id, 'failed', error instanceof Error ? error.message : String(error))
    } finally {
      engine.hold(null)
      keepAwake(false)
    }
  }

  /** Why no step could run at all, or null: Claude Code or Chrome not ready. */
  private async problem(): Promise<string | null> {
    let claude = await this.deps.checkClaude()
    // Right after the computer wakes the network may not be back yet.
    for (let i = 0; i < 3 && claude.state === 'error' && !this.isStopping; i++) {
      await new Promise(resolve => setTimeout(resolve, this.deps.retryMs ?? 20_000))
      claude = await this.deps.checkClaude()
    }
    if (claude.state !== 'ok' && claude.state !== 'api-key' && claude.state !== 'other-provider') return claude.message
    if (this.deps.chromeMode() === 'signin') return "The app's Chrome was open for signing in. Close that window, then press Run now in Settings."
    try {
      await this.deps.ensureChrome()
      return null
    } catch (error) {
      return `Chrome could not be opened: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  private async step(id: number, key: RoutineStepKey): Promise<void> {
    this.patch(key, { status: 'running', started: now() })
    try {
      const { result, run, hasFailed } = await this.work[key]({ routineId: id, isAlone: true, atOnce: SESSIONS, maxMinutes: key === 'apply' ? APPLY_MINUTES : OTHER_MINUTES })
      const status = this.isStopping ? 'stopped' : run?.status === 'failed' || hasFailed ? 'failed' : 'done'
      // A run that failed says why; otherwise the step says what it came to.
      this.patch(key, { status, result: run?.status === 'failed' ? (run.result ?? result) : result, ended: now() })
    } catch (error) {
      this.patch(key, { status: this.isStopping ? 'stopped' : 'failed', result: error instanceof Error ? error.message : String(error), ended: now() })
    }
  }

  /** Starts a step's run and waits until it has ended. The user stopping it stops the routine. */
  private async run(key: RoutineStepKey, start: () => Promise<number>): Promise<RunState> {
    if (this.isStopping) throw new Error('Stopped by you.')
    const { engine } = this.deps
    const runId = await start()
    this.patch(key, { runId })
    // Stopped in the moment it was starting.
    if (this.isStopping) await engine.stop()
    const ended = await engine.finished()
    if (engine.wasStopped()) this.isStopping = true
    return ended
  }

  private readonly work: Record<RoutineStepKey, (how: RunHow) => Promise<Outcome>> = {
    email: async how => {
      const { store, flows } = this.deps
      if (!store.settings.email().enabled) return { result: 'Gmail is turned off in Settings', run: null }
      const run = await this.run('email', () => flows.email({ count: EMAILS }, how))
      const moved = store.activity.forEmailRun(run.id).filter(row => row.kind === 'status' && row.fromState !== row.toState).length
      const unfinished = run.lanes.reduce((sum, lane) => sum + (lane.counts['unfinished'] ?? 0), 0)
      const referrals = run.lanes.reduce((sum, lane) => sum + (lane.counts['referrals'] ?? 0), 0)
      return { result: `${moved ? `${plural(moved, 'job')} moved on` : 'No job moved on'}${referrals ? `. ${plural(referrals, 'referral')}` : ''}${unfinished ? `. ${plural(unfinished, 'application')} for you to finish` : ''}`, run }
    },

    accepted: async how => {
      const { store, flows } = this.deps
      if (!store.settings.portals().linkedin.enabled) return { result: 'LinkedIn is turned off in Settings', run: null }
      if (store.people.stateCounts().requested === 0) return { result: 'Nobody has a request out', run: null }
      const run = await this.run('accepted', () => flows.checkAccepted(how))
      return { result: `${store.routine.count(run.id).accepted} accepted`, run }
    },

    replies: async how => {
      const { store, flows } = this.deps
      const { linkedin } = store.settings.portals()
      if (!linkedin.enabled || linkedin.tools['read_conversation'] === false) return { result: `${linkedin.enabled ? 'Reading conversations' : 'LinkedIn'} is turned off in Settings`, run: null }
      const run = await this.run('replies', () => flows.replies(how))
      // Its first sentence is the count; the rest is in the run.
      return { result: (run.result ?? '').split('. ')[0]!.replace(/\.$/, ''), run }
    },

    referral: async how => {
      const { store, flows } = this.deps
      // One that closes while it waits is known the same day, and nobody is asked about it.
      const unread = store.asking.toRead().filter(jobId => isCheckable(store.jobs.get(jobId)!))
      if (unread.length) await this.run('referral', () => flows.checkPostings(unread, how))
      if (!store.settings.portals().linkedin.enabled) return { result: 'LinkedIn is turned off in Settings', run: null }
      if (!store.settings.referral().template.trim()) return { result: 'No referral message is saved in Settings', run: null }
      // One for each person who accepted since the last routine, and a few more; what already went today counts.
      const previous = store.runs.before('routine', how.routineId!)
      // From when the last routine counted them itself, so nobody is counted twice.
      const counted = previous ? (store.runs.routine(previous.id)?.steps.find(step => step.key === 'referral')?.started ?? previous.started) : this.midnight()
      const room = MESSAGES_FROM_BEFORE + store.routine.acceptedSince(counted) - store.routine.messagesSince(this.midnight())
      if (room <= 0) return { result: "Today's messages have gone", run: null }
      const pick = (): Ask[] => spreadAsks(store.routine.askPool(job => !isUndisclosed(job.company) && !store.askBlock(job)), room)
      let asks = pick()
      // An old posting may have closed since: it is read again first, and the picks made anew.
      const seen = new Set<number>()
      for (let i = 0; i < 3 && asks.length && !this.isStopping; i++) {
        const stale = this.stalePostings(asks).filter(jobId => !seen.has(jobId))
        if (!stale.length) break
        stale.forEach(jobId => seen.add(jobId))
        await this.run('referral', () => flows.checkPostings(stale, how))
        asks = pick()
      }
      if (!asks.length) return { result: 'Nobody is waiting to be asked', run: null }
      const run = await this.run('referral', () => flows.referralSpread(asks, how))
      const { messages, messageCompanies } = store.routine.count(run.id)
      return { result: messages ? `${messages} sent at ${plural(messageCompanies, 'company', 'companies')}` : 'None sent', run }
    },

    hunt: async how => {
      const { store, flows } = this.deps
      const settings = store.settings.portals()
      const portals = HUNT_PORTALS.filter(portal => settings[portal].enabled)
      const run = await this.run('hunt', () => flows.hunt({ portals, window: this.window() }, how))
      const unfinished = run.lanes.filter(lane => lane.status !== 'done').map(lane => lane.title)
      return {
        result: `Added ${store.jobs.byRun(run.id).length}, discarded ${store.jobs.discardedByRun(run.id).length}${unfinished.length ? `. ${unfinished.join(', ')} did not finish` : ''}`,
        run,
      }
    },

    apply: async how => {
      const { store, flows } = this.deps
      store.transaction(() => store.asking.endDue({ runId: how.routineId ?? null }))
      const left = new Map(store.routine.left().map(one => [one.job.id, one]))
      // Referrals first: their links may expire, and they count for more.
      const referred = store.referrals.openJobs().map(jobId => store.jobs.row(jobId)!)
      const ids = new Set(referred.map(job => job.id))
      const jobs = [...referred, ...store.jobs.withStatuses(['found']).filter(job => !ids.has(job.id))]
        .filter(job => (ids.has(job.id) || job.link || job.portalLink) && !store.companies.get(job.companyId)?.neverShow)
        .filter(job => {
          const note = left.get(job.id)
          return !note || canRetry(note) || (note.reason === 'unfinished' && ids.has(job.id))
        })
      const waiting = store.asking.list().length
      const rest = waiting ? `${plural(waiting, 'job')} ${waiting === 1 ? 'waits' : 'wait'} for a referral` : ''
      if (!jobs.length) return { result: rest || 'No found job to apply to', run: null }
      const run = await this.run('apply', () => flows.apply(jobs.map(job => job.id), how))
      // A session that broke off left no note of its own: the job is listed for the user, and tried once more.
      const noted = new Set(store.routine.left().filter(one => one.runId === run.id).map(one => one.job.id))
      for (const lane of run.lanes) {
        if (lane.status !== 'failed' || !lane.started || lane.jobId === null || noted.has(lane.jobId)) continue
        if (store.jobs.row(lane.jobId)?.status !== 'found' && !store.referrals.open(lane.jobId)) continue
        store.routine.leave(lane.jobId, { reason: 'failed', need: lane.result ?? 'The session did not finish' }, run.id)
      }
      this.deps.onData(['jobs', 'routine'])
      return { result: [`${store.jobs.appliedByRun(run.id).length} of ${jobs.length} applied`, rest].filter(Boolean).join('. '), run }
    },

    connect: async how => {
      const { store, flows } = this.deps
      if (!store.settings.portals().linkedin.enabled) return { result: 'LinkedIn is turned off in Settings', run: null }
      const requests = store.settings.routine().requestsPerDay - store.routine.requestsSince(this.midnight())
      if (requests <= 0) return { result: "Today's requests have gone", run: null }
      const applyRun = this.state?.steps.find(step => step.key === 'apply')?.runId
      const today = applyRun ? store.jobs.appliedByRun(applyRun).map(job => job.companyId) : []
      // Where a job waits for a referral, the sooner someone accepts the better.
      const first = store.asking.toReach()
      // Not every company has ten people to reach, so more are lined up than ten each would need.
      const looked = store.routine.lookedSince(new Date(this.now().getTime() - LOOKED_DAYS * 24 * HOUR).toISOString())
      const companies = [...new Set([...first, ...today, ...store.routine.unreached()])].filter(companyId => !looked.has(companyId) && store.connectJob(companyId)).slice(0, Math.max(5, Math.ceil(requests / 2)))
      if (!companies.length) return { result: 'No company left to send requests at', run: null }
      const run = await this.run('connect', () => flows.connectUpTo(companies, requests, how))
      const count = store.routine.count(run.id)
      const limited = /invitation limit/i.test(run.result ?? '') ? ". LinkedIn's own limit was reached" : ''
      const hasFailed = (run.result ?? '').includes(PEOPLE_UNREADABLE)
      const unsure = run.lanes.filter(lane => lane.counts['unsure']).map(lane => lane.title)
      const which = unsure.length ? `. Not sure which LinkedIn page is theirs, so nobody was asked: ${unsure.join(', ')}. Add it on the company's page` : ''
      return { result: `${count.requests} sent at ${plural(count.requestCompanies, 'company', 'companies')}${limited}${hasFailed ? `. ${PEOPLE_UNREADABLE}` : which}`, run, hasFailed }
    },
  }

  /** The jobs these messages are about whose posting was last read too long ago to be sure it is open. */
  private stalePostings(asks: readonly Ask[]): number[] {
    const before = this.now().getTime() - POSTING_DAYS * 24 * HOUR
    return [...new Set(asks.map(ask => ask.jobId))].filter(jobId => {
      const job = this.deps.store.jobs.get(jobId)
      return !!job && isCheckable(job) && (!job.postingChecked || Date.parse(job.postingChecked) < before)
    })
  }

  /** How far back to hunt: the user's own window, or a week after days with no hunt that worked. */
  private window(): HuntWindow {
    const { store } = this.deps
    const wanted = store.settings.preferences().window
    const last = store.runs.last('hunt', true)
    const isRecent = !!last && this.now().getTime() - Date.parse(last.started) < 36 * HOUR
    return wanted === 'day' && !isRecent ? 'week' : wanted
  }

  /** Ends it with what it came to, or with the `problem` that kept it from starting. `opening` says first why it ended early. */
  private end(id: number, status: Extract<RunStatus, 'done' | 'failed' | 'stopped'>, problem: string | null = null, opening = status === 'stopped' ? 'Stopped by you.' : ''): void {
    if (!this.state) return
    const { store } = this.deps
    for (const step of this.state.steps) if (step.status === 'queued') this.patch(step.key, { status: 'stopped', result: 'Not started' })
    const runOf = (key: RoutineStepKey): number | null => this.state!.steps.find(step => step.key === key)?.runId ?? null
    const [applyRun, connectRun, referralRun] = [runOf('apply'), runOf('connect'), runOf('referral')]
    const left = store.routine.left(id).length
    const waiting = store.replies.waiting().length
    const referrals = [runOf('email'), runOf('replies')].reduce<number>((sum, run) => sum + (run ? store.referredBy(run) : 0), 0)
    const numbers = [
      `${applyRun ? store.jobs.appliedByRun(applyRun).length : 0} applied`,
      plural(connectRun ? store.routine.count(connectRun).requests : 0, 'request'),
      plural(referralRun ? store.routine.count(referralRun).messages : 0, 'message'),
      ...(referrals ? [plural(referrals, 'referral')] : []),
    ].join(', ')
    const failed = this.state.steps.filter(step => step.status === 'failed').map(step => ROUTINE_STEP_NAMES[step.key])
    const result =
      problem ??
      [opening, `${numbers}.`, left ? `${plural(left, 'job')} left for you.` : '', waiting ? `${plural(waiting, 'person waits', 'people wait')} for your reply.` : '', failed.length ? `Did not finish: ${failed.join(', ')}.` : ''].filter(Boolean).join(' ')
    store.runs.finish(id, status, result)
    this.state = { ...this.state, status, result, ended: now() }
    this.deps.onData(['jobs'])
    this.changed()
  }
}
