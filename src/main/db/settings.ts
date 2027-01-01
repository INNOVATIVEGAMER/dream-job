import type { DatabaseSync } from 'node:sqlite'

import { z } from 'zod'

import { DEFAULT_FUNDED, FUNDING_WINDOWS, ROUNDS } from '../../shared/funded'
import type { FundedSettings } from '../../shared/funded'
import { isTemplateValid, SLOTS } from '../../shared/referral'
import { DEFAULT_ROUTINE, isTime } from '../../shared/routine'
import { ASK_DAYS } from '../../shared/asking'
import type { RoutineClock, RoutineSettings } from '../../shared/routine'
import { CURRENCIES, DEFAULT_MODEL, EMAIL_COUNTS, GMAIL_TOOLS, HUNT_WINDOWS, PAY_PERIODS, PORTAL_TOOLS, PORTALS } from '../../shared/types'
import type {
  EmailSettings,
  FormAnswer,
  Portal,
  PortalSettings,
  Preferences,
  Profile,
  ReferralMessage,
  ResumeInfo,
  Settings as SettingsValue,
  SiteState,
} from '../../shared/types'
import { now, questionKey, today } from './database'

const text = (max: number) => z.string().trim().max(max)

/** A model as Claude Code names it: `default`, an alias such as `sonnet`, or a model id. */
export const ModelSchema = z.string().trim().min(1).max(100).regex(/^[a-z0-9][a-z0-9.\-\[\]]*$/i, 'That is not a model name.')
const list = (max: number, each: number) => z.array(z.string().trim().min(1).max(each)).max(max)

export const PreferencesSchema = z.object({
  targetRoles: list(20, 120),
  skipRoles: list(20, 120),
  ceilingYears: z.number().int().min(0).max(60).nullable(),
  window: z.enum(HUNT_WINDOWS),
  country: text(80),
  cities: list(10, 80),
  modes: z.object({ remote: z.boolean(), hybrid: z.boolean(), onsite: z.boolean() }),
  needsVisa: z.boolean(),
  currency: z.enum(CURRENCIES),
  floor: z.number().positive().max(100_000_000).nullable(),
  period: z.enum(PAY_PERIODS),
})

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM.').or(z.literal(''))

export const RoleSchema = z.object({
  id: z.string().min(1).max(64),
  title: text(120),
  company: text(120),
  start: month,
  end: month.nullable(),
  isCurrent: z.boolean(),
  built: z.string().max(8_000),
  skills: list(40, 60),
})

export const ProjectSchema = z.object({
  id: z.string().min(1).max(64),
  name: text(120),
  link: text(500),
  about: z.string().max(4_000),
})

export const ProfileSchema = z.object({
  name: text(120),
  headline: text(200),
  location: text(120),
  roles: z.array(RoleSchema).max(30),
  projects: z.array(ProjectSchema).max(30),
  skills: list(100, 60),
  links: z.object({
    linkedin: text(500),
    github: text(500),
    site: text(500),
    other: z.array(z.object({ name: text(60), url: text(500) })).max(10),
  }),
  never: z.string().max(4_000),
})

export const ReferralSchema = z.object({
  template: z
    .string()
    .max(4_000)
    // Anything in braces but the slots is refused.
    .refine(isTemplateValid, { message: `The message may only use the slots ${SLOTS.join(', ')}.` }),
  attachResume: z.boolean(),
})

const PortalSettingSchema = z.object({
  enabled: z.boolean(),
  tools: z.record(z.string(), z.boolean()),
  freeBrowsing: z.boolean(),
})

export const PortalSettingsSchema = z.object(Object.fromEntries(PORTALS.map(portal => [portal, PortalSettingSchema])) as Record<Portal, typeof PortalSettingSchema>)

/** Saved portal settings as read back: a portal added after they were saved has none yet, and takes the defaults. */
const StoredPortalsSchema = PortalSettingsSchema.partial()

export const EmailSettingsSchema = z.object({
  enabled: z.boolean(),
  tools: z.record(z.string(), z.boolean()),
  freeBrowsing: z.boolean(),
  count: z.union(EMAIL_COUNTS.map(count => z.literal(count)) as [z.ZodLiteral<25>, z.ZodLiteral<50>, z.ZodLiteral<100>]),
  checkOnOpen: z.boolean(),
})

