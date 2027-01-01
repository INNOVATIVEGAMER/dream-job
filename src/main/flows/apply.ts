import { z } from 'zod'

import { localDay } from '../../shared/routine'
import type { LeftNote } from '../../shared/routine'
import { AT_ONCE, PORTALS } from '../../shared/types'
import { cleanLink, isPortalLink } from '../../shared/links'
import { experienceMonths } from '../../shared/profile'
import type { Job, Portal, Referral } from '../../shared/types'
import { accountTools } from '../browser/account-tools'
import type { LoginSeen } from '../browser/account-tools'
import { fileInputScript } from '../browser/page-scripts'
import { browserTools, guarded, refuse, REFUSE, say } from '../browser/tools'
import type { ApplyRecord } from '../browser/tools'
import type { Store } from '../db/store'
import { applyTools, portalIdOf } from '../portals'
import { defineTool, onePlan } from '../runs/engine'
import type { AnyTool, FlowSpec, Helpers, RunContext, RunPlan } from '../runs/engine'
import { answersText, preferencesText, profileText, WRITING_RULES } from './context'

const Output = z.object({
  outcome: z.enum(['applied', 'already-applied', 'not-applied', 'closed']),
  applied_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('With already-applied: the day the site says that application was made, YYYY-MM-DD, only when it shows one'),
  summary: z.string().describe('One line for the job: what happened'),
})

type Answer = z.infer<typeof Output>

/** The longest one application may take when nobody waits on it, in minutes. */
export const APPLY_MINUTES = 25

/** The job's portal, when it is one the app has tools for. */
function portalOf(row: Job): Portal | null {
  const key = row.portal.toLowerCase()
  return (PORTALS as readonly string[]).includes(key) ? (key as Portal) : null
}

/** Not applied to yet: found, or waiting for a referral. */
const isNew = (row: Pick<Job, 'status' | 'applyOn'>): boolean => row.status === 'found' || row.applyOn !== null

/** The day a referral came: the company's email about it, or when the app learned of it. */
function dayOf(referral: Referral): string {
  const sent = Date.parse((referral.email?.date ?? '').replace(/[\u202f\u00a0]/g, ' ').replace(/^\w{3}, /, ''))
  return localDay(new Date(Number.isNaN(sent) ? referral.at : sent))
}

/**
 * Whether the application a site already has is the one the referral made:
 * many systems open it the day someone refers the user, and ask for the rest
 * by email. `own` is the day of the user's own application, if there was one.
 */
export const isReferrals = (appliedOn: string | undefined, came: string, own: string | null): boolean => !!appliedOn && appliedOn >= came && (own === null || own < came)

/** What a form is told of someone who referred the user. */
const whoReferred = (name: string): string => `- Where the form asks how the user heard about the job, the answer is an employee referral (or the nearest choice to it), and who referred them is ${name || 'an employee'}.${name ? '' : ' Leave a field for their name empty when it is optional.'}`

/** How to apply through a referral: the link carries it, and nothing the user sent before is touched. */
function howToUseReferral(referral: Referral, row: Job): string[] {
  const came = dayOf(referral)
  return [
    `- ${referral.name || 'Someone at the company'} referred the user for this job, and the company emailed a link that carries the referral. Start with open_page on exactly this link: ${referral.link}`,
    '- Apply only from there: never look the job up another way, since an application without the link loses the referral.',
    whoReferred(referral.name),
    `- The referral came on ${came}. Many sites open an application that day and ask the user to finish it. If the site says they already applied to this job, look at the date it gives: on or after ${came}, it is the referral's own, so finish what it still asks for, such as forms listed as open, and give that date in applied_on.`,
    isNew(row)
      ? ''
      : '- The user has also applied to this job before the referral. An application dated before it, or with no date, is that one: stop there, and never withdraw, change or replace it. Finish with "already-applied", and say what the page says about it.',
    '- If the link does not open, or says it has expired: try once more, then hand_to_user with what "other", saying so.',
  ].filter(Boolean)
}

