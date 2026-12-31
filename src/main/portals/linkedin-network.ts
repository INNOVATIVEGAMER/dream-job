import { basename } from 'node:path'

import { z } from 'zod'

import { fillTemplate, firstName } from '../../shared/referral'
import type { Ask } from '../../shared/routine'
import type { Company } from '../../shared/types'
import { guarded, namedResume, say } from '../browser/tools'
import { defineTool } from '../runs/engine'
import type { AnyTool, RunContext } from '../runs/engine'
import { clickPoint, markSite, portalTool, refuse, SCROLL_TO_END, sleep, waitFor } from './common'
import { CompanyPage, slugOf } from './company-page'

/*
 * LinkedIn's network tools, written from its live pages:
 * - Which page is a company's own is worked out in company-page.ts.
 * - A company's people are at /company/<slug>/people/: one [role=listitem]
 *   per person (name, degree, headline, mutual connections) with a button
 *   labelled "Invite <name> to connect", "Follow <name>" (Connect sits under
 *   More) or Message. It lists some 75 people at once, whatever the words: its
 *   own search box leaves for LinkedIn's general search, which finds people
 *   anywhere, so it is never used. Until December 2026 it was one <li> per
 *   person, filtered by ?keywords=, with a "Show more results" button: both
 *   layouts are read.
 * - Connect is a link to /preload/custom-invite/?vanityName=<vanity>, which
 *   opens "Add a note to your invitation?" with Dismiss, Add a note and Send
 *   without a note. The app only ever presses Send without a note.
 * - /mynetwork/invite-connect/connections/ lists connections newest first,
 *   each with "Connected on <date>".
 * - A profile's Message is a link to /messaging/compose/. The message box
 *   opens in an open shadow root (#interop-outlet): a contenteditable
 *   .msg-form__contenteditable, a hidden file input that takes PDFs, and Send.
 *   A press that lands before the profile's script has taken the link goes
 *   through as a plain link, to the full page /messaging/thread/new/, whose
 *   box is in the page itself. Boxes left open stay open from page to page.
 */

const SIGNED_OUT = `/\\/(login|authwall|checkpoint|uas)\\b/.test(location.pathname)`

/**
 * Where message boxes are, as a list: the overlay's shadow root, plus the
 * page itself on LinkedIn's full messaging page. On the older layout, which
 * has no shadow root, the page alone.
 */
const ROOTS = `(() => { const host = document.querySelector('#interop-outlet'); const overlay = host && host.shadowRoot; if (!overlay) return [document]; return location.pathname.startsWith('/messaging/') ? [document, overlay] : [overlay]; })()`

export const vanityOf = (profile: string): string | null => {
  try {
    const match = new URL(profile.startsWith('http') ? profile : `https://www.linkedin.com/in/${profile.replace(/^\/?(in\/)?/, '')}`).pathname.match(/^\/in\/([^/]+)/)
    return match?.[1] ? decodeURIComponent(match[1]) : null
  } catch {
    return null
  }
}

export const profileUrl = (vanity: string): string => `https://www.linkedin.com/in/${encodeURIComponent(vanity)}/`

type Person = { vanity: string; name: string; degree: string; headline: string; action: string }

/** A company's people page, as read: `total` is what it says it holds, `hidden` the people it shows with no name. */
type Members = { people: Person[]; isNewer: boolean; hidden: number; hasMore: boolean; total: string; notFound: boolean; signedOut: boolean }

