/*
 * Funded startups: companies a funding hunt found before they post a job,
 * the people who run them, and what the user wrote to each. A company here is
 * the same record the tracker uses, so a job it posts later lands on the same
 * company page.
 */

/** Where a funding hunt reads: new YC batches and launches, and funding news. */
export const FUNDING_SOURCES = ['yc-directory', 'launch-yc', 'entrackr', 'inc42', 'techcrunch', 'vcnewsdaily'] as const
export type FundingSource = (typeof FUNDING_SOURCES)[number]

export const FUNDING_SOURCE_NAMES: Record<FundingSource, string> = {
  'yc-directory': 'YC directory',
  'launch-yc': 'Launch YC',
  entrackr: 'Entrackr',
  inc42: 'Inc42',
  techcrunch: 'TechCrunch',
  vcnewsdaily: 'VC News Daily',
}

/** What each source reads and where its startups are, for the Hunt page. */
export const FUNDING_SOURCE_INFO: Record<FundingSource, { reads: string; where: string }> = {
  'yc-directory': { reads: 'Every company in the newest batch', where: 'New batch' },
  'launch-yc': { reads: 'Launch posts from YC companies, newest first', where: 'Launches' },
  entrackr: { reads: 'The funding rounds it reports', where: 'India' },
  inc42: { reads: 'The funding rounds it reports', where: 'India' },
  techcrunch: { reads: 'The funding rounds it reports', where: 'Worldwide' },
  vcnewsdaily: { reads: 'Every round as it is announced, a line each', where: 'US' },
}

export const isFundingSource = (value: string): value is FundingSource => (FUNDING_SOURCES as readonly string[]).includes(value)

/** How far back a funding hunt reads. */
export const FUNDING_WINDOWS = ['week', '2weeks', 'month'] as const
export type FundingWindow = (typeof FUNDING_WINDOWS)[number]

export const FUNDING_WINDOW_NAMES: Record<FundingWindow, string> = { week: 'Past week', '2weeks': 'Past 2 weeks', month: 'Past month' }
export const FUNDING_WINDOW_DAYS: Record<FundingWindow, number> = { week: 7, '2weeks': 14, month: 31 }

/** The rounds the user can ask for. A YC batch company counts as pre-seed. */
export const ROUNDS = ['pre-seed', 'seed', 'series-a', 'series-b'] as const
export type Round = (typeof ROUNDS)[number]

/** A round as a hunt records it: one the user can pick, a later one, or one the announcement doesn't name. */
export const ROUND_LABELS = [...ROUNDS, 'later', 'not-stated'] as const
export type RoundLabel = (typeof ROUND_LABELS)[number]

export const ROUND_NAMES: Record<RoundLabel, string> = {
  'pre-seed': 'Pre-seed',
  seed: 'Seed',
  'series-a': 'Series A',
  'series-b': 'Series B',
  later: 'Later round',
  'not-stated': 'Round not stated',
}

/**
 * Where a funded startup stands: shortlisted by a hunt, with emails written
 * and waiting for the user, written to, and replied. Closed and ruled out are
 * where it leaves.
 */
export const FUNDED_STAGES = ['shortlisted', 'review', 'sent', 'replied', 'closed', 'ruled-out'] as const
export type FundedStage = (typeof FUNDED_STAGES)[number]

export const FUNDED_STAGE_NAMES: Record<FundedStage, string> = {
  shortlisted: 'Shortlisted',
  review: 'To review',
  sent: 'Sent',
  replied: 'Replied',
  closed: 'Closed',
  'ruled-out': 'Ruled out',
}

/** The stages on the pipeline's line, in order. */
export const FUNDED_PIPELINE: readonly FundedStage[] = ['shortlisted', 'review', 'sent', 'replied']

export const isFundedStage = (value: string | undefined): value is FundedStage => (FUNDED_STAGES as readonly string[]).includes(value ?? '')

