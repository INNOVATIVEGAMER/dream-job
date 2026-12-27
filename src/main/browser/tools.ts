import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { z } from 'zod'

import { isPending, sameAnswer } from '../../shared/form'
import { TOOL_SITE_NAMES } from '../../shared/types'
import type { LeftReason } from '../../shared/routine'
import type { ApplicationForm, Portal, ToolSite, WrittenAnswer } from '../../shared/types'
import { defineTool } from '../runs/engine'
import type { AnyTool, RunContext } from '../runs/engine'
import { pickOption, pressRef, setField, typeInto } from './actions'
import { clickScript, fileInputScript, invalidScript, readScript } from './page-scripts'

export { pressRef, setField, typeInto }

/** Words a flow never lets `click` press: sending goes through the app's own tools. */
export const REFUSE = {
  hunt: '\\b(submit|apply|send|post|connect|follow|message)\\b',
  apply: '\\b(submit|send|post|connect|follow|message)\\b',
  connect: '\\b(submit|apply|send|post|follow|message)\\b',
  referral: '\\b(submit|apply|send|post|connect|follow)\\b',
} as const

type Point = { x?: number; y?: number; error?: string; refused?: string }
type ReadResult = { url: string; title: string; scope: string; text: string; isCut: boolean; elements: string[] }

export const say = (text: string) => ({ content: [{ type: 'text' as const, text }] })
export const refuse = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true })
type ToolResult = ReturnType<typeof say>

export async function guarded(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work()
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error))
  }
}

/**
 * The resume as a file under the name the user gave it, for uploads and
 * attachments: the app keeps its own copy as resume.pdf, and employers should
 * see the user's file name, not that one. Null when there is no resume.
 */
export function namedResume(ctx: RunContext): string | null {
  if (!existsSync(ctx.resumePath)) return null
  const given = ctx.store.settings.resume()?.fileName ?? ''
  const name = basename(given).replace(/[^\w .()-]/g, '_').trim()
  if (!name || !/\.pdf$/i.test(name)) return ctx.resumePath
  const dir = join(dirname(ctx.resumePath), 'attach')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  copyFileSync(ctx.resumePath, path)
  return path
}

/** The portal a URL belongs to, if any. */
export function portalOf(url: string): Portal | null {
  try {
    const host = new URL(url).hostname
    if (/(^|\.)linkedin\.com$/.test(host)) return 'linkedin'
    if (/(^|\.)(wellfound\.com|angel\.co)$/.test(host)) return 'wellfound'
    if (/(^|\.)instahyre\.com$/.test(host)) return 'instahyre'
    if (/(^|\.)jsgurujobs\.com$/.test(host)) return 'jsgurujobs'
    if (/(^|\.)onlyfrontendjobs\.com$/.test(host)) return 'onlyfrontendjobs'
    if (/(^|\.)workatastartup\.com$/.test(host)) return 'workatastartup'
    if (/(^|\.)weekday\.works$/.test(host)) return 'weekday'
  } catch {
    // not a URL: no portal
  }
  return null
}

/** The site a URL belongs to among those with their own tools: a portal, or Gmail. */
function siteOf(url: string): ToolSite | null {
  try {
    if (new URL(url).hostname === 'mail.google.com') return 'gmail'
  } catch {
    return null
  }
  return portalOf(url)
}

/** Refuses general browsing on a site where the user turned it off. */
async function checkFreeBrowsing(ctx: RunContext, url?: string): Promise<string | null> {
  const where = url ?? (await ctx.chrome.page().catch(() => ({ url: '' }))).url
  const site = siteOf(where)
  if (site && !ctx.portal(site).freeBrowsing) {
    return `Free browsing is off for ${TOOL_SITE_NAMES[site]} in Settings. Use the ${TOOL_SITE_NAMES[site]} tools, or hand the step to the user with hand_to_user.`
  }
  return null
}

/** Reads the tab as text Claude can work from. */
export async function readPage(ctx: RunContext, scope: 'auto' | 'page' = 'auto', maxChars = 6000, maxElements = 150): Promise<string> {
  const page = await ctx.chrome.evaluate<ReadResult>(readScript(scope, maxChars, maxElements))
  return [
    `URL: ${page.url}`,
    `Title: ${page.title}`,
    `Read: the ${page.scope}`,
    '',
    page.text + (page.isCut ? '\n[text cut here; read_page with scope "page" or scroll for more]' : ''),
    ...(maxElements > 0 ? ['', 'Elements:', ...page.elements] : []),
  ].join('\n')
}