function howToApply(portal: Portal | null, row: Job): string[] {
  const jobId = portal ? portalIdOf(portal, row.portalLink) : null
  // The hunt saved the company's own apply page: the application goes there.
  if (row.link && !isPortalLink(row.link)) {
    return [
      `- Start with open_page on ${row.link}: the company's own apply page, where the application goes, and the final word on the job. Closed, expired or gone there: finish with "closed".`,
      portal === 'linkedin' && jobId ? `- Only if that page is gone and you need to know whether LinkedIn still lists it: linkedin_read_job (job id ${jobId}).` : '',
    ].filter(Boolean)
  }
  switch (portal) {
    case 'linkedin':
      return [
        `- Start with linkedin_read_job (job id ${jobId}): it says whether the posting is open, already applied to, and how to apply.`,
        '- Easy Apply: linkedin_easy_apply_fill with no values opens the form. Fill it page by page, then send it from the review page with linkedin_easy_apply_submit.',
        '- No Easy Apply: open_page with the company-site link read_job gives, and apply there.',
      ]
    case 'wellfound':
      return [
        `- Start with wellfound_read_job (link ${row.portalLink ?? row.link}): it says whether the posting is there, already applied to, and how to apply.`,
        '- On Wellfound: wellfound_apply with no answers opens the form and reads it; call it again with every answer, including a short note to the company (a written answer), and it sends.',
        '- Applying on the company\'s site instead: open_page with that link, and apply there.',
      ]
    case 'workatastartup':
      return [
        `- Start with workatastartup_read_job (job id ${jobId}): it says whether the posting is there, already applied to, and what the application asks.`,
        `- Then workatastartup_open_apply opens the form: a message to the founders and the company's own questions. Fill it with type_text and choose_option, and send it with submit_form.`,
      ]
    case 'weekday':
      return [
        `- Start with weekday_read_job (link ${row.portalLink ?? row.link}): it says whether it still takes applications, whether it was applied to, and where it applies.`,
        '- On Weekday: weekday_apply presses Apply, then checks it went through.',
        "- On the company's site: open_page with the link read_job gives, and apply there.",
      ]
    case 'jsgurujobs':
    case 'onlyfrontendjobs':
      return [
        `- Start with ${portal}_read_job (${portal === 'jsgurujobs' ? `job id ${jobId}` : `link ${row.portalLink ?? row.link}`}): it gives the company's own posting, where the application goes.`,
        '- Then open_page that link and apply there.',
      ]
    case 'instahyre':
      return [
        `- Start with instahyre_read_job (job id ${jobId}): it says whether the posting is there and already applied to.`,
        '- Then instahyre_apply: one step that sends the user\'s Instahyre profile, with nothing to write.',
      ]
    default:
      return [`- Start with open_page on ${row.link}, and find the application form.`]
  }
}

/** What the user settled once for every application, in place of being asked each time. */
const SETTLED_RULES = [
  '- The user settled this for every application: apply, whatever the pay, contract type, city, work mode or focus of the role. Never stop over any of them. Only a posting that is closed or already applied to is not applied to.',
  '- Where a form asks only whether they accept contract work, that pay or that work mode: yes. Whether they would move home, may work in a country, or need a visa are facts: from the saved answers, past_answers, or ask_user.',
]

