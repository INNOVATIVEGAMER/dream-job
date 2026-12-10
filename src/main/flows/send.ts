import { basename } from 'node:path'

import { z } from 'zod'

import type { FundedMessageRow } from '../../shared/funded'
import type { Company } from '../../shared/types'
import { browserTools, guarded, namedResume, refuse, REFUSE, say } from '../browser/tools'
import type { Store } from '../db/store'
import { markSite, sleep, waitFor } from '../portals/common'
import { closeSentBox, linkedinNetworkTools, sendLinkedInMessage } from '../portals/linkedin-network'
import { defineTool } from '../runs/engine'
import type { AnyTool, FlowSpec, RunContext } from '../runs/engine'

/*
 * Sending what the user approved. Gmail's part, as its compose window works:
 * - /mail/u/0/?view=cm&fs=1&to=..&su=..&body=.. opens a compose window on a
 *   page of its own, with the address, subject and message filled in.
 * - The subject is input[name="subjectbox"], the message a contenteditable
 *   labelled "Message Body", each recipient a chip carrying its address, and
 *   the file field input[type="file"][name="Filedata"].
 * - Send is the button whose tooltip starts with "Send". Once it goes, the
 *   page says "Your message has been sent".
 * The app fills the email in, reads it back against what the user approved,
 * and only then sends. With Send from Gmail off, the press is the user's.
 */

const Output = z.object({ summary: z.string().describe('One line on what went and what did not') })
type Answer = z.infer<typeof Output>

const SIGNED_OUT = `(/accounts\\.google\\.com/.test(location.host) || !!document.querySelector('a[href*="ServiceLogin"]'))`

type Compose = {
  found: boolean
  subject: string
  body: string
  to: string[]
  toText: string
  send: { x: number; y: number } | null
  sent: boolean
  signedOut: boolean
}

export const COMPOSE_SCRIPT = String.raw`(() => {
  const shown = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const subject = document.querySelector('input[name="subjectbox"]');
  const body = document.querySelector('div[aria-label="Message Body"], div[role="textbox"][contenteditable="true"], div.editable[contenteditable="true"]');
  const form = (subject && subject.closest('form')) || document.body;
  const to = [...form.querySelectorAll('[email], [data-hovercard-id]')].map(e => (e.getAttribute('email') || e.getAttribute('data-hovercard-id') || '').toLowerCase()).filter(a => a.includes('@'));
  const field = form.querySelector('textarea[name="to"], input[name="to"], input[aria-label*="recipient" i]');
  const label = b => (b.getAttribute('data-tooltip') || b.getAttribute('aria-label') || b.innerText || '').trim();
  const send = [...document.querySelectorAll('div[role="button"], button')].filter(shown).find(b => /^send\b/i.test(label(b)) && !/schedule|options|more/i.test(label(b)));
  const box = send ? send.getBoundingClientRect() : null;
  const text = document.body ? document.body.innerText : '';
  return {
    found: !!(subject && body),
    subject: subject ? subject.value : '',
    body: body ? body.innerText : '',
    to: [...new Set(to)],
    toText: field ? (field.value || '') : '',
    send: box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null,
    sent: /your message has been sent|message sent/i.test(text.slice(0, 4000)),
    signedOut: ${SIGNED_OUT},
  };
})()`

/** A message's words line by line, as the compose window and the approved text should agree on them. */
const linesOf = (text: string): string[] =>
  text
    .replace(/ /g, ' ')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

const composeUrl = (to: string, subject: string, body: string): string =>
  `https://mail.google.com/mail/u/0/?${new URLSearchParams({ view: 'cm', fs: '1', tf: '1', to, su: subject, body }).toString()}`

/** The wait between two emails, so they don't leave like a batch. */
const GAP_MS: [number, number] = [90_000, 180_000]

type Tally = { emails: number; requests: number; messages: number; lastEmailAt: number }

/** What the send run does with one message, as its list says it. */
type Step = { message: FundedMessageRow; tool: 'gmail_send_email' | 'linkedin_send_request' | 'linkedin_send_message' }

/**
 * What the next send run would send, in order: approved emails, approved
 * LinkedIn messages (a request first, unless they are connected), and
 * messages whose request was accepted since.
 */
