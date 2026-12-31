import { z } from 'zod'

import { cleanLink, linkKey, portalOf } from '../../shared/links'
import { guarded, readPage, refuse, say } from '../browser/tools'
import { defineTool } from '../runs/engine'
import type { AnyTool, RunContext } from '../runs/engine'

/**
 * The apply pages a session asked for and what it saw on them, by link key.
 * The flows' record tools build each job's apply link from these and check
 * Claude's quotes against the text, so nothing is taken on Claude's word.
 */
export type ApplyPages = {
  /** Every link read_apply_page was asked to open, whether or not it opened. */
  tried: Set<string>
  /** Every page it read: as asked for, and where it landed. */
  read: Set<string>
  /** The text each page answered, by the key asked for and the key landed on. */
  texts: Map<string, string>
  /** Where each link asked for landed after redirects, cleaned. */
  landed: Map<string, string>
}

export const applyPages = (): ApplyPages => ({ tried: new Set(), read: new Set(), texts: new Map(), landed: new Map() })

/**
 * Opens a posting's own apply page off the portal and reads it whole. That
 * page, not the portal's copy, is the final word on the job: portals keep
 * postings up after they close, and their facts drift. `isAllowed` holds it to
 * certain links, such as those of the message being read.
 */
export function applyPageTool(ctx: RunContext, pages: ApplyPages, isAllowed: (url: string) => boolean = () => true): AnyTool {
  return defineTool(
    'read_apply_page',
    "Open a posting's own apply page, off the portal (the company's site or its applicant tracking system, the link read_job gives), and read it whole: the URL it landed on after redirects, and its text. Read only: nothing on it is clicked, typed or sent.",
    { url: z.string().max(2000).describe('The apply link, as read_job gave it') },
    ({ url }) =>
      guarded(async () => {
        const target = url.trim()
        if (!/^https?:\/\//i.test(target)) return refuse('Give the full https link, as read_job gave it.')
        if (portalOf(target)) return refuse("That link is on a portal, not the company's own page: read it with the portal's read_job.")
        if (!isAllowed(target)) return refuse('That link is not in what you are reading. Give one that is, as it is written there.')
        const key = linkKey(target)
        pages.tried.add(key)
        await ctx.chrome.openPage(target)
        const landed = cleanLink((await ctx.chrome.page().catch(() => ({ url: target }))).url)
        // The whole page, never cut short: the requirements are often at the bottom.
        const text = await readPage(ctx, 'page', Infinity, 0)
        for (const one of [key, linkKey(landed)]) {
          pages.read.add(one)
          pages.texts.set(one, text)
        }
        pages.landed.set(key, landed)
        ctx.count('read')
        return say(`Landed on: ${landed}\n${text}`)
      }),
  )
}
