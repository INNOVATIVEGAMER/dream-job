/*
 * Y Combinator's two sources, written from their live pages. Neither needs
 * an account.
 * - The startup directory, /companies, filters by batch with ?batch=<Season
 *   Year> ("Fall 2026"). Its filter lists every batch with a count. Companies
 *   load 40 at a time as the page scrolls; each card is a link to
 *   /companies/<slug> holding the name, the place, one line and tags.
 * - A company's page gives its line, batch, tags, place, team size, its own
 *   site, a description, its founders with their roles, and its launches.
 * - Launch YC, /launches, lists launch posts newest first, 30 at a time: the
 *   title, a tagline, who posted, the company with a link to its YC page,
 *   how long ago, its batch and tags.
 */

import { z } from 'zod'

import { linkKey } from '../../shared/links'
import { guarded, refuse, say } from '../browser/tools'
import { numberOf } from '../flows/web'
import { SCROLL_TO_END, sleep } from '../portals/common'
import { defineTool } from '../runs/engine'
import type { AnyTool } from '../runs/engine'
import { openClear, parseDate, shortDate } from './common'
import type { SourceSession } from './common'

const DIRECTORY = 'https://www.ycombinator.com/companies'
const LAUNCHES = 'https://www.ycombinator.com/launches'

/** The batches the directory's filter lists, newest first, each with how many companies it holds. */
export const YC_BATCHES = String.raw`(() => [...document.querySelectorAll('label')].map(label => (label.innerText || '').replace(/\s+/g, ' ').trim().match(/^((?:Winter|Spring|Summer|Fall) \d{4})\s*(\d+)$/)).filter(Boolean).map(found => ({ name: found[1], count: Number(found[2]) })))()`

/** The directory's company cards: each one's name, place, line and tags, and its own page. */
export const YC_CARDS = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const out = [];
  for (const a of document.querySelectorAll('a[href^="/companies/"]')) {
    const href = a.getAttribute('href') || '';
    if (!/^\/companies\/[^/?#]+$/.test(href)) continue;
    const name = clean((a.querySelector('[class*="coName"]') || {}).innerText);
    if (!name) continue;
    const leaves = [...a.querySelectorAll('span, div')].filter(el => el.children.length === 0).map(el => clean(el.innerText)).filter(Boolean);
    out.push({ name, rest: leaves.filter(text => text !== name).join(' | ').slice(0, 260), url: new URL(href, location.href).toString() });
  }
  return out;
})()`

/** A company's YC page: what it says under the company's name, and the links that leave YC. */
export const YC_COMPANY = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const lines = (document.body ? document.body.innerText : '').split('\n').map(clean).filter(Boolean);
  // The page's own content starts after the trail "Home › Companies › <name>" and ends at the site's footer.
  const trail = lines.slice(0, 40).lastIndexOf('›');
  const from = trail >= 0 ? trail + 2 : 0;
  const end = lines.findIndex((line, i) => i > from && /^(Footer|Programs|YC Program|Make something people want\.?)$/i.test(line));
  const body = lines.slice(from, end > from ? end : undefined);
  const links = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    let url;
    try { url = new URL(a.getAttribute('href'), location.href); } catch { continue; }
    const host = url.hostname.replace(/^www\./, '');
    if (!/^https?:$/.test(url.protocol) || /(^|\.)(ycombinator\.com|startupschool\.org|workatastartup\.com|bookface\.com)$/.test(host)) continue;
    if (/^(twitter|x|facebook|instagram|youtube)\.com$/.test(host) && /ycombinator/i.test(url.pathname)) continue;
    url.hash = '';
    const key = url.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ text: clean(a.innerText || a.getAttribute('aria-label') || a.getAttribute('title') || '').slice(0, 60) || host, url: key });
  }
  return { name: clean((document.querySelector('h1') || {}).innerText) || (lines[from - 1] || ''), body, links, missing: /page not found|404/i.test(document.title) };
})()`