export function sendSteps(store: Store): Step[] {
  const steps: Step[] = []
  for (const message of store.funded.approved()) {
    if (message.channel === 'email') steps.push({ message, tool: 'gmail_send_email' })
    else steps.push({ message, tool: isConnected(store, message) ? 'linkedin_send_message' : 'linkedin_send_request' })
  }
  for (const message of store.funded.awaiting()) {
    if (message.state === 'requested' && isConnected(store, message)) steps.push({ message, tool: 'linkedin_send_message' })
  }
  return steps
}

function isConnected(store: Store, message: FundedMessageRow): boolean {
  const known = message.linkedinUrl ? store.people.byProfile(message.linkedinUrl) : null
  return known?.state === 'connected'
}

function sendTools(ctx: RunContext, tally: Tally): AnyTool[] {
  const { store } = ctx
  const messageId = z.number().int().positive().describe('The message\'s id from the list')

  /** The message behind an id, when it is still waiting to go by this tool. */
  const waiting = (id: number, channel: 'email' | 'linkedin', states: string[]): FundedMessageRow | string => {
    const message = store.funded.message(id)
    if (!message) return `There is no message ${id}.`
    if (message.channel !== channel) return `Message ${id} goes by ${message.channel}, not ${channel}.`
    if (!states.includes(message.state)) return `Message ${id} is ${message.state}: nothing to send.`
    return message
  }

  /** Waits out the gap since the last email, a second at a time, so a stopped run sends nothing more. */
  const gap = async (): Promise<boolean> => {
    if (!tally.lastEmailAt) return true
    const until = tally.lastEmailAt + GAP_MS[0] + Math.random() * (GAP_MS[1] - GAP_MS[0])
    if (until > Date.now()) ctx.log('step', `Waiting ${Math.ceil((until - Date.now()) / 60_000)} min before the next email`)
    while (Date.now() < until) {
      if (ctx.stopped()) return false
      await sleep(1000)
    }
    return !ctx.stopped()
  }

  return [
    defineTool(
      'gmail_send_email',
      'Send one approved email from the user\'s Gmail, by its id from the list. The app fills in the address, the subject and the message word for word, attaches the resume when the user asked for it, checks all of it against what they approved, and sends. You write nothing.',
      { message_id: messageId },
      ({ message_id }) =>
        guarded(async () => {
          const message = waiting(message_id, 'email', ['approved'])
          if (typeof message === 'string') return refuse(message)
          const settings = store.settings.funded()
          if (!ctx.portal('gmail').enabled) return refuse('Gmail is turned off in Settings. Finish now.')
          if (!message.to) return refuse(`The email to ${message.person} has no address. Skipped.`)
          if (store.funded.sentToday() >= settings.perDay) return refuse(`Today's ${settings.perDay} emails have gone. The rest stay approved for tomorrow: send no more emails in this run.`)
          const resume = settings.attachResume ? namedResume(ctx) : null
          if (settings.attachResume && !resume) return refuse('The email attaches the resume, and there is none in Settings. Finish now.')
          // Sent by the app, emails leave a few minutes apart. Handed over, the pace is the user's.
          if (settings.sendFromGmail && !(await gap())) return refuse('The user stopped the run. Finish now without doing anything more.')

          await ctx.chrome.openPage(composeUrl(message.to, message.subject, message.body))
          await waitFor(ctx, `document.querySelector('input[name="subjectbox"]') || ${SIGNED_OUT}`, 20_000)
          await sleep(1200)
          let compose = await ctx.chrome.evaluate<Compose>(COMPOSE_SCRIPT)
          if (compose.signedOut) {
            markSite(ctx, 'google', 'signed-out')
            return refuse('Gmail is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then send it again.')
          }
          markSite(ctx, 'google', 'signed-in')
          if (!compose.found) return refuse(`Gmail did not open a compose window for the email to ${message.person}. Nothing was sent. Skipped.`)

          // Held to what the user approved: the address, the subject, and every line of the message. A Gmail signature under it is the user's own.
          const address = message.to.toLowerCase()
          const wanted = linesOf(message.body)
          const holds = (seen: Compose): string | null =>
            !(seen.to.includes(address) || seen.toText.toLowerCase().includes(address))
              ? 'the address'
              : seen.subject.trim() !== message.subject.trim()
                ? 'the subject'
                : JSON.stringify(linesOf(seen.body).slice(0, wanted.length)) !== JSON.stringify(wanted)
                  ? 'the message'
                  : null
          const off = holds(compose)
          if (off && settings.sendFromGmail) return refuse(`Gmail's compose window did not hold ${off} as approved, so nothing was sent. It is left open in Chrome, unsent. Skipped.`)

          if (resume) {
            const name = basename(resume)
            await ctx.chrome.setFilesAt(`document.querySelector('input[type="file"][name="Filedata"]') || document.querySelector('input[type="file"]')`, [resume])
            const shownAs = [name, name.slice(0, 15)].map(text => JSON.stringify(text)).join(', ')
            if (!(await waitFor(ctx, `[${shownAs}].some(part => document.body.innerText.includes(part))`, 30_000))) {
              return refuse('The resume did not attach, so nothing was sent. The email is left open in Chrome, unsent. Skipped.')
            }
            // The upload finishes a moment after its name shows.
            await sleep(2500)
          }

          if (!settings.sendFromGmail) {
            await ctx.chrome.bringToFront()
            ctx.log('warn', `Send from Gmail is off in Settings: the email to ${message.person} is yours to send`)
            const reply = await ctx.ask({
              kind: 'tool-off',
              portal: 'gmail',
              tool: 'Sending',
              steps: [`Chrome shows your email to ${message.person} at ${message.company}, filled in${resume ? ' with your resume attached' : ''}.`, 'Read it and press Send in Gmail, then come back here.'],
            })
            if (reply.kind === 'cancel') return refuse('The user stopped the run. Finish now without doing anything more.')
            const after = await ctx.chrome.evaluate<Compose>(COMPOSE_SCRIPT).catch(() => null)
            const stillOpen = !!after && after.found && !after.sent
            if (stillOpen || !(reply.kind === 'resume' || (reply.kind === 'choose' && reply.option === 'done'))) {
              return refuse(`The email to ${message.person} was not sent${stillOpen ? ': it is still open in Gmail' : ''}. It stays approved. Go on to the next.`)
            }
          } else {
            compose = await ctx.chrome.evaluate<Compose>(COMPOSE_SCRIPT)
            const changed = holds(compose)
            if (changed || !compose.send) return refuse(`${changed ? `Gmail's compose window no longer held ${changed} as approved` : 'Send was not ready'}, so nothing was sent. It is left open in Chrome, unsent. Skipped.`)
            if (ctx.stopped()) return refuse('The user stopped the run. Finish now without doing anything more.')
            await ctx.chrome.allowSubmit()
            await ctx.chrome.clickAt(compose.send.x, compose.send.y)
            const went = await waitFor(ctx, `/your message has been sent|message sent/i.test(document.body.innerText.slice(0, 4000)) || !document.querySelector('input[name="subjectbox"]')`, 25_000)
            if (!went) return refuse(`Gmail did not show the email to ${message.person} as sent. Check Chrome before trying again: it may have gone.`)
          }

          store.transaction(() => store.funded.markOut(message.id, 'sent', ctx.runId))
          tally.emails++
          tally.lastEmailAt = Date.now()
          ctx.count('emails')
          ctx.changed('funded')
          ctx.log('good', `${message.company}: sent to ${message.person}`)
          return say(`Sent to ${message.person}.`)
        }),
    ),
    defineTool(
      'linkedin_send_request',
      'For someone with no email: send them a blank LinkedIn connection request, never with a note. The message the user approved goes once they accept. If they are already a connection, the message goes now.',
      { message_id: messageId },
      ({ message_id }) =>
        guarded(async () => {
          const message = waiting(message_id, 'linkedin', ['approved'])
          if (typeof message === 'string') return refuse(message)
          const person = store.funded.person(message.personId)
          const company = store.companies.get(message.companyId)
          if (!person?.linkedinUrl || !company) return refuse(`${message.person} has no LinkedIn profile saved. Skipped.`)
          const request = requestTool(ctx, company)
          const result = await request.handler({ profile: person.linkedinUrl, name: person.name, headline: person.title }, undefined)
          const text = result.content.map(part => (part.type === 'text' ? part.text : '')).join(' ')
          const known = store.people.byProfile(person.linkedinUrl)
          if (!known) return refuse(text || `The request to ${person.name} did not go. Skipped.`)
          store.funded.linkPerson(person.id, known.id)
          if (known.state === 'connected') return say(`${person.name} is already a connection. Call linkedin_send_message with message ${message.id} now.`)
          store.transaction(() => store.funded.markOut(message.id, 'requested', ctx.runId))
          tally.requests++
          ctx.count('requests')
          ctx.changed('funded', 'people')
          ctx.log('good', `${message.company}: connection request sent to ${person.name}`)
          return say(`Request sent to ${person.name}. Their message goes once they accept.`)
        }),
    ),
    defineTool(
      'linkedin_send_message',
      'Send the message the user approved to someone who is now a LinkedIn connection, by its id from the list. The app types it word for word, attaches the resume when the user asked for it, and sends. You write nothing.',
      { message_id: messageId },
      ({ message_id }) =>
        guarded(async () => {
          const message = waiting(message_id, 'linkedin', ['approved', 'requested'])
          if (typeof message === 'string') return refuse(message)
          if (!ctx.portal('linkedin').enabled) return refuse('LinkedIn is turned off in Settings. Finish now.')
          const person = store.funded.person(message.personId)
          if (!person?.linkedinUrl) return refuse(`${message.person} has no LinkedIn profile saved. Skipped.`)
          const settings = store.settings.funded()
          const resume = settings.attachResume ? namedResume(ctx) : null
          if (ctx.stopped()) return refuse('The user stopped the run. Finish now without doing anything more.')
          const problem = await sendLinkedInMessage(ctx, { name: person.name, profileUrl: person.linkedinUrl }, message.body, resume)
          if (problem) return refuse(problem)
          store.transaction(() => store.funded.markOut(message.id, 'sent', ctx.runId))
          tally.messages++
          ctx.count('messages')
          ctx.changed('funded', 'people')
          ctx.log('good', `${message.company}: LinkedIn message sent to ${person.name}`)
          await closeSentBox(ctx)
          return say(`Sent to ${person.name}.`)
        }),
    ),
  ]
}

/** LinkedIn's blank-request tool for one company: the one the referral track uses, limits and hand-over included. */
function requestTool(ctx: RunContext, company: Company): AnyTool {
  const tool = linkedinNetworkTools(ctx, { connect: company }).find(one => one.name === 'linkedin_send_blank_request')
  if (!tool) throw new Error('LinkedIn\'s request tool is missing.')
  return tool
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/**
 * Sends what the user approved, one message after another in one tab, so
 * nothing leaves from several tabs at once. Claude only goes down the list:
 * the app fills in, checks and sends each one.
 */
export function sendSpec(store: Store, steps: Step[]): FlowSpec<Answer> {
  const tally: Tally = { emails: 0, requests: 0, messages: 0, lastEmailAt: 0 }
  const settings = store.settings.funded()
  const emails = steps.filter(step => step.tool === 'gmail_send_email').length
  const left = Math.max(0, settings.perDay - store.funded.sentToday())
  return {
    flow: 'send',
    title: 'Send emails',
    subtitle: `${plural(steps.length, 'person', 'people')} at ${plural(new Set(steps.map(step => step.message.companyId)).size, 'startup')}`,
    portal: null,
    playbooks: [],
    system: [
      'This run sends the messages the user approved to people at startups that just raised money.',
      'Go down the list below in order, calling the tool named for each message, one at a time. You write nothing: the app fills in the approved wording itself, checks it, and sends.',
      `Emails leave a few minutes apart, and at most ${settings.perDay} go in a day: ${left} more today. When gmail_send_email says the day's number is reached, send no more emails, and carry on with any LinkedIn messages.`,
      settings.sendFromGmail ? '' : 'Send from Gmail is off, so each email is filled in and handed to the user to send: that is expected.',
      'If a send is refused, go on to the next. If Gmail or LinkedIn is signed out, hand_to_user, then send that one again. If LinkedIn says the invitation limit is reached, send no more requests.',
      '',
      'message id | startup | person | tool',
      ...steps.map(step => `${step.message.id} | ${step.message.company} | ${step.message.person} | ${step.tool}`),
    ]
      .filter(Boolean)
      .join('\n'),
    prompt: 'Send the approved messages.',
    tools: ctx => [...sendTools(ctx, tally), ...browserTools(ctx, REFUSE.referral).filter(tool => tool.name === 'hand_to_user')],
    output: Output,
    finish: answer => {
      const parts = [
        tally.emails || emails ? `${plural(tally.emails, 'email')} sent` : '',
        tally.requests ? `${plural(tally.requests, 'connection request')} sent` : '',
        tally.messages ? `${plural(tally.messages, 'LinkedIn message')} sent` : '',
      ].filter(Boolean)
      return `${parts.join(', ') || 'Nothing sent'}. ${answer.summary}`
    },
    maxTurns: 30 + steps.length * 8,
  }
}
