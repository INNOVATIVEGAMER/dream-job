import type { JSX } from 'react'

import { ArrowSquareOutIcon, ChatTextIcon } from '@phosphor-icons/react'

import { MEANING_NAMES, OUTREACH_STATE_NAMES, OUTREACH_STATES, threadLink } from '../../../../shared/types'
import type { ChatMessage, Conversation, JobOutreach, OutreachState, Reply } from '../../../../shared/types'
import { api } from '../../lib/api'
import { day, initials, when, whenIn } from '../../lib/format'
import { attempt, Hidden } from '../../ui/common'
import { Choice } from '../../ui/fields'
import { Avatar, AvatarFallback, Badge, Button, Popover, PopoverContent, PopoverTrigger, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/nx'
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
export function OutreachTable({ outreach, conversations, replies }: { outreach: JobOutreach[]; conversations: Conversation[]; replies: Reply[] }): JSX.Element {
  const withPerson = new Map([...conversations].reverse().map(conversation => [conversation.personId, conversation]))
  const waiting = new Set(replies.filter(reply => reply.kind === 'question').map(reply => reply.name))
  const others = conversations.filter(conversation => !outreach.some(ask => ask.personId === conversation.personId))
  const lastOf = (conversation: Conversation | undefined, since: string | null): ChatMessage | undefined =>
    conversation?.messages.filter(message => message.by === 'them' && !(since && Date.parse(message.at) < Date.parse(since.slice(0, 10)))).at(-1)
  return (
    <div className="nx:flex nx:flex-col nx:gap-3">
      {replies.map(reply => (
        <ReplyBox key={reply.id} reply={reply} conversation={conversations.find(one => one.id === reply.conversationId) ?? null} />
      ))}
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
      {outreach.length > 0 && <span className={quiet}>Each routine reads their replies and sets this. You can change it.</span>}
    </div>
  )
}