export const PEOPLE_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const main = document.querySelector('main') || document.body;
  const people = [];
  const seen = new Set();
  // On the newer layout a card's link holds the person's name and how far away they are; the faces in the page's
  // highlights hold no words. A long list marks the names, and then only marked cards count: other lists show people from elsewhere.
  const NAME = '[data-view-name="pages-people-profile-card-name"][href*="/in/"]';
  const isMarked = !!main.querySelector(NAME);
  const worded = card => [...card.querySelectorAll('a[href*="/in/"]')].find(a => /·\s*(1st|2nd|3rd)/.test(a.innerText || ''));
  const items = [...main.querySelectorAll('[role="listitem"]')];
  const isNewer = isMarked || items.some(worded) || items.some(card => /^\s*LinkedIn Member\b/.test(card.innerText || ''));
  for (const card of isNewer ? items : main.querySelectorAll('li')) {
    const a = !isNewer ? card.querySelector('a[href*="/in/"]') : isMarked ? card.querySelector(NAME) : worded(card);
    if (!a) continue;
    const m = new URL(a.href).pathname.match(/^\/in\/([^/]+)/);
    if (!m || seen.has(m[1])) continue;
    const lines = card.innerText.split('\n').map(clean).filter(Boolean);
    const button = [...card.querySelectorAll('button, a')].map(b => clean(b.getAttribute('aria-label') || b.innerText)).find(t => /^Invite .* to connect$|^Follow |^Message|^Pending|^Withdraw/.test(t)) || '';
    const degree = ((lines.find(l => /\b(1st|2nd|3rd\+?)\b/.test(l)) || '').match(/\b(1st|2nd|3rd\+?)\b/) || [''])[0];
    // A face with no words is no card: the person's own card may come later.
    if (!lines.length) continue;
    seen.add(m[1]);
    const headline = lines.find((l, i) => i > 0 && !/degree connection|^·|mutual connection|followers|^(Connect|Follow|Message|Pending)$/.test(l)) || '';
    const action = /^Invite/.test(button) ? 'connect' : /^Follow/.test(button) ? 'follow' : /^(Pending|Withdraw)/.test(button) ? 'pending' : /^Message/.test(button) ? 'message' : '';
    people.push({ vanity: decodeURIComponent(m[1]), name: lines[0].replace(/\s*·\s*(1st|2nd|3rd\+?)$/, ''), degree, headline, action });
  }
  return {
    isNewer,
    // People outside the user's network show with no name or link.
    hidden: items.filter(card => /^\s*LinkedIn Member\b/.test(card.innerText || '')).length,
    people: people.filter(p => p.name && p.name !== 'LinkedIn Member'),
    hasMore: [...main.querySelectorAll('button')].some(b => /Show more results/i.test(b.innerText)),
    total: (main.innerText.match(/([\d,]+) associated members?/) || ['', ''])[1],
    notFound: /Page not found|This page doesn.t exist/i.test(document.body.innerText.slice(0, 2000)),
    signedOut: ${SIGNED_OUT},
  };
})()`

/** How many people the page's cards name now, in any layout; the faces in its highlights are not among them. */
const CARDS = `[...document.querySelectorAll('main [role="listitem"], main li')].filter(card => /^\\s*LinkedIn Member\\b/.test(card.innerText || '') || [...card.querySelectorAll('a[href*="/in/"]')].some(a => (a.innerText || '').trim())).length`

/** Waits for a company's people to show and stop filling in. The list sits below the page's charts, and may wait to be scrolled to. */
async function membersShown(ctx: RunContext): Promise<void> {
  const isThere = `${CARDS} > 0 || /Page not found|\\b0 associated members|No results/i.test(document.body.innerText)`
  if (!(await waitFor(ctx, isThere, 6000))) {
    await ctx.chrome.evaluate(SCROLL_TO_END, true)
    await waitFor(ctx, isThere, 8000)
  }
  let before = -1
  for (let i = 0; i < 8; i++) {
    const now = await ctx.chrome.evaluate<number>(CARDS, true).catch(() => 0)
    if (now === before) return
    before = now
    await sleep(700)
  }
}

/** People put in order of how many of the words their headline holds, the page's own order kept among equals. */
export function byFit<T extends { headline: string }>(people: readonly T[], keywords: string): T[] {
  const words = keywords.toLowerCase().split(/[^a-z0-9+#]+/).filter(word => word.length > 1)
  const fit = (person: T): number => {
    const text = person.headline.toLowerCase()
    return words.filter(word => text.includes(word)).length
  }
  return people.map((person, i) => ({ person, i, fit: fit(person) })).sort((a, b) => b.fit - a.fit || a.i - b.i).map(one => one.person)
}

const SHOW_MORE = String.raw`(() => {
  const b = [...(document.querySelector('main') || document.body).querySelectorAll('button')].find(b => /Show more results/i.test(b.innerText));
  if (!b) return { none: true };
  b.scrollIntoView({ behavior: 'instant', block: 'center' });
  const box = b.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
})()`

/** The invite dialog: whether it offers Send without a note, and anything else it says. */
export const INVITE_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const shown = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  // An open chat is a dialog too: only one that isn't a conversation can be the invite.
  const isChat = e => !!e.closest('.msg-overlay-container, [class*="msg-overlay"], [class*="msg-convo"]') || !!e.querySelector('.msg-form__contenteditable, [contenteditable="true"][aria-label^="Write a message"]');
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')].filter(shown).filter(e => !isChat(e));
  const d = dialogs.find(e => [...e.querySelectorAll('button')].some(b => /^Send without a note$/i.test(clean(b.innerText)))) || dialogs[dialogs.length - 1];
  if (!d) return { none: true };
  const text = clean(d.innerText).slice(0, 400);
  const send = [...d.querySelectorAll('button')].find(b => /^Send without a note$/i.test(clean(b.innerText)));
  const asksEmail = !!d.querySelector('input[type="email"], input[name="email"]');
  const point = el => { const box = el.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; };
  const dismiss = [...d.querySelectorAll('button')].find(b => /^Dismiss$|^Cancel$|^Close$/i.test(clean(b.getAttribute('aria-label') || b.innerText)));
  return {
    text,
    send: send && !asksEmail ? point(send) : null,
    dismiss: dismiss ? point(dismiss) : null,
    limit: /invitation limit|reached the (weekly )?limit|too many invitations/i.test(text),
  };
})()`

const LIMIT_REACHED = 'LinkedIn says the invitation limit is reached'

type Invite = { none?: boolean; text?: string; send?: { x: number; y: number } | null; dismiss?: { x: number; y: number } | null; limit?: boolean }

export const PROFILE_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const shown = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const main = document.querySelector('main') || document.body;
  const lines = main.innerText.split('\n').map(clean).filter(Boolean).slice(0, 20);
  const degreeAt = lines.findIndex(l => /^·?\s*(1st|2nd|3rd\+?)$/.test(l));
  const controls = [...main.querySelectorAll('a, button')].filter(shown);
  const words = b => clean(b.getAttribute('aria-label') || b.innerText);
  const message = controls.find(b => b.tagName === 'A' && /\/messaging\/compose\//.test(b.getAttribute('href') || '') && /^(Message|Send a message)/i.test(words(b)));
  let point = null;
  if (message) { message.scrollIntoView({ block: 'center', behavior: 'instant' }); const box = message.getBoundingClientRect(); point = { x: box.left + box.width / 2, y: box.top + box.height / 2 }; }
  return {
    name: document.title.replace(/ \| LinkedIn$/, '').replace(/^\(\d+\+?\)\s*/, ''),
    degree: degreeAt >= 0 ? lines[degreeAt].replace(/^·\s*/, '') : '',
    headline: degreeAt >= 0 ? lines[degreeAt + 1] || '' : '',
    pending: controls.some(b => /^Pending|withdraw invitation/i.test(words(b))),
    message: point,
    notFound: /Page not found|This page doesn.t exist/i.test(document.body.innerText.slice(0, 2000)),
    signedOut: ${SIGNED_OUT},
  };
})()`

type Profile = { name: string; degree: string; headline: string; pending: boolean; message: { x: number; y: number } | null; notFound: boolean; signedOut: boolean }

/** A company page's own id, from its "See all employees" search link: people search filters by it. */
export const COMPANY_ID_SCRIPT = String.raw`(() => {
  const ids = [];
  for (const a of document.querySelectorAll('a[href*="currentCompany"]')) {
    try {
      const raw = new URL(a.href).searchParams.get('currentCompany') || '';
      for (const m of raw.matchAll(/\d+/g)) if (!ids.includes(m[0])) ids.push(m[0]);
    } catch (e) {}
  }
  return {
    id: ids[0] || null,
    notFound: /Page not found|This page doesn.t exist/i.test(document.body.innerText.slice(0, 2000)),
    signedOut: ${SIGNED_OUT},
  };
})()`

type Found = { vanity: string; name: string; headline: string }

/**
 * People search results: one card per person, read from the card's first
 * profile link. Later links in a card are mutual connections, not the person.
 */
export const SEARCH_PEOPLE_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const main = document.querySelector('main') || document.body;
  const isCard = e => e.tagName === 'LI' || e.getAttribute('role') === 'listitem';
  const cards = [];
  for (const a of main.querySelectorAll('a[href*="/in/"]')) {
    let card = a.parentElement;
    for (let i = 0; i < 12 && card && card !== main && !isCard(card); i++) card = card.parentElement;
    if (card && card !== main && isCard(card) && !cards.includes(card)) cards.push(card);
  }
  const noise = /^•?\s*(1st|2nd|3rd\+?)$|degree connection|^View .*profile|^(Connect|Follow|Message|Pending)$|mutual connection|^Status is /i;
  const people = [];
  const seen = new Set();
  for (const card of cards) {
    const a = card.querySelector('a[href*="/in/"]');
    let m = null;
    try { m = new URL(a.href).pathname.match(/^\/in\/([^/]+)/); } catch (e) {}
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    const lines = card.innerText.split('\n').map(clean).map(l => l.replace(/\s*•\s*(1st|2nd|3rd\+?)$/, '')).filter(Boolean).filter(l => !noise.test(l));
    people.push({ vanity: decodeURIComponent(m[1]), name: lines[0] || '', headline: lines[1] || '' });
  }
  return {
    people: people.filter(p => p.name && !/^LinkedIn Member$/i.test(p.name)),
    none: /No results found/i.test(main.innerText),
    signedOut: ${SIGNED_OUT},
  };
})()`

