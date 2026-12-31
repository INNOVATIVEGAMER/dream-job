import { firstName } from '../../shared/referral'
import { threadLink } from '../../shared/types'
import type { ChatMessage } from '../../shared/types'
import type { RunContext } from '../runs/engine'
import { clickPoint, sleep, waitFor } from './common'
import { typeAndSend } from './linkedin-network'

/*
 * LinkedIn's messages, written from its live pages:
 * - /messaging/ lists conversations newest first, one
 *   li.msg-conversation-listitem each, and opens the newest by itself. A row
 *   holds its name, the time ("1:34 PM" today, "Dec 30" before) and the start
 *   of the newest message in p.msg-conversation-card__message-snippet, whose
 *   class ends in --unread while it is not read. Only rows near the screen
 *   hold anything: the rest are empty until scrolled to.
 * - The snippet starts with who wrote: "Karan: ", or "You: ". A message that
 *   went with a file shows as "You sent an attachment", without its words.
 * - The list scrolls inside its own ul. "Load more conversations" stands at
 *   its end, some 20 rows at a time, and is gone while they load.
 * - A menu above it picks Focused, Other, Archived or Spam. Focused shows first.
 * - A row has no link: its conversation's id is in the address once it is
 *   opened, /messaging/thread/<id>/. Its name is a h2 in the title bar, linked
 *   to the profile by LinkedIn's own member id, /in/ACoA..., which leads to the
 *   profile's address once it is opened.
 * - A message is a .msg-s-event-listitem, with --other in its class when they
 *   wrote it. Its data-event-urn ends in an id that holds, in base64, the
 *   moment it was sent, in milliseconds.
 */

const SIGNED_OUT = `/\\/(login|authwall|checkpoint|uas)\\b/.test(location.pathname)`
const LIST = `document.querySelector('ul.msg-conversations-container__conversations-list')`
const HOME = 'https://www.linkedin.com/messaging/'

/** The parts of the inbox people write to. */
const INBOXES = ['Focused', 'Other'] as const
type Inbox = (typeof INBOXES)[number]

/** One conversation as LinkedIn's list shows it. */
export type ListedConversation = {
  name: string
  /** The start of its newest message, with who wrote it. */
  snippet: string
  /** The newest message is the user's. */
  isYours: boolean
  isUnread: boolean
  /** The time beside it, as the list shows it. */
  time: string
  inbox: Inbox
}

/** A conversation, opened. */
export type OpenedConversation = { thread: string; name: string; headline: string; profileUrl: string | null; messages: ChatMessage[]; links: string[] }

type Rows = { rows: { name: string; time: string; snippet: string; isUnread: boolean }[]; count: number; isAtEnd: boolean; hasMore: boolean }

/** The rows shown now, and where the list stands. */
export const ROWS_SCRIPT = String.raw`(() => {
  const clean = e => (e ? e.innerText : '').replace(/\s+/g, ' ').trim();
  const list = ${LIST};
  if (!list) return { rows: [], count: 0, isAtEnd: true, hasMore: false };
  const items = [...list.querySelectorAll('li.msg-conversation-listitem')];
  return {
    rows: items.map(li => {
      const snippet = li.querySelector('.msg-conversation-card__message-snippet');
      return { name: clean(li.querySelector('.msg-conversation-listitem__participant-names')), time: clean(li.querySelector('time.msg-conversation-listitem__time-stamp')), snippet: clean(snippet), isUnread: /--unread/.test(snippet ? snippet.className : '') };
    }).filter(row => row.name),
    count: items.length,
    isAtEnd: list.scrollTop + list.clientHeight >= list.scrollHeight - 5,
    hasMore: [...list.querySelectorAll('button')].some(b => /Load more/i.test(b.innerText)),
  };
})()`

/** Goes a screen further down the list, or asks for more at its end. */
const FURTHER = `(() => { const list = ${LIST}; if (!list) return; const isAtEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 5; const more = [...list.querySelectorAll('button')].find(b => /Load more/i.test(b.innerText)); if (isAtEnd && more) more.click(); else list.scrollTop += list.clientHeight * 0.8; })()`

const TO_TOP = `(() => { const list = ${LIST}; if (list) list.scrollTop = 0; })()`

const FILTER = `document.querySelector('.msg-cross-pillar-inbox-filters-v3__all-filters button')`

