import type { JSX } from 'react'

import { ArrowSquareOutIcon, ChatTextIcon } from '@phosphor-icons/react'

import { MOST_FOLLOW_UPS } from '../../../../shared/following'
import type { NextStep } from '../../../../shared/following'
import { firstName } from '../../../../shared/referral'
import { MEANING_NAMES, OUTREACH_STATE_NAMES, OUTREACH_STATES, threadLink } from '../../../../shared/types'
import type { ChatMessage, Conversation, Job, JobOutreach, OutreachState, Reply } from '../../../../shared/types'
import { api } from '../../lib/api'
import { day, initials, when, whenIn } from '../../lib/format'
import { dueText } from '../../lib/steps'
import { attempt, Hidden } from '../../ui/common'
import { Choice } from '../../ui/fields'
import { Avatar, AvatarFallback, Badge, Button, Popover, PopoverContent, PopoverTrigger, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/nx'
import { NextSteps } from './NextSteps'
import { ReplyBox } from './ReplyBox'

const OUTREACH_OPTIONS = OUTREACH_STATES.map(state => ({ value: state, label: OUTREACH_STATE_NAMES[state] }))

const quiet = 'nx:typography-body-small nx:text-muted-foreground'

function PersonCell({ name, detail, isDim }: { name: string; detail: string; isDim: boolean }): JSX.Element {
  return (
    <div className={`nx:flex nx:items-center nx:gap-2 nx:min-w-0 ${isDim ? 'nx:opacity-64' : ''}`}>
      <Avatar size="xs">
        <AvatarFallback>{initials(name)}</AvatarFallback>
      </Avatar>
      <div className="nx:flex nx:flex-col nx:min-w-0 nx:max-w-[180px]">
        <span className="nx:typography-label-default nx:whitespace-nowrap">{name}</span>
        <span className={`${quiet} nx:line-clamp-1`} title={detail}>
          {detail}
        </span>
      </div>
    </div>
  )
}

/** Under where someone stands: when to follow up with them, or that the move is yours. */
function Due({ ask }: { ask: JobOutreach }): JSX.Element | null {
  if (!ask.next) return null
  const { text, isLate } = ask.next.who === 'you' ? { text: 'Your move', isLate: true } : dueText(ask.next.on)
  return <span className={`nx:block nx:pl-[11px] nx:typography-body-small ${isLate ? 'nx:text-warning-subtle-foreground' : 'nx:text-muted-foreground'}`}>{text}</span>
}

/** The last thing they said about it, or when they were asked. */
function Latest({ said, asked }: { said: ChatMessage | undefined; asked: string | null }): JSX.Element {
  return (
    <div className="nx:flex nx:flex-col nx:max-w-[260px]">
      {said ? <span className="nx:typography-body-small nx:line-clamp-2">“{said.text}”</span> : <span className={quiet}>No reply yet</span>}
      <span className={`${quiet} nx:tabular-nums`}>{said ? `${asked ? 'Replied' : 'Wrote'} ${day(said.at)}` : asked ? `Asked ${day(asked)}` : ''}</span>
    </div>
  )
}

function Bubble({ who, message }: { who: string; message: ChatMessage }): JSX.Element {
  return (
    <div className={`nx:flex nx:flex-col nx:gap-1 nx:p-3 nx:rounded-md ${message.by === 'you' ? 'nx:bg-muted' : 'nx:border-default nx:border-border-default'}`}>
      <div className="nx:flex nx:items-center nx:gap-2">
        <span className="nx:typography-label-default">{message.by === 'you' ? 'You' : who}</span>
        {message.at && <span className={quiet}>{when(message.at)}</span>}
      </div>
      <span className="nx:typography-body-small nx:whitespace-pre-wrap nx:select-text">{message.text}</span>
    </div>
  )
}

/** The whole conversation with one person, or the message they were asked with while they have not answered. */
function ConversationButton({ name, state, ask, conversation }: { name: string; state: string; ask: JobOutreach | null; conversation: Conversation | null }): JSX.Element {
  const messages: ChatMessage[] = conversation?.messages ?? (ask ? [{ by: 'you', at: ask.sent, text: ask.message }] : [])
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Read the conversation with ${name}`}>
          <ChatTextIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="nx:w-96 nx:max-h-[480px] nx:overflow-y-auto">
        <div className="nx:flex nx:flex-col nx:gap-3">
          <div className="nx:flex nx:items-center nx:gap-2">
            <Avatar size="xs">
              <AvatarFallback>{initials(name)}</AvatarFallback>
            </Avatar>
            <div className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
              <span className="nx:typography-label-default">{name}</span>
              <span className={quiet}>{state}</span>
            </div>
            {conversation && (
              <Button variant="ghost" size="sm" endIcon={<ArrowSquareOutIcon />} onClick={() => void attempt(() => api.chrome.openUrl(threadLink(conversation.thread)))}>
                LinkedIn
              </Button>
            )}
          </div>
          {messages.map((message, i) => (
            <Bubble key={i} who={name.split(' ')[0] ?? name} message={message} />
          ))}
          <span className={quiet}>
            {[ask ? (ask.resume ? 'Sent with your resume' : 'Sent without your resume') : '', conversation ? `Read ${whenIn(conversation.readAt)}` : ''].filter(Boolean).join('. ')}
          </span>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Who was asked about a job and what they said, with the answers that wait for the user on top. Anyone who offered it is listed after them. */
export function OutreachTable({ job, outreach, conversations, replies, steps }: { job: Job; outreach: JobOutreach[]; conversations: Conversation[]; replies: Reply[]; steps: NextStep[] }): JSX.Element {
  const withPerson = new Map([...conversations].reverse().map(conversation => [conversation.personId, conversation]))
  const waiting = new Set(replies.filter(reply => reply.kind === 'question').map(reply => reply.name))
  const others = conversations.filter(conversation => !outreach.some(ask => ask.personId === conversation.personId))
  const lastOf = (conversation: Conversation | undefined, since: string | null): ChatMessage | undefined =>
    conversation?.messages.filter(message => message.by === 'them' && !(since && Date.parse(message.at) < Date.parse(since.slice(0, 10)))).at(-1)
  // Anyone still on it, or who was and went quiet.
  const helper = steps.find(step => step.kind === 'wait') ?? steps.find(step => step.kind === 'quiet')
  const footOf = (): string => {
    if (job.status === 'asking') return 'When someone else here accepts, the next routine asks them too.'
    if (job.status !== 'following' || !helper) return 'Each routine reads their replies and sets this. You can change it.'
    if (helper.kind === 'wait') return `While ${firstName(helper.name)} is helping, nobody new at ${job.company} is asked about this job.`
    return `After ${MOST_FOLLOW_UPS} follow-ups with no answer, the job goes back to ${job.applyOn ? 'Asking first' : 'Outreached'} and others here are asked.`
  }
  return (
    <div className="nx:flex nx:flex-col nx:gap-3">
      {replies.map(reply => (
        <ReplyBox key={reply.id} reply={reply} conversation={conversations.find(one => one.id === reply.conversationId) ?? null} />
      ))}
      <NextSteps steps={steps} />
      {outreach.length + others.length > 0 && (
        <Table aria-label="Outreach for this job" density="compact">
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Latest</TableHead>
              <TableHead>Where it stands</TableHead>
              <TableHead>
                <Hidden>Conversation</Hidden>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {outreach.map(ask => {
              const conversation = withPerson.get(ask.personId)
              const state = `${OUTREACH_STATE_NAMES[ask.state]}${waiting.has(ask.name) ? ', needs your reply' : ''}`
              return (
                <TableRow key={ask.id}>
                  <TableCell>
                    <PersonCell name={ask.name} detail={ask.current ? ask.headline : `Left · ${ask.headline}`} isDim={!ask.current} />
                  </TableCell>
                  <TableCell>
                    <Latest said={lastOf(conversation, ask.sent)} asked={ask.sent} />
                  </TableCell>
                  <TableCell>
                    <Choice
                      value={ask.state}
                      options={OUTREACH_OPTIONS}
                      size="sm"
                      variant="borderless"
                      ariaLabel={`Where the ask to ${ask.name} stands`}
                      onChange={next => void attempt(() => api.outreach.setState(ask.id, next as OutreachState))}
                    />
                    <Due ask={ask} />
                  </TableCell>
                  <TableCell className="nx:text-end">
                    <ConversationButton name={ask.name} state={state} ask={ask} conversation={conversation ?? null} />
                  </TableCell>
                </TableRow>
              )
            })}
            {others.map(conversation => (
              <TableRow key={`conversation-${conversation.id}`}>
                <TableCell>
                  <PersonCell name={conversation.name} detail={conversation.headline} isDim={false} />
                </TableCell>
                <TableCell>
                  <Latest said={lastOf(conversation, null)} asked={null} />
                </TableCell>
                <TableCell>
                  <Badge variant="secondary" fill="light" isCaps={false}>
                    {conversation.meaning === 'opportunity' ? 'Offered it' : MEANING_NAMES[conversation.meaning ?? 'other']}
                  </Badge>
                </TableCell>
                <TableCell className="nx:text-end">
                  <ConversationButton name={conversation.name} state={conversation.note} ask={null} conversation={conversation} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {outreach.length > 0 && <span className={quiet}>{footOf()}</span>}
    </div>
  )
}