/** Pages of 1st-degree results read at most: ten people a page. */
const CONNECTION_PAGES = 10

type Connection = { vanity: string; name: string; headline: string; on: string }

export const CONNECTIONS_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const main = document.querySelector('main') || document.body;
  const people = [];
  const seen = new Set();
  for (const a of main.querySelectorAll('a[href*="/in/"]')) {
    const m = new URL(a.href).pathname.match(/^\/in\/([^/]+)/);
    if (!m || seen.has(m[1])) continue;
    let card = a;
    for (let i = 0; i < 8 && card; i++) { if (/Connected on/.test(card.innerText || '')) break; card = card.parentElement; }
    if (!card) continue;
    seen.add(m[1]);
    const lines = card.innerText.split('\n').map(clean).filter(Boolean);
    people.push({
      vanity: decodeURIComponent(m[1]),
      name: lines[0] || '',
      headline: lines[1] && !/^Connected on/.test(lines[1]) ? lines[1] : '',
      on: (lines.find(l => /^Connected on /.test(l)) || '').replace(/^Connected on /, ''),
    });
  }
  return { people, signedOut: ${SIGNED_OUT} };
})()`

/**
 * Tags the message box for this person: the one whose conversation names
 * them. Answers what it holds, or, when there is none, the page and how many
 * other boxes are open.
 */
export const EDITOR_SCRIPT = (name: string): string => String.raw`(() => {
  const shown = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const editors = [];
  for (const root of ${ROOTS}) {
    root.querySelectorAll('[data-jobapp-editor]').forEach(e => e.removeAttribute('data-jobapp-editor'));
    editors.push(...[...root.querySelectorAll('.msg-form__contenteditable[contenteditable="true"], [contenteditable="true"][aria-label^="Write a message"]')].filter(shown));
  }
  const wanted = ${JSON.stringify(name)};
  for (const editor of editors) {
    let box = editor;
    while (box && !(box.innerText || '').includes(wanted)) box = box.parentElement;
    // The smallest part naming them must hold this one box, not several conversations.
    if (!box || box.querySelectorAll('[contenteditable="true"]').length !== 1) continue;
    editor.setAttribute('data-jobapp-editor', '1');
    return { found: true, text: editor.innerText.replace(/\u00a0/g, ' ') };
  }
  return { found: false, open: editors.length, path: location.pathname };
})()`

type Editor = { found: boolean; text?: string; open?: number; path?: string }

/**
 * The tagged box's compose form (the smallest part holding a file input and
 * Send), as an expression for the page. The conversation and its close
 * button sit above the form, in the same root.
 */
export const BOX = `(() => { const ed = ${ROOTS}.map(root => root.querySelector('[data-jobapp-editor="1"]')).find(Boolean) || null; const root = ed ? ed.getRootNode() : null; let box = ed; while (box && !(box.querySelector && box.querySelector('input[type="file"]') && [...box.querySelectorAll('button')].some(b => (b.innerText || '').trim() === 'Send'))) box = box.parentElement; return { root, ed, box } })()`

/** All the text where message boxes are: a shadow root has no innerText of its own. */
export const OVERLAY_TEXT = `${ROOTS}.map(root => root === document ? document.body.innerText : [...root.children].map(c => c.innerText || '').join('\\n')).join('\\n')`

/**
 * One open conversation box that holds no draft, by its close button: a box
 * left from an earlier person, cleared away before the next one opens. A box
 * with a draft is the user's and stays.
 */
export const LEFTOVER_CLOSE_SCRIPT = String.raw`(() => {
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = b => (b.getAttribute('aria-label') || b.innerText || '').trim();
  for (const root of ${ROOTS}) {
    const close = [...root.querySelectorAll('button')].filter(shown).find(b => /^Close your conversation/i.test(label(b)));
    if (close) { const r = close.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  }
  return null;
})()`

export const BOX_SCRIPT = String.raw`(() => {
  const { root, ed, box } = ${BOX};
  if (!ed || !box) return { none: true };
  const point = el => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = b => (b.getAttribute('aria-label') || b.innerText || '').trim();
  const send = [...box.querySelectorAll('button')].find(b => (b.innerText || '').trim() === 'Send');
  // Buttons carry their label as hidden text. Close only when this is the one conversation open.
  const closes = [...root.querySelectorAll('button')].filter(shown).filter(b => /^Close your (draft )?conversation/i.test(label(b)));
  return {
    text: ed.innerText.replace(/\u00a0/g, ' '),
    boxText: (box.innerText || '').replace(/\u00a0/g, ' '),
    send: send && !send.disabled ? point(send) : null,
    close: closes.length === 1 ? point(closes[0]) : null,
  };
})()`

type Box = { none?: boolean; text?: string; boxText?: string; send?: { x: number; y: number } | null; close?: { x: number; y: number } | null }

/** The words of a message, line by line, as the box and the template should agree on them. */
const linesOf = (text: string): string[] =>
  text
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

/** Takes back what was put in a box and did not go: the words, and the resume with them. */
async function clearBox(ctx: RunContext): Promise<void> {
  await ctx.chrome
    .evaluate(`(() => { const { ed, box } = ${BOX}; if (!ed) return; if (box) for (const one of box.querySelectorAll('button[class*="remove-attachment"]')) one.click(); ed.focus(); document.execCommand('selectAll'); document.execCommand('delete'); })()`, true)
    .catch(() => undefined)
}

/** Closes the conversation boxes left open with no draft, one at a time: each close moves the rest. */
async function closeLeftoverBoxes(ctx: RunContext): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const close = await ctx.chrome.evaluate<{ x: number; y: number } | null>(LEFTOVER_CLOSE_SCRIPT, true).catch(() => null)
    if (!close) return
    await clickPoint(ctx, close)
    await sleep(500)
  }
}

/**
 * The profile, read until its Message button holds still: LinkedIn is still
 * filling the top card in after load, and a press on a moving button misses.
 */
async function steadyProfile(ctx: RunContext): Promise<Profile> {
  let page = await ctx.chrome.evaluate<Profile>(PROFILE_SCRIPT)
  for (let i = 0; i < 5 && page.message; i++) {
    await sleep(400)
    const again = await ctx.chrome.evaluate<Profile>(PROFILE_SCRIPT)
    const still = !!again.message && !!page.message && Math.abs(again.message.x - page.message.x) < 2 && Math.abs(again.message.y - page.message.y) < 2
    page = again
    if (still) break
  }
  return page
}

/**
 * Waits for this person's box after Message was pressed, in the overlay or on
 * the full messaging page. A box for anyone else doesn't count. When none has
 * opened after a while and the profile is still showing, Message is pressed
 * once more: a second press only brings an open box forward.
 */
async function openBox(ctx: RunContext, shownFirst: string): Promise<boolean> {
  const theirs = `(${EDITOR_SCRIPT(shownFirst)}).found`
  if (await waitFor(ctx, theirs, 6000)) return true
  const onProfile = await ctx.chrome.evaluate<boolean>(`location.pathname.startsWith('/in/')`, true).catch(() => false)
  if (onProfile) {
    const page = await steadyProfile(ctx)
    if (page.message) await clickPoint(ctx, page.message)
  }
  return waitFor(ctx, theirs, 12_000)
}

/** The user's 1st-degree connections who work at the company now, by LinkedIn's people search. */
async function connectionsAt(ctx: RunContext, companyId: string): Promise<{ people: Found[]; signedOut: boolean }> {
  const people: Found[] = []
  for (let page = 1; page <= CONNECTION_PAGES; page++) {
    const query = new URLSearchParams({ currentCompany: JSON.stringify([companyId]), network: JSON.stringify(['F']), origin: 'FACETED_SEARCH', ...(page > 1 ? { page: String(page) } : {}) })
    await ctx.chrome.openPage(`https://www.linkedin.com/search/results/people/?${query.toString()}`)
    await waitFor(ctx, `document.querySelector('main a[href*="/in/"]') || /No results found/i.test(document.body.innerText) || ${SIGNED_OUT}`, 10_000)
    await sleep(800)
    const result = await ctx.chrome.evaluate<{ people: Found[]; none: boolean; signedOut: boolean }>(SEARCH_PEOPLE_SCRIPT)
    if (result.signedOut) return { people, signedOut: true }
    const fresh = result.people.filter(person => !people.some(one => one.vanity === person.vanity))
    if (result.none || fresh.length === 0) break
    people.push(...fresh)
  }
  return { people, signedOut: false }
}