/** The steps the app does itself, and those that are the user's: left for them, or handed to them while they wait. */
const stepRules = (isAlone: boolean): string[] => [
  '- Needs an account on the company\'s site: google_sign_in when it offers Google, else sign up with account_password and account_submit, and email_code for the code or link it emails.',
  '- The user already has an account there, or the site does not take the password: get a new one, once. Click its "Forgot password", type their email, press the button with reset_password, open the email with email_code, fill both fields with account_password (purpose "new-password"), then sign in. Only when that does not work, hand_to_user with what "sign-in".',
  '- A code the page says it emailed, on the application itself too: email_code, then go on.',
  '- A cover letter, or a document answering set questions, asked for as a file: attach_document.',
  `- A CAPTCHA, or a question that checks a person is there: fill in everything else on the form first, then hand_to_user with what "captcha", ${isAlone ? 'and finish' : 'then read the page again and send it'}.`,
  '- A page that will not load or that you cannot read: try once more, then hand_to_user with what "other", saying so.',
  isAlone ? '' : '- If the user declines a step or a question, leave the form unsent and finish with "not-applied".',
  '- Finish with "applied" only once the page says the application went through. If you pressed submit and the page never said so, finish with "not-applied" and say what it shows.',
]

function system(store: Store, row: Job, referral: Referral | null, resumeText: string | null, isAlone: boolean): string {
  const prefs = store.settings.preferences()
  // Years with any one skill: the user's whole experience, rounded up to a whole year.
  const months = experienceMonths(store.settings.profile())
  const skillYears = months === null ? null : Math.ceil(months / 12)
  const resume = store.settings.resume()
  const portal = referral ? null : portalOf(row)
  const referrer = referral ? null : store.asking.referrer(row.id)
  const jobId = portal ? portalIdOf(portal, row.portalLink) : null
  return [
    'This run applies to one posting for the user, who leaves it to you. You fill the application and send it. Check every answer against what is given below before you send: nobody reads it after you.',
    '',
    'The posting:',
    `Company: ${row.company}`,
    `Role: ${row.role}`,
    `Portal: ${row.portal}${jobId ? `, job id ${jobId}` : ''}`,
    `Where the application goes: ${referral?.link ?? row.link ?? 'none recorded'}`,
    row.portalLink && row.portalLink !== row.link ? `Found on ${row.portal}: ${row.portalLink}` : '',
    row.applyRoute ? `Apply route when found: ${row.applyRoute}` : '',
    row.pay ? `Pay when found: ${row.pay}` : '',
    row.minYears !== null ? `Experience asked: at least ${row.minYears} years` : '',
    row.notes ? `Notes: ${row.notes}` : '',
    '',
    'How:',
    ...(referral ? howToUseReferral(referral, row) : howToApply(portal, row)),
    referrer ? `- ${referrer.name} works there and referred the user for this job, with no link of its own.` : '',
    referrer ? whoReferred(referrer.name) : '',
    '- On a company\'s own site: fill the form with type_text, choose_option, click and upload_resume, and send it with submit_form.',
    '- Closed, or no longer taking applications: finish with outcome "closed". Already applied: finish with "already-applied".',
    '- Facts come from the saved answers, the profile and the resume below. Answer from what they say or plainly follow from, without asking:',
    skillYears === null
      ? '  years with a skill or tool: the roles have no dates to count from, so ask;'
      : `  years with any skill, tool or technology, whichever it is: ${skillYears}, the user\'s total experience rounded up to a whole year, as a whole number. This holds over a saved answer that gives other years for one skill;`,
    '  education (degree, field, institution, years, grade) and anything else the resume states, such as contact details and links;',
    '  a yes or no the resume settles, such as whether they hold a degree it does not list;',
    '  a choice whose options word a saved answer differently: the option that means the same;',
    '  dates that follow from the roles, such as when a role that has ended ended.',
    '- Ask only what none of them states or settles, such as pay, notice period, or a personal detail the resume leaves out. Look in past_answers first: how the user answered it on an earlier application. Still nothing: ask_user, once, with every such question the form has.',
    `- Free-text answers in the user\'s voice are written answers. Write them from the profile and the resume, and nothing else.`,
    '- The user sees the form as you fill it and may change any answer in the app. A tool result may end with a note from the app on answers they changed: theirs stand. Leave the ones it says are on the page, set the ones it says are not (back a page if need be), and never change one back.',
    `- The resume: ${resume ? `upload_resume wherever a form asks for one.${portal === 'linkedin' ? ` On LinkedIn's resume page, keep a listed resume named "${resume.fileName}" when it is already selected; otherwise upload.` : ''}` : 'the user has not added one. Where a form requires it, hand that step to the user.'}`,
    '- The button that sends the application, whatever it is called (Submit, Apply, Send, Finish, Complete), is pressed only by submit_form or the portal\'s own submit tool, never with click.',
    '- A consent checkbox that gates the submit is part of applying: tick it. Agree to nothing else a page asks.',
    ...SETTLED_RULES,
    ...stepRules(isAlone),
    '',
    'How written answers read:',
    WRITING_RULES,
    '',
    'What the user wants:',
    preferencesText(prefs),
    '',
    'The user\'s profile, with the resume below the only source for anything written about them:',
    profileText(store.settings.profile()),
    '',
    resume
      ? resumeText
        ? `The user's resume, "${resume.fileName}", as read from the PDF (a word may break across two lines). It holds what the profile may not, such as education:\n${resumeText}`
        : 'The user\'s resume has no text that could be read: go by the profile.'
      : '',
    '',
    'Saved form answers:',
    answersText(store.settings.answers()),
  ]
    .filter(line => line !== '')
    .join('\n')
}

