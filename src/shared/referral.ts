/**
 * The referral message, filled the same way for the preview on screen and
 * the message a run types: the main process and the screens both use this.
 */

export type TemplateValues = { name: string; role: string; company: string; jobId: string; jobLink: string }

/** The slots the message may hold: what Settings offers, what a save accepts, and what is filled for each person. */
export const SLOTS = ['{name}', '{role}', '{company}', '{job id}', '{job link}'] as const

/** Whether a template holds nothing in braces but the slots. */
export const isTemplateValid = (template: string): boolean => (template.match(/\{[^}]*\}/g) ?? []).every(slot => (SLOTS as readonly string[]).includes(slot))

/**
 * Fills the slots. A line holding {job id} drops out when the job has no id;
 * any other slot left empty is refused, so a message never goes out with a gap.
 */
export function fillTemplate(template: string, values: TemplateValues): string {
  const filled: Record<(typeof SLOTS)[number], string> = {
    '{name}': values.name.trim(),
    '{role}': values.role.trim(),
    '{company}': values.company.trim(),
    '{job id}': values.jobId.trim(),
    '{job link}': values.jobLink.trim(),
  }
  const lines = template.split('\n').filter(line => !(line.includes('{job id}') && !filled['{job id}']))
  const kept = lines.join('\n')
  for (const [slot, value] of Object.entries(filled)) {
    if (kept.includes(slot) && !value) throw new Error(`The message needs ${slot}, and there is none for this person.`)
  }
  return kept.replace(/\{[^}]*\}/g, slot => (filled as Record<string, string>)[slot] ?? slot)
}

/**
 * A posting a recruiting firm made for a client it doesn't name: the hunt
 * files its company as "Undisclosed (via <firm>)". Nobody there is asked for
 * a referral or sent a request, since nobody at the company hiring can be
 * found. Naming the client on the company page lifts it.
 */
export const isUndisclosed = (companyName: string): boolean => /^Undisclosed \(via /i.test(companyName.trim())

/** Why nobody at an undisclosed company is reached, in one line for the screens and refusals. */
export const UNDISCLOSED_WHY = "A recruiting firm posted this for a client it doesn't name, so there's nobody at the company hiring to reach"

/** Kept with a referral the user said has to go on the application they had sent already. */
export const APPLIED_BEFORE = 'You had already applied'

/**
 * What to say to someone whose referral has to go on the application the
 * company already has, with what they need to find it. `isRefused`: the site
 * would not take a second one; otherwise the user said they had applied.
 */
export function addReferralText(of: { name: string; company: string; role: string; reqId: string | null; me: string; email: string | null; applied: { day: string; date: string } | null; isRefused: boolean }): string {
  const details = [
    ['Name', of.me],
    ['Email', of.email],
    ['Role', of.role],
    ['Job ID', of.reqId],
    ['Applied', of.applied?.date],
  ].flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []))
  const why = of.isRefused
    ? `${of.company}'s site says it already has my application${of.applied ? ` from ${of.applied.day}` : ''}, so it won't take a new one.`
    : `I had already applied for this role at ${of.company}${of.applied ? ` on ${of.applied.day}` : ''}, before the referral.`
  return [`Hi ${firstName(of.name)}, thank you again for the referral! ${why}`, 'Could you attach your referral to that application, or ask HR to? Here are its details:', details.join('\n')].join('\n\n')
}

/** A name's words in small letters, without titles in brackets or marks. */
const nameWords = (name: string): string[] =>
  name
    .replace(/\(.*?\)/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)

/** Whether two spellings are one name: "Karan M." is Karan Mehta. The first names are the same, and each other word of the shorter one starts a word of the longer. */
export function isSameName(a: string, b: string): boolean {
  const [short, long] = [nameWords(a), nameWords(b)].sort((x, y) => x.length - y.length) as [string[], string[]]
  return short.length > 0 && short[0] === long[0] && short.slice(1).every(word => long.slice(1).some(one => one.startsWith(word) || word.startsWith(one)))
}

/** The first name a message opens with: the first real word of the name, not an initial or a title. */
export function firstName(full: string): string {
  const words = full.replace(/\(.*?\)|,.*$/g, ' ').split(/\s+/).filter(Boolean)
  const isInitial = (one: string): boolean => /^\p{L}\.?$/u.test(one)
  const isTitle = (one: string): boolean => /^(dr|mr|mrs|ms|prof|er|ca|adv)\.?$/i.test(one)
  const word = words.find(one => /^\p{L}/u.test(one) && !isInitial(one) && !isTitle(one)) ?? words[0] ?? ''
  return word.charAt(0).toUpperCase() + word.slice(1)
}
