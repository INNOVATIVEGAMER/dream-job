import { z } from 'zod'

import { portalOf } from '../../shared/links'
import { codeIn, isSiteMail, linkIn, resetLinkIn, rootOf } from '../../shared/mail-code'
import type { Job, LoginKind } from '../../shared/types'
import type { AnyTool, Helpers, RunContext } from '../runs/engine'
import { defineTool } from '../runs/engine'
import { emailLink, gmailSearch, LIST_SCRIPT, READ_LINKS_SCRIPT, READ_SCRIPT } from '../portals/gmail'
import type { PageDriver } from './chrome'
import { accountFormScript, codeFieldScript, codeHeldScript, googleStepScript, loginPageScript, passwordFieldScript, pointScript, resetFormScript } from './page-scripts'
import type { LoginPage } from './page-scripts'
import { guarded, refuse, say } from './tools'

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

type Point = { x?: number; y?: number; error?: string }

/** Sites whose accounts are the user's own: nothing here ever signs in to them, or gives one a password. */
const OWN_ACCOUNTS = /(^|\.)(google|gmail|youtube|linkedin|microsoft|microsoftonline|live|office|outlook|apple|icloud|facebook|instagram|github|gitlab|twitter|x|amazon|paypal)\.(com|co\.in|in)$/i

/** The careers site the tab shows, when the app may have an account there: its host, or why not. */
async function siteOf(chrome: PageDriver): Promise<{ host: string } | { why: string }> {
  const { url } = await chrome.page()
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { why: 'There is no site open.' }
  }
  if (parsed.protocol !== 'https:') return { why: 'This page is not secure (https), so no account is made here.' }
  if (portalOf(url) || OWN_ACCOUNTS.test(parsed.hostname)) return { why: "This account is the user's own: the app never signs in to it. Call hand_to_user with what \"sign-in\"." }
  return { host: parsed.hostname }
}

/**
 * Types a code into field `ref`, or a character to a box when it goes in
 * boxes, and checks the page kept all of it. Answers what is wrong, or null.
 */
export async function typeCode(page: Pick<PageDriver, 'evaluate' | 'insertText'>, ref: number, code: string, pauseMs = 300): Promise<string | null> {
  const field = await page.evaluate<{ boxes?: number; error?: string }>(codeFieldScript(ref, 0))
  if (field.error) return field.error
  if ((field.boxes ?? 1) > 1) {
    for (const [i, letter] of [...code].entries()) {
      const box = await page.evaluate<{ error?: string }>(codeFieldScript(ref, i))
      if (box.error) return box.error
      await page.insertText(letter)
    }
  } else await page.insertText(code)
  await sleep(pauseMs)
  const held = await page.evaluate<number>(codeHeldScript(ref))
  return held >= code.length ? null : `The page kept ${held} of the code's ${code.length} characters.`
}

/** More than who the user is: a Google sign-in that asks for any of this is not granted. */
const ASKS_FOR_MORE = /\b(see|view|read|edit|create|change|delete|download|send|manage|compose|access)\b[^.\n]{0,80}\b(gmail|emails\b|email messages|drive|files|calendars?|contacts|photos|youtube|docs|sheets)\b/i

/**
 * Follows Google's own pages for the user's account: picks it, agrees to
 * share who they are, and stops at anything else. Answers null once the site
 * has them, or why not.
 */
