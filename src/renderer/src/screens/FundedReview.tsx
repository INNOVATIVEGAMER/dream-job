import { useEffect, useState } from 'react'
import type { JSX } from 'react'

import { ArrowCounterClockwiseIcon, ArrowSquareOutIcon, CheckCircleIcon, CheckIcon, FilePdfIcon, PaperPlaneTiltIcon } from '@phosphor-icons/react'

import { EMAIL_SOURCE_NAMES } from '../../../shared/funded'
import type { FundedMessageRow } from '../../../shared/funded'
import { api } from '../lib/api'
import { useData } from '../lib/data'
import { initials, plural } from '../lib/format'
import { go } from '../lib/router'
import { useAppStatus } from '../lib/status'
import { attempt, ErrorNote, Group, Loading, Page } from '../ui/common'
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  EmptyState,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  Kbd,
  KbdGroup,
  Textarea,
} from '../ui/nx'

/** What a message is, in a word: an email, a follow-up, or a LinkedIn message. */
const kindOf = (message: FundedMessageRow): string => (message.channel === 'linkedin' ? 'LinkedIn message' : message.kind === 'follow-up' ? 'Follow-up' : 'Email')

/** One message in the list on the left: the startup, who it is to, and how it goes. */
function ListItem({ message, isOn, onPick }: { message: FundedMessageRow; isOn: boolean; onPick: () => void }): JSX.Element {
  const mark =
    message.state === 'approved' ? (
      <CheckCircleIcon size={16} aria-label="Approved" className="nx:text-success-subtle-foreground" />
    ) : message.channel === 'linkedin' ? (
      <Badge variant="secondary" fill="outline" isCaps={false}>
        LinkedIn
      </Badge>
    ) : message.kind === 'follow-up' ? (
      <Badge variant="secondary" fill="light" isCaps={false}>
        Follow-up
      </Badge>
    ) : message.emailSource === 'likely' ? (
      <Badge variant="warning" fill="light" isCaps={false}>
        Likely
      </Badge>
    ) : null
  return (
    <button
      type="button"
      aria-current={isOn ? 'true' : undefined}
      onClick={onPick}
      className={`nx:flex nx:items-center nx:gap-2 nx:min-h-13 nx:box-border nx:px-2 nx:py-2 nx:border-0 nx:rounded-md nx:cursor-pointer nx:text-left ${isOn ? 'nx:bg-primary-subtle nx:text-primary-subtle-foreground' : 'nx:bg-transparent nx:text-foreground nx:hover:bg-background-hover'}`}
    >
      <span className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
        <span className="nx:typography-label-default nx:truncate">{message.company}</span>
        <span className={`nx:typography-body-small nx:truncate ${isOn ? '' : 'nx:text-muted-foreground'}`}>{[message.person, message.title].filter(Boolean).join(' · ')}</span>
      </span>
      {mark}
    </button>
  )
}

