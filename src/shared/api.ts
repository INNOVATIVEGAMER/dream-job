import type { AskingJob, Wait } from './asking'
import type { LeftJob, RoutineDetail, RoutineSettings, SiteAccount, WakeState } from './routine'
import type { FollowedJob, NextStep } from './following'
import type { FundedList, FundedMessageRow, FundedQuery, FundedRun, FundedSettings, FundingHuntOptions, MessageEdit } from './funded'
import type {
  Activity,
  Attachable,
  Application,
  AppStatus,
  BrowserInfo,
  CardAnswer,
  ChatState,
  ChatSummary,
  Company,
  CompanyDetail,
  CompanyList,
  CompanyQuery,
  Conversation,
  DataTopic,
  EmailRunDetail,
  EmailSettings,
  FormAnswer,
  HomeSummary,
  HuntWindow,
  Job,
  JobLogin,
  JobOutreach,
  JobRow,
  NeverShowCompany,
  NewJob,
  OutreachState,
  PeopleCount,
  Portal,
  PortalSettings,
  Preferences,
  Profile,
  Referral,
  ReferralMessage,
  Reply,
  ResumeImport,
  ResumeInfo,
  RunEvent,
  RunPage,
  RunQuery,
  RunState,
  RunSummary,
  Settings,
  SignInSite,
  SiteState,
  Source,
  WorkMode,
} from './types'

/** One job's page: the job, its company, its history, who was asked about it, the applications sent for it, each with its form as it went, how each site was signed in to, a referral's own link, and what was said about it on LinkedIn. */
export type JobDetail = {
  job: Job
  company: Company
  companyJobs: number
  people: PeopleCount
  activity: Activity[]
  outreach: JobOutreach[]
  applications: Application[]
  /** When it was first applied to, before any referral. */
  applied: string | null
  logins: JobLogin[]
  referral: Referral | null
  /** What the people asked about it wrote back, and anyone who brought it. */
  conversations: Conversation[]
  /** Answers written for the user, waiting for them to send. */
  replies: Reply[]
  /** What is still open with the people helping, the most pressing first. */
  steps: NextStep[]
  /** Until when it waits for a referral before it is applied to. Null for a job that does not. */
  wait: Wait | null
}

/** A past run: its line in history, every step, and, when its sessions were saved, the run as its screen showed it. */
export type RunDetail = { summary: RunSummary; events: RunEvent[]; state: RunState | null }

export type HuntOptions = { portals: Portal[]; window: HuntWindow }
export type ConnectOptions = { companyIds: number[]; perCompany: number }
/** A referral ask: these people, about this job, word for word. */
export type ReferralOptions = { jobId: number; personIds: number[]; resume: boolean }

/**
 * One value of a job, changed on its page. "" clears a text or a link, and
 * null clears a number. A run that reads the posting again may change it back.
 */
export type JobEdit =
  | { field: 'role'; value: string }
  /** A company's name: one in the tracker, or a new one. Asks stay with the job; people stay where they work. */
  | { field: 'company'; value: string }
  | { field: 'reqId'; value: string }
  | { field: 'minYears'; value: number | null }
  | { field: 'score'; value: number | null }
  | { field: 'portal'; value: Source }
  | { field: 'postingLink'; value: string }
  | { field: 'applyLink'; value: string }
  | { field: 'pay'; value: string }
  /** YYYY-MM-DD */
  | { field: 'found'; value: string }

/** One value of a company, changed on its page. "" clears all but the name. */
export type CompanyEdit = { field: 'name' | 'headcount' | 'linkedinUrl' | 'website'; value: string }