export async function throughGoogle(page: Pick<PageDriver, 'evaluate' | 'clickAt'>, email: string, isPopup: boolean, pauseMs = 1500): Promise<string | null> {
  let wasThere = false
  let isBack = false
  for (let step = 0; step < 12; step++) {
    await sleep(pauseMs)
    let seen: { host: string; kind: string; text: string; x?: number; y?: number }
    try {
      seen = await page.evaluate(googleStepScript(email), true)
    } catch {
      // The window closed itself: Google is done with it. A page of the site's own is loading otherwise.
      if (isPopup) return wasThere ? null : 'The Google window closed before it showed anything.'
      continue
    }
    if (!/(^|\.)google\.com$/.test(seen.host)) {
      // Before Google: a window opens blank, then loads. After it: the page is the site's again, or its window is about to close itself.
      if (wasThere && !isPopup) return null
      isBack = wasThere
      continue
    }
    wasThere = true
    isBack = false
    if (seen.kind === 'loading') continue
    if (seen.kind === 'password') return 'Google asks for a password.'
    if (seen.kind === 'other' || seen.x === undefined || seen.y === undefined) return `Google shows something only the user can answer: "${seen.text.slice(0, 120)}".`
    if (seen.kind === 'consent' && ASKS_FOR_MORE.test(seen.text)) return 'The site asks Google for more than who the user is, so it was not allowed.'
    await page.clickAt(seen.x, seen.y)
  }
  return isBack ? null : wasThere ? 'Google did not finish signing in.' : 'Google did not open.'
}

type Row = { threadId: string; fromName: string; fromEmail: string; subject: string; date: string }
type Mail = { messages: { text: string; date: string }[]; signedOut: boolean }

/** How long a site's email may take. */
const MAIL_MS = 90_000

const parseDate = (text: string): number => Date.parse(text.replace(/[\u202f\u00a0]/g, ' ').replace(/^\w{3}, /, ''))

/**
 * Looks in Gmail for the email this site just sent: only one from the site or
 * the company, about signing in or a code, that came after the session last
 * sent something. `isReset`: the one with a new password's link or code, once
 * the app has asked for it. Nothing else in the mailbox is opened, and none of it is told.
 */
async function findMail(helpers: Helpers, host: string, company: string, since: number, isReset: boolean): Promise<{ text: string; links: { text: string; href: string }[] } | string> {
  const tab = await helpers.openTab()
  /** Opened, and not the one: such as another company's on the same system. */
  const others = new Set<string>()
  try {
    const deadline = Date.now() + MAIL_MS
    // Gmail shows an email's minute, not its second.
    const from = Math.floor(since / 60_000) * 60_000
    for (;;) {
      await tab.openPage(gmailSearch('newer_than:1d in:anywhere'))
      await sleep(2500)
      const list = await tab.evaluate<{ rows: Row[]; signedOut: boolean }>(LIST_SCRIPT)
      if (list.signedOut) return 'Gmail is signed out.'
      const keyOf = (row: Row): string => `${row.threadId} ${row.date}`
      const rows = list.rows.slice(0, 15).filter(one => !others.has(keyOf(one)) && isSiteMail(one, host, company, isReset) && parseDate(one.date) >= from)
      for (const row of rows) {
        await tab.openPage(emailLink(row.threadId))
        await sleep(2500)
        const mail = await tab.evaluate<Mail>(READ_SCRIPT)
        const links = await tab.evaluate<{ text: string; href: string }[]>(READ_LINKS_SCRIPT)
        const text = mail.messages[mail.messages.length - 1]?.text ?? ''
        if (!text) continue
        if (!isReset || resetLinkIn(links, host) || (!links.length && codeIn(text))) return { text: `${row.subject}\n${text}`, links }
        others.add(keyOf(row))
      }
      if (Date.now() >= deadline) return `No email from ${host} came within ${MAIL_MS / 1000} seconds.`
      await sleep(8000)
    }
  } finally {
    await tab.close().catch(() => undefined)
  }
}

/** How the session got into a site: `isNew` when the account was made just now. */
export type LoginSeen = { host: string; how: LoginKind; email: string | null; isNew: boolean }

/** One mailbox: sessions that wait for a code take turns, so none reads another's. */
let mailTurn: Promise<unknown> = Promise.resolve()

/** When each site was last asked for a new password: once a day, so a site that will not have it is not asked over and over. */
const resets = new Map<string, number>()
const RESET_AGAIN_MS = 24 * 60 * 60 * 1000

/** How to get into an account the user has there, whose password the app does not know. */
const RESET_HOW = 'The user has an account there with another password, so get a new one: click the site\'s "Forgot password" link, type the email, and press its button with reset_password.'

/** How long a site may take over a password before the page is read as it stands. */
const LOGIN_MS = 8000