/** A cover letter, or a document answering set questions, written by Claude and uploaded as a PDF. */
function documentTool(ctx: RunContext, helpers: Helpers, row: Job, record: ApplyRecord): AnyTool {
  return defineTool(
    'attach_document',
    "Write a document the form wants as a file, such as a cover letter, and upload it as a PDF into file field n. Give the whole text, in the user's voice and drawn only from their profile and resume. Never for the resume: that is upload_resume.",
    {
      ref: z.number().int().positive().describe('The file field, or the upload button next to it'),
      title: z.string().min(3).max(60).describe('What it is, such as "Cover letter"'),
      text: z.string().min(80).max(6000).describe('The whole text, with a blank line between paragraphs'),
    },
    ({ ref, title, text }) =>
      guarded(async () => {
        const found = await ctx.chrome.evaluate<{ error?: string; accept?: string }>(fileInputScript(ref))
        if (found.error) return refuse(found.error)
        if (found.accept && !/pdf|\*/i.test(found.accept)) return refuse(`That field takes ${found.accept}, not a PDF. Call hand_to_user with what "other".`)
        const name = ctx.store.settings.profile().name.trim()
        const path = await helpers.writePdf([name, title, row.company].filter(Boolean).join(' - '), `${name}`, text)
        await ctx.chrome.setFiles('[data-jobapp-upload="1"]', [path])
        await ctx.chrome.settle(1200)
        record.documents = [...record.documents.filter(one => one.title !== title), { title, text }]
        ctx.log('step', `Wrote and uploaded: ${title}`)
        return say('Uploaded it. Read the page again to check it shows.')
      }),
  )
}

/** How the user answered a question before, so a form that asks it again needs no one. */
function pastAnswersTool(ctx: RunContext): AnyTool {
  return defineTool(
    'past_answers',
    'How the user themselves answered a question on earlier applications, newest first. Give one or two words the question holds, such as "notice" or "relocate". Use an answer only when it was to the same question; when they differ, the newest stands.',
    { words: z.string().min(2).max(60) },
    ({ words }) =>
      guarded(async () => {
        const found = ctx.store.applications.answers(words, 40, true).filter(one => !one.isWritten)
        return say(found.length ? found.slice(0, 15).map(one => `${one.question}: ${one.answer.slice(0, 200)} (${one.sent.slice(0, 10)})`).join('\n') : `No earlier application was asked about "${words}".`)
      }),
  )
}

const ROUTE_WORDS: Record<NonNullable<ApplyRecord['sent']>['route'], string> = {
  'easy-apply': 'with LinkedIn Easy Apply',
  'company-site': 'on the company\'s site',
  wellfound: 'on Wellfound',
  instahyre: 'on Instahyre',
  workatastartup: 'on Work at a Startup',
  weekday: 'on Weekday',
}