/** One message, yours to change before it goes: who it is to, the address and where it came from, and every word. */
function Draft({ message, resumeName, onNext }: { message: FundedMessageRow; resumeName: string | null; onNext: () => void }): JSX.Element {
  const status = useAppStatus()
  const [to, setTo] = useState(message.to ?? '')
  const [subject, setSubject] = useState(message.subject)
  const [body, setBody] = useState(message.body)
  const [note, setNote] = useState<string | null>(null)
  const isEmail = message.channel === 'email'
  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting'
  const isChanged = to !== (message.to ?? '') || subject !== message.subject || body !== message.body

  /** Keeps what you typed; answers whether it was saved. */
  const save = async (): Promise<boolean> => {
    if (!isChanged) return true
    return (await attempt(async () => (await api.funded.editMessage(message.id, { ...(isEmail ? { to, subject } : {}), body }), true))) === true
  }
  const decide = async (state: 'approved' | 'skipped' | 'draft'): Promise<void> => {
    if (state === 'approved' && !(await save())) return
    await attempt(() => api.funded.decide(message.id, state))
    if (state !== 'draft') onNext()
  }
  const rewrite = async (): Promise<void> => {
    if (await attempt(() => api.flows.rewrite(message.id, note ?? ''))) go('/run')
  }

  return (
    <div
      className="nx:max-w-[680px] nx:flex nx:flex-col nx:gap-6"
      onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && message.state === 'draft') void decide('approved')
      }}
    >
      <div className="nx:flex nx:items-center nx:gap-3">
        <Avatar size="sm">
          <AvatarFallback>{initials(message.person)}</AvatarFallback>
        </Avatar>
        <div className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
          <h1 className="nx:typography-heading-small nx:m-0">{message.person}</h1>
          <span className="nx:typography-body-small nx:text-muted-foreground">
            {[message.title, message.company].filter(Boolean).join(', ')}
            {message.round ? ` · ${message.round}` : ''}
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={() => go(`/company/${message.companyId}`)}>
          {message.company}
        </Button>
        {message.linkedinUrl && (
          <Button variant="ghost" size="icon-sm" aria-label={`${message.person} on LinkedIn`} onClick={() => void attempt(() => api.chrome.openUrl(message.linkedinUrl!))}>
            <ArrowSquareOutIcon />
          </Button>
        )}
      </div>

      <FieldGroup>
        {isEmail ? (
          <>
            <Field>
              <FieldLabel htmlFor="draft-to">To</FieldLabel>
              <Input id="draft-to" type="email" value={to} onChange={event => setTo(event.target.value)} onBlur={() => void save()} />
              {message.emailSource && (
                <div className="nx:flex nx:flex-wrap nx:items-baseline nx:gap-2">
                  <Badge variant={message.emailSource === 'likely' ? 'warning' : 'success'} fill="light" isCaps={false}>
                    {EMAIL_SOURCE_NAMES[message.emailSource]}
                  </Badge>
                  <span className="nx:typography-body-small nx:text-muted-foreground">{message.emailNote}</span>
                </div>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="draft-subject">Subject</FieldLabel>
              <Input id="draft-subject" value={subject} onChange={event => setSubject(event.target.value)} onBlur={() => void save()} />
            </Field>
          </>
        ) : (
          <span className="nx:typography-body-small nx:text-muted-foreground">No email for them. A blank connection request goes first, and this message once they accept.</span>
        )}
        <Field>
          <FieldLabel htmlFor="draft-body">{kindOf(message)}</FieldLabel>
          <Textarea id="draft-body" rows={Math.min(18, Math.max(8, body.split('\n').length + 3))} value={body} onChange={event => setBody(event.target.value)} onBlur={() => void save()} />
        </Field>
      </FieldGroup>

      {resumeName && (
        <div className="nx:max-w-[320px]">
          <Attachment size="sm">
            <AttachmentMedia variant="icon">
              <FilePdfIcon />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{resumeName}</AttachmentTitle>
              <AttachmentDescription>Your resume</AttachmentDescription>
            </AttachmentContent>
          </Attachment>
        </div>
      )}

      {message.facts.length > 0 && (
        <Group title="Drawn from">
          <ul className="nx:m-0 nx:p-0 nx:list-none nx:flex nx:flex-col nx:gap-1">
            {message.facts.map((fact, i) => (
              <li key={i} className="nx:flex nx:flex-wrap nx:items-baseline nx:gap-2 nx:min-h-6">
                <span className="nx:typography-body-small nx:flex-1 nx:min-w-[240px]">{fact.text}</span>
                <span className="nx:typography-body-small nx:text-muted-foreground nx:whitespace-nowrap">{fact.source}</span>
              </li>
            ))}
          </ul>
        </Group>
      )}

      {note !== null && (
        <Field>
          <FieldLabel htmlFor="draft-note">What should change?</FieldLabel>
          <Textarea id="draft-note" rows={2} autoFocus placeholder="Shorter, lead with the project, drop the second line..." value={note} onChange={event => setNote(event.target.value)} />
        </Field>
      )}

      <div className="nx:flex nx:flex-wrap nx:items-center nx:gap-2">
        {note !== null ? (
          <>
            <Button startIcon={<ArrowCounterClockwiseIcon />} disabled={isBusy} title={isBusy ? 'Another run is going.' : undefined} onClick={() => void rewrite()}>
              Write again
            </Button>
            <Button variant="ghost" onClick={() => setNote(null)}>
              Cancel
            </Button>
          </>
        ) : message.state === 'approved' ? (
          <>
            <Badge variant="success" fill="light" isCaps={false}>
              Approved
            </Badge>
            <Button variant="outline" onClick={() => void decide('draft')}>
              Back to review
            </Button>
            <Button variant="ghost" onClick={() => void decide('skipped')}>
              Skip
            </Button>
          </>
        ) : (
          <>
            <Button startIcon={<CheckIcon />} onClick={() => void decide('approved')}>
              Approve
              <KbdGroup>
                <Kbd>⌘</Kbd>
                <Kbd>↵</Kbd>
              </KbdGroup>
            </Button>
            <Button variant="outline" onClick={() => void decide('skipped')}>
              Skip
            </Button>
            <Button variant="ghost" startIcon={<ArrowCounterClockwiseIcon />} onClick={() => setNote('')}>
              Write again
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

/** Every message written and not yet sent: read each, change what you like, approve or skip, then send what you approved. */
export function FundedReview(): JSX.Element {
  const status = useAppStatus()
  const review = useData(() => api.funded.review(), [], ['funded'])
  const settings = useData(() => api.settings.get(), [], ['settings'])
  const [picked, setPicked] = useState<number | null>(null)
  const messages = review.data ?? []
  const drafts = messages.filter(message => message.state === 'draft')
  const approved = messages.filter(message => message.state === 'approved')
  const current = messages.find(message => message.id === picked) ?? drafts[0] ?? approved[0] ?? null
  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting'

  // The one on screen stays picked while the list reloads; when it leaves the list, the next to review takes its place.
  useEffect(() => {
    if (picked !== null && review.data && !review.data.some(message => message.id === picked)) setPicked(null)
  }, [picked, review.data])

  const next = (): void => {
    const rest = drafts.filter(message => message.id !== current?.id)
    setPicked(rest[0]?.id ?? null)
  }
  const send = async (): Promise<void> => {
    if (await attempt(() => api.flows.sendApproved())) go('/run')
  }
  const resumeName = settings.data?.funded.attachResume ? (settings.data.resume?.fileName ?? null) : null

  return (
    <Page
      title="To review"
      crumbs={[{ label: 'Funded', to: '/funded/shortlisted' }]}
      layout="bare"
      actions={
        <Button size="sm" startIcon={<PaperPlaneTiltIcon />} disabled={isBusy || approved.length === 0} title={isBusy ? 'Another run is going.' : settings.data?.funded.sendFromGmail ? undefined : 'Send from Gmail is off: each email is filled in and handed to you to send.'} onClick={() => void send()}>
          {approved.length ? `Send ${approved.length} approved` : 'Send approved'}
        </Button>
      }
    >
      {review.error && (
        <div className="nx:p-4">
          <ErrorNote text={review.error} />
        </div>
      )}
      {!review.data ? (
        <div className="nx:p-6">
          <Loading />
        </div>
      ) : !current ? (
        <div className="nx:p-8">
          <EmptyState>
            <EmptyStateHeader>
              <EmptyStateTitle>Nothing to review</EmptyStateTitle>
              <EmptyStateDescription>Pick shortlisted startups, then Find people and write emails.</EmptyStateDescription>
            </EmptyStateHeader>
            <Button onClick={() => go('/funded/shortlisted')}>Open Shortlisted</Button>
          </EmptyState>
        </div>
      ) : (
        <div className="nx:flex nx:flex-1 nx:items-stretch nx:min-h-0">
          <nav aria-label="Emails written" className="nx:w-[300px] nx:shrink-0 nx:box-border nx:border-r-default nx:border-border-default nx:px-2 nx:py-3 nx:flex nx:flex-col nx:gap-[2px]">
            {drafts.length > 0 && <span className="nx:typography-label-small nx:text-muted-foreground nx:px-2 nx:py-1">To review {drafts.length}</span>}
            {drafts.map(message => (
              <ListItem key={message.id} message={message} isOn={message.id === current.id} onPick={() => setPicked(message.id)} />
            ))}
            {drafts.length > 0 && approved.length > 0 && <div aria-hidden="true" className="nx:h-px nx:mx-2 nx:my-3 nx:bg-border-default" />}
            {approved.length > 0 && <span className="nx:typography-label-small nx:text-muted-foreground nx:px-2 nx:py-1">Approved {approved.length}</span>}
            {approved.map(message => (
              <ListItem key={message.id} message={message} isOn={message.id === current.id} onPick={() => setPicked(message.id)} />
            ))}
            <span className="nx:typography-body-small nx:text-muted-foreground nx:mt-auto nx:px-2 nx:pt-4">{plural(messages.length, 'message')}</span>
          </nav>
          <div className="nx:flex-1 nx:min-w-0 nx:px-10 nx:py-8">
            <Draft key={`${current.id}-${current.state}`} message={current} resumeName={resumeName} onNext={next} />
          </div>
        </div>
      )}
    </Page>
  )
}