type Fact = { label: string; value: string }

/**
 * What a flow hears when an application goes out: where, whether the user
 * pressed the last button, and the form as it was sent. `written` and `facts`
 * are what Claude said it filled, kept for the note when no form could be read.
 */
export type Sent = {
  route: 'easy-apply' | 'company-site' | 'wellfound' | 'instahyre' | 'workatastartup' | 'weekday'
  written: WrittenAnswer[]
  /** The user changed an answer on the form before it went. */
  edited: boolean
  facts: Fact[]
  byUser: boolean
  form: ApplicationForm | null
}

/** What an apply run's tools saw and sent, for the flow to save on the job. */
export type ApplyRecord = {
  written: WrittenAnswer[]
  facts: Fact[]
  sent: Sent | null
  posting: { closed: boolean; route: string; applyUrl: string | null } | null
  /** Documents Claude wrote and uploaded, such as a cover letter: kept with the job's notes. */
  documents: { title: string; text: string }[]
}

/**
 * Shows written answers on the approval card, where the user may edit them,
 * and answers the approved texts, or null when the user declines: for the
 * chat, before it presses a button that sends something on a page.
 */
export async function approveWritten(ctx: RunContext, answers: WrittenAnswer[], facts: Fact[]): Promise<{ texts: WrittenAnswer[]; edited: boolean } | null> {
  if (answers.length === 0) return { texts: answers, edited: false }
  const page = await ctx.chrome.page().catch(() => ({ url: '', title: '' }))
  const reply = await ctx.ask({ kind: 'approve', url: page.url, title: page.title, answers, facts })
  if (reply.kind !== 'approve') return null
  const texts = answers.map((answer, i) => ({ ...answer, text: reply.texts[i] ?? answer.text }))
  return { texts, edited: texts.some((answer, i) => answer.text !== answers[i]?.text) }
}

/** How the last look at a filled application came out. */
export type FormCheck =
  | { go: 'send' }
  /** Something Claude can still set right: then it asks to send again. */
  | { go: 'fix'; text: string }
  /** It does not go: why, for Claude. */
  | { go: 'stop'; text: string }