/**
 * The line for the job's notes. The answers themselves are kept with the
 * application, as its form; only when no form could be read off the page do
 * the notes carry what Claude said it filled.
 */
function noteOf(record: ApplyRecord, referral: Referral | null, summary: string): string {
  const sent = record.sent!
  const hasForm = !!sent.form?.fields.length
  return [
    `Applied ${ROUTE_WORDS[sent.route]}${referral ? `, through ${referral.name ? `${referral.name}'s` : 'a'} referral` : ''}${sent.byUser ? ', submitted by you' : sent.edited ? ', with your changes' : ''}. ${summary}`,
    !hasForm && sent.written.length ? 'Written answers:' : '',
    ...(hasForm ? [] : sent.written.map(answer => `- ${answer.label}: ${answer.text}`)),
    !hasForm && sent.facts.length ? 'Facts filled:' : '',
    ...(hasForm ? [] : sent.facts.map(fact => `- ${fact.label}: ${fact.value}`)),
    ...record.documents.map(one => `${one.title}, as uploaded:\n${one.text}`),
  ]
    .filter(Boolean)
    .join('\n')
}

/** The careers site at a URL, or null for a portal, whose sign-in is the user's own. */
function hostOf(url: string): string | null {
  return /^https?:/.test(url) && !isPortalLink(url) ? new URL(url).hostname : null
}

/** Keeps how the session got into a site, for the job's page, with a line in its history for an account made, or given a new password, just now. */
function keepLogin(ctx: RunContext, row: Job, login: LoginSeen & { hasFailed?: boolean }): void {
  const { store, runId } = ctx
  store.transaction(() => {
    store.logins.save({ jobId: row.id, runId, host: login.host, how: login.how, email: login.email, hasFailed: login.hasFailed ?? false })
    if (login.isNew) {
      const text = login.how === 'google' ? `Signed in to ${login.host} with Google` : login.how === 'reset' ? `Reset the password of your account on ${login.host}` : `Made an account on ${login.host}`
      store.activity.add({ kind: 'login', jobId: row.id, text, runId })
    }
  })
  ctx.changed('jobs')
}

/** Marks the job applied and keeps the application: its form as it went out, and the site it went to when that asked for no account. */
function keep(store: Store, row: Job, referral: Referral | null, record: ApplyRecord, summary: string, runId: number, lane: string): void {
  const sent = record.sent!
  store.transaction(() => {
    const referrer = referral ? null : store.asking.referrer(row.id)
    if (isNew(row)) store.jobs.markApplied(row.id, noteOf(record, referral, summary), runId)
    else store.jobs.appendNote(row.id, noteOf(record, referral, summary))
    if (referral) {
      store.settleReferral(row.id, 'applied', summary, runId)
    } else store.afterApplied(row.id, runId)
    store.routine.clear(row.id)
    store.applications.add({ jobId: row.id, runId, lane, route: sent.route, byUser: sent.byUser, referredBy: referral?.name ?? referrer?.name ?? null, form: sent.form })
    const host = sent.route === 'company-site' ? hostOf(sent.form?.url ?? '') : null
    if (host) store.logins.sent(row.id, runId, host)
  })
}

/** Puts a job on the list left for the user, with what its session noted, and says so. */
function leaveIt(store: Store, row: Job, ctx: RunContext, note: LeftNote): string {
  store.routine.leave(row.id, note, ctx.runId)
  ctx.changed('jobs', 'routine')
  return `Left for you: ${note.need}`
}

