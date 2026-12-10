/*
 * The funding news sources, written from their live pages. None needs an
 * account to read.
 * - Entrackr (India): /snippets and /news list a dozen articles a page with
 *   "By <author> <Mon D, YYYY>" under each, later pages at ?page=N. Its
 *   weekly funding report names every Indian round of the week in one
 *   article. Each article publishes its whole text in its page record.
 * - Inc42 (India): /tag/funding-galore/ lists its weekly roundups ("From X
 *   To Y — Indian Startups Raised $N Mn This Week"), each with a table of the
 *   week's deals; /buzz/ is its news. Cards carry "21st November, 2026".
 * - TechCrunch: /category/fundraising/ lists three dozen articles a page,
 *   each card with a <time>; later pages at /page/N/. Articles usually link
 *   the startup's own site.
 * - VC News Daily (US): the home page lists the newest rounds, one card
 *   each: "<Company> Inks $11.3M Seed Round", the date, and a sentence with
 *   the city and what the company builds. The card says all its article
 *   does, so nothing more is opened; it links no company site.
 */

import { z } from 'zod'

import { FUNDING_SOURCE_NAMES } from '../../shared/funded'
import type { FundingSource } from '../../shared/funded'
import { linkKey } from '../../shared/links'
import { guarded, refuse, say } from '../browser/tools'
import { numberOf } from '../flows/web'
import { defineTool } from '../runs/engine'
import type { AnyTool } from '../runs/engine'
import { openClear, parseDate, shortDate } from './common'
import type { Card, NewsSource, SourceSession } from './common'

type NewsKey = Extract<FundingSource, 'entrackr' | 'inc42' | 'techcrunch'>

export const NEWS: Record<NewsKey, NewsSource> = {
  entrackr: {
    source: 'entrackr',
    lists: [
      { name: 'snippets', url: 'https://entrackr.com/snippets', page: n => `https://entrackr.com/snippets?page=${n}` },
      { name: 'news', url: 'https://entrackr.com/news', page: n => `https://entrackr.com/news?page=${n}` },
      { name: 'weekly-reports', url: 'https://entrackr.com/report/weekly-funding-report', page: n => `https://entrackr.com/report/weekly-funding-report?page=${n}` },
    ],
    articles: 'entrackr\\.com\\/(?:[a-z-]+\\/){1,2}[^/?#]+-\\d{5,}$',
    notes: [
      'Indian startups. "snippets" is where most rounds are reported, a dozen a page; "news" has the larger stories.',
      '"weekly-reports" lists one article a week that names every Indian round of that week, with the amount, the round and the investors: read the ones inside the window first, since one article covers many startups.',
      'Many snippets are not about a round (court cases, ESOPs, results): leave those unread.',
      'Its articles rarely link the startup\'s own site: use find_website.',
    ],
  },
  inc42: {
    source: 'inc42',
    lists: [
      { name: 'weekly-roundups', url: 'https://inc42.com/tag/funding-galore/', page: n => `https://inc42.com/tag/funding-galore/page/${n}/` },
      { name: 'news', url: 'https://inc42.com/buzz/', page: n => `https://inc42.com/buzz/page/${n}/` },
    ],
    articles: 'inc42\\.com\\/(?:buzz|features|resources)\\/[^/?#]+\\/?$',
    notes: [
      'Indian startups. "weekly-roundups" lists one article a week with a table of that week\'s deals (startup, sector, amount, round, investors): read the ones inside the window first, since one article covers many startups.',
      '"news" is general startup news: open only headlines about a round.',
      'Its articles rarely link the startup\'s own site: use find_website.',
    ],
  },
  techcrunch: {
    source: 'techcrunch',
    lists: [{ name: 'fundraising', url: 'https://techcrunch.com/category/fundraising/', page: n => `https://techcrunch.com/category/fundraising/page/${n}/` }],
    articles: 'techcrunch\\.com\\/20\\d\\d\\/\\d\\d\\/\\d\\d\\/[^/?#]+\\/?$',
    notes: [
      'Worldwide, mostly the US. Three dozen articles a page, a few days each.',
      'It covers large rounds and valuations as well as early ones: a headline that names a round outside the user\'s is ruled out from the headline, unread.',
      'An article usually links the startup\'s own site in its first paragraphs.',
    ],
  },
}