const pointAt = (element: string): string =>
  `(() => { const e = ${element}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 } : null; })()`

type Point = { x: number; y: number }

/** Shows one part of the inbox. False when the page has no menu for it. */
async function showInbox(ctx: RunContext, inbox: Inbox): Promise<boolean> {
  const isShown = `(${FILTER}?.innerText || '').trim() === ${JSON.stringify(inbox)}`
  if (await ctx.chrome.evaluate<boolean>(isShown)) return true
  const menu = await ctx.chrome.evaluate<Point | null>(pointAt(FILTER))
  if (!menu) return inbox === 'Focused'
  await clickPoint(ctx, menu)
  const option = `[...document.querySelectorAll('.msg-cross-pillar-inbox-filters-v3__filter')].find(e => e.innerText.trim() === ${JSON.stringify(inbox)})`
  if (!(await waitFor(ctx, option, 4000))) return false
  const point = await ctx.chrome.evaluate<Point | null>(pointAt(option))
  if (!point) return false
  await clickPoint(ctx, point)
  if (!(await waitFor(ctx, isShown, 6000))) return false
  // The old rows stay for a moment.
  await sleep(1500)
  await listShown(ctx)
  return true
}

/** Waits for the list to hold a row, or to say there is none. */
const listShown = (ctx: RunContext): Promise<boolean> =>
  waitFor(ctx, `(${ROWS_SCRIPT}).rows.length > 0 || /No messages|You.ll find|No unread/i.test((document.querySelector('.msg__list') || document.body).innerText) || ${SIGNED_OUT}`, 12_000)

async function openInbox(ctx: RunContext): Promise<'signed-out' | null> {
  if (!(await ctx.chrome.evaluate<boolean>(`location.pathname.startsWith('/messaging') && !!${LIST}`).catch(() => false))) await ctx.chrome.openPage(HOME)
  await listShown(ctx)
  return (await ctx.chrome.evaluate<boolean>(SIGNED_OUT)) ? 'signed-out' : null
}

/** The day a time in the list stands for: today for "1:34 PM", else its date, this year's or the last one's. Null for words it doesn't know. */
export function listDay(time: string, now: Date): Date | null {
  if (/^\d{1,2}:\d{2}/.test(time)) return new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const day = new Date(/\b\d{4}\b/.test(time) ? time : `${time}, ${now.getFullYear()}`)
  if (Number.isNaN(day.getTime()) || !/[a-z]{3} \d/i.test(time)) return null
  if (day > now) day.setFullYear(day.getFullYear() - 1)
  return day
}

const DAY_MS = 86_400_000

/** Whether the list has gone back past a moment, with a day to spare. */
const isBefore = (time: string, since: string | null, now: Date): boolean => {
  const day = listDay(time, now)
  return !!since && !!day && day.getTime() < Date.parse(since) - 2 * DAY_MS
}

const keyOf = (row: { name: string; time: string; snippet: string }): string => `${row.name}|${row.time}|${row.snippet}`

/** Walks down the list from where it stands, handing over the rows as they show, until `visit` has enough or the list ends. */
async function walk(ctx: RunContext, visit: (rows: Rows['rows']) => boolean): Promise<void> {
  let stuck = 0
  let last = ''
  while (stuck < 4 && !ctx.stopped()) {
    const { rows, count, isAtEnd, hasMore } = await ctx.chrome.evaluate<Rows>(ROWS_SCRIPT)
    if (visit(rows)) return
    // Nothing new shows and nothing more is offered: loading takes a moment, so it is looked at a few times.
    const now = `${count}|${rows.at(-1)?.name}|${rows.at(-1)?.snippet}`
    stuck = isAtEnd && now === last ? stuck + 1 : 0
    last = now
    await ctx.chrome.evaluate(FURTHER)
    await sleep(isAtEnd ? (hasMore ? 1500 : 900) : 350)
  }
}