function finish(store: Store, row: Job, referral: Referral | null, record: ApplyRecord, answer: Answer, ctx: RunContext): string {
  const rows = store.jobs
  // Submit was pressed, and the page never said it went: not counted as sent, and never sent again unseen.
  if (record.sent && answer.outcome === 'not-applied') {
    const note = ctx.away?.left() ?? { reason: 'unconfirmed' as const, need: `Submit was pressed, but no confirmation showed: ${answer.summary}` }
    rows.appendNote(row.id, `Not confirmed (run ${ctx.runId}): submit was pressed. ${answer.summary}`)
    return leaveIt(store, row, ctx, note)
  }
  if (record.posting && !record.posting.closed) rows.setPosting(row.id, 'open', null)
  // A job found before apply links were saved: keep where its application goes once read_job gives it.
  const posting = record.posting
  if (posting && (!row.link || isPortalLink(row.link))) {
    if (posting.route === 'company-site' && posting.applyUrl && !isPortalLink(posting.applyUrl)) rows.setLinks(row.id, { link: cleanLink(posting.applyUrl), applyRoute: posting.route })
    else if (posting.route !== 'company-site' && !row.link && row.portalLink) rows.setLinks(row.id, { link: row.portalLink, applyRoute: posting.route })
  }
  ctx.changed('jobs')

  // A submit the app saw go through settles it, whatever the answer says.
  if (record.sent) {
    keep(store, row, referral, record, answer.summary, ctx.runId, ctx.lane)
    // A referral's application can have several forms: one that only the user can fill in is still theirs to do.
    const rest = referral ? (ctx.away?.left() ?? null) : null
    if (referral && rest) return leaveIt(store, row, ctx, { reason: 'unfinished', need: rest.need, link: referral.link })
    return `Applied to ${row.company}${referral ? ` through ${referral.name ? `${referral.name}'s` : 'the'} referral` : ''}${record.sent.byUser ? ': you pressed submit' : ''}.`
  }
  if (referral) {
    const own = store.appliedOn(row.id)
    if (answer.outcome === 'already-applied' && isReferrals(answer.applied_on, dayOf(referral), own && localDay(new Date(own)))) {
      // The one the referral opened. Whatever it still asks for stays on the user's list.
      const left = ctx.away?.left() ?? null
      store.transaction(() => {
        if (isNew(row)) store.jobs.setStatus(row.id, 'applied', { text: `Applied by ${referral.name ? `${referral.name}'s` : 'the'} referral` })
        store.settleReferral(row.id, 'applied', answer.summary, ctx.runId)
        store.jobs.appendNote(row.id, `The site has the application that ${referral.name ? `${referral.name}'s` : 'the'} referral made on ${answer.applied_on}. ${answer.summary}`)
        if (left) store.routine.leave(row.id, { reason: 'unfinished', need: left.need, link: referral.link }, ctx.runId)
        else store.routine.clear(row.id)
      })
      return left ? `Left for you: ${left.need}` : `${row.company} has the application from ${referral.name ? `${referral.name}'s` : 'the'} referral.`
    }
    if (answer.outcome === 'already-applied') {
      store.transaction(() => {
        // Applied to before this run, which sent nothing: it is not one of the run's own.
        if (isNew(row)) store.jobs.setStatus(row.id, 'applied', { text: 'Already applied to' })
        store.settleReferral(row.id, 'refused', answer.summary, ctx.runId)
        store.jobs.appendNote(row.id, `${row.company} already had an application, so it did not take the one with ${referral.name ? `${referral.name}'s` : 'the'} referral. ${answer.summary}`)
        store.routine.clear(row.id)
      })
      return `${row.company} already has your application: the referral is not on it yet.`
    }
    if (answer.outcome === 'closed' && !isNew(row)) {
      store.transaction(() => {
        store.settleReferral(row.id, 'closed', answer.summary, ctx.runId)
        rows.setPosting(row.id, 'closed', answer.summary)
        rows.appendNote(row.id, `The referral link says the job is closed. ${answer.summary}`)
        store.routine.clear(row.id)
      })
      return `${row.company} no longer takes applications for it. Your earlier application stands.`
    }
    store.referrals.tried(row.id)
  }
  switch (answer.outcome) {
    case 'applied':
      rows.appendNote(row.id, `Run ${ctx.runId}: Claude reported applying, but the app did not see a submit go through.`)
      return leaveIt(store, row, ctx, { reason: 'unconfirmed', need: `Check whether it went: ${answer.summary}` })
    case 'already-applied':
      rows.setStatus(row.id, 'applied', { runId: ctx.runId })
      store.afterApplied(row.id, ctx.runId)
      rows.appendNote(row.id, `Already applied before this run. ${answer.summary}`)
      return `Already applied to ${row.company}: the job is now applied.`
    case 'closed':
      if (referral) store.settleReferral(row.id, 'closed', answer.summary, ctx.runId)
      rows.setPosting(row.id, 'closed', answer.summary)
      rows.setStatus(row.id, 'dead', { runId: ctx.runId })
      return `${row.company} is no longer taking applications: the job is marked dead.`
    default:
      if (ctx.away) {
        rows.appendNote(row.id, `Not applied (run ${ctx.runId}): ${answer.summary}`)
        return leaveIt(store, row, ctx, ctx.away.left() ?? { reason: 'other', need: answer.summary })
      }
      rows.appendNote(row.id, `Not applied (run ${ctx.runId}): ${answer.summary}`)
      return `Not applied. ${answer.summary}`
  }
}

/**
 * One application, filled in and sent. What only the user can do is left for
 * them when it goes on its own (`isAlone`), and handed to them otherwise.
 */
export function applySpec(store: Store, row: Job, resumeText: string | null, isAlone: boolean): FlowSpec<Answer> {
  let sent: ApplyRecord['sent'] = null
  const record: ApplyRecord = {
    written: [],
    facts: [],
    posting: null,
    documents: [],
    get sent() {
      return sent
    },
    set sent(value) {
      sent = value
      // Noted the moment it goes: should the app quit before the session ends, no later run may send it again.
      if (value) store.routine.leave(row.id, { reason: 'unconfirmed', need: 'Submit was pressed, then the app closed: check whether it went' }, null)
    },
  }
  const referral = store.referrals.open(row.id)
  const portal = referral ? null : portalOf(row)
  /** Still to be applied to: found, or with a referral not used yet. */
  const isOpen = (): boolean => store.jobs.row(row.id)?.status === 'found' || !!store.referrals.open(row.id)
  return {
    flow: 'apply',
    title: `Apply: ${row.company}`,
    laneTitle: row.company,
    subtitle: referral ? `${row.role}, with ${referral.name ? `${referral.name}'s` : 'a'} referral` : row.role,
    portal: row.portal,
    playbooks: portal ? [portal] : [],
    jobId: row.id,
    system: system(store, row, referral, resumeText, isAlone),
    prompt: referral ? 'Apply to this posting through the referral link.' : 'Apply to this posting.',
    tools: ctx => [
      ...(portal ? applyTools(ctx, portal, record) : []),
      ...browserTools(ctx, REFUSE.apply, {
        submitForm: true,
        onSent: sent => (record.sent = sent),
        onSignIn: (url, isDone) => {
          const host = hostOf(url)
          if (!host) return
          // The user's to do: whatever password the app had made there never got it in.
          store.accounts.refuse(host, true)
          keepLogin(ctx, row, { host, how: 'own', email: isDone ? null : store.settings.ownEmail(), isNew: false, hasFailed: !isDone })
        },
      }),
      pastAnswersTool(ctx),
      ...(ctx.helpers ? [...accountTools(ctx, ctx.helpers, row, login => keepLogin(ctx, row, login)), documentTool(ctx, ctx.helpers, row, record)] : []),
    ],
    output: Output,
    finish: (answer, ctx) => finish(store, row, referral, record, answer, ctx),
    // Once submit was pressed, nothing may press it again.
    canRepeat: () => !record.sent && isOpen(),
    // Worked out once the session has stopped: an application the app saw go out stands, whatever the button said.
    leave: (runId, lane) => {
      if (record.sent) {
        keep(store, row, referral, record, 'It went out just before you discarded it.', runId, lane)
        return 'Already sent when you discarded it, so the job stays applied.'
      }
      // Applied to before: only the referral goes unused.
      if (!isNew(row)) return 'Left by you: not applied through the referral. The job stays as it was.'
      store.jobs.discard(row.id, 'You discarded it while it was being applied to', 'other', runId)
      return 'Discarded by you, not applied.'
    },
    broke: (ctx, why) => {
      if (!isOpen()) return null
      // Submit was pressed before the session broke off: it must never be sent a second time.
      if (record.sent) return leaveIt(store, row, ctx, { reason: 'unconfirmed', need: 'Submit was pressed, then the session broke off: check whether it went' })
      // Nothing went out. Stopped by the user, the job simply stays found.
      return ctx.away && why ? leaveIt(store, row, ctx, ctx.away.left() ?? { reason: 'failed', need: why }) : null
    },
    followsForm: true,
    maxTurns: 120,
  }
}

/** Applies to rows: one session per row, 5 at a time, each in its own tab. */
export function applyPlan(store: Store, rows: Job[], resumeText: string | null, isAlone: boolean): RunPlan {
  const sessions = rows.map(row => applySpec(store, row, resumeText, isAlone))
  if (sessions.length === 1) return onePlan(sessions[0]!)
  return {
    flow: 'apply',
    title: `Apply to ${rows.length} jobs`,
    subtitle: rows.map(row => row.company).join(', '),
    portal: null,
    sessions,
    atOnce: AT_ONCE,
    unit: 'Jobs done',
    finish: outcomes => {
      // One that had been applied to before counts by its referral.
      const statuses = rows.map(row => {
        const referral = store.referrals.get(row.id)?.state
        if (referral === 'applied') return 'applied'
        if (referral === 'refused' || (referral === 'closed' && !isNew(row))) return 'refused'
        const now = store.jobs.row(row.id)
        if (!now || isNew(now)) return 'found'
        if (now.status === 'dead' || now.status === 'discarded') return now.status
        // Applied to just now, wherever the people asked have moved it since.
        return isNew(row) ? 'applied' : store.referrals.open(row.id) ? 'found' : now.status
      })
      const applied = statuses.filter(status => status === 'applied').length
      const refused = statuses.filter(status => status === 'refused').length
      const dead = statuses.filter(status => status === 'dead').length
      const discarded = statuses.filter(status => status === 'discarded').length
      // Sessions are in the rows' order: one that did not finish counts only if its job is still waiting.
      const waiting = new Set(store.routine.left().map(one => one.job.id))
      const isOut = (i: number): boolean => statuses[i] === 'applied' || statuses[i] === 'refused'
      const left = rows.filter((row, i) => waiting.has(row.id) && !isOut(i)).length
      // Sent, with a form of its own that only the user can fill in.
      const toFinish = rows.filter((row, i) => waiting.has(row.id) && isOut(i)).length
      const rest = rows.length - applied - refused - dead - discarded - left
      const unfinished = outcomes.filter((outcome, i) => outcome.status !== 'done' && statuses[i] === 'found' && !waiting.has(rows[i]!.id)).length
      return [
        `${applied} of ${rows.length} applied.`,
        toFinish ? `${toFinish} of them with a step left for you.` : '',
        refused ? `${refused} did not take the referral.` : '',
        dead ? `${dead} no longer taking applications.` : '',
        discarded ? `${discarded} discarded.` : '',
        left ? `${left} left for you.` : '',
        rest ? `${rest} not applied${unfinished ? `, ${unfinished} of them because the session did not finish` : ''}: each session's line below says why.` : '',
      ]
        .filter(Boolean)
        .join(' ')
    },
  }
}
