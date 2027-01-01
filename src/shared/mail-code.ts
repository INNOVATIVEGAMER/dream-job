/** Finding the code or link a careers site emails, among the user's newest mail. Pure, so each rule can be checked. */

/** The domains an applicant tracking system mails from, where they differ from the site's own. */
const SENDS_FROM: Record<string, string[]> = {
  'greenhouse.io': ['greenhouse-mail.io', 'us.greenhouse-mail.io'],
  'myworkdayjobs.com': ['myworkday.com', 'workday.com'],
  'myworkdaysite.com': ['myworkday.com', 'workday.com'],
  'ultipro.com': ['ukg.com', 'ultimatesoftware.com'],
  'successfactors.com': ['sapsf.com', 'successfactors.eu'],
  'successfactors.eu': ['sapsf.com', 'successfactors.com'],
}

/** The part of a host its owner registered: "careers.acme.co.in" is "acme.co.in". */
export function rootOf(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.')
  const isTwoPart = parts.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(parts[parts.length - 2]!) && parts[parts.length - 1]!.length === 2
  return parts.slice(isTwoPart ? -3 : -2).join('.')
}

const key = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '')

export type MailRow = { fromName: string; fromEmail: string; subject: string }

const ABOUT_SIGN_IN = /(code|verif|confirm|activat|one.?time|otp|passcode|sign.?in|log.?in|sign.?up|regist|account|complete)/i
const ABOUT_RESET = /(password|passcode|reset|recover|forgot|credential|access|code|verif|sign.?in|log.?in|account)/i

/** Whether an email is this site's own word about signing in or a code: from the site, its mail service, or the company by name. `isReset`: about a new password the app asked for. */
export function isSiteMail(row: MailRow, host: string, company: string, isReset = false): boolean {
  if (!(isReset ? ABOUT_RESET : ABOUT_SIGN_IN).test(row.subject)) return false
  const from = rootOf(row.fromEmail.split('@')[1] ?? '')
  const site = rootOf(host)
  if (from && (from === site || (SENDS_FROM[site] ?? []).some(one => rootOf(one) === from))) return true
  const name = key(company)
  return name.length >= 4 && (key(row.fromName).includes(name) || key(from).includes(name))
}

/** Mail about the user's money, whose codes are for nobody else. */
const ABOUT_MONEY = /bank|\b(upi|transaction|txn|debit(ed)?|credit(ed)?|payment|wallet|net ?banking|inr|rs\.?)\b|₹/i
/** What a site's email about getting in speaks of, in its subject or its first lines. */
const ABOUT_ACCESS = /(code|verif|confirm|activat|one.?time|otp|passcode|password|sign.?in|log.?in|sign.?up|regist|account|access|profile|candidate|applica|magic link|complete|continue)/i

/**
 * Whether an email could be the one a site just sent though nothing in who
 * wrote it says so: many sites mail from the hiring system behind them, or a
 * bare "noreply". Who it is really from is for Claude to judge.
 */
export const mayBeSiteMail = (row: MailRow & { snippet: string }): boolean => {
  const words = `${row.subject} ${row.snippet}`
  return ABOUT_ACCESS.test(words) && !ABOUT_MONEY.test(`${words} ${row.fromName} ${row.fromEmail.split('@')[1] ?? ''}`)
}

const isCode = (token: string): boolean => /\d/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token)) || (token.length >= 6 && /^[A-Z]+$/.test(token))

