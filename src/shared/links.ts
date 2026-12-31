import type { Portal } from './types'

/** Query parameters that only track where a click came from. */
const TRACKING = /^(utm_.+|gh_src|lever-source|source|src|ref|refid|trk|trackingid|ccuid|iis|iisn)$/i

/** A link without tracking parameters or a fragment: what the tracker saves and a referral message sends. */
export function cleanLink(url: string): string {
  try {
    const parsed = new URL(url.trim())
    for (const key of [...parsed.searchParams.keys()]) if (TRACKING.test(key)) parsed.searchParams.delete(key)
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return url.trim()
  }
}

/** Two links to the same page compare equal: host, path and query, without tracking, `www.` or a trailing slash. */
export function linkKey(url: string): string {
  try {
    const parsed = new URL(cleanLink(url))
    return `${parsed.hostname.replace(/^www\./, '')}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`.toLowerCase()
  } catch {
    return url.trim().toLowerCase()
  }
}

/** Each portal's own hosts. */
const PORTAL_HOSTS: Record<Portal, RegExp> = {
  linkedin: /(^|\.)linkedin\.com$/,
  wellfound: /(^|\.)(wellfound\.com|angel\.co)$/,
  instahyre: /(^|\.)instahyre\.com$/,
  jsgurujobs: /(^|\.)jsgurujobs\.com$/,
  onlyfrontendjobs: /(^|\.)onlyfrontendjobs\.com$/,
  workatastartup: /(^|\.)workatastartup\.com$/,
  weekday: /(^|\.)weekday\.works$/,
}

/** The portal a URL belongs to, if any. */
export function portalOf(url: string): Portal | null {
  try {
    const { hostname } = new URL(url)
    return (Object.keys(PORTAL_HOSTS) as Portal[]).find(portal => PORTAL_HOSTS[portal].test(hostname)) ?? null
  } catch {
    return null
  }
}

/** A link on one of the portals the app drives, as opposed to a company's own apply page. */
export const isPortalLink = (url: string | null | undefined): boolean => !!url && portalOf(url) !== null