const VC_NEWS_DAILY = 'https://www.vcnewsdaily.com/'
const vcndDay = (day: string): string => `https://vcnewsdaily.com/access/archivedate.php?date=${day}`

/**
 * VC News Daily's cards, on its home page (div.article-box) and on a day of
 * its archive (div.select-article): the headline, the date, and the sentence
 * under it.
 */
const VCND_CARDS = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const cards = [];
  const seen = new Set();
  for (const box of document.querySelectorAll('div.article-box, div.select-article')) {
    const a = [...box.querySelectorAll('a[href*="/venture-capital-funding/"]')].find(one => /\/[^/]+\/venture-capital-funding\/[a-z0-9]+$/i.test(one.href.split('?')[0]));
    const head = box.querySelector('h5, h4, h3');
    if (!a || !head) continue;
    const url = a.href.split('?')[0].split('#')[0];
    if (seen.has(url)) continue;
    seen.add(url);
    const date = box.querySelector('.posted-date');
    const line = box.querySelector('.article-paragraph, p');
    cards.push({ title: clean(head.innerText), url, date: date ? clean(date.innerText) : '', extra: line ? clean(line.innerText).replace(/\s*Read More\b.*$/i, '') : '' });
  }
  return cards;
})()`

export const VCND_NOTES = [
  'US startups, every round as it is announced. Each line is the whole of what it says: the company, the amount and round, the date, the city, and what the company builds.',
  'vcnewsdaily_list_rounds with no day lists the newest few days. For the rest of the window, call it once for each earlier weekday, with that day.',
  'Decide from the line: rule out, or go on to the startup\'s own site. The line counts as the announcement read, so its number is the source_link.',
  'It links no company site: use find_website.',
]

const isoDay = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`

/** VC News Daily's one tool: its newest rounds, or one earlier day's, each a whole line. */
export function vcNewsDailyTools(session: SourceSession, isRecorded: (url: string) => boolean): AnyTool[] {
  const { ctx, pages, since } = session
  const name = FUNDING_SOURCE_NAMES.vcnewsdaily
  return [
    defineTool(
      'vcnewsdaily_list_rounds',
      `List ${name}'s funding rounds: each with a number, its date, the headline (company, amount, round) and a sentence with the city and what the company builds. With no day, the newest few days; with a day, that day's rounds from its archive.`,
      { day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.').optional().describe('One earlier day inside the window, YYYY-MM-DD') },
      ({ day }) =>
        guarded(async () => {
          if (day && new Date(`${day}T23:59:59`) < since) return refuse(`${day} is before the hunt's window, which starts ${isoDay(since)}. Stop there.`)
          const wall = await openClear(ctx, day ? vcndDay(day) : VC_NEWS_DAILY)
          if (wall) return refuse(wall)
          const cards = await ctx.chrome.evaluate<Card[]>(VCND_CARDS)
          if (cards.length === 0) return day ? say(`${name}, ${day}: no rounds listed that day.`) : refuse(`${name} listed no rounds: its page may have changed. Finish with what you have.`)
          const dated = cards.map(card => ({ ...card, at: parseDate(card.date) }))
          const inside = dated.filter(card => !card.at || card.at >= since)
          const lines = inside.map(card => {
            // The card says all the article does: it is the announcement, read.
            pages.texts.set(linkKey(card.url), `${card.title}\n${card.extra}`)
            return `[${numberOf(pages, card.url)}] ${shortDate(card.at)} | ${card.title} | ${card.extra}${isRecorded(card.url) ? ' (already recorded by an earlier hunt: leave it)' : ''}`
          })
          ctx.count('listed', inside.length)
          const oldest = dated.reduce<Date | null>((least, card) => (card.at && (!least || card.at < least) ? card.at : least), null)
          const next = !day && oldest && oldest > since ? `The oldest here is ${isoDay(oldest)}. For earlier days back to ${isoDay(since)}, call again with one day at a time.` : ''
          return say([`${name}${day ? `, ${day}` : ''}: ${inside.length} rounds inside the window${dated.length - inside.length ? `, ${dated.length - inside.length} older and left out` : ''}.`, ...lines, next].filter(Boolean).join('\n'))
        }),
    ),
  ]
}