/**
 * Why a hunt ruled a startup out. `no-software` is a business whose own team
 * builds none; `not-wanted` is one that scored below the user's shortlist score.
 */
export const RULE_REASONS = ['not-wanted', 'no-software', 'skipped-kind', 'location', 'round', 'other'] as const
export type RuleReason = (typeof RULE_REASONS)[number]

export const RULE_REASON_NAMES: Record<RuleReason, string> = {
  'not-wanted': 'Not a kind you want',
  'no-software': 'Builds no software',
  'skipped-kind': 'A kind you skip',
  location: "Can't hire where you are",
  round: 'Round outside your pick',
  other: 'Other',
}

/** Where an address came from: read on a page, or built from a pattern another address at the company shows. */
export type EmailSource = 'published' | 'likely'

export const EMAIL_SOURCE_NAMES: Record<EmailSource, string> = { published: 'Published', likely: 'Likely' }

/** One person at a funded startup the user may write to. */
export type FundedPerson = {
  id: number
  companyId: number
  name: string
  title: string
  email: string | null
  emailSource: EmailSource | null
  /** Where it was published, or the address it follows. */
  emailNote: string
  linkedinUrl: string | null
  /** Their row in People, once a LinkedIn request went to them. */
  personId: number | null
}

export type MessageChannel = 'email' | 'linkedin'

/**
 * Where one message stands: written and waiting, approved, skipped, sent,
 * waiting on a LinkedIn request, replied to, or bounced.
 */
export const MESSAGE_STATES = ['draft', 'approved', 'skipped', 'sent', 'requested', 'replied', 'bounced'] as const
export type MessageState = (typeof MESSAGE_STATES)[number]

export const MESSAGE_STATE_NAMES: Record<MessageState, string> = {
  draft: 'To review',
  approved: 'Approved',
  skipped: 'Skipped',
  sent: 'Sent',
  requested: 'Request sent',
  replied: 'Replied',
  bounced: 'Bounced',
}

/** A fact a message uses, with the page or setting it came from. */
export type MessageFact = { text: string; source: string }

/** One message to one person: the first, or the one follow-up. */
export type FundedMessage = {
  id: number
  personId: number
  companyId: number
  kind: 'first' | 'follow-up'
  channel: MessageChannel
  /** The address it goes to, as approved; null on LinkedIn. */
  to: string | null
  subject: string
  body: string
  facts: MessageFact[]
  state: MessageState
  created: string
  sent: string | null
}

/** A message with who it is to and where, as the review screen and the sent list show it. */
export type FundedMessageRow = FundedMessage & {
  company: string
  person: string
  title: string
  emailSource: EmailSource | null
  emailNote: string
  linkedinUrl: string | null
  /** The round, in a few words, under the person's name. */
  round: string
  /** Where this person's follow-up stands, when one was written: only on the Sent and Replied lists. */
  followUp?: MessageState | null
}

/**
 * Where a startup is, as far as the user could work for it: in their own
 * country (based there, or hiring there), or abroad and hiring remotely,
 * abroad without saying, or abroad and hiring only near its office.
 */
export const FUNDED_PLACES = ['home', 'remote', 'not-stated', 'onsite'] as const
export type FundedPlace = (typeof FUNDED_PLACES)[number]

/** A place as the Location filter names it; `country` is the user's own. */
export const placeName = (place: FundedPlace, country: string): string =>
  ({ home: country.trim() ? `In ${country.trim()}` : 'In your country', remote: 'Abroad, hires remotely', 'not-stated': 'Abroad, remote not stated', onsite: 'Abroad, on-site only' })[place]

/** How much a startup raised, as the Raised filter groups it. */
export const RAISED_RANGES = ['under-1m', '1m-5m', '5m-20m', '20m-50m', 'over-50m', 'not-stated'] as const
export type RaisedRange = (typeof RAISED_RANGES)[number]

