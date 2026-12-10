import type { JSX, ReactNode } from 'react'

import { ArrowSquareOutIcon, CheckIcon } from '@phosphor-icons/react'

import { FUNDED_STAGE_NAMES, FUNDING_SOURCE_NAMES, MESSAGE_STATE_NAMES } from '../../../shared/funded'
import type { FundedDetail, FundedMessage, MessageState } from '../../../shared/funded'
import { api } from '../lib/api'
import { day, initials } from '../lib/format'
import { go } from '../lib/router'
import { attempt, Group } from '../ui/common'
import { Avatar, AvatarFallback, Badge, Button } from '../ui/nx'
import { roundText } from './Funded'

const HOVER = 'nx:opacity-0 nx:group-hover:opacity-100 nx:focus-within:opacity-100 nx:transition-opacity'

type Variant = 'information' | 'default' | 'success' | 'error' | 'secondary' | 'warning'

const MESSAGE_VARIANT: Record<MessageState, Variant> = {
  draft: 'warning',
  approved: 'information',
  skipped: 'secondary',
  sent: 'default',
  requested: 'secondary',
  replied: 'success',
  bounced: 'error',
}

/** What was sent to someone, in a few words, or that nothing was yet. */
function sentNote(message: FundedMessage | null): string {
  if (!message) return 'Not written to yet'
  if (message.state === 'draft' || message.state === 'approved') return message.kind === 'follow-up' ? 'Follow-up written' : message.channel === 'email' ? 'Email written' : 'Message written'
  if (message.state === 'requested') return `Requested ${day(message.sent)}`
  if (message.kind === 'follow-up') return `Followed up ${day(message.sent)}`
  return `${message.channel === 'email' ? 'Emailed' : 'Messaged'} ${day(message.sent)}`
}

/** The round a startup raised, in the source's own words, and why it fits the user. */
export function FundingGroups({ funded }: { funded: FundedDetail }): JSX.Element {
  const facts = [day(funded.announced), funded.investors].filter(Boolean).join(' · ')
  return (
    <>
      <Group
        title="Funding"
        action={
          funded.sourceLink ? (
            <Button variant="ghost" size="sm" endIcon={<ArrowSquareOutIcon />} onClick={() => void attempt(() => api.chrome.openUrl(funded.sourceLink!))}>
              {FUNDING_SOURCE_NAMES[funded.source]}
            </Button>
          ) : undefined
        }
      >
        <div className="nx:flex nx:flex-wrap nx:items-baseline nx:gap-2">
          <span className="nx:typography-label-default">{roundText(funded)}</span>
          {facts && <span className="nx:typography-body-small nx:text-muted-foreground">{facts}</span>}
        </div>
        {funded.line && <q className="nx:typography-body-small nx:text-muted-foreground">{funded.line}</q>}
        {funded.stage === 'ruled-out' && funded.ruleLine && <span className="nx:typography-body-small">Ruled out: {funded.ruleLine}</span>}
      </Group>
      {funded.scoreReasons.length > 0 && (
        <Group title="Why it fits" action={funded.score !== null ? <span className="nx:typography-body-small">Score {funded.score}</span> : undefined}>
          <ul className="nx:m-0 nx:p-0 nx:list-none nx:flex nx:flex-col">
            {funded.scoreReasons.map(reason => (
              <li key={reason} className="nx:flex nx:items-center nx:gap-2 nx:min-h-7">
                <CheckIcon size={14} className="nx:shrink-0 nx:text-success-subtle-foreground" />
                <span className="nx:typography-body-small">{reason}</span>
              </li>
            ))}
          </ul>
        </Group>
      )}
    </>
  )
}

/** One person at a funded startup: how to reach them, what was sent, and where it stands. */
function FundedPersonRow({ person }: { person: FundedDetail['people'][number] }): JSX.Element {
  const message = person.message
  const reach = person.email ? `${person.email}${person.emailSource === 'likely' ? ', likely' : ''}` : 'no email found'
  const isWaiting = message?.state === 'draft' || message?.state === 'approved'
  return (
    <div className="nx:group nx:flex nx:items-center nx:gap-2 nx:min-h-9">
      <Avatar size="xs">
        <AvatarFallback>{initials(person.name)}</AvatarFallback>
      </Avatar>
      <span className="nx:typography-label-default nx:whitespace-nowrap">{person.name}</span>
      <span className="nx:typography-body-small nx:text-muted-foreground nx:truncate nx:flex-1 nx:min-w-0" title={person.emailNote || undefined}>
        {[person.title, reach].filter(Boolean).join(' · ')}
      </span>
      {isWaiting ? (
        <button type="button" className="nx:bg-transparent nx:border-0 nx:p-0 nx:cursor-pointer nx:typography-body-small nx:text-foreground nx:underline nx:whitespace-nowrap" onClick={() => go('/funded/review')}>
          {sentNote(message)}
        </button>
      ) : (
        <span className="nx:typography-body-small nx:text-muted-foreground nx:whitespace-nowrap">{sentNote(message)}</span>
      )}
      {message && (
        <Badge variant={MESSAGE_VARIANT[message.state]} fill="light" isCaps={false}>
          {MESSAGE_STATE_NAMES[message.state]}
        </Badge>
      )}
      {person.linkedinUrl && (
        <div className={HOVER}>
          <Button variant="ghost" size="icon-sm" aria-label={`${person.name} on LinkedIn`} onClick={() => void attempt(() => api.chrome.openUrl(person.linkedinUrl!))}>
            <ArrowSquareOutIcon />
          </Button>
        </div>
      )}
    </div>
  )
}

/** The people at a funded startup the user may write to, in the same rows the company page lists everyone in. */
export function FundedPeople({ funded }: { funded: FundedDetail }): JSX.Element | null {
  if (funded.people.length === 0) return null
  return (
    <div className="nx:flex nx:flex-col">
      {funded.people.map(person => (
        <FundedPersonRow key={person.id} person={person} />
      ))}
    </div>
  )
}

/** A funded startup's own lines for the company page's side panel. */
export function fundedProps(funded: FundedDetail): [string, ReactNode][] {
  const link = (label: string, url: string): ReactNode => (
    <Button variant="ghost" size="sm" className="nx:px-0" endIcon={<ArrowSquareOutIcon />} onClick={() => void attempt(() => api.chrome.openUrl(url))}>
      {label}
    </Button>
  )
  return [
    ['In Funded', FUNDED_STAGE_NAMES[funded.stage]],
    ...(funded.location ? ([['Where', funded.location]] as [string, ReactNode][]) : []),
    ...(funded.roles ? ([['Open roles', funded.roles]] as [string, ReactNode][]) : []),
    ...(funded.careersUrl ? ([['Careers', link('Careers page', funded.careersUrl)]] as [string, ReactNode][]) : []),
  ]
}