/** What came of a password: the site let the user in, does not take it, waits for them to open an email, or none of these shows. */
type LoginResult = { came: 'in' | 'mail' | 'refused' | 'unclear'; page: LoginPage }

/** Reads what a page makes of a password just sent. `before` is what it said was wrong until then, which may still stand while it works. */
async function readLogin(page: Pick<PageDriver, 'evaluate'>, before = ''): Promise<LoginResult> {
  const deadline = Date.now() + LOGIN_MS
  let isIn = false
  let last: LoginPage | null = null
  for (;;) {
    // Between two pages there is nothing to read.
    const seen = await page.evaluate<LoginPage>(loginPageScript).catch(() => null)
    if (seen?.isReady) {
      last = seen
      if (seen.error && seen.asks && seen.error !== before) return { came: 'refused', page: seen }
      // Gone twice over: not a page between two others.
      if (!seen.asks && !seen.error && isIn) return { came: seen.waitsForMail ? 'mail' : 'in', page: seen }
      isIn = !seen.asks
    }
    if (Date.now() >= deadline) return { came: last?.error ? 'refused' : 'unclear', page: last ?? { isReady: false, asks: false, error: '', isTaken: false, waitsForMail: false, hasCaptcha: false, offersSignIn: false } }
    await sleep(900)
  }
}

/**
 * Signing in on a company's careers site for the user: with their
 * Google account where the site offers it, or with an account of the site's
 * own that the app makes. Where they have one already, the app asks the site
 * for a new password. The app types the password and any emailed code; Claude
 * sees neither. The user's own accounts, such as Google or LinkedIn, are never
 * signed in to. `onLogin` hears each way in, once the site has let it in.
 */