/** The only door from the screens to the main process, exposed as `window.jobApp`. */
export type JobAppApi = {
  status: () => Promise<AppStatus>
  onStatus: (listener: (status: AppStatus) => void) => () => void
  onData: (listener: (topics: DataTopic[]) => void) => () => void
  checkClaude: () => Promise<void>
  chrome: {
    open: (mode: 'signin' | 'controlled') => Promise<void>
    close: () => Promise<void>
    front: () => Promise<void>
    openUrl: (url: string) => Promise<void>
    /** Opens a site's sign-in page in Chrome with no control link, where the user types. */
    signIn: (site: SignInSite) => Promise<void>
    info: () => Promise<BrowserInfo>
  }
  home: () => Promise<HomeSummary>
  tracker: {
    /** The tracker, company first: each company with its jobs in the view. */
    companies: (query: CompanyQuery) => Promise<CompanyList>
    get: (id: number) => Promise<JobDetail | null>
    /** The jobs waiting for a referral before they are applied to, each with who was asked and until when it waits. */
    asking: () => Promise<AskingJob[]>
    /** The day to apply with no referral, YYYY-MM-DD, as you pick it. */
    setApplyOn: (id: number, on: string) => Promise<void>
    /** You had applied before a referral came: a message asks for it to go on that application. */
    appliedBefore: (id: number) => Promise<void>
    /** The jobs someone is helping with, each with what is still open on it. */
    following: () => Promise<FollowedJob[]>
    setStatus: (id: number, status: string) => Promise<void>
    setNotes: (id: number, notes: string) => Promise<void>
    setWorkMode: (id: number, workMode: WorkMode) => Promise<void>
    /** Changes one value of the job, as you edit it on its page. */
    edit: (id: number, edit: JobEdit) => Promise<void>
    add: (input: NewJob) => Promise<number>
    /** A discarded job back to found. */
    restore: (id: number) => Promise<void>
    /** Stars jobs, or takes the star off. */
    setStarred: (ids: number[], starred: boolean) => Promise<void>
  }
  companies: {
    get: (id: number) => Promise<CompanyDetail | null>
    names: () => Promise<{ id: number; name: string }[]>
    setStage: (id: number, stage: string) => Promise<void>
    setNotes: (id: number, notes: string) => Promise<void>
    setNeverShow: (id: number, on: boolean, why?: string) => Promise<void>
    /** Changes one value of the company, as you edit it on its page. */
    edit: (id: number, edit: CompanyEdit) => Promise<void>
    /** Moves everything at one company onto another. */
    merge: (fromId: number, intoId: number) => Promise<void>
    neverShown: () => Promise<NeverShowCompany[]>
    addNeverShow: (company: string, why: string) => Promise<void>
  }
  outreach: {
    /** Where a referral ask stands: you set it. */
    setState: (id: number, state: OutreachState) => Promise<void>
    /** The day a follow-up to someone is due, YYYY-MM-DD: it stands until they write again. */
    setDate: (id: number, on: string) => Promise<void>
    /** You did what someone asked of you: now it is their move. */
    done: (id: number) => Promise<void>
    /** Writes a follow-up to someone for you to send, before it is due. */
    followUp: (id: number) => Promise<void>
  }
  replies: {
    /** One answer waiting for you, with the conversation it is for. Null once it was sent or dismissed. */
    get: (id: number) => Promise<{ reply: Reply; conversation: Conversation | null } | null>
    /** Your changes to the draft. */
    save: (id: number, draft: string) => Promise<void>
    /** What goes with it: your resume, a PDF you pick now, or nothing. */
    attach: (id: number, what: Attachable) => Promise<void>
    /** Sends it on LinkedIn, word for word. */
    send: (id: number, text: string) => Promise<void>
    dismiss: (id: number) => Promise<void>
    /** Puts a follow-up aside for some days: it comes back then. */
    wait: (id: number) => Promise<void>
  }
  funded: {
    /** Funded startups at one stage; the Sent and Replied stages also list each message that went. */
    list: (query: FundedQuery) => Promise<FundedList>
    /** Rules a startup out, closes it, or brings it back to where its messages put it. */
    setStage: (companyIds: number[], stage: 'shortlisted' | 'closed' | 'ruled-out', why?: string) => Promise<void>
    /** Stars startups, or takes the star off. */
    setStarred: (companyIds: number[], starred: boolean) => Promise<void>
    /** Every email written and not yet sent: to review first, then approved. */
    review: () => Promise<FundedMessageRow[]>
    /** Your changes to an email that hasn't gone. */
    editMessage: (id: number, edit: MessageEdit) => Promise<void>
    /** Approves an email, skips it, or puts it back to review. */
    decide: (id: number, state: 'draft' | 'approved' | 'skipped') => Promise<void>
  }
  runs: {
    page: (query: RunQuery) => Promise<RunPage>
    get: (id: number) => Promise<RunDetail | null>
    answer: (cardId: string, answer: CardAnswer) => Promise<void>
    stop: () => Promise<void>
    /** Shows one session's tab in Chrome: by its lane key, or by a card it waits on. */
    showTab: (key: string) => Promise<void>
    /** Leaves one session by its lane key while the others carry on: for an application, its job is discarded unless it was already sent. */
    leave: (key: string) => Promise<void>
    /** Sets one answer on a session's application form, by the field's key; null drops yours, and what the page holds stands. */
    setField: (key: string, field: string, value: string | null) => Promise<void>
    /** The jobs a run added: what a hunt found. */
    jobs: (runId: number) => Promise<JobRow[]>
    /** The jobs a run applied to. */
    applied: (runId: number) => Promise<JobRow[]>
    /** The jobs a run ruled out, with the line and reason for each, whatever their status now. */
    discarded: (runId: number) => Promise<JobRow[]>
    /** The startups a funding hunt shortlisted and ruled out. */
    funded: (runId: number) => Promise<FundedRun>
    /** What a send run sent, in order. */
    sent: (runId: number) => Promise<FundedMessageRow[]>
  }
  flows: {
    hunt: (options: HuntOptions) => Promise<number>
    /**
     * One session per job, 5 at a time. Each application is filled in and sent
     * without stopping, and what only you can do is left for you. `withUser`:
     * you are there, so it stops for those steps instead.
     */
    apply: (jobIds: number[], withUser?: boolean) => Promise<number>
    /** Reads found and applied jobs' postings: closed found ones are marked dead, and each keeps the company's link. No ids: all of them. */
    checkPostings: (jobIds: number[]) => Promise<number>
    /** New blank requests at each company: one session per company. */
    connect: (options: ConnectOptions) => Promise<number>
    /** Reads the user's LinkedIn connections at each company: adds them, and marks requests that were accepted. One session per company. */
    refreshPeople: (companyIds: number[]) => Promise<number>
    /** The referral message to these people, about this job. */
    referral: (options: ReferralOptions) => Promise<number>
    checkAccepted: () => Promise<number>
    /** Reads what people wrote on LinkedIn since the last look, and moves the tracker on. */
    replies: () => Promise<number>
    /** The email check; `count` overrides the setting for this one check. */
    email: (options: { count?: number }) => Promise<number>
    /** One session per funding source: shortlists the startups that fit, and rules out the rest. */
    fundingHunt: (options: FundingHuntOptions) => Promise<number>
    /** Finds the people at each startup and writes an email to each: one session per startup. */
    outreach: (companyIds: number[]) => Promise<number>
    /** Sends what you approved: emails from Gmail one at a time, and LinkedIn requests for people with no address. */
    sendApproved: () => Promise<number>
    /** Writes one email again, with a note from you on what to change. */
    rewrite: (messageId: number, note: string) => Promise<number>
  }
  routine: {
    /** Starts the daily routine now, whatever its time. */
    start: () => Promise<number>
    stop: () => Promise<void>
    /** When macOS wakes the computer for it. */
    wake: () => Promise<WakeState>
    /** Has macOS wake the computer before the routine's time each day, or no longer. macOS asks for a password. */
    setWake: (isOn: boolean) => Promise<WakeState>
    /** A routine, what it applied to and what it left; null for the last one, which lists every job still left. */
    get: (id: number | null) => Promise<RoutineDetail | null>
    /** The found jobs left for you: by one run, or every one. */
    left: (runId: number | null) => Promise<LeftJob[]>
    /** Shows the tab where a job's filled form was left open. */
    showTab: (jobId: number) => Promise<void>
    /** You finished an application the routine left: the job is applied. */
    applied: (jobId: number) => Promise<void>
    /** You finished what an email asked for on an application: it leaves the list. */
    finished: (jobId: number) => Promise<void>
    /** The accounts the app made on careers sites. */
    accounts: () => Promise<SiteAccount[]>
    /** The password of one of them. */
    password: (accountId: number) => Promise<string>
    /** Forgets an account. The account itself stays on the site. */
    forget: (accountId: number) => Promise<void>
  }
  email: {
    detail: (runId: number) => Promise<EmailRunDetail | null>
    /** Undoes one change an email made: its Activity row's id. */
    undo: (activityId: number) => Promise<void>
  }
  chat: {
    /** The open chat. */
    state: () => Promise<ChatState>
    onState: (listener: (state: ChatState) => void) => () => void
    /** Claude asks the screens to show a path, such as `/job/12`. */
    onNavigate: (listener: (path: string) => void) => () => void
    list: () => Promise<ChatSummary[]>
    open: (id: number) => Promise<void>
    /** An empty chat; the first message starts it. */
    startNew: () => Promise<void>
    /** A message, with the path of the screen the user is on. */
    send: (text: string, route: string) => Promise<void>
    stop: () => Promise<void>
    answer: (cardId: string, answer: CardAnswer) => Promise<void>
    remove: (id: number) => Promise<void>
    /** Shows the chat's own Chrome tab. */
    showTab: () => Promise<void>
    /** The model for the open chat; null follows the default in Settings. */
    setModel: (model: string | null) => Promise<void>
  }
  settings: {
    get: () => Promise<Settings>
    setPreferences: (value: Preferences) => Promise<void>
    setProfile: (value: Profile) => Promise<void>
    setReferral: (value: ReferralMessage) => Promise<void>
    setPortals: (value: PortalSettings) => Promise<void>
    setEmail: (value: EmailSettings) => Promise<void>
    setFunded: (value: FundedSettings) => Promise<void>
    setRoutine: (value: RoutineSettings) => Promise<void>
    /** The model runs and new chats use: a value from Claude Code's list, or `default`. */
    setModel: (model: string) => Promise<void>
    finishSetup: () => Promise<void>
    answers: () => Promise<FormAnswer[]>
    saveAnswer: (question: string, answer: string) => Promise<void>
    removeAnswer: (id: number) => Promise<void>
    sites: () => Promise<SiteState[]>
    chooseResume: () => Promise<ResumeInfo | null>
    removeResume: () => Promise<void>
    openResume: () => Promise<void>
    importResume: () => Promise<ResumeImport>
  }
}