/** The longest a resume may take to upload before a message goes. */
const SEND_MS = 45_000

/**
 * Types a message to a 1st-degree connection word for word, attaches the
 * resume when one is given, and sends it. Answers null once LinkedIn shows
 * it sent, or why it did not go: nothing goes unless the box holds the
 * wording exactly.
 */
export async function sendLinkedInMessage(ctx: RunContext, person: { name: string; profileUrl: string }, message: string, resume: string | null): Promise<string | null> {
  const vanity = vanityOf(person.profileUrl)
  if (!vanity) return `${person.name}'s profile link is not a LinkedIn profile.`
  await ctx.chrome.openPage(profileUrl(vanity))
  // Boxes left from earlier people go first, so only this person's can open.
  await closeLeftoverBoxes(ctx)
  const page = await steadyProfile(ctx)
  if (page.signedOut) return 'LinkedIn is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then try again.'
  if (page.degree !== '1st') return `${person.name} is not a 1st-degree connection on LinkedIn (${page.degree || 'unknown'}). Skipped.`
  if (!page.message) return `${person.name}'s profile has no Message button. Skipped.`
  const shownName = page.name || person.name
  const shownFirst = shownName.split(' ')[0] ?? shownName

  await clickPoint(ctx, page.message)
  if (!(await openBox(ctx, shownFirst))) {
    const seen = await ctx.chrome.evaluate<Editor>(EDITOR_SCRIPT(shownFirst)).catch(() => null)
    const others = seen?.open ? `${seen.open} other box${seen.open === 1 ? '' : 'es'}` : 'no other box'
    const where = seen ? ` (page ${seen.path}, ${others} open)` : ''
    return `No message box to ${person.name} opened${where}. Skipped.`
  }
  await sleep(800)
  return typeAndSend(ctx, person.name, shownFirst, message, resume)
}

/**
 * Puts a message in the open box of this person's conversation, word for
 * word, with a PDF when one is given, and sends it. `shownFirst` is the
 * first name LinkedIn shows beside the box. Answers null once LinkedIn shows
 * it sent, or why it did not go.
 */