/** The one-time code an email gives: on a line of its own near the word code, or right after it. */
export function codeIn(text: string): string | null {
  const near = /(code|passcode|otp|pin)\b/i
  if (!near.test(text)) return null
  const lines = text.split(/\n/).map(line => line.trim())
  for (const [i, line] of lines.entries()) {
    const token = line.replace(/^(\d{3,4})[ -](\d{3,4})$/, '$1$2').replace(/\s+/g, '')
    // Some mails space the digits out: "1 2 3 4 5 6", or halve them: "123 456".
    const isSpaced = /^(\w\s){3,9}\w$/.test(line) || /^\d{3,4} \d{3,4}$/.test(line)
    if (!/^[A-Za-z0-9]{4,10}$/.test(token) || (/\s/.test(line) && !isSpaced) || !isCode(token)) continue
    if (lines.slice(Math.max(0, i - 6), i + 4).some(one => one !== line && near.test(one))) return token
  }
  const after = /\b(?:code|passcode|otp|pin)\b[^A-Za-z0-9]{0,12}(?:is|for[^:.\n]{0,80}is|:)?[^A-Za-z0-9]{0,12}(\d{3,4}[ -]\d{3,4}|[A-Za-z0-9]{4,10})\b/gi
  for (const match of text.matchAll(after)) if (isCode(match[1]!)) return match[1]!.replace(/[ -]/g, '')
  const before = /\b(\d{4,8})\b[^.\n]{0,40}\b(?:code|passcode|otp)\b/i.exec(text)
  return before ? before[1]! : null
}

/** What a code can look like anywhere in a text: digits, whole or in two halves, letters with digits, capitals alone, or letters mixed as no word is. */
const LOOKS_LIKE_CODE = /\b(?:\d{3,4}[ -]\d{3,4}|[A-Za-z0-9]{3,5}-[A-Za-z0-9]{3,5}|(?:\d ){3,7}\d|[A-Za-z0-9]{4,10})\b/g
const isLikeCode = (token: string): boolean => /\d/.test(token) || /^[A-Z]{6,}$/.test(token) || /^[A-Za-z]*[a-z][A-Z][A-Za-z]*$/.test(token)

/** A text with everything that may be a code in it numbered in place of shown, and what each number stands for. */
export function hideCodes(text: string): { text: string; codes: string[] } {
  const codes: string[] = []
  const shown = text.replace(LOOKS_LIKE_CODE, token => {
    if (!isLikeCode(token)) return token
    const code = /^[\d -]+$/.test(token) ? token.replace(/[ -]/g, '') : token
    const at = codes.indexOf(code)
    return `(hidden ${at >= 0 ? at + 1 : codes.push(code)})`
  })
  return { text: shown, codes }
}

/** The link an email gives to confirm the address or sign in, by its words. */
export function linkIn(links: readonly { text: string; href: string }[]): string | null {
  const wanted = links.filter(one => /^https:\/\//i.test(one.href) && !/unsubscribe|privacy|terms|preferences|help|support/i.test(`${one.text} ${one.href}`))
  const said = wanted.find(one => /\b(verify|confirm|activate|validate|complete)\b/i.test(one.text)) ?? wanted.find(one => /\b(sign.?in|log.?in|continue|access)\b/i.test(one.text))
  return said?.href ?? wanted.find(one => /(verif|confirm|activat|validat)/i.test(one.href))?.href ?? null
}

/** Sites that give each company a host of its own under one name, and mail for all of them from one address. */
const ONE_HOST_EACH = /\.myworkday(jobs|site)\.com$/i

/**
 * The link an email gives to choose a new password on `host`. Never another
 * company's on a system they share: two of them may be mailing at once.
 */
export function resetLinkIn(links: readonly { text: string; href: string }[], host: string): string | null {
  const wanted = links.filter(({ text, href }) => {
    if (!/^https:\/\//i.test(href) || !URL.canParse(href) || /unsubscribe|privacy|terms|preferences/i.test(`${text} ${href}`)) return false
    const to = new URL(href).hostname
    return !(ONE_HOST_EACH.test(to) && ONE_HOST_EACH.test(host) && to !== host)
  })
  const said =
    wanted.find(one => /\b(reset|change|create|choose|set|new)\b.{0,30}\bpassword\b|\breset\b/i.test(one.text)) ??
    wanted.find(one => /(reset|passw|recover|forgot)/i.test(new URL(one.href).pathname + new URL(one.href).search)) ??
    wanted.find(one => new URL(one.href).hostname === host && /\b(here|link|continue)\b/i.test(one.text))
  return said?.href ?? null
}