/** The user's conversations, newest first, back to `since` and at most `most`: the main list, then what LinkedIn set aside. */
export async function listConversations(ctx: RunContext, { most, since }: { most: number; since: string | null }): Promise<ListedConversation[] | 'signed-out'> {
  if ((await openInbox(ctx)) === 'signed-out') return 'signed-out'
  const listed = new Map<string, ListedConversation>()
  for (const inbox of INBOXES) {
    if (!(await showInbox(ctx, inbox))) continue
    await ctx.chrome.evaluate(TO_TOP)
    await sleep(400)
    const start = listed.size
    await walk(ctx, rows => {
      for (const row of rows) {
        if (isBefore(row.time, since, new Date())) return true
        const key = `${inbox}|${keyOf(row)}`
        if (!listed.has(key)) listed.set(key, { ...row, isYours: /^You(:| sent\b)/.test(row.snippet), inbox })
      }
      return listed.size - start >= most
    })
  }
  return [...listed.values()]
}

type RawMessage = { isTheirs: boolean; urn: string; text: string; files: string[]; links: string[] }
type Raw = { path: string; name: string; headline: string; profileUrl: string | null; messages: RawMessage[] }

export const THREAD_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const bar = document.querySelector('.msg-title-bar') || document.querySelector('.msg-thread');
  const title = bar && (bar.querySelector('.msg-entity-lockup__entity-title') || bar.querySelector('h2'));
  const about = bar && bar.querySelector('.msg-entity-lockup__entity-info');
  const profile = bar && bar.querySelector('a[href*="/in/"]');
  const outOf = href => { try { const u = new URL(href); return /linkedin\.com$/.test(u.hostname) && u.searchParams.get('url') ? u.searchParams.get('url') : u.href; } catch (e) { return ''; } };
  const messages = [...document.querySelectorAll('.msg-thread .msg-s-event-listitem')].map(item => {
    const body = [...item.querySelectorAll('.msg-s-event-listitem__body')].map(e => clean(e.innerText).replace(/\s*\(Edited\)$/, '')).filter(Boolean).join('\n');
    const files = [...item.querySelectorAll('.msg-s-event-listitem__download-attachment-button, [class*="attachment-item"] [class*="filename"]')].map(e => clean(e.innerText).split('\n')[0]).filter(Boolean);
    const links = [...item.querySelectorAll('.msg-s-event__content a[href^="http"]')].map(a => outOf(a.href)).filter(href => href && !/linkedin\.com\/in\//.test(href));
    return { isTheirs: item.classList.contains('msg-s-event-listitem--other'), urn: item.getAttribute('data-event-urn') || '', text: body, files: [...new Set(files)], links };
  });
  return { path: location.pathname, name: clean(title ? title.innerText : '').split('\n')[0], headline: clean(about ? about.innerText : '').split('\n')[0], profileUrl: profile ? profile.href.split('?')[0] : null, messages };
})()`

/** The moment a message was sent, from its id; "" when it holds none. */
export function sentAt(urn: string): string {
  const id = urn.match(/,\d+-([\w+/=-]+)\)?$/)?.[1]
  const ms = id ? Buffer.from(id, 'base64').toString('latin1').match(/^(\d{13})(?!\d)/)?.[1] : undefined
  return ms ? new Date(Number(ms)).toISOString() : ''
}

/** What LinkedIn shows in place of a headline: when they were last there. */
const PRESENCE = /^(active|status is|mobile|available|online|offline|away)\b/i

function toConversation(raw: Raw): OpenedConversation | null {
  const thread = raw.path.match(/\/messaging\/thread\/([^/]+)/)?.[1]
  if (!thread || !raw.name) return null
  const messages = raw.messages
    .map((one): ChatMessage => ({ by: one.isTheirs ? 'them' : 'you', at: sentAt(one.urn), text: [one.text, ...one.files.map(file => `[file: ${file}]`)].filter(Boolean).join('\n') }))
    .filter(message => message.text)
  return { thread: decodeURIComponent(thread), name: raw.name, headline: PRESENCE.test(raw.headline) ? '' : raw.headline, profileUrl: raw.profileUrl, messages, links: raw.messages.filter(one => one.isTheirs).flatMap(one => one.links) }
}

/** Waits until the open conversation is this person's and its messages stop filling in, then reads it. */
async function readThread(ctx: RunContext, name: string, isRight = 'true'): Promise<OpenedConversation | null> {
  if (!(await waitFor(ctx, `(() => { const seen = ${THREAD_SCRIPT}; return seen.name === ${JSON.stringify(name)} && ${isRight}; })()`, 12_000))) return null
  // One may hold no message any more: then it is empty for good.
  await waitFor(ctx, `(${THREAD_SCRIPT}).messages.length > 0`, 5000)
  let count = -1
  for (let i = 0; i < 8; i++) {
    const raw = await ctx.chrome.evaluate<Raw>(THREAD_SCRIPT)
    if (raw.messages.length === count) return toConversation(raw)
    count = raw.messages.length
    await sleep(500)
  }
  return toConversation(await ctx.chrome.evaluate<Raw>(THREAD_SCRIPT))
}

/** A row's name in the list, tagged so it can be pressed: the picture beside it ticks the row instead. */
const tagRow = (one: ListedConversation): string => String.raw`(() => {
  const clean = e => (e ? e.innerText : '').replace(/\s+/g, ' ').trim();
  for (const li of document.querySelectorAll('li.msg-conversation-listitem')) {
    const name = li.querySelector('.msg-conversation-listitem__participant-names');
    if (clean(name) !== ${JSON.stringify(one.name)} || clean(li.querySelector('.msg-conversation-card__message-snippet')) !== ${JSON.stringify(one.snippet)}) continue;
    name.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = name.getBoundingClientRect();
    return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
  }
  return null;
})()`

/** The row shown as open is this one. */
const isActive = (one: ListedConversation): string =>
  String.raw`(() => { const link = document.querySelector('.msg-conversations-container__convo-item-link--active'); const p = link && link.querySelector('.msg-conversation-card__message-snippet'); return !!p && p.innerText.replace(/\s+/g, ' ').trim() === ${JSON.stringify(one.snippet)}; })()`

/** Opens a conversation from the list, which LinkedIn then shows as read, and reads it. Null when it did not open. */
export async function openConversation(ctx: RunContext, one: ListedConversation): Promise<OpenedConversation | 'signed-out' | null> {
  if ((await openInbox(ctx)) === 'signed-out') return 'signed-out'
  if (!(await showInbox(ctx, one.inbox))) return null
  let isThere = false
  // From where the list stands, since they are opened in its order; then once more from the top.
  for (const fromTop of [false, true]) {
    if (fromTop) {
      await ctx.chrome.evaluate(TO_TOP)
      await sleep(400)
    }
    await walk(ctx, rows => (isThere = rows.some(row => row.name === one.name && row.snippet === one.snippet)))
    if (isThere) break
  }
  if (!isThere) return null
  const point = await ctx.chrome.evaluate<Point | null>(tagRow(one))
  if (!point) return null
  await sleep(300)
  // Scrolling to it may have moved it.
  await clickPoint(ctx, (await ctx.chrome.evaluate<Point | null>(tagRow(one))) ?? point)
  return readThread(ctx, one.name, isActive(one))
}

const BY_MEMBER_ID = '\\/in\\/ACoA'

/** The address of the profile a conversation links to by member id: opening it leads there. Null when it does not. */
export async function profileAddress(ctx: RunContext, link: string): Promise<string | null> {
  if (!new RegExp(BY_MEMBER_ID).test(link)) return link
  await ctx.chrome.openPage(link)
  await waitFor(ctx, `/^\\/in\\//.test(location.pathname) && !/${BY_MEMBER_ID}/.test(location.pathname)`, 8000)
  const { url } = await ctx.chrome.page()
  return /linkedin\.com\/in\//.test(url) && !new RegExp(BY_MEMBER_ID).test(url) ? url.split('?')[0]! : null
}

/**
 * Types an answer into a conversation, word for word, and sends it. It does
 * not go when they have written since `last`, the last words the user saw.
 * Answers null once LinkedIn shows it sent, or why it did not go.
 */
export async function answerConversation(ctx: RunContext, to: { thread: string; name: string; last: string | null }, text: string, resume: string | null): Promise<string | null> {
  await ctx.chrome.openPage(threadLink(to.thread))
  if (await ctx.chrome.evaluate<boolean>(SIGNED_OUT)) return "LinkedIn is signed out in the app's Chrome."
  const open = await readThread(ctx, to.name)
  if (!open || open.thread !== to.thread) return `The conversation with ${to.name} did not open. Try again in a moment.`
  const newest = open.messages.filter(message => message.by === 'them').at(-1)?.text ?? null
  if (to.last !== null && newest !== to.last) return `${firstName(to.name)} has written something new since. Read it on LinkedIn first: the next routine reads it too.`
  return typeAndSend(ctx, to.name, to.name.split(' ')[0] ?? to.name, text, resume)
}