/** Launch YC's posts: the title and tagline, the company and its YC page, how long ago, and its batch and tags. */
export const YC_LAUNCHES = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const posts = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/launches/"]')) {
    const href = a.getAttribute('href') || '';
    if (!/\/launches\/[^/?#]+$/.test(href)) continue;
    let box = a;
    for (let i = 0; i < 6 && box.parentElement; i++) {
      box = box.parentElement;
      if (/\bago\b/.test(box.innerText || '') && clean(box.innerText).length > 120) break;
    }
    const url = new URL(href, location.href).toString();
    if (seen.has(url)) continue;
    seen.add(url);
    const lines = (box.innerText || '').split('\n').map(clean).filter(line => line && !/^Open launch:/.test(line) && !/^\d+$/.test(line));
    const company = box.querySelector('a[href^="/companies/"]');
    const age = lines.find(line => /\bago$/.test(line)) || '';
    const at = lines.indexOf(age);
    posts.push({
      title: lines[0] || '',
      tagline: lines[1] && lines[1] !== age ? lines[1] : '',
      company: company ? (clean(company.innerText) || (at > 0 ? lines[at - 1] : '')) : (at > 0 ? lines[at - 1] : ''),
      companyUrl: company ? new URL(company.getAttribute('href'), location.href).toString() : '',
      age,
      rest: at >= 0 ? lines.slice(at + 1, at + 8).join(' | ') : '',
      url,
    });
  }
  return posts;
})()`

type YcCard = { name: string; rest: string; url: string }
type YcCompany = { name: string; body: string[]; links: { text: string; url: string }[]; missing: boolean }
type YcLaunch = { title: string; tagline: string; company: string; companyUrl: string; age: string; rest: string; url: string }

export const YC_DIRECTORY_NOTES = [
  'ycdirectory_list_batches lists the batches. Read the newest batch that holds at least 20 companies, and any newer batch that holds some.',
  'ycdirectory_list_companies lists a batch\'s companies the user has not seen, one line each: screen from that line, and rule out many at once.',
  'ycdirectory_read_company gives a company\'s own page: what it builds, where it is, its team size, its founders, and the link to its own site. Its number is the source_link.',
  'A company in a YC batch with no round named counts as pre-seed, and the batch is its date: every company in the batch is inside the window.',
]

export const LAUNCH_YC_NOTES = [
  'launchyc_list_launches lists launch posts inside the window, newest first, one line each with the company. Screen from that line.',
  'Each line carries the number of the company\'s YC page: ycdirectory_read_company it for what the company builds, its founders and its own site. That number is the source_link.',
  'A YC company with no round named counts as pre-seed.',
]

/** Reading one company's YC page: the directory's and Launch YC's sessions both use it. */
function companyTool(session: SourceSession): AnyTool {
  const { ctx, pages } = session
  return defineTool(
    'ycdirectory_read_company',
    'Read one company\'s YC page by its number from a list: its line, batch and tags, where it is, its team size, its own site, what it builds, and its founders with their roles. Links that leave YC come with numbers for read_link.',
    { company: z.number().int().positive().describe('The company\'s number from the list') },
    ({ company }) =>
      guarded(async () => {
        const url = pages.links[company - 1]
        if (!url || !/ycombinator\.com\/companies\/[^/?#]+$/.test(url)) return refuse(`${company} is not a YC company page. Numbers come from the lists.`)
        const wall = await openClear(ctx, url)
        if (wall) return refuse(wall)
        const page = await ctx.chrome.evaluate<YcCompany>(YC_COMPANY)
        if (page.missing || page.body.length === 0) return refuse(`YC has no page at ${url}. Leave it.`)
        const text = page.body.join('\n')
        pages.texts.set(linkKey(url), text)
        ctx.count('read')
        return say(
          [
            text.length > 5000 ? `${text.slice(0, 5000)}\n[cut here: ${text.length - 5000} more characters]` : text,
            '',
            page.links.length ? 'Links that leave YC (open one with read_link and its number):' : 'No links that leave YC on this page: use find_website for the company\'s own site.',
            ...page.links.slice(0, 14).map(link => `[${numberOf(pages, link.url)}] ${link.text} (${new URL(link.url).hostname.replace(/^www\./, '')})`),
          ].join('\n'),
        )
      }),
  )
}

/** The YC directory's tools: its batches, a batch's companies, and one company's page. */
export function ycDirectoryTools(session: SourceSession, isKnown: (name: string) => boolean): AnyTool[] {
  const { ctx, pages } = session
  return [
    defineTool('ycdirectory_list_batches', 'List the YC directory\'s batches, newest first, with how many companies each holds.', {}, () =>
      guarded(async () => {
        const wall = await openClear(ctx, DIRECTORY)
        if (wall) return refuse(wall)
        const batches = await ctx.chrome.evaluate<{ name: string; count: number }[]>(YC_BATCHES)
        if (batches.length === 0) return refuse('The YC directory listed no batches: its page may have changed. Finish with what you have.')
        return say(['Batches, newest first:', ...batches.slice(0, 8).map(one => `- ${one.name}: ${one.count} companies`)].join('\n'))
      }),
    ),
    defineTool(
      'ycdirectory_list_companies',
      'List every company in one YC batch the user has not seen: its name, place, one line and tags, each with the number of its YC page.',
      { batch: z.string().min(6).max(20).describe('A batch exactly as ycdirectory_list_batches gave it, such as "Fall 2026"') },
      ({ batch }) =>
        guarded(async () => {
          const url = `${DIRECTORY}?${new URLSearchParams({ batch }).toString()}`
          const wall = await openClear(ctx, url)
          if (wall) return refuse(wall)
          const batches = await ctx.chrome.evaluate<{ name: string; count: number }[]>(YC_BATCHES)
          const wanted = batches.find(one => one.name === batch)
          if (!wanted) return refuse(`The directory has no batch "${batch}". ycdirectory_list_batches lists them.`)
          // The directory loads 40 companies at a time as the page scrolls.
          let cards = await ctx.chrome.evaluate<YcCard[]>(YC_CARDS)
          for (let still = 0, i = 0; still < 2 && i < 30 && cards.length < wanted.count; i++) {
            await ctx.chrome.evaluate(SCROLL_TO_END, true)
            await sleep(1200)
            const more = await ctx.chrome.evaluate<YcCard[]>(YC_CARDS)
            still = more.length === cards.length ? still + 1 : 0
            cards = more
          }
          // Each card's own words are a page read: a line quoted from the list holds.
          pages.texts.set(linkKey(url), cards.map(card => `${card.name} | ${card.rest}`).join('\n'))
          const fresh = cards.filter(card => !isKnown(card.name))
          ctx.count('listed', fresh.length)
          ctx.log('step', `${batch}: ${cards.length} companies, ${fresh.length} new`)
          return say([`${batch}: ${cards.length} companies, ${cards.length - fresh.length} already seen and left out. ${fresh.length} to decide:`, ...fresh.map(card => `[${numberOf(pages, card.url)}] ${card.name} | ${card.rest}`)].join('\n'))
        }),
    ),
    companyTool(session),
  ]
}

/** Launch YC's tools: its launch posts inside the window, and one company's YC page. */
export function launchYcTools(session: SourceSession, isKnown: (name: string) => boolean): AnyTool[] {
  const { ctx, pages, since } = session
  return [
    defineTool(
      'launchyc_list_launches',
      'List Launch YC\'s posts inside the hunt\'s window, newest first: the company, the launch\'s title and tagline, how long ago, its batch and tags, each with the number of the company\'s YC page.',
      { more: z.boolean().optional().describe('Load older posts too, when the first list was all inside the window') },
      ({ more }) =>
        guarded(async () => {
          const wall = await openClear(ctx, LAUNCHES)
          if (wall) return refuse(wall)
          for (let i = 0; i < (more ? 4 : 0); i++) {
            await ctx.chrome.evaluate(SCROLL_TO_END, true)
            await sleep(1500)
          }
          const posts = await ctx.chrome.evaluate<YcLaunch[]>(YC_LAUNCHES)
          if (posts.length === 0) return refuse('Launch YC listed no posts: its page may have changed. Finish with what you have.')
          pages.texts.set(linkKey(LAUNCHES), posts.map(post => `${post.company}\n${post.title}\n${post.tagline}\n${post.rest}`).join('\n'))
          const dated = posts.filter(post => post.companyUrl).map(post => ({ ...post, at: parseDate(post.age) }))
          const inside = dated.filter(post => !post.at || post.at >= since)
          const fresh = inside.filter(post => !isKnown(post.company))
          ctx.count('listed', fresh.length)
          return say(
            [
              `Launch YC: ${inside.length} posts inside the window, ${inside.length - fresh.length} from companies already seen and left out${dated.length - inside.length ? `, ${dated.length - inside.length} older` : ''}. ${fresh.length} to decide:`,
              ...fresh.map(post => `[${numberOf(pages, post.companyUrl)}] ${shortDate(post.at)} | ${post.company} | ${post.title}${post.tagline ? `: ${post.tagline}` : ''} | ${post.rest}`),
              dated.length === inside.length && !more ? 'All inside the window: call again with more true for older posts.' : '',
            ]
              .filter(Boolean)
              .join('\n'),
          )
        }),
    ),
    companyTool(session),
  ]
}