export async function typeAndSend(ctx: RunContext, name: string, shownFirst: string, message: string, attachment: string | null): Promise<string | null> {
  const editor = await ctx.chrome.evaluate<Editor>(EDITOR_SCRIPT(shownFirst))
  if (!editor.found) return `The message box to ${name} closed before the message went in. Skipped.`
  if (linesOf(editor.text ?? '').length) return `There is an unsent draft to ${name} in LinkedIn. It is the user's: left as it is, and skipped.`

  // Type it as written: each line, with Shift+Enter between lines so nothing sends early.
  await ctx.chrome.evaluate(`(() => { const { ed } = ${BOX}; if (ed) ed.focus(); })()`, true)
  const lines = message.replace(/\r/g, '').split('\n')
  for (const [i, line] of lines.entries()) {
    if (line) await ctx.chrome.insertText(line)
    if (i < lines.length - 1) await ctx.chrome.pressKey('Enter', true)
  }
  await sleep(500)
  let box = await ctx.chrome.evaluate<Box>(BOX_SCRIPT)
  if (box.none || JSON.stringify(linesOf(box.text ?? '')) !== JSON.stringify(linesOf(message))) {
    await clearBox(ctx)
    return 'The message box did not hold the approved wording exactly, so nothing was sent. Skipped.'
  }

  const file = attachment ? basename(attachment) : ''
  if (attachment) {
    await ctx.chrome.setFilesAt(`(() => { const { box } = ${BOX}; return box && (box.querySelector('input[type="file"][accept*=".pdf"]') || box.querySelector('input[type="file"]')); })()`, [attachment])
    // The preview may cut a long name short: its start, or the .pdf, shows it attached.
    const shownAs = [file, file.slice(0, 15), '.pdf'].map(text => JSON.stringify(text)).join(', ')
    if (!(await waitFor(ctx, `(() => { const text = ((${BOX}).box?.innerText || ''); return [${shownAs}].some(part => text.includes(part)); })()`, 20_000))) {
      await clearBox(ctx)
      return `${file} did not attach, so nothing was sent. Skipped.`
    }
    await sleep(800)
  }
  // The preview shows before the file is up, and Send stays off until it is.
  if (!(await waitFor(ctx, `(${BOX_SCRIPT}).send`, SEND_MS))) {
    await clearBox(ctx)
    return attachment ? `${file} did not finish uploading, so nothing was sent. Skipped.` : 'Send was not ready, so nothing was sent. Skipped.'
  }
  box = await ctx.chrome.evaluate<Box>(BOX_SCRIPT)
  if (!box.send) return 'Send was not ready, so nothing was sent. Skipped.'
  await ctx.chrome.allowSubmit()
  await clickPoint(ctx, box.send)
  // Sent once the box is empty and the conversation shows the message: its longest plain line, which no other text shares.
  const marker = [...linesOf(message)].filter(line => !/https?:\/\//.test(line)).sort((a, b) => b.length - a.length)[0]?.slice(0, 60) || (linesOf(message)[0] ?? '').slice(0, 60)
  const went = await waitFor(
    ctx,
    `(() => { const { ed } = ${BOX}; const text = ${OVERLAY_TEXT}; return (!ed || !ed.innerText.trim()) && text.includes(${JSON.stringify(marker)}) && !/failed to send|message not sent|couldn.t send/i.test(text); })()`,
    15_000,
  )
  if (!went) return `LinkedIn did not show the message to ${name} as sent. Check Chrome before trying again: it may have gone.`
  return null
}

/** Closes the box a message just went from, so the next person's is the only one open. */
export async function closeSentBox(ctx: RunContext): Promise<void> {
  const after = await ctx.chrome.evaluate<Box>(BOX_SCRIPT).catch(() => ({ close: null }) as Box)
  if (after.close) await clickPoint(ctx, after.close).catch(() => undefined)
}

/** What a referral session sends: to each person, the message about one job. A person is on the list once. */
export type MessagePlan = { asks: Ask[]; resume: boolean }

/** How many requests may still go, shared by every session of a run; `spent` is the line that ends it. */
export type RequestBudget = { left: number; spent: string }

/** Requests one company got in this run, and how many of them went to its recruiters. */
export type RequestTally = { sent: number; recruiters: number }

/** Who a request may go to: people who could speak for the user, or pass their name on. Nobody else, so a number is never made up with strangers. */
const WHY = {
  'same-work': 'does the kind of work the job is, by their headline: an engineer for an engineering job',
  leads: 'leads people who do that work: an engineering manager, a head of engineering, a CTO',
  recruiter: "recruits for this company, or is on the posting's hiring team",
  founder: 'founded or runs it, at a company of up to 200 people',
} as const
const WHYS = Object.keys(WHY) as [keyof typeof WHY, ...(keyof typeof WHY)[]]
/** Requests to one company's recruiters in a run, at most. */
const RECRUITERS = 3

/** People pages in a row that say they hold people and gave none to read, over every session of a run. */
export type EmptySearches = { inRow: number }

/** This many in a row is LinkedIn's page having changed, not nobody working there. */
const EMPTY_LIMIT = 6
/** A page with fewer members than this may rightly show none the user can see. */
const EMPTY_MIN_MEMBERS = 10
export const PEOPLE_UNREADABLE = "LinkedIn's lists of people can't be read"

/**
 * LinkedIn's network tools for the referral track. A connect session at one
 * company gets find_people and send_blank_request; checking gets
 * list_new_connections; a company's refresh gets company_connections; a
 * referral session gets send_referral_message for one job.
 */
export function linkedinNetworkTools(ctx: RunContext, which: { connect?: Company; budget?: RequestBudget; empties?: EmptySearches; perCompany?: number; tally?: RequestTally; page?: CompanyPage; check?: boolean; message?: MessagePlan; people?: Company }): AnyTool[] {
  const tools: AnyTool[] = []
  const { store } = ctx

  if (which.people) {
    const company = which.people
    tools.push(
      portalTool(
        ctx,
        'linkedin',
        'company_connections',
        `Read the user's LinkedIn connections who work at ${company.name} now. Each one is recorded as working there and connected, and requests they had pending move to connected. Answers who was added and who accepted.`,
        {},
        async () => {
          const page = new CompanyPage(store, company)
          const picked = await page.pick(ctx, company.name, null)
          if (!('slug' in picked)) return refuse(`No one LinkedIn page is called "${company.name}". The user can add its LinkedIn page on the company, then refresh again. Finish now.`)
          const { slug } = picked
          await ctx.chrome.openPage(`https://www.linkedin.com/company/${slug}/`)
          await waitFor(ctx, `document.querySelector('a[href*="currentCompany"]') || /Page not found|This page doesn.t exist/i.test(document.body.innerText) || ${SIGNED_OUT}`, 10_000)
          const shown = await ctx.chrome.evaluate<{ id: string | null; notFound: boolean; signedOut: boolean }>(COMPANY_ID_SCRIPT)
          markSite(ctx, 'linkedin', shown.signedOut ? 'signed-out' : 'signed-in')
          if (shown.signedOut) return refuse('LinkedIn is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then try again.')
          if (shown.notFound) return refuse(`LinkedIn has no company page at /company/${slug}/. Finish now.`)
          if (!shown.id) return refuse(`The LinkedIn page /company/${slug}/ gives no link to its employees, so its people cannot be searched. Finish now.`)

          const result = await connectionsAt(ctx, shown.id)
          if (result.signedOut) return refuse('LinkedIn signed out during the search. Call hand_to_user with what "sign-in", then try again.')

          const added: string[] = []
          const accepted: string[] = []
          const joined: string[] = []
          store.transaction(() => {
            for (const found of result.people) {
              const url = profileUrl(found.vanity)
              const known = store.people.byProfile(url)
              if (!known) {
                store.people.addConnected({ name: found.name, headline: found.headline, profileUrl: url, companyId: company.id }, ctx.runId)
                added.push(found.name)
                continue
              }
              store.people.setHeadline(known.id, found.headline)
              if (store.people.join(known.id, company.id, ctx.runId)) joined.push(known.name)
              if (known.state === 'requested') {
                store.people.setState(known.id, 'connected', { runId: ctx.runId, companyId: company.id })
                accepted.push(known.name)
              }
            }
          })
          if (added.length || accepted.length || joined.length) {
            ctx.count('added', added.length)
            ctx.count('accepted', accepted.length)
            ctx.changed('people')
          }
          ctx.log('good', `${company.name}: ${result.people.length} connections there, ${added.length} new, ${accepted.length} accepted`)
          return say(
            [
              `${result.people.length} of the user's connections work at ${company.name} (/company/${slug}/).`,
              added.length ? `Added as connected: ${added.join('; ')}.` : 'Nobody new to add.',
              accepted.length ? `Accepted a request: ${accepted.join('; ')}.` : 'No pending request was accepted.',
              joined.length ? `Now recorded at ${company.name} too: ${joined.join('; ')}.` : '',
            ]
              .filter(Boolean)
              .join('\n'),
          )
        },
      ),
    )
  }

  if (which.connect) {
    const company = which.connect
    const { budget, empties, perCompany, tally = { sent: 0, recruiters: 0 } } = which
    const theirs = which.page ?? new CompanyPage(store, company)
    tools.push(
      portalTool(
        ctx,
        'linkedin',
        'find_people',
        'List people at a company on LinkedIn, those who fit the keywords first, such as a field or a title: name, degree, headline, and whether a connection request can go. People the user already knows are left out. Once is usually enough. The app finds the company\'s LinkedIn page itself, from the posting or by name, and says when it cannot tell which one is theirs.',
        {
          company: z.string().min(1).max(200).describe('The company\'s name'),
          company_page: z.string().max(300).optional().describe('One of the pages an earlier call listed, as /company/<slug>/. Never an address you made up'),
          keywords: z.string().max(100).describe('Words their profiles should match: the kind of work or a title, taken from the role or the user\'s field'),
          more: z.number().int().min(0).max(4).optional().describe('How many times to load more results, 0 by default'),
        },
        async ({ company: name, company_page, keywords, more }) => {
          const halted = ctx.halted()
          if (halted) return refuse(`${halted}. Stop searching and finish.`)
          const picked = await theirs.pick(ctx, name, company_page ? slugOf(company_page) : null)
          if (!('slug' in picked)) return say(picked.line)
          const { slug } = picked
          await theirs.look(ctx, slug)
          const read = (): Promise<Members> => ctx.chrome.evaluate<Members>(PEOPLE_SCRIPT)
          await ctx.chrome.openPage(`https://www.linkedin.com/company/${slug}/people/`)
          await membersShown(ctx)
          // The older layout is searched by its address; the newer one lists the same people whatever the words.
          if (!(await read()).isNewer) {
            await ctx.chrome.openPage(`https://www.linkedin.com/company/${slug}/people/?${new URLSearchParams({ keywords }).toString()}`)
            await membersShown(ctx)
          }
          for (let i = 0; i < (more ?? 0); i++) {
            const button = await ctx.chrome.evaluate<{ x?: number; y?: number; none?: boolean }>(SHOW_MORE)
            if (button.none) break
            await clickPoint(ctx, button)
            await sleep(1800)
          }
          const result = await read()
          markSite(ctx, 'linkedin', result.signedOut ? 'signed-out' : 'signed-in')
          if (result.signedOut) return refuse('LinkedIn is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then try again.')
          if (result.notFound) return refuse(`LinkedIn has no company page at /company/${slug}/.`)
          if (empties) {
            const isUnread = !result.people.length && !result.hidden && Number(result.total.replace(/,/g, '')) >= EMPTY_MIN_MEMBERS
            empties.inRow = isUnread ? empties.inRow + 1 : result.people.length ? 0 : empties.inRow
            if (empties.inRow >= EMPTY_LIMIT) {
              ctx.halt(PEOPLE_UNREADABLE)
              return refuse(`${PEOPLE_UNREADABLE}: their pages say people work there and show none. Stop searching and finish.`)
            }
          }
          // A page that says people work there and shows none was not read.
          theirs.isRead = result.people.length > 0 || Number(result.total.replace(/,/g, '')) < EMPTY_MIN_MEMBERS
          const unknown = result.people.filter(person => !store.people.isKnown(profileUrl(person.vanity)))
          const fresh = byFit(unknown, keywords).slice(0, 40)
          return say(
            [
              result.isNewer
                ? `${name} on LinkedIn (/company/${slug}/): ${result.people.length} people shown, ${unknown.length} the user doesn't know yet, those whose headline fits "${keywords}" first. LinkedIn shows the same people whatever the words: searching again only changes the order.`
                : `${name} on LinkedIn (/company/${slug}/), people matching "${keywords}": ${result.people.length} shown, ${unknown.length} the user doesn't know yet.`,
              ...fresh.map(person =>
                [`${person.vanity}`, person.name, person.degree || 'degree unknown', person.headline, person.action === 'connect' || person.action === 'follow' ? 'can connect' : person.action === 'pending' ? 'request already pending' : person.degree === '1st' ? 'already connected' : person.action]
                  .filter(Boolean)
                  .join(' | '),
              ),
              result.hasMore ? 'More results: yes (call again with more: 1 or higher).' : 'More results: no.',
              ...(theirs.slug ? [] : ['', `NOT YET KNOWN to be ${company.name}'s own page: others may share the name. It says of itself:`, theirs.about(slug) || '(nothing that could be read)']),
              ...(theirs.slug || !which.page ? [] : ['', 'Hold that against the posting: what the business does, where it is, how big it is. If they are plainly one company, call linkedin_confirm_page. If they differ, or you cannot tell, send nobody there a request.']),
            ].join('\n'),
          )
        },
      ),
      defineTool(
        'linkedin_confirm_page',
        `Says that a LinkedIn page is ${company.name}'s own, once what it says of itself and what the posting says show one and the same business. A shared name, or a shared field such as "software", is not enough. Requests can go to its people from then on.`,
        {
          company_page: z.string().min(1).max(300).describe('The page, as /company/<slug>/'),
          page_says: z.string().min(1).max(400).describe('The words on that page that show it, copied exactly'),
          posting_says: z.string().min(1).max(400).describe('The words of the posting they match, copied exactly from what read_job answered or the notes above'),
        },
        ({ company_page, page_says, posting_says }) =>
          guarded(async () => {
            const slug = slugOf(company_page)
            const problem = slug ? theirs.confirm(slug, page_says, posting_says) : 'That is not a company page.'
            if (problem) return refuse(problem)
            ctx.log('step', `${company.name}'s LinkedIn page is /company/${slug}/`)
            return say(`Kept as ${company.name}'s page. Requests can go.`)
          }),
      ),
      portalTool(
        ctx,
        'linkedin',
        'send_blank_request',
        `Send one person at ${company.name} a LinkedIn connection request with no note: never a note, whatever the dialog suggests. Someone already connected is recorded as connected, and a request already pending as sent, without sending anything.`,
        {
          profile: z.string().max(300).describe('Their profile link, or the vanity name find_people gives'),
          name: z.string().min(1).max(120),
          headline: z.string().max(300).describe('Their headline, for the record'),
          why: z.enum(WHYS).describe(`Why them: ${WHYS.map(key => `${key} (${WHY[key]})`).join('; ')}. Someone who is none of these gets no request`),
        },
        async ({ profile, name, headline, why }) => {
          // LinkedIn's limit holds for the whole account: once one session meets it, none sends again.
          const halted = ctx.halted()
          if (halted) return refuse(`${halted}. Stop sending requests and finish.`)
          const vanity = vanityOf(profile)
          if (!vanity) return refuse('That is not a LinkedIn profile.')
          // Strangers at another company of the same name must never get one.
          if (which.page && !theirs.slug) return refuse(`Which LinkedIn page is ${company.name}'s is not known yet. Find it with linkedin_find_people, and confirm it with linkedin_confirm_page when it asks for that.`)
          const url = profileUrl(vanity)
          const person = { name, headline, profileUrl: url, companyId: company.id }
          const known = store.people.byProfile(url)
          if (known) {
            const joined = store.people.join(known.id, company.id, ctx.runId)
            if (joined) ctx.changed('people')
            return say(`${name} is already someone the user knows${joined ? `, now recorded at ${company.name} too` : ''}.`)
          }

          if (perCompany !== undefined && tally.sent >= perCompany) return refuse(`${perCompany} requests went to ${company.name}, which is all for one run. Finish now.`)
          if (why === 'recruiter' && tally.recruiters >= RECRUITERS) return refuse(`${RECRUITERS} of ${company.name}'s recruiters got one already, which is enough. Go on with people who do the work, or finish.`)
          if (budget && budget.left <= 0) {
            ctx.halt(budget.spent)
            return refuse(`${budget.spent}. Stop sending requests and finish.`)
          }
          if (ctx.stopped()) return refuse('The run was stopped. Finish now without doing anything more.')
          await ctx.chrome.openPage(`https://www.linkedin.com/preload/custom-invite/?${new URLSearchParams({ vanityName: vanity }).toString()}`)
          await waitFor(ctx, `!(${INVITE_SCRIPT}).none`, 6000)
          // A chat left open by an earlier message sits over the dialog's buttons and takes the click.
          await closeLeftoverBoxes(ctx)
          const invite = await ctx.chrome.evaluate<Invite>(INVITE_SCRIPT)

          if (invite.limit) {
            ctx.halt(LIMIT_REACHED)
            return refuse(`${LIMIT_REACHED}. Stop sending requests and finish.`)
          }
          if (!invite.none && invite.send) {
            // Another session may have sent the last one while this page opened.
            if (budget && budget.left <= 0) return refuse(`${budget.spent}. Stop sending requests and finish.`)
            if (budget) budget.left--
            await clickPoint(ctx, invite.send)
            await sleep(1500)
            const after = await ctx.chrome.evaluate<Invite>(INVITE_SCRIPT)
            const said = await ctx.chrome.evaluate<string>('document.body.innerText.slice(0, 4000)', true).catch(() => '')
            if (after.limit || /invitation limit|reached the (weekly )?limit/i.test(said)) {
              ctx.halt(LIMIT_REACHED)
              return refuse(`${LIMIT_REACHED}. Stop sending requests and finish.`)
            }
            if (!after.none) {
              if (budget) budget.left++
              // Still open, or a different question (such as their email): either way, not sent.
              if (!after.send && after.dismiss) await clickPoint(ctx, after.dismiss)
              return refuse(`The request to ${name} did not go. LinkedIn says: "${(after.text ?? '').slice(0, 160)}". Skipped.`)
            }
            store.people.addRequested(person, ctx.runId)
            tally.sent++
            if (why === 'recruiter') tally.recruiters++
            if (budget && budget.left <= 0) ctx.halt(budget.spent)
            ctx.count('sent')
            ctx.changed('people')
            ctx.log('good', `Request sent to ${name} at ${company.name}`)
            return say(`Sent: a blank request to ${name}.`)
          }
          if (!invite.none) {
            if (invite.dismiss) await clickPoint(ctx, invite.dismiss)
            return refuse(`LinkedIn did not offer a plain request for ${name}${invite.text ? `: "${invite.text.slice(0, 160)}"` : ''}. Skipped.`)
          }

          // No dialog: see why on the profile itself.
          await ctx.chrome.openPage(url)
          const page = await ctx.chrome.evaluate<Profile>(PROFILE_SCRIPT)
          if (page.signedOut) return refuse('LinkedIn is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then try again.')
          if (page.degree === '1st') {
            store.people.addConnected(person, ctx.runId)
            ctx.count('accepted')
            ctx.changed('people')
            return say(`${name} is already a connection: recorded as connected, ready for the referral message.`)
          }
          if (page.pending) {
            store.people.addRequested(person, ctx.runId)
            ctx.changed('people')
            return say(`A request to ${name} was already pending: recorded as sent.`)
          }
          return refuse(`LinkedIn offered no connection request for ${name}. Skipped.`)
        },
        {
          steps: ({ name, profile }) => [`In Chrome, open ${name}'s profile (${profile})`, 'Press Connect, then Send without a note', 'Come back here and press Continue'],
          afterUser: async ({ profile, name, headline }) => {
            const vanity = vanityOf(profile)
            if (vanity) store.people.addRequested({ name, headline, profileUrl: profileUrl(vanity), companyId: company.id }, ctx.runId)
            ctx.changed('people')
            return say(`The user sent the request to ${name}.`)
          },
        },
      ),
    )
  }

  if (which.check) {
    tools.push(
      portalTool(
        ctx,
        'linkedin',
        'list_new_connections',
        'Read the user\'s newest LinkedIn connections, back to the oldest request still out, and move everyone who accepted to connected. Answers who accepted.',
        {},
        async () => {
          const waiting = store.people.requested()
          if (waiting.length === 0) return say('Nobody has a request out: there is nothing to check.')
          const dates = waiting.map(person => Date.parse(person.requested ?? '')).filter(at => !Number.isNaN(at))
          const cutoff = (dates.length ? Math.min(...dates) : Date.now()) - 2 * 86_400_000

          await ctx.chrome.openPage('https://www.linkedin.com/mynetwork/invite-connect/connections/')
          await waitFor(ctx, `/Connected on/.test((document.querySelector('main') || document.body).innerText) || ${SIGNED_OUT}`, 10_000)
          let result = await ctx.chrome.evaluate<{ people: Connection[]; signedOut: boolean }>(CONNECTIONS_SCRIPT)
          markSite(ctx, 'linkedin', result.signedOut ? 'signed-out' : 'signed-in')
          if (result.signedOut) return refuse('LinkedIn is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then check again.')
          for (let i = 0; i < 15; i++) {
            const last = result.people[result.people.length - 1]
            const lastAt = last ? Date.parse(last.on) : Number.NaN
            if (!last || (!Number.isNaN(lastAt) && lastAt < cutoff)) break
            await ctx.chrome.evaluate(SCROLL_TO_END, true)
            await sleep(2000)
            const more = await ctx.chrome.evaluate<{ x?: number; y?: number; none?: boolean }>(SHOW_MORE)
            if (!more.none) {
              await clickPoint(ctx, more)
              await sleep(1500)
            }
            const next = await ctx.chrome.evaluate<{ people: Connection[]; signedOut: boolean }>(CONNECTIONS_SCRIPT)
            if (next.people.length === result.people.length) break
            result = next
          }

          const accepted: string[] = []
          store.transaction(() => {
            for (const found of result.people) {
              const person = store.people.byProfile(profileUrl(found.vanity))
              if (!person || person.state !== 'requested') continue
              store.people.setState(person.id, 'connected', { runId: ctx.runId })
              accepted.push(person.name)
            }
            store.people.markChecked(new Date().toISOString())
          })
          if (accepted.length) {
            ctx.count('accepted', accepted.length)
            ctx.changed('people')
            ctx.log('good', `${accepted.length} accepted`)
          }
          return say(
            [`Read ${result.people.length} newest connections against ${waiting.length} requests out.`, accepted.length ? `Accepted: ${accepted.join('; ')}.` : 'Nobody new accepted.'].join('\n'),
          )
        },
      ),
    )
  }

  if (which.message) {
    const plan = which.message
    /** The message for one person, filled from the user's approved wording. */
    const messageFor = (personId: number): { message: string; job: NonNullable<ReturnType<typeof store.jobs.get>>; name: string } | string => {
      const ask = plan.asks.find(one => one.personId === personId)
      const job = ask ? store.jobs.get(ask.jobId) : null
      if (!job) return 'That job is no longer in the tracker. Skipped.'
      const person = store.people.get(personId)
      if (!person) return `There is no person ${personId}.`
      const referral = store.settings.referral()
      if (!referral.template.trim()) return 'The user has not saved a referral message in Settings. Finish now.'
      try {
        const message = fillTemplate(referral.template, { name: firstName(person.name), role: job.role, company: job.company, jobId: job.reqId ?? '', jobLink: job.link || job.portalLink || '' })
        return { message, job, name: person.name }
      } catch (error) {
        return `${error instanceof Error ? error.message : String(error)} Skipped.`
      }
    }

    tools.push(
      portalTool(
        ctx,
        'linkedin',
        'send_referral_message',
        'Send the user\'s approved referral message to one person, by their id from the list. The app fills the slots, types the message word for word, attaches the resume when the user asked for it, and sends. You write nothing.',
        { person_id: z.number().int().positive() },
        async ({ person_id }) => {
          if (!plan.asks.some(one => one.personId === person_id)) return refuse(`Person ${person_id} is not on this run's list.`)
          const person = store.people.get(person_id)
          if (!person) return refuse(`There is no person ${person_id}.`)
          if (person.state !== 'connected') return refuse(`${person.name} has not accepted the request yet: only connections get the message.`)
          const filled = messageFor(person_id)
          if (typeof filled === 'string') return refuse(filled)
          const { message, job } = filled
          if (!store.people.currentCompanies(person.id).includes(job.companyId)) return refuse(`${person.name} no longer works at ${job.company}. Skipped.`)
          if (store.outreach.find(job.id, person.id)) return refuse(`${person.name} was already asked about ${job.role}. Skipped.`)
          const resume = plan.resume ? namedResume(ctx) : null
          if (plan.resume && !resume) return refuse('The message attaches the resume, and there is none in Settings. Finish now.')

          if (ctx.stopped()) return refuse('The run was stopped. Finish now without doing anything more.')
          const problem = await sendLinkedInMessage(ctx, person, message, resume)
          if (problem) {
            // The daily routine moves on to others next time, and gives up on someone after a few tries.
            // One that may have gone is never sent again: asking twice is worse than not at all.
            if (ctx.away && !/signed out/i.test(problem)) store.routine.missed(person.id, problem, /may have gone/i.test(problem))
            return refuse(problem)
          }

          store.recordOutreach({ jobId: job.id, personId: person.id, message, resume: !!resume }, ctx.runId)
          store.jobs.appendNote(job.id, `Referral message sent to ${person.name} (${person.headline}).`)
          ctx.count('messaged')
          ctx.changed('people', 'jobs')
          ctx.log('good', `Message sent to ${person.name} about ${job.role}`)
          await closeSentBox(ctx)
          return say(`Sent to ${person.name}.`)
        },
        {
          steps: ({ person_id }) => {
            const filled = messageFor(person_id)
            const person = store.people.get(person_id)
            return [
              `In Chrome, open ${person?.name ?? 'their'}'s profile and press Message`,
              typeof filled === 'string' ? 'Send your saved referral message' : `Send this, word for word${plan.resume ? ', with your resume attached' : ''}: ${filled.message}`,
              'Come back here and press Continue',
            ]
          },
          afterUser: async ({ person_id }) => {
            const filled = messageFor(person_id)
            if (typeof filled !== 'string' && !store.outreach.find(filled.job.id, person_id)) {
              store.recordOutreach({ jobId: filled.job.id, personId: person_id, message: filled.message, resume: plan.resume }, ctx.runId)
            }
            ctx.changed('people', 'jobs')
            return say('The user sent the message themselves.')
          },
        },
      ),
    )
  }

  return tools
}
