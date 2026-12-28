import { rootOf } from '../../shared/mail-code'
import type { Company, Job } from '../../shared/types'
import { companyKey } from '../db/database'
import type { Store } from '../db/store'
import type { RunContext } from '../runs/engine'
import { waitFor } from './common'
import type { PostingRead } from './common'

/*
 * Which LinkedIn page is a company's own. Names repeat: four companies there
 * are called Zorba, and the one hiring is /company/getzorba/. A page counts
 * as theirs only once something shows it:
 * - the posting names it, or the company's page at Y Combinator does
 * - it gives the website the app knows to be the company's
 * - Claude points at words on it and in the posting that show one business
 * Until then nobody there is sent anything, and the page is not kept.
 */

/** A company page's slug, from its link or the slug itself. */
export const slugOf = (page: string): string | null => {
  const match = page.match(/\/company\/([^/?#]+)/) ?? page.match(/^([a-z0-9][a-z0-9-]*)$/i)
  return match?.[1] ? decodeURIComponent(match[1]).toLowerCase() : null
}

const pageLink = (slug: string): string => `https://www.linkedin.com/company/${encodeURIComponent(slug)}/`

/** A company's name without what a posting adds to it: "LearnTube.ai (backed by Google)" is "LearnTube.ai". */
export const plainCompany = (name: string): string => name.replace(/\s*\([^)]*\)/g, '').trim() || name.trim()

const isNamed = (name: string, company: string): boolean => companyKey(plainCompany(name)) === companyKey(plainCompany(company)) && !!companyKey(plainCompany(name))

/** LinkedIn's company search for exactly this name: left alone it "corrects" Okta to Okra. */
const searchUrl = (name: string): string => `https://www.linkedin.com/search/results/companies/?${new URLSearchParams({ keywords: plainCompany(name), spellCorrectionEnabled: 'false' }).toString()}`

export type FoundPage = { slug: string; name: string; about: string }
type Search = { found: FoundPage[]; signedOut: boolean }

const SIGNED_OUT = String.raw`/\/(login|authwall|checkpoint|uas)\b/.test(location.pathname)`

/** The pages LinkedIn's company search lists: each one's name, and what it says of itself. */
export const COMPANY_SEARCH = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const found = [];
  for (const a of (document.querySelector('main') || document.body).querySelectorAll('a[href*="/company/"]')) {
    const m = new URL(a.href).pathname.match(/^\/company\/([^/]+)/);
    // A result's first line is its name; the rest is what it does and where.
    const lines = (a.innerText || '').split('\n').map(clean).filter(Boolean);
    if (!m || !lines.length || found.some(one => one.slug === m[1])) continue;
    const card = a.closest('li, [role="listitem"]');
    const more = lines.length > 1 ? lines : ((card && card.innerText) || '').split('\n').map(clean).filter(Boolean);
    found.push({ slug: m[1], name: lines[0].slice(0, 80), about: more.filter(line => line !== lines[0] && !/^(Follow|Following|Message|Visit website)$/.test(line)).slice(0, 4).join(' | ').slice(0, 240) });
  }
  return { found: found.slice(0, 8), signedOut: ${SIGNED_OUT} };
})()`

type About = { name: string; website: string; text: string; notFound: boolean; signedOut: boolean }

/** A company page's About tab: what it says of itself, and the site it gives. */
export const ABOUT_SCRIPT = String.raw`(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const main = document.querySelector('main') || document.body;
  // Links off LinkedIn go through its own redirect.
  const outside = href => {
    try {
      const u = new URL(href);
      const to = /(^|\.)linkedin\.com$/.test(u.hostname) ? u.searchParams.get('url') : u.href;
      if (!to) return '';
      return /(^|\.)(linkedin\.com|lnkd\.in|bing\.com|google\.[a-z.]+|microsoft\.com)$/.test(new URL(to).hostname) ? '' : to;
    } catch { return ''; }
  };
  const heading = main.querySelector('h1');
  const lines = main.innerText.split('\n').map(clean).filter(Boolean);
  return {
    name: clean(heading && heading.innerText),
    website: [...main.querySelectorAll('a[href^="http"]')].map(a => outside(a.href)).find(Boolean) || '',
    text: lines.filter((line, i) => line !== lines[i - 1]).slice(0, 60).join('\n').slice(0, 2500),
    notFound: /Page not found|This page doesn.t exist/i.test(document.body.innerText.slice(0, 2000)),
    signedOut: ${SIGNED_OUT},
  };
})()`

/** A startup's page at Y Combinator, titled "Zorba: what it does | Y Combinator": it links the startup's LinkedIn page, and its site by its address. */
const YC_SCRIPT = String.raw`(() => {
  const pages = [...new Set([...document.querySelectorAll('a[href*="linkedin.com/company/"]')].map(a => a.href))];
  const bare = text => (text || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  const site = [...document.querySelectorAll('a[href^="http"]')].find(a => bare(a.innerText) && bare(a.innerText) === bare(a.href) && !/(^|\.)ycombinator\.com$/.test(new URL(a.href).hostname));
  return { name: document.title.split(/[:|]/)[0].trim(), website: site ? site.href : '', page: pages.length === 1 ? pages[0] : '' };
})()`

const squash = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Fewer letters than this could be found in anything. */
const QUOTE_MIN = 12

export class CompanyPage {
  /** The page, once shown to be the company's own. */
  slug: string | null
  /** LinkedIn answered: its search was read, or a page's people were. Signed out or cut short, nothing is learned about the company. */
  isRead = false
  /** Pages the posting, or Y Combinator, gives as the company's. */
  private readonly given = new Set<string>()
  /** Pages LinkedIn's search listed. An address from anywhere else is a guess. */
  private readonly listed = new Set<string>()
  /** What each page looked at says of itself. */
  private readonly abouts = new Map<string, string>()
  /** The company's own sites, by their root: "getzorba.com". */
  private readonly sites = new Set<string>()
  private posting: string
  private isAtYc: boolean

  constructor(
    private readonly store: Store,
    private readonly company: Company,
    job: Job | null = null,
  ) {
    this.slug = company.linkedinUrl ? slugOf(company.linkedinUrl) : null
    this.posting = job ? [job.role, job.notes].join('\n') : ''
    this.isAtYc = job?.portal === 'workatastartup' || /\(YC\b/i.test(company.name)
    if (company.website) this.addSite(company.website, true)
    if (job?.link) this.addSite(job.link)
  }

  /** Takes in a posting read in this session: the page it names, the site it applies on, its words. */
  heard(read: PostingRead): void {
    this.posting += `\n${read.text}`
    if (read.applyUrl) this.addSite(read.applyUrl)
    // A recruiter's posting shows the recruiter's page, not its client's.
    const slug = read.company && isNamed(read.company.name, this.company.name) ? slugOf(read.company.page) : null
    if (slug) this.given.add(slug)
  }

  /**
   * The page to read people from: the one that is theirs, `asked`, or what
   * the posting or LinkedIn's search gives. Otherwise the line to answer
   * instead: which pages there are to choose from, or that there is none.
   */
  async pick(ctx: RunContext, name: string, asked: string | null): Promise<{ slug: string } | { line: string }> {
    if (this.slug) return !asked || asked === this.slug ? { slug: this.slug } : { line: `Its page is known: /company/${this.slug}/. Leave company_page out.` }
    if (asked) {
      if (this.given.has(asked) || this.listed.has(asked)) return { slug: asked }
      return { line: `/company/${asked}/ is a guess: neither the posting nor LinkedIn's search gave it. Leave company_page out to search by name.` }
    }
    await this.askYc(ctx)
    const [given] = this.given
    if (given) return { slug: given }

    await ctx.chrome.openPage(searchUrl(name))
    await waitFor(ctx, `document.querySelector('main a[href*="/company/"]')`, 8000)
    const { found, signedOut } = await ctx.chrome.evaluate<Search>(COMPANY_SEARCH)
    if (signedOut) return { line: 'LinkedIn is signed out in the app\'s Chrome. Call hand_to_user with what "sign-in", then try again.' }
    this.isRead = true
    for (const one of found) this.listed.add(one.slug.toLowerCase())
    if (this.sites.size) {
      // Its website is known: the page that gives the same one is theirs, whatever it is called.
      for (const one of found.slice(0, 4)) {
        await this.look(ctx, one.slug.toLowerCase())
        if (this.slug) return { slug: this.slug }
      }
    }
    const named = found.filter(one => isNamed(one.name, name))
    if (named.length === 1) return { slug: named[0]!.slug.toLowerCase() }
    if (!found.length) return { line: `LinkedIn lists no company called "${name}".` }
    return {
      line: [
        `${named.length ? `${named.length} pages are called "${plainCompany(name)}"` : `No page is called exactly "${plainCompany(name)}"`}. LinkedIn lists:`,
        ...found.map(one => `- ${one.name} (/company/${one.slug}/)${one.about ? `: ${one.about}` : ''}`),
        'If one is plainly the business in the posting, call this again with it as company_page. If you cannot tell, finish without it.',
      ].join('\n'),
    }
  }

  /** Reads what a page says of itself, once, and takes it as theirs when the posting or the website shows it. */
  async look(ctx: RunContext, slug: string): Promise<void> {
    if (this.slug || this.abouts.has(slug)) return
    if (this.given.has(slug)) return this.keep(slug)
    await ctx.chrome.openPage(`${pageLink(slug)}about/`)
    await waitFor(ctx, `document.querySelector('main h1') || /Page not found|This page doesn.t exist/i.test(document.body.innerText)`, 8000)
    const about = await ctx.chrome.evaluate<About>(ABOUT_SCRIPT)
    if (about.signedOut || about.notFound) return
    this.abouts.set(slug, about.text)
    const site = siteOf(about.website)
    if (site && this.sites.has(site)) this.keep(slug)
  }

  /** What a page says of itself, for Claude to hold against the posting. */
  about(slug: string): string {
    return this.abouts.get(slug) ?? ''
  }

  /** Takes a page as theirs on words found on it and in the posting. Answers what is wrong with them, or null once it is kept. */
  confirm(slug: string, pageSays: string, postingSays: string): string | null {
    if (this.slug) return this.slug === slug ? null : `/company/${this.slug}/ is already known to be theirs.`
    const about = this.abouts.get(slug)
    if (!about) return `Look at /company/${slug}/ with linkedin_find_people first.`
    const isIn = (quote: string, text: string): boolean => squash(quote).length >= QUOTE_MIN && ` ${squash(text)} `.includes(` ${squash(quote)} `)
    if (!isIn(pageSays, about)) return 'page_says is not on that page. Copy a line of it exactly.'
    if (!isIn(postingSays, this.posting)) return 'posting_says is not in the posting as you read it. Copy a line of it exactly.'
    this.keep(slug)
    return null
  }

  /** Reads the startup's own page at Y Combinator, once, when the job came from there. */
  private async askYc(ctx: RunContext): Promise<void> {
    if (!this.isAtYc || this.given.size) return
    this.isAtYc = false
    const name = plainCompany(this.company.name)
    await ctx.chrome.openPage(`https://www.ycombinator.com/companies/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`)
    await waitFor(ctx, `document.querySelector('a[href*="linkedin.com/company/"]') || /not found/i.test(document.title)`, 5000)
    const yc = await ctx.chrome.evaluate<{ name: string; website: string; page: string }>(YC_SCRIPT)
    if (!isNamed(yc.name, name)) return
    if (yc.website) this.addSite(yc.website, true)
    const slug = slugOf(yc.page)
    if (slug) this.given.add(slug)
  }

  /** Adds a site as the company's own: one it is known by, or one whose address holds its name. A job board's address does not. */
  private addSite(link: string, isTheirs = false): void {
    const site = siteOf(link)
    if (!site) return
    const label = companyKey(site.split('.')[0]!)
    const name = companyKey(plainCompany(this.company.name))
    if (isTheirs || (name.length >= 4 && label.includes(name))) this.sites.add(site)
  }

  private keep(slug: string): void {
    this.slug = slug
    if (!this.company.linkedinUrl) this.store.companies.setLinks(this.company.id, { linkedinUrl: pageLink(slug) })
  }
}

/** A link's site by its root, or null for none. */
function siteOf(link: string): string | null {
  try {
    return rootOf(new URL(link).hostname)
  } catch {
    return null
  }
}
