import type { FundingSource } from '../../shared/funded'
import { linkKey } from '../../shared/links'
import type { AnyTool } from '../runs/engine'
import { newsTools } from './common'
import type { SourceSession } from './common'
import { NEWS, VCND_NOTES, vcNewsDailyTools } from './news'
import { LAUNCH_YC_NOTES, launchYcTools, YC_DIRECTORY_NOTES, ycDirectoryTools } from './yc'

export { sourceSession, toolPrefix } from './common'
export type { SourceSession } from './common'

/** What a hunt is told about its source: notes from its live pages, as each portal has its playbook. */
export const SOURCE_NOTES: Record<FundingSource, string[]> = {
  'yc-directory': YC_DIRECTORY_NOTES,
  'launch-yc': LAUNCH_YC_NOTES,
  entrackr: NEWS.entrackr.notes,
  inc42: NEWS.inc42.notes,
  techcrunch: NEWS.techcrunch.notes,
  vcnewsdaily: VCND_NOTES,
}

/**
 * A funding source's own tools, for the hunt: its listings read by code into
 * one line per startup or article, and one article or company page read into
 * its text and the links that leave the site. `seen` says what earlier hunts
 * already know, so a list leaves it out or marks it.
 */
export function sourceTools(session: SourceSession, source: FundingSource, seen: { name: (name: string) => boolean; links: Set<string> }): AnyTool[] {
  const isRecorded = (url: string): boolean => seen.links.has(linkKey(url))
  switch (source) {
    case 'yc-directory':
      return ycDirectoryTools(session, seen.name)
    case 'launch-yc':
      return launchYcTools(session, seen.name)
    case 'vcnewsdaily':
      return vcNewsDailyTools(session, isRecorded)
    default:
      return newsTools(session, NEWS[source], isRecorded)
  }
}