export const RAISED_RANGE_NAMES: Record<RaisedRange, string> = {
  'under-1m': 'Under $1M',
  '1m-5m': '$1M to $5M',
  '5m-20m': '$5M to $20M',
  '20m-50m': '$20M to $50M',
  'over-50m': 'Over $50M',
  'not-stated': 'Not stated',
}

/** Rough dollars to one of a currency: enough to group amounts, never shown. */
const TO_USD: Record<string, number> = { $: 1, usd: 1, rs: 1 / 90, '₹': 1 / 90, inr: 1 / 90, '€': 1.1, eur: 1.1, '£': 1.3, gbp: 1.3 }
const UNITS: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, cr: 1e7, crore: 1e7, lakh: 1e5, lac: 1e5 }

/** An amount as written ("$4.2M", "Rs 30 Cr", "$1 million") in rough dollars; null when it names none. */
export function raisedUsd(text: string): number | null {
  const found = /(\$|usd|rs\.?|₹|inr|€|eur|£|gbp)?\s*(\d+(?:\.\d+)?)\s*(k|thousand|mn|million|m|bn|billion|b|crore|cr|lakh|lac)?\b/i.exec(text.replace(/,/g, ''))
  if (!found) return null
  const currency = (found[1] ?? '$').toLowerCase().replace('.', '')
  return Number(found[2]) * (UNITS[(found[3] ?? '').toLowerCase()] ?? 1) * (TO_USD[currency] ?? 1)
}

/** The range an amount as written falls in. */
export function raisedRange(text: string): RaisedRange {
  const usd = raisedUsd(text)
  if (usd === null) return 'not-stated'
  return usd < 1e6 ? 'under-1m' : usd < 5e6 ? '1m-5m' : usd < 20e6 ? '5m-20m' : usd <= 50e6 ? '20m-50m' : 'over-50m'
}

/** The scores the Score filter offers as a least: a shortlist starts at 5 at the lowest. */
export const FUNDED_SCORES = [5, 6, 7, 8, 9, 10] as const

/** One funded startup as the Funded page lists it. */
export type FundedRow = {
  companyId: number
  name: string
  stage: FundedStage
  /** The user starred it, to come back to it. */
  starred: boolean
  /** Null for one recorded before places were kept, or ruled out before its place was read. */
  place: FundedPlace | null
  about: string
  round: RoundLabel
  raised: string
  /** YYYY-MM-DD, or null when the source gave no date. */
  announced: string | null
  source: FundingSource
  location: string
  /** What its careers page showed, in a few words, such as "None yet" or "1 fits". */
  roles: string
  score: number | null
  ruleReason: RuleReason | null
  /** The source's own words that ruled it out. */
  ruleLine: string | null
  updated: string
}

/** Everything about one funded startup, for its company page. */
export type FundedDetail = FundedRow & {
  investors: string
  /** The source's own words about the round. */
  line: string
  sourceLink: string | null
  careersUrl: string | null
  careersChecked: string | null
  scoreReasons: string[]
  people: (FundedPerson & { message: FundedMessage | null })[]
}

export type FundedList = {
  rows: FundedRow[]
  /** For the Sent and Replied stages: each message that went, newest first. */
  messages: FundedMessageRow[]
  counts: Record<FundedStage, number>
}

/** The Funded page's filters, beside its stage and search. An empty list, or null, filters nothing. */
export type FundedFilters = {
  /** True keeps starred startups only, false the rest; null both. */
  starred: boolean | null
  /** Keeps startups scored this or more; null keeps all. */
  minScore: number | null
  raised: RaisedRange[]
  places: FundedPlace[]
  /** On Ruled out: only the ones ruled out for this. */
  reason: RuleReason | null
}

export const NO_FUNDED_FILTERS: FundedFilters = { starred: null, minScore: null, raised: [], places: [], reason: null }

export type FundedQuery = FundedFilters & { stage: FundedStage; search: string }

/** What a funding hunt did, for its run's screen. */
export type FundedRun = { shortlisted: FundedRow[]; ruledOut: FundedRow[] }

