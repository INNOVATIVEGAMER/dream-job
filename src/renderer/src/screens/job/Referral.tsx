import type { JSX, ReactNode } from 'react'

import { ArrowSquareOutIcon, CheckCircleIcon, PaperPlaneTiltIcon, UserCheckIcon, WarningIcon, XCircleIcon } from '@phosphor-icons/react'

import { APPLIED_BEFORE, firstName } from '../../../../shared/referral'
import { REFERRAL_STATUSES } from '../../../../shared/types'
import type { Job, Referral } from '../../../../shared/types'
import { api } from '../../lib/api'
import { day, when, whenIn } from '../../lib/format'
import { useAppStatus } from '../../lib/status'
import { attempt, Group } from '../../ui/common'
import { Button } from '../../ui/nx'

/** A referral link as it reads: the site and where it goes, without the codes it carries. */
export function linkText(link: string): string {
  try {
    const { hostname, pathname } = new URL(link)
    return `${hostname.replace(/^www\./, '')}${pathname.replace(/\/+$/, '')}`
  } catch {
    return link
  }
}

const openLink = (link: string): void => void attempt(() => api.chrome.openUrl(link))

/** The name part of `Contoso Careers <jobs@contoso.com>`. */
const senderName = (from: string): string => from.replace(/\s*<[^>]*>\s*$/, '').trim() || from

/** "30 Dec 18:25", from the date Gmail shows, such as "Wed, 30 Dec 2026, 18:25". */
function mailDay(date: string): string {
  const at = Date.parse(date.replace(/[\u202f\u00a0]/g, ' ').replace(/^\w{3}, /, ''))
  return Number.isNaN(at) ? date : whenIn(new Date(at).toISOString())
}

type Look = { icon: ReactNode; title: string; detail: string; foot: string }

/** What the box says, by what came of the referral. `applied` is when an earlier application went out. */
function lookOf(referral: Referral, company: string, applied: string | null, isNext: boolean): Look {
  const { name, email, state, tried, note, need } = referral
  const whose = name ? `${firstName(name)}'s` : 'the'
  switch (state) {
    case 'applied':
      return { icon: <CheckCircleIcon size={16} className="nx:text-success-subtle-foreground" />, title: `Applied through ${whose} referral`, detail: `${when(tried)}, on the link from the email`, foot: note }
    case 'refused':
      return {
        icon: <WarningIcon size={16} className="nx:text-warning-subtle-foreground" />,
        title: `${company} already has your application`,
        detail: `${note === APPLIED_BEFORE ? (applied ? `It was sent ${day(applied)}.` : '') : `${applied ? `It was sent ${day(applied)}, and the` : 'The'} site takes only one.`} ${name ? `${firstName(name)}'s` : 'The'} referral is not on it yet`.trim(),
        foot: note === APPLIED_BEFORE ? 'Nothing was withdrawn' : `Tried ${whenIn(tried)}. Nothing was withdrawn`,
      }
    case 'closed':
      return { icon: <XCircleIcon size={16} className="nx:text-muted-foreground" />, title: 'The job has closed', detail: `${name ? `${firstName(name)}'s` : 'The'} link no longer takes applications`, foot: `Tried ${whenIn(tried)}` }
    default:
      return {
        icon: <UserCheckIcon size={16} className="nx:text-success-subtle-foreground" />,
        title: name ? `${name} referred you` : 'You were referred',
        detail: email ? `Email from ${senderName(email.from)}, ${mailDay(email.date)}` : `Added ${whenIn(referral.at)}`,
        foot: need ? `Left for you: ${need}` : isNext ? 'The next routine applies through this link first' : '',
      }
  }
}

function Row({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="nx:grid nx:items-center nx:gap-2 nx:min-h-8" style={{ gridTemplateColumns: '96px minmax(0, 1fr)' }}>
      <span className="nx:typography-body-small nx:text-muted-foreground">{label}</span>
      <div className="nx:min-w-0 nx:typography-body-small nx:truncate">{children}</div>
    </div>
  )
}

/** Someone referred you and an email gave a link: apply through it, or see what came of it. */
export function ReferralSection({ referral, job, applied, onApply }: { referral: Referral; job: Job; applied: string | null; onApply: () => void }): JSX.Element {
  const status = useAppStatus()
  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting' || status?.routine?.status === 'running'
  const isOpen = referral.state === 'new' && REFERRAL_STATUSES.includes(job.status)
  const { icon, title, detail, foot } = lookOf(referral, job.company, applied, isOpen)
  const { email, link, name, personId } = referral
  return (
    <Group title="Referral">
      <div className="nx:flex nx:flex-col nx:gap-3 nx:p-4 nx:rounded-md nx:border-default nx:border-border-default nx:bg-container">
        <div className="nx:flex nx:items-center nx:gap-2">
          <span className="nx:inline-flex">{icon}</span>
          <div className="nx:flex nx:flex-col nx:min-w-0">
            <span className="nx:typography-label-default">{title}</span>
            <span className="nx:typography-body-small nx:text-muted-foreground">{detail}</span>
          </div>
        </div>
        {isOpen && (
          <div className="nx:flex nx:flex-col">
            <Row label="Referral link">
              <button type="button" title={link} className="nx:flex nx:items-center nx:gap-1 nx:max-w-full nx:bg-transparent nx:border-0 nx:p-0 nx:cursor-pointer nx:typography-body-small nx:text-foreground" onClick={() => openLink(link)}>
                <span className="nx:truncate">{linkText(link)}</span>
                <ArrowSquareOutIcon className="nx:shrink-0" />
              </button>
            </Row>
            <Row label="Job">{[job.role, job.reqId].filter(Boolean).join(', ')}</Row>
            {referral.applyBy && <Row label="Apply by">{day(referral.applyBy)}</Row>}
          </div>
        )}
        <div className="nx:flex nx:items-center nx:gap-2">
          <span className="nx:flex-1 nx:min-w-0 nx:typography-body-small nx:text-muted-foreground">{foot}</span>
          {email && (
            <Button variant="ghost" size="sm" onClick={() => openLink(email.link)}>
              Open email
            </Button>
          )}
          {isOpen && applied && (
            <Button variant="ghost" size="sm" disabled={isBusy} onClick={() => void attempt(() => api.tracker.appliedBefore(job.id), personId ? `A message to ${firstName(name)} is ready` : 'Noted')}>
              I already applied
            </Button>
          )}
          {isOpen ? (
            <Button size="sm" startIcon={<PaperPlaneTiltIcon />} disabled={isBusy} onClick={onApply}>
              Apply with the referral
            </Button>
          ) : (
            <Button variant="ghost" size="sm" endIcon={<ArrowSquareOutIcon />} onClick={() => openLink(link)}>
              Referral link
            </Button>
          )}
        </div>
      </div>
    </Group>
  )
}