export const FundedSettingsSchema = z.object({
  want: list(30, 80),
  skip: list(30, 80),
  rounds: z.array(z.enum(ROUNDS)).max(ROUNDS.length),
  abroad: z.enum(['remote', 'always', 'never']),
  minScore: z.number().int().min(1).max(10),
  window: z.enum(FUNDING_WINDOWS),
  likely: z.enum(['send', 'linkedin']),
  noEmail: z.enum(['linkedin', 'skip']),
  sendFromGmail: z.boolean(),
  perDay: z.union([z.literal(5), z.literal(10), z.literal(15)]),
  followUpDays: z.union([z.literal(0), z.literal(5), z.literal(7)]),
  attachResume: z.boolean(),
  voice: z.string().max(2_000),
  signOff: z.string().max(1_000),
})

export const RoutineSettingsSchema = z.object({
  enabled: z.boolean(),
  time: z.string().refine(isTime, 'Give the time as HH:MM.'),
  requestsPerDay: z.number().int().min(0, 'Requests a day can\'t be below 0.').max(200, 'At most 200 requests a day.'),
  // Not in a routine saved before these were kept.
  askFirst: z.boolean().default(true),
  askDays: z.number().int().min(1, 'Wait a day at least, or turn it off.').max(14, 'Wait 14 days at most.').default(ASK_DAYS),
})

const ClockSchema = z.object({ since: z.string().nullable(), lastDay: z.string().nullable() })

/** Gmail on, both read tools on, nothing beyond them, the newest 50, and no check at start-up. */
export const DEFAULT_EMAIL: EmailSettings = {
  enabled: true,
  tools: Object.fromEntries(GMAIL_TOOLS.map(tool => [tool.name, true])),
  freeBrowsing: false,
  count: 50,
  checkOnOpen: false,
}

export const DEFAULT_PREFERENCES: Preferences = {
  targetRoles: [],
  skipRoles: [],
  ceilingYears: null,
  window: 'day',
  country: '',
  cities: [],
  modes: { remote: true, hybrid: true, onsite: true },
  needsVisa: false,
  currency: 'USD',
  floor: null,
  period: 'year',
}

export const DEFAULT_PROFILE: Profile = {
  name: '',
  headline: '',
  location: '',
  roles: [],
  projects: [],
  skills: [],
  links: { linkedin: '', github: '', site: '', other: [] },
  never: '',
}

export const DEFAULT_REFERRAL: ReferralMessage = { template: '', attachResume: true }

/** Every portal on, every tool on: what a new user starts with. */
export const DEFAULT_PORTALS = Object.fromEntries(
  PORTALS.map(portal => [
    portal,
    { enabled: true, tools: Object.fromEntries(PORTAL_TOOLS[portal].map(tool => [tool.name, true])), freeBrowsing: true },
  ]),
) as PortalSettings

/** The user's settings, form answers and site sign-ins. */
export class SettingsStore {
  constructor(private readonly db: DatabaseSync) {}

