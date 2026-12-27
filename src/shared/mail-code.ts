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

/** Whether an email is this site's own word about signing in or a code: from the site, its mail service, or the company by name. */
export function isSiteMail(row: MailRow, host: string, company: string): boolean {
  if (!/(code|verif|confirm|activat|one.?time|otp|passcode|sign.?in|log.?in|sign.?up|regist|account|complete)/i.test(row.subject)) return false
  const from = rootOf(row.fromEmail.split('@')[1] ?? '')
  const site = rootOf(host)
  if (from && (from === site || (SENDS_FROM[site] ?? []).some(one => rootOf(one) === from))) return true
  const name = key(company)
  return name.length >= 4 && (key(row.fromName).includes(name) || key(from).includes(name))
}

const isCode = (token: string): boolean => /\d/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token)) || (token.length >= 6 && /^[A-Z]+$/.test(token))

/** The one-time code an email gives: on a line of its own near the word code, or right after it. */
export function codeIn(text: string): string | null {
  const near = /(code|passcode|otp|pin)\b/i
  if (!near.test(text)) return null
  const lines = text.split(/\n/).map(line => line.trim())
  for (const [i, line] of lines.entries()) {
    const token = line.replace(/\s+/g, '')
    // Some mails space the digits out: "1 2 3 4 5 6".
    const isSpaced = /^(\w\s){3,9}\w$/.test(line)
    if (!/^[A-Za-z0-9]{4,10}$/.test(token) || (/\s/.test(line) && !isSpaced) || !isCode(token)) continue
    if (lines.slice(Math.max(0, i - 6), i + 4).some(one => one !== line && near.test(one))) return token
  }
  const after = /\b(?:code|passcode|otp|pin)\b[^A-Za-z0-9]{0,12}(?:is|for[^:.\n]{0,80}is|:)?[^A-Za-z0-9]{0,12}([A-Za-z0-9]{4,10})\b/gi
  for (const match of text.matchAll(after)) if (isCode(match[1]!)) return match[1]!
  const before = /\b(\d{4,8})\b[^.\n]{0,40}\b(?:code|passcode|otp)\b/i.exec(text)
  return before ? before[1]! : null
}

/** The link an email gives to confirm the address or sign in, by its words. */
export function linkIn(links: readonly { text: string; href: string }[]): string | null {
  const wanted = links.filter(one => /^https:\/\//i.test(one.href) && !/unsubscribe|privacy|terms|preferences|help|support/i.test(`${one.text} ${one.href}`))
  const said = wanted.find(one => /\b(verify|confirm|activate|validate|complete)\b/i.test(one.text)) ?? wanted.find(one => /\b(sign.?in|log.?in|continue|access)\b/i.test(one.text))
  return said?.href ?? wanted.find(one => /(verif|confirm|activat|validat)/i.test(one.href))?.href ?? null
}