export function accountTools(ctx: RunContext, helpers: Helpers, job: Job, onLogin: (login: LoginSeen) => void): AnyTool[] {
  const { store } = ctx
  const email = store.settings.ownEmail()
  const noEmail = 'The user has no email address in their saved form answers. Call hand_to_user with what "sign-in".'
  /** The password typed last, until it shows whether the site took it. */
  let typed: { host: string; purpose: 'sign-in' | 'sign-up' | 'reset' } | null = null
  /** The new password asked for: where its account is, whether the emailed link or code was used, and whether the password was made. */
  let reset: { host: string; isOpen: boolean; isMade: boolean } | null = null
  /** How often a password was sent to each site to sign in: a few wrong ones lock an account. */
  const tries = new Map<string, number>()

  /** The site let the user in: from now on the account counts as one. */
  const letIn = (host: string): void => {
    const account = store.accounts.byHost(host)
    typed = null
    if (!account) return
    store.accounts.works(host)
    onLogin({ host, how: account.how, email: account.email, isNew: account.state !== 'works' })
    ctx.log('good', `Signed in to ${host}`)
    ctx.changed('sites')
  }

  return [
    defineTool(
      'google_sign_in',
      `Sign in on a company's careers site with the user's Google account: give the number of its "Continue with Google" or "Sign in with Google" button. The app picks the account and agrees to share the user's name and email, nothing more. Try this first where a site offers it.`,
      { ref: z.number().int().positive().describe('The number of the Google button from read_page') },
      ({ ref }) =>
        guarded(async () => {
          if (!email) return refuse(noEmail)
          const site = await siteOf(ctx.chrome)
          if ('why' in site) return refuse(site.why)
          const words = await ctx.chrome.evaluate<string>(`(() => { const e = document.querySelector('[data-jobapp-ref="${ref}"]'); return e ? ((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('title') || '')).trim() : ''; })()`)
          if (!/google/i.test(words)) return refuse(`Element ${ref} is not a Google sign-in button.`)
          const point = await ctx.chrome.evaluate<Point>(pointScript(ref))
          if (point.error || point.x === undefined || point.y === undefined) return refuse(point.error ?? 'The button has no position on screen.')
          await ctx.chrome.clickAt(point.x, point.y)
          const popup = await helpers.popup()
          const problem = await throughGoogle(popup ?? ctx.chrome, email, !!popup).finally(() => popup?.close().catch(() => undefined))
          await ctx.chrome.settle()
          if (problem) return refuse(`${problem} Use the site's own sign-up with account_password if it has one; otherwise call hand_to_user with what "sign-in".`)
          const known = store.accounts.byHost(site.host)
          const isNew = !known || known.state === 'refused'
          store.accounts.save({ host: site.host, email, how: 'google', secret: null })
          onLogin({ host: site.host, how: 'google', email, isNew })
          ctx.changed('sites')
          ctx.log('good', `Signed in to ${site.host} with Google`)
          return say('Google is done. Read the page to see whether the site signed the user in.')
        }),
    ),
    defineTool(
      'account_password',
      `Type the password of the app's own account on this careers site into its password fields. The app makes and keeps the password; you never see it. For a sign-up or a new password give both the password and the confirm field. Fill the email (${email ?? 'none saved'}) and name yourself with type_text, tick the terms, then press the button with account_submit.`,
      {
        refs: z.array(z.number().int().positive()).min(1).max(2).describe('The numbers of the password field, and the confirm-password field on a sign-up or for a new password'),
        purpose: z.enum(['sign-up', 'sign-in', 'new-password']).describe('new-password: on the page that a reset email led to'),
      },
      ({ refs, purpose }) =>
        guarded(async () => {
          if (!email) return refuse(noEmail)
          const site = await siteOf(ctx.chrome)
          if ('why' in site) return refuse(site.why)
          const known = store.accounts.byHost(site.host)
          let host = site.host
          let password: string | null
          if (purpose === 'new-password') {
            if (!reset?.isOpen || rootOf(site.host) !== rootOf(reset.host)) return refuse('A new password is only typed on the page a reset email led to: reset_password first, then email_code.')
            host = reset.host
            // Typed again after the page complained: the same one.
            password = helpers.vault.passwordFor(host, email, reset.isMade ? 'sign-in' : 'reset')
            if (password && !reset.isMade) ctx.log('step', `Made a new password for your account on ${host}`)
            reset.isMade ||= !!password
          } else {
            if (known?.state === 'refused') return refuse(`${host} does not take the app's password. ${RESET_HOW}`)
            if (purpose === 'sign-in' && (tries.get(host) ?? 0) >= 2) return refuse(`The password was tried twice on ${host}, and once more may lock the account. ${RESET_HOW}`)
            password = helpers.vault.passwordFor(host, email, purpose)
            if (!password && purpose === 'sign-in') return refuse(`The app has no password for ${host}. Sign up instead. If the user applied here before, or the site says they have an account: ${RESET_HOW}`)
            if (password && purpose === 'sign-up' && !known?.secret) ctx.log('step', `Made a password for an account on ${host}`)
          }
          if (!password) return refuse('The keychain is not open, so no password can be kept. Call hand_to_user with what "sign-in".')
          for (const ref of refs) {
            const field = await ctx.chrome.evaluate<{ error?: string }>(passwordFieldScript(ref))
            if (field.error) return refuse(field.error)
            await ctx.chrome.insertText(password)
          }
          typed = { host, purpose: purpose === 'new-password' ? 'reset' : purpose }
          return say('Typed the password.')
        }),
    ),
    defineTool(
      'account_submit',
      'Press the button that signs in, signs up, or sends a code on a careers site: element n from read_page. Only on a form for an account: an application is sent with submit_form alone.',
      { ref: z.number().int().positive() },
      ({ ref }) =>
        guarded(async () => {
          const site = await siteOf(ctx.chrome)
          if ('why' in site) return refuse(site.why)
          const button = await ctx.chrome.evaluate<Point>(accountFormScript(ref))
          if (button.error || button.x === undefined || button.y === undefined) return refuse(button.error ?? 'The button has no position on screen.')
          if (ctx.stopped()) return refuse('The run was stopped. Finish now without doing anything more.')
          const sent = typed
          const before = sent ? (await ctx.chrome.evaluate<LoginPage>(loginPageScript)).error : ''
          helpers.mailSince = Date.now()
          await ctx.chrome.allowSubmit()
          await ctx.chrome.clickAt(button.x, button.y)
          await ctx.chrome.settle()
          if (sent?.purpose === 'sign-in') tries.set(sent.host, (tries.get(sent.host) ?? 0) + 1)
          const result = sent ? await readLogin(ctx.chrome, before) : null
          const at = `Pressed. Now at ${(await ctx.chrome.page()).url}.`
          if (!sent || !result) return say(`${at} Read the page. If it asks for a code or says to confirm the email, use email_code.`)
          const { came, page } = result
          if (came === 'mail') return say(`${at} It speaks of an email: read the page, and use email_code for the code or link.`)
          if (sent.purpose === 'reset') {
            // A page that says it is done, and one that let the user in, both ask for no password: only the second has no way to sign in.
            if (came === 'in' && !page.offersSignIn) letIn(sent.host)
            return say(`${at} Read the page. If it took the new password and is not signed in yet, sign in with account_password, purpose "sign-in".${page.error ? ` It says: "${page.error}".` : ''}`)
          }
          if (came === 'in') {
            letIn(sent.host)
            return say(`${at} The site no longer asks for a password. Read the page and go on.`)
          }
          if (came === 'refused' && (sent.purpose === 'sign-in' || page.isTaken)) {
            typed = null
            store.accounts.refuse(sent.host)
            ctx.log('warn', `${sent.host} did not take the app's password`)
            ctx.changed('sites')
            return say(`${at} The site says: "${page.error}". Do not send that password again. ${RESET_HOW}`)
          }
          return say(
            `${at}${page.asks ? ' It still asks for a password.' : ''}${page.error ? ` It says: "${page.error}".` : ''} Read the page. ${
              page.hasCaptcha
                ? 'It shows a CAPTCHA: call hand_to_user with what "captcha".'
                : sent.purpose === 'sign-up'
                  ? 'If a field is wrong, set it right and press again. If it went back to signing in and says nothing, sign in with account_password, purpose "sign-in": when that is not taken either, the user already has an account.'
                  : `If it does not take the password: ${RESET_HOW}`
            }`,
          )
        }),
    ),
    defineTool(
      'reset_password',
      `Ask a careers site for a new password to an account the user already has there: press the button on its "Forgot password" page, element n from read_page, with ${email ?? 'their email'} typed in the field first. Only when the site did not take the app's password, or says they have an account. Then email_code opens the link it emails (or types the code), account_password with purpose "new-password" fills both fields, and account_submit saves it. Once per site.`,
      { ref: z.number().int().positive() },
      ({ ref }) =>
        guarded(async () => {
          if (!email) return refuse(noEmail)
          const site = await siteOf(ctx.chrome)
          if ('why' in site) return refuse(site.why)
          const byHand = 'Call hand_to_user with what "sign-in".'
          if (!store.settings.email().enabled) return refuse(`Gmail is turned off in Settings, so the app cannot open the email. ${byHand}`)
          // Some sites keep "Forgot password" on a host of its own: the account is where the password was asked for.
          const host = tries.has(site.host) ? site.host : ([...tries.keys()].find(one => rootOf(one) === rootOf(site.host)) ?? site.host)
          const known = store.accounts.byHost(host)
          if (known?.secret && known.state !== 'refused' && !tries.has(host)) return refuse('The app has a password for this site: sign in with account_password first.')
          if (Date.now() - (resets.get(host) ?? 0) < RESET_AGAIN_MS) return refuse(`${host} was asked for a new password already today. ${byHand}`)
          const button = await ctx.chrome.evaluate<Point>(resetFormScript(ref, email))
          if (button.error || button.x === undefined || button.y === undefined) return refuse(button.error ?? 'The button has no position on screen.')
          if (ctx.stopped()) return refuse('The run was stopped. Finish now without doing anything more.')
          resets.set(host, Date.now())
          store.accounts.refuse(host)
          typed = null
          tries.delete(host)
          reset = { host, isOpen: false, isMade: false }
          helpers.mailSince = Date.now()
          await ctx.chrome.allowSubmit()
          await ctx.chrome.clickAt(button.x, button.y)
          await ctx.chrome.settle()
          ctx.log('step', `Asked ${host} for a new password`)
          return say('Pressed. Read the page. When it says an email is on its way, call email_code: with no field for a link, or with the code field when the page shows one.')
        }),
    ),
    defineTool(
      'email_code',
      "Get the code or confirmation link this careers site just emailed the user, from their Gmail, and use it: the app types the code into the field you give, or opens the link in this tab. Only after the page says it sent one. You don't see the code or any mail.",
      { ref: z.number().int().positive().optional().describe('The code field, or the first of several one-character boxes. Leave out when the email holds a link to press') },
      ({ ref }) =>
        guarded(async () => {
          const site = await siteOf(ctx.chrome)
          if ('why' in site) return refuse(site.why)
          const mail = store.settings.email()
          if (!mail.enabled) return refuse('Gmail is turned off in Settings. Call hand_to_user with what "code".')
          const since = helpers.mailSince
          if (since === null) return refuse('Nothing was sent from this page yet, so no email is on its way.')
          const asked = reset && !reset.isOpen ? reset : null
          ctx.log('step', `Waiting for an email from ${site.host}`)
          const turn = mailTurn.then(() => findMail(helpers, asked?.host ?? site.host, job.company, since, !!asked))
          mailTurn = turn.catch(() => undefined)
          const found = await turn
          if (typeof found === 'string') return refuse(`${found} Call hand_to_user with what "code".`)
          if (ctx.stopped()) return refuse('The run was stopped. Finish now without doing anything more.')
          if (ref !== undefined) {
            const code = codeIn(found.text)
            if (!code) return refuse('The email holds no code the app could read. Call hand_to_user with what "code".')
            const problem = await typeCode(ctx.chrome, ref, code)
            if (problem) {
              ctx.log('warn', problem)
              return refuse(`${problem} Read the page again and give the first box, or call hand_to_user with what "code".`)
            }
            ctx.log('good', `Typed the code ${site.host} emailed`)
            if (asked) {
              asked.isOpen = true
              return say('Typed the code. Go on to the page for the new password, and fill it with account_password, purpose "new-password".')
            }
            onLogin({ host: site.host, how: 'none', email, isNew: false })
            return say('Typed the code. Press the button that goes on: account_submit, or submit_form if this is the application itself.')
          }
          const link = asked ? resetLinkIn(found.links, asked.host) : linkIn(found.links)
          if (!link || portalOf(link) || OWN_ACCOUNTS.test(rootOf(new URL(link).hostname))) return refuse(`The email holds no ${asked ? '' : 'confirmation '}link the app could use. Call hand_to_user with what "${asked ? 'sign-in' : 'code'}".`)
          const from = (await ctx.chrome.page()).url
          await ctx.chrome.openPage(link)
          await ctx.chrome.settle()
          if (asked) {
            const { url } = await ctx.chrome.page()
            const led = URL.canParse(url) ? new URL(url).hostname : ''
            if (rootOf(led) !== rootOf(asked.host)) {
              // Back to the site itself: what is left for the user is there.
              await ctx.chrome.openPage(from)
              ctx.log('warn', `The emailed link led to ${led || 'no page'}: left alone`)
              return refuse(`The link led to ${led || 'no page'}, not to ${asked.host}, so no password is typed there. The tab is back where it was. Call hand_to_user with what "sign-in".`)
            }
            asked.isOpen = true
            ctx.log('good', `Opened the link ${asked.host} emailed`)
            return say('Opened the link. Read the page, fill the new password into both fields with account_password, purpose "new-password", and press its button with account_submit.')
          }
          ctx.log('good', `Opened the link ${site.host} emailed`)
          // Confirming the address may be all that a new account was waiting for.
          const waiting = typed
          const result = waiting ? await readLogin(ctx.chrome) : null
          if (waiting && result?.came === 'in' && !result.page.offersSignIn) letIn(waiting.host)
          else onLogin({ host: site.host, how: 'none', email, isNew: false })
          return say('Opened the link. Read the page.')
        }),
    ),
  ]
}