/** Every request channel, as `area:method`; the preload and the main process both build from this list. */
export const CHANNELS = [
  'status',
  'checkClaude',
  'chrome:open',
  'chrome:close',
  'chrome:front',
  'chrome:openUrl',
  'chrome:signIn',
  'chrome:info',
  'home',
  'tracker:companies',
  'tracker:get',
  'tracker:following',
  'tracker:asking',
  'tracker:setApplyOn',
  'tracker:appliedBefore',
  'tracker:setStatus',
  'tracker:setNotes',
  'tracker:setWorkMode',
  'tracker:edit',
  'tracker:add',
  'tracker:restore',
  'tracker:setStarred',
  'companies:get',
  'companies:names',
  'companies:setStage',
  'companies:setNotes',
  'companies:setNeverShow',
  'companies:edit',
  'companies:merge',
  'companies:neverShown',
  'companies:addNeverShow',
  'outreach:setState',
  'outreach:setDate',
  'outreach:done',
  'outreach:followUp',
  'replies:get',
  'replies:save',
  'replies:attach',
  'replies:send',
  'replies:dismiss',
  'replies:wait',
  'funded:list',
  'funded:setStage',
  'funded:setStarred',
  'funded:review',
  'funded:editMessage',
  'funded:decide',
  'runs:page',
  'runs:get',
  'runs:answer',
  'runs:stop',
  'runs:showTab',
  'runs:leave',
  'runs:setField',
  'runs:jobs',
  'runs:applied',
  'runs:discarded',
  'runs:funded',
  'runs:sent',
  'flows:hunt',
  'flows:apply',
  'flows:checkPostings',
  'flows:connect',
  'flows:refreshPeople',
  'flows:referral',
  'flows:checkAccepted',
  'flows:replies',
  'flows:email',
  'flows:fundingHunt',
  'flows:outreach',
  'flows:sendApproved',
  'flows:rewrite',
  'routine:start',
  'routine:stop',
  'routine:wake',
  'routine:setWake',
  'routine:get',
  'routine:left',
  'routine:showTab',
  'routine:applied',
  'routine:finished',
  'routine:accounts',
  'routine:password',
  'routine:forget',
  'email:detail',
  'email:undo',
  'chat:state',
  'chat:list',
  'chat:open',
  'chat:startNew',
  'chat:send',
  'chat:stop',
  'chat:answer',
  'chat:remove',
  'chat:showTab',
  'chat:setModel',
  'settings:get',
  'settings:setPreferences',
  'settings:setProfile',
  'settings:setReferral',
  'settings:setPortals',
  'settings:setEmail',
  'settings:setFunded',
  'settings:setRoutine',
  'settings:setModel',
  'settings:finishSetup',
  'settings:answers',
  'settings:saveAnswer',
  'settings:removeAnswer',
  'settings:sites',
  'settings:chooseResume',
  'settings:removeResume',
  'settings:openResume',
  'settings:importResume',
] as const

export type Channel = (typeof CHANNELS)[number]
