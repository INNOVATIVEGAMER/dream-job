import type { JSX, ReactNode } from 'react'

import { ClockIcon, PaperPlaneTiltIcon } from '@phosphor-icons/react'

import { HELPING_DAYS } from '../../../../shared/asking'
import type { Wait } from '../../../../shared/asking'
import { firstName } from '../../../../shared/referral'
import type { Job } from '../../../../shared/types'
import { api } from '../../lib/api'
import { day } from '../../lib/format'
import { useAppStatus } from '../../lib/status'
import { attempt, Group } from '../../ui/common'
import { DayPicker } from '../../ui/DayPicker'
import { Button } from '../../ui/nx'

const QUICK = [
  ['Tomorrow', 1],
  ['In 5 days', 5],
  ['In a week', 7],
] as const

/** "Sana Rao and Leena Joshi", or the first two and how many more. */
function namesOf(names: string[]): string {
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
  return names.length < 2 ? (names[0] ?? 'Nobody yet') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** What becomes of the job with no referral, by why the wait ends when it does. */
function footOf({ from, closesOn, isRoutineOn, asked }: Wait): string {
  if (!isRoutineOn) return 'The daily routine is off, so nothing is asked or applied to by itself'
  switch (from) {
    case 'helping':
      return `With no referral by then, ${HELPING_DAYS} days after it was found, the routine applies`
    case 'referred':
      return `With no email from the company by then, the routine applies and names ${firstName(asked.find(one => one.state === 'referred')?.name ?? 'them')} on the form`
    case 'closes':
      return `The posting closes ${day(closesOn)}, so the routine applies a day before`
    case 'nobody':
      return 'Nobody there can refer you, so the next routine applies'
    default:
      return 'With no referral by then, the routine applies as usual'
  }
}

function Row({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="nx:grid nx:items-center nx:gap-2 nx:min-h-8" style={{ gridTemplateColumns: '96px minmax(0, 1fr)' }}>
      <span className="nx:typography-body-small nx:text-muted-foreground">{label}</span>
      <div className="nx:min-w-0 nx:typography-body-small">{children}</div>
    </div>
  )
}

/** A job that is not applied to yet, so that a referral can come first: who was asked, until when it waits, and a way not to. */
export function ReferralFirst({ job, wait, onApply }: { job: Job; wait: Wait; onApply: () => void }): JSX.Element {
  const status = useAppStatus()
  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting' || status?.routine?.status === 'running'
  const isAsking = job.status === 'asking'
  const referrer = wait.asked.find(one => one.state === 'referred')
  const helpers = wait.asked.filter(one => one.state === 'helping').map(one => one.name)
  const helped = referrer ? `${referrer.name} referred you` : helpers.length ? `${namesOf(helpers)} ${helpers.length === 1 ? 'is' : 'are'} helping` : 'Someone there wrote back'
  return (
    <Group title="Referral first">
      <div className="nx:flex nx:flex-col nx:gap-3 nx:p-4 nx:rounded-md nx:border-default nx:border-border-default nx:bg-container">
        <div className="nx:flex nx:items-center nx:gap-2">
          <span className="nx:inline-flex nx:text-muted-foreground">
            <ClockIcon size={16} />
          </span>
          <div className="nx:flex nx:flex-col nx:min-w-0">
            <span className="nx:typography-label-default">{isAsking ? 'Asking for a referral before applying' : 'Not applied yet, so the referral can come first'}</span>
            <span className="nx:typography-body-small nx:text-muted-foreground">{isAsking ? 'Nobody is helping yet' : `Found ${day(job.found)}. ${helped}`}</span>
          </div>
        </div>
        <div className="nx:flex nx:flex-col">
          {isAsking && (
            <>
              <Row label="Requests">{wait.requests ? `${wait.requests} sent, ${wait.accepted} accepted` : 'None sent yet'}</Row>
              <Row label="Asked">{namesOf(wait.asked.map(one => one.name))}</Row>
            </>
          )}
          {wait.on && (
            <Row label="Applies on">
              <DayPicker on={wait.on} label="Apply on" describe="Applies on" align="start" quick={QUICK} onSave={on => void attempt(() => api.tracker.setApplyOn(job.id, on), `Applies ${day(on)}`)}>
                <span className="nx:typography-body-small nx:text-muted-foreground">A date you pick stays, unless the posting closes sooner. A referral link is used as soon as it comes.</span>
              </DayPicker>
            </Row>
          )}
        </div>
        <div className="nx:flex nx:flex-wrap nx:items-center nx:gap-2">
          <span className="nx:grow nx:basis-[240px] nx:typography-body-small nx:text-muted-foreground">{footOf(wait)}</span>
          <Button variant="outline" size="sm" startIcon={<PaperPlaneTiltIcon />} disabled={isBusy} onClick={onApply}>
            Apply now
          </Button>
        </div>
      </div>
    </Group>
  )
}