/** Questions whose answer the app never sends without the user: an ID's number, or an account to pay from. */
const NEVER_SENT = /\b(aadhaa?r|pan (card|no|number)|passport (no|number)|social security|ssn|national id|driver'?s? licen[cs]e (no|number)|bank account|account number|ifsc|iban|swift code|credit card|debit card|card number|cvv)\b/i

const RUN_STOPPED = 'The run was stopped. Finish now without doing anything more.'

/**
 * The last look at a filled application before it goes. The page is read
 * once more: an answer the user set in the app that it lacks, and a required
 * question left empty, go back to Claude. It stops only for what is the
 * user's alone: an ID or bank number they did not fill in themselves, and an
 * answer of theirs the form will not take.
 */
export async function checkForm(ctx: RunContext): Promise<FormCheck> {
  const form = ctx.form
  // Asked to send again after a send: the first did not finish, and whatever changed since counts.
  form?.reopen()
  for (;;) {
    await form?.settle()
    if (ctx.stopped()) return { go: 'stop', text: RUN_STOPPED }
    const back = form?.sendBack() ?? null
    if (back) {
      ctx.log('step', 'Setting the answers you changed')
      return { go: 'fix', text: back }
    }
    const fields = form?.state().fields ?? []
    const secret = fields.find(field => field.by !== 'you' && field.kind !== 'checkbox' && field.value.trim() && (NEVER_SENT.test(field.label) || /^pan\b.{0,12}$/i.test(field.label.trim())))
    if (secret) {
      if (!ctx.away) return { go: 'fix', text: `Never fill in "${secret.label}" yourself: empty it, then call hand_to_user with what "identity".` }
      ctx.away.leave({ reason: 'identity', need: `Asks for "${secret.label.slice(0, 120)}"` })
      ctx.log('warn', 'Not sent: it asks for an ID or bank number')
      return { go: 'stop', text: 'Not sent: the form holds an ID or bank number, which only the user gives. It is noted for them. Finish with outcome "not-applied".' }
    }
    const stuck = fields.find(isPending)
    if (!stuck) break
    // Their own answer would not go in: it never goes out with another in its place.
    const label = stuck.label.slice(0, 120)
    ctx.log('warn', `The form does not take your answer to "${label}"`)
    if (ctx.away) {
      ctx.away.leave({ reason: 'other', need: `Your answer to "${label}" would not go in` })
      return { go: 'stop', text: `Not sent: the form does not take the user's own answer to "${label}". It is noted for them. Finish with outcome "not-applied".` }
    }
    await ctx.chrome.bringToFront()
    const reply = await ctx.ask({ kind: 'handover', reason: `The form does not take your answer to "${label}". Set it in Chrome, then press Continue.`, what: 'other' })
    if (reply.kind !== 'resume') return { go: 'stop', text: 'The user chose not to go on. Leave the form unsent and finish with outcome "not-applied".' }
  }
  const empty = form?.missing() ?? null
  if (empty) return { go: 'fix', text: `These required questions look empty on the page:\n${empty.map(label => `- ${label}`).join('\n')}\nFill each one. If one does hold its answer, leave it.` }
  ctx.log('step', 'Sending it')
  return { go: 'send' }
}

/** Why a submit tool did not send, for Claude, and what to do once it is set right. */
export const fixFirst = (check: Extract<FormCheck, { go: 'fix' }>, tool: string): string => `Not sent yet.\n${check.text}\nThen call ${tool} again.`

/**
 * Types Claude's written answers into their fields ahead of the send. An
 * answer the user set themselves stands, and one the field already holds is
 * not typed twice.
 */
export async function typeWritten(ctx: RunContext, answers: WrittenAnswer[]): Promise<void> {
  const refs = answers.map(answer => answer.ref)
  const fields = ctx.form ? await ctx.form.fieldsOf(refs) : []
  for (const [i, answer] of answers.entries()) {
    const field = fields[i]
    if (field && (field.wanted !== null || sameAnswer(field, field.value, answer.text))) continue
    await typeInto(ctx, answer.ref, answer.text)
  }
  await ctx.form?.markWritten(refs)
}

/** What a flow keeps of an application that went out: the form as it was sent, and what Claude said it filled. */
export function sentNow(ctx: RunContext, route: Sent['route'], byUser: boolean, said: { written: WrittenAnswer[]; facts: Fact[] } = { written: [], facts: [] }): Sent {
  const form = ctx.form?.freeze() ?? null
  return { route, byUser, written: said.written, facts: said.facts, edited: !!form?.fields.some(field => field.wanted !== null), form }
}

const WrittenAnswerSchema = z.object({
  ref: z.number().int().positive().describe('The number of the text field from read_page'),
  label: z.string().describe('The question as the form words it'),
  text: z.string().describe('Your written answer'),
})

/** What a step handed over comes to on the list of jobs left for the user. */
function leftReason(what: string, reason: string): LeftReason {
  if (what === 'captcha') return 'captcha'
  if (what === 'sign-in') return 'account'
  if (what === 'code') return 'code'
  if (what === 'identity') return 'identity'
  return /\b(blank|load|read|canvas|error|broken|respond|open)\b/i.test(reason) ? 'page' : 'other'
}

/**
 * The tools Claude gets on any site. They drive the tab the app follows in
 * its own Chrome, with real mouse and keyboard input. `refusing` is the
 * flow's list of words click never presses.
 */
export function browserTools(
  ctx: RunContext,
  refusing: string,
  options: { submitForm?: boolean; onSent?: (sent: Sent) => void } = {},
): AnyTool[] {
  const tools: AnyTool[] = [
    defineTool(
      'open_page',
      'Open a URL in the Chrome tab and wait for it to load.',
      { url: z.string().describe('The full https URL to open') },
      ({ url }) =>
        guarded(async () => {
          const off = await checkFreeBrowsing(ctx, url)
          if (off) return refuse(off)
          await ctx.chrome.openPage(url)
          const page = await ctx.chrome.page()
          return say(`Opened ${page.url}\nTitle: ${page.title}\nCall read_page to see it.`)
        }),
    ),
    defineTool(
      'read_page',
      'Read the Chrome tab: its URL, title, the text of an open dialog or else the main region, and a numbered list of its links, buttons and fields. Use the numbers with the other tools; read again after the page changes, since the numbers change too. Scope "page" reads the whole page.',
      {
        scope: z.enum(['auto', 'page']).optional().describe('"auto" (default): an open dialog, else the main region; "page": everything'),
        max_chars: z.number().int().min(1000).max(20000).optional().describe('How much text to return, 6000 by default'),
      },
      ({ scope, max_chars }) =>
        guarded(async () => {
          const off = await checkFreeBrowsing(ctx)
          if (off) return refuse(off)
          return say(await readPage(ctx, scope ?? 'auto', max_chars ?? 6000))
        }),
    ),
    defineTool(
      'click',
      'Click element n from the last read_page, as a real mouse click. Anything that would send something (submit, send, post, and in some flows apply or connect) is refused: the app has its own tools for those.',
      { ref: z.number().int().positive().describe('The element number from read_page') },
      ({ ref }) =>
        guarded(async () => {
          const off = await checkFreeBrowsing(ctx)
          if (off) return refuse(off)
          const point = await ctx.chrome.evaluate<Point>(clickScript(ref, refusing))
          if (point.error) return refuse(point.error)
          if (point.refused) return refuse(point.refused)
          if (point.x === undefined || point.y === undefined) return refuse('The element has no position on screen.')
          const at = Date.now()
          await ctx.chrome.clickAt(point.x, point.y)
          await ctx.chrome.settle(800)
          if (await ctx.chrome.blockedSince(at)) {
            return refuse('That click tried to send a form, and the app blocked it. Forms are sent only through the submit tool.')
          }
          return say(`Clicked element ${ref}. Read the page again to see the result.`)
        }),
    ),
    defineTool(
      'type_text',
      'Type text into text field n from the last read_page, replacing what it holds, as real keyboard input.',
      {
        ref: z.number().int().positive().describe('The element number from read_page'),
        text: z.string().describe('What to type'),
      },
      ({ ref, text }) =>
        guarded(async () => {
          const off = await checkFreeBrowsing(ctx)
          if (off) return refuse(off)
          const { isDropdown } = await typeInto(ctx, ref, text)
          return say(isDropdown ? `Typed into element ${ref}, but it is a dropdown: nothing counts until an option is picked. Use choose_option with the answer.` : `Typed into element ${ref}.`)
        }),
    ),
    defineTool(
      'choose_option',
      'Pick an option in dropdown n from the last read_page, by its text. Works on every kind: a select, a styled dropdown, and a field that suggests as you type, such as a city. It opens the list, picks the matching option and checks the field took it. When none matches, it answers what the list offers.',
      {
        ref: z.number().int().positive().describe('The element number from read_page: the select, or the field or button that opens the list'),
        option: z.string().describe('The option text, such as "India +91" or "Bengaluru, Karnataka, India"'),
      },
      ({ ref, option }) =>
        guarded(async () => {
          const off = await checkFreeBrowsing(ctx)
          if (off) return refuse(off)
          return say(`Chose "${await pickOption(ctx, ref, option)}".`)
        }),
    ),
    defineTool(
      'scroll',
      'Scroll the page down or up, to load or reach more of it.',
      { direction: z.enum(['down', 'up']) },
      ({ direction }) =>
        guarded(async () => {
          await ctx.chrome.scroll(direction === 'down' ? 700 : -700)
          return say(`Scrolled ${direction}. Read the page again.`)
        }),
    ),
    defineTool(
      'upload_resume',
      "Upload the user's resume PDF into a file field: element n from read_page, or, without a number, the first file field in the open dialog or main region.",
      { ref: z.number().int().positive().optional().describe('The file field, or the upload button next to it') },
      ({ ref }) =>
        guarded(async () => {
          const resume = namedResume(ctx)
          if (!resume) return refuse('The user has not added a resume in Settings. Hand this step to the user.')
          const found = await ctx.chrome.evaluate<{ error?: string; accept?: string }>(fileInputScript(ref ?? null))
          if (found.error) return refuse(found.error)
          await ctx.chrome.setFiles('[data-jobapp-upload="1"]', [resume])
          await ctx.chrome.settle(1200)
          ctx.log('step', 'Uploaded the resume')
          return say('Uploaded the resume. Read the page again to check it shows.')
        }),
    ),
    defineTool(
      'hand_to_user',
      'Pause and hand the Chrome window to the user for something only they may do: a sign-in, a CAPTCHA, a one-time code, an identity check, a cover letter file, or anything that needs a password, payment details, a government ID or the camera. Say in one sentence what they need to do. Returns when they say they are done; read the page again then.',
      {
        reason: z.string().describe('What the user needs to do, in one sentence'),
        what: z.enum(['captcha', 'sign-in', 'code', 'identity', 'other']).describe('The kind of step'),
      },
      ({ reason, what }) =>
        guarded(async () => {
          if (ctx.away) {
            ctx.away.leave({ reason: leftReason(what, reason), need: reason })
            ctx.log('warn', `Left for you: ${reason}`)
            return refuse(
              what === 'captcha'
                ? 'The user is away. This tab stays open for them just as it is: touch nothing more on it, and finish.'
                : 'The user is away, and this is noted for them. Go on without it if you can; otherwise leave the page as it is and finish.',
            )
          }
          await ctx.chrome.bringToFront()
          ctx.log('warn', `Handed to you: ${reason}`)
          const reply = await ctx.ask({ kind: 'handover', reason, what })
          if (reply.kind !== 'resume') return refuse('The user stopped the run. Finish now without doing anything more.')
          ctx.log('step', 'You resumed')
          return say('The user says they are done. Read the page again before going on.')
        }),
    ),
    defineTool(
      'ask_user',
      'Ask the user for facts the form needs that their saved answers, profile and resume neither state nor settle. Ask every such question at once. Never use this for written answers: write those from the profile and resume and submit them for approval.',
      {
        questions: z
          .array(z.object({ question: z.string().describe('The question as the form asks it'), hint: z.string().describe('What the form expects, such as a whole number') }))
          .min(1)
          .max(8),
        context: z.string().describe('Where the questions come from, such as the form page'),
      },
      ({ questions, context }) =>
        guarded(async () => {
          if (ctx.away) {
            const rest = questions.length - 1
            ctx.away.leave({ reason: 'no-answer', need: `${questions[0]!.question}${rest ? ` (and ${rest} more)` : ''}`, questions })
            ctx.log('warn', `Left for you: ${questions.length === 1 ? 'a question' : `${questions.length} questions`} with no saved answer`)
            return refuse('The user is away, and these questions are noted for them. Never guess an answer about them. Leave the form unsent and finish.')
          }
          ctx.log('warn', `Asked you ${questions.length === 1 ? 'a question' : `${questions.length} questions`}`)
          const reply = await ctx.ask({ kind: 'question', questions, context })
          if (reply.kind !== 'answer') return refuse('The user chose not to answer and not to apply. Leave the form unsent and finish.')
          if (reply.save) {
            questions.forEach((question, i) => {
              const answer = reply.texts[i]?.trim()
              if (answer) ctx.store.settings.saveAnswer(question.question, answer)
            })
            ctx.changed('answers')
          }
          return say(questions.map((question, i) => `${question.question}: ${reply.texts[i] ?? ''}`).join('\n'))
        }),
    ),
  ]

  if (options.submitForm) {
    tools.push(
      defineTool(
        'submit_form',
        "Send a form on a company's career site, once every field is filled. Give the submit button's number, every free-text answer you wrote (field number, the question as worded, your text), and the facts you filled. The app checks the filled form first. If answers the user changed in the app are not on the page, or a required question is empty, this call is refused with what to set first. If it is refused for good, nothing was sent.",
        {
          ref: z.number().int().positive().describe('The number of the submit button from read_page'),
          written_answers: z.array(WrittenAnswerSchema).max(10).describe('Free-text answers you wrote; empty when there are none'),
          facts: z.array(z.object({ label: z.string(), value: z.string() })).max(40).describe('The facts you filled, for the record'),
        },
        ({ ref, written_answers, facts }) =>
          guarded(async () => {
            await typeWritten(ctx, written_answers)
            // A form the browser itself would refuse is never counted as sent.
            const invalid = async (): Promise<string | null> => {
              const lines = await ctx.chrome.evaluate<string[]>(invalidScript(ref), true).catch(() => [])
              return lines.length ? `Not sent: the browser would refuse this form. Fix these, then call submit_form again:\n${lines.map(line => `- ${line}`).join('\n')}` : null
            }
            const before = await invalid()
            if (before) return refuse(before)
            const check = await checkForm(ctx)
            if (check.go === 'fix') return refuse(fixFirst(check, 'submit_form'))
            if (check.go === 'stop') return refuse(check.text)
            // What the user changed meanwhile may have emptied something required.
            const after = await invalid()
            if (after) return refuse(after)
            if (ctx.stopped()) return refuse(RUN_STOPPED)
            if (ctx.helpers) ctx.helpers.mailSince = Date.now()
            await ctx.chrome.allowSubmit()
            await pressRef(ctx, ref)
            await ctx.chrome.settle()
            options.onSent?.(sentNow(ctx, 'company-site', false, { written: written_answers, facts }))
            ctx.log('good', 'Submitted the form')
            const page = await ctx.chrome.page()
            const next = ctx.helpers
              ? ' If the page asks for a code from an email, use email_code and submit again. If it shows errors, fix them and submit again. If it still shows the form and nothing you can fix, it did not go: finish with "not-applied".'
              : ''
            return say(`Submitted. Now at ${page.url} (${page.title}). Read the page to confirm it went through.${next}`)
          }),
      ),
    )
  }

  return tools
}