export const EMAILS_PER_DAY = [5, 10, 15] as const
export const FOLLOW_UP_DAYS = [0, 5, 7] as const

/** What the funding hunt keeps, and how the user is written about and sent for. */
export type FundedSettings = {
  /** Kinds of company wanted, in the user's words. */
  want: string[]
  /** Kinds never wanted. */
  skip: string[]
  rounds: Round[]
  /** A startup outside the user's country: kept only when it hires remotely, always, or never. */
  abroad: 'remote' | 'always' | 'never'
  /** The fewest fit points a startup needs to be shortlisted. */
  minScore: number
  window: FundingWindow
  /** An address built from a pattern: emailed and marked likely, or sent to LinkedIn instead. */
  likely: 'send' | 'linkedin'
  /** Someone with no address: a LinkedIn request, or nothing. */
  noEmail: 'linkedin' | 'skip'
  /** The app presses Send in Gmail. Off: it fills in each email and hands the press to the user. */
  sendFromGmail: boolean
  perDay: (typeof EMAILS_PER_DAY)[number]
  /** Days with no reply before the one follow-up is written; 0 for never. */
  followUpDays: (typeof FOLLOW_UP_DAYS)[number]
  attachResume: boolean
  /** How the user writes, in their own words. */
  voice: string
  /** Added to every email word for word. */
  signOff: string
}

export const DEFAULT_FUNDED: FundedSettings = {
  want: [],
  skip: [],
  rounds: ['pre-seed', 'seed', 'series-a'],
  abroad: 'remote',
  minScore: 6,
  window: '2weeks',
  likely: 'send',
  noEmail: 'linkedin',
  sendFromGmail: false,
  perDay: 10,
  followUpDays: 7,
  attachResume: true,
  voice: '',
  signOff: '',
}

export type FundingHuntOptions = { sources: FundingSource[]; window: FundingWindow }

/** What one message may be changed to on the review screen. */
export type MessageEdit = { to?: string; subject?: string; body?: string }

/**
 * How addresses at a company are written, read off one whose owner is known:
 * `first`, `first.last`, `firstlast`, `flast`, `f.last`, `first_last`,
 * `firstl` or `last`. Null when the address fits none of them.
 */
export function emailPattern(ownerName: string, address: string): string | null {
  const local = address.split('@')[0]?.toLowerCase() ?? ''
  const { first, last } = nameParts(ownerName)
  if (!first || !local) return null
  const shapes: Record<string, string> = last
    ? {
        first,
        'first.last': `${first}.${last}`,
        firstlast: `${first}${last}`,
        flast: `${first[0]}${last}`,
        'f.last': `${first[0]}.${last}`,
        first_last: `${first}_${last}`,
        firstl: `${first}${last[0]}`,
        last,
      }
    : { first }
  return Object.keys(shapes).find(shape => shapes[shape] === local) ?? null
}

/** The address a person would have under a pattern, or null when their name can't fill it. */
export function emailFrom(pattern: string, name: string, domain: string): string | null {
  const { first, last } = nameParts(name)
  if (!first || (pattern !== 'first' && !last)) return null
  const local: Record<string, string> = {
    first,
    'first.last': `${first}.${last}`,
    firstlast: `${first}${last}`,
    flast: `${first[0]}${last}`,
    'f.last': `${first[0]}.${last}`,
    first_last: `${first}_${last}`,
    firstl: `${first}${last[0] ?? ''}`,
    last,
  }
  return local[pattern] ? `${local[pattern]}@${domain.toLowerCase()}` : null
}

/** A name's first and last words, reduced to letters, for matching addresses. */
function nameParts(name: string): { first: string; last: string } {
  const words = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/\s+/)
    .map(word => word.replace(/[^a-z]/g, ''))
    .filter(Boolean)
  return { first: words[0] ?? '', last: words.length > 1 ? words[words.length - 1]! : '' }
}

export const isEmail = (value: string): boolean => /^[^\s@<>"']+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value.trim())