  private read<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    if (!row) return fallback
    try {
      const parsed = schema.safeParse(JSON.parse(row.value))
      return parsed.success ? parsed.data : fallback
    } catch {
      return fallback
    }
  }

  private write(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value))
  }

  all(): SettingsValue {
    return {
      preferences: this.preferences(),
      profile: this.profile(),
      referral: this.referral(),
      resume: this.resume(),
      portals: this.portals(),
      isSetUp: this.isSetUp(),
      email: this.email(),
      model: this.model(),
      funded: this.funded(),
      routine: this.routine(),
    }
  }

  routine(): RoutineSettings {
    return this.read('routine', RoutineSettingsSchema, DEFAULT_ROUTINE)
  }

  /** Saves the routine. Switched on or given a new time, it starts from the next time that comes round. */
  setRoutine(value: unknown): RoutineSettings {
    const before = this.routine()
    const parsed = RoutineSettingsSchema.parse(value)
    this.write('routine', parsed)
    if (parsed.enabled && (!before.enabled || before.time !== parsed.time)) this.setRoutineClock({ since: now(), lastDay: this.routineClock().lastDay })
    return parsed
  }

  routineClock(): RoutineClock {
    return this.read('routine.clock', ClockSchema, { since: null, lastDay: null })
  }

  setRoutineClock(clock: RoutineClock): void {
    this.write('routine.clock', clock)
  }

  /** The user's own email address, from their saved answer to a form's Email. */
  ownEmail(): string | null {
    const row = this.db.prepare("SELECT answer FROM answers WHERE question_key IN ('email', 'email address', 'your email') ORDER BY question_key = 'email' DESC LIMIT 1").get() as { answer: string } | undefined
    const email = row?.answer.trim() ?? ''
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
  }

  /** What the funding hunt keeps and how founders are written to, with anything a newer release added at its default. */
  funded(): FundedSettings {
    return { ...DEFAULT_FUNDED, ...this.read('funded', FundedSettingsSchema.partial(), DEFAULT_FUNDED) }
  }

  setFunded(value: unknown): FundedSettings {
    this.write('funded', FundedSettingsSchema.parse(value))
    return this.funded()
  }

  /** The model runs and new chats use; `default` leaves the choice to Claude Code. */
  model(): string {
    return this.read('claude.model', ModelSchema, DEFAULT_MODEL)
  }

  setModel(value: unknown): string {
    const parsed = ModelSchema.parse(value)
    this.write('claude.model', parsed)
    return parsed
  }

  /** The email check's settings, with any tool a newer release added switched on. */
  email(): EmailSettings {
    const stored = this.read('email', EmailSettingsSchema, DEFAULT_EMAIL)
    return { ...stored, tools: { ...DEFAULT_EMAIL.tools, ...stored.tools } }
  }

  setEmail(value: unknown): EmailSettings {
    this.write('email', EmailSettingsSchema.parse(value))
    return this.email()
  }

  preferences(): Preferences {
    return this.read('preferences.v2', PreferencesSchema, DEFAULT_PREFERENCES)
  }

  setPreferences(value: unknown): Preferences {
    const parsed = PreferencesSchema.parse(value)
    this.write('preferences.v2', parsed)
    return parsed
  }

  profile(): Profile {
    return this.read('profile.v2', ProfileSchema, DEFAULT_PROFILE)
  }

  setProfile(value: unknown): Profile {
    const parsed = ProfileSchema.parse(value)
    this.write('profile.v2', parsed)
    return parsed
  }

  referral(): ReferralMessage {
    return this.read('referral.v2', ReferralSchema, DEFAULT_REFERRAL)
  }

  setReferral(value: unknown): ReferralMessage {
    const parsed = ReferralSchema.parse(value)
    this.write('referral.v2', parsed)
    return parsed
  }

  /** Portal settings, with any tool a newer release added switched on. */
  portals(): PortalSettings {
    const stored = this.read('portals', StoredPortalsSchema, DEFAULT_PORTALS)
    const merged = { ...DEFAULT_PORTALS }
    for (const portal of PORTALS) {
      const saved = stored[portal] ?? DEFAULT_PORTALS[portal]
      merged[portal] = { ...saved, tools: { ...DEFAULT_PORTALS[portal].tools, ...saved.tools } }
    }
    return merged
  }

  setPortals(value: unknown): PortalSettings {
    const parsed = PortalSettingsSchema.parse(value)
    this.write('portals', parsed)
    return this.portals()
  }

  isSetUp(): boolean {
    return this.read('setup.done', z.boolean(), false)
  }

  setSetUp(done: boolean): void {
    this.write('setup.done', done)
  }

  resume(): ResumeInfo | null {
    return this.read(
      'resume',
      z.object({ fileName: z.string(), addedAt: z.string(), pages: z.number().nullable(), bytes: z.number() }).nullable(),
      null,
    )
  }

  setResume(value: ResumeInfo | null): void {
    this.write('resume', value)
  }

  answers(): FormAnswer[] {
    return this.db
      .prepare('SELECT id, question, answer, updated FROM answers ORDER BY question COLLATE NOCASE')
      .all()
      .map(row => ({ ...row }) as FormAnswer)
  }

  /** Saves an answer, replacing one to the same question. */
  saveAnswer(question: string, answer: string): FormAnswer {
    const asked = question.trim()
    if (!asked) throw new Error('Enter the question.')
    if (!answer.trim()) throw new Error('Enter the answer.')
    this.db
      .prepare(
        `INSERT INTO answers (question, question_key, answer, updated) VALUES (?, ?, ?, ?)
         ON CONFLICT (question_key) DO UPDATE SET question = excluded.question, answer = excluded.answer, updated = excluded.updated`,
      )
      .run(asked, questionKey(asked), answer.trim(), today())
    return { ...(this.db.prepare('SELECT id, question, answer, updated FROM answers WHERE question_key = ?').get(questionKey(asked)) as FormAnswer) }
  }

  removeAnswer(id: number): void {
    this.db.prepare('DELETE FROM answers WHERE id = ?').run(id)
  }

  sites(): SiteState[] {
    const known = new Map(
      this.db
        .prepare('SELECT site, state, checked FROM sites')
        .all()
        .map(row => [String((row as SiteState).site), { ...row } as SiteState]),
    )
    return ['google', ...PORTALS].map(site => known.get(site) ?? { site, state: 'unknown', checked: null })
  }

  setSite(site: string, state: SiteState['state']): void {
    this.db
      .prepare('INSERT INTO sites (site, state, checked) VALUES (?, ?, ?) ON CONFLICT (site) DO UPDATE SET state = excluded.state, checked = excluded.checked')
      .run(site, state, now())
  }
}
