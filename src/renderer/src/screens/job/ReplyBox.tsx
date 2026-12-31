import { useState } from 'react'
import type { JSX } from 'react'

import { ArrowSquareOutIcon, PaperPlaneTiltIcon } from '@phosphor-icons/react'

import { FOLLOW_UP_DAYS, MOST_FOLLOW_UPS } from '../../../../shared/following'
import { firstName } from '../../../../shared/referral'
import { blanksIn, threadLink } from '../../../../shared/types'
import type { ChatMessage, Conversation, Reply } from '../../../../shared/types'
import { api } from '../../lib/api'
import { initials, when } from '../../lib/format'
import { dueText } from '../../lib/steps'
import { attempt } from '../../ui/common'
import { Avatar, AvatarFallback, Badge, Button, Spinner, Textarea } from '../../ui/nx'

/** What they wrote since the user last did: the messages an answer is for. */
function lastWords(messages: readonly ChatMessage[]): ChatMessage[] {
  const since = messages.slice(messages.map(message => message.by).lastIndexOf('you') + 1)
  return since.length ? since : messages.filter(message => message.by === 'them').slice(-1)
}

/** Someone waits for the user: what they said, and an answer to change, send or dismiss. Nothing goes until Send is pressed. */
export function ReplyBox({ reply, conversation }: { reply: Reply; conversation: Conversation | null }): JSX.Element {
  const [text, setText] = useState(reply.draft)
  const [isSending, setIsSending] = useState(false)
  const isAnswer = reply.kind === 'question'
  const isFollowUp = reply.kind === 'follow-up'
  const said = reply.kind !== 'referral' && conversation ? lastWords(conversation.messages) : []
  const blanks = blanksIn(text)
  const due = dueText(reply.due)
  const send = async (): Promise<void> => {
    setIsSending(true)
    await attempt(() => api.replies.send(reply.id, text), `Sent to ${reply.name}`)
    setIsSending(false)
  }
  const foot = blanks.length
    ? `Fill in ${blanks.join(' and ')} first`
    : [isFollowUp ? [due.isLate ? due.text : '', 'written from this chat'].filter(Boolean).join(', ').replace(/^w/, 'W') : isAnswer ? 'Written from your saved answers and this job' : 'Written from this job', reply.resume ? 'goes with your resume' : ''].filter(Boolean).join(', ')
  return (
    <div className="nx:flex nx:flex-col nx:gap-3 nx:p-4 nx:rounded-md nx:border-default nx:border-border-default nx:bg-container">
      <div className="nx:flex nx:items-center nx:gap-2">
        <Avatar size="xs">
          <AvatarFallback>{initials(reply.name)}</AvatarFallback>
        </Avatar>
        <div className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
          <span className="nx:typography-label-default">{reply.name}</span>
          <span className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-1" title={reply.headline}>
            {[said.length ? when(said[said.length - 1]!.at) : '', reply.headline].filter(Boolean).join(' · ')}
          </span>
        </div>
        <Badge variant="warning" fill="light" isCaps={false}>
          {isFollowUp ? 'Gone quiet' : isAnswer ? 'Needs your reply' : 'Your turn'}
        </Badge>
      </div>
      {said.map((message, i) => (
        <span key={i} className="nx:typography-body-default nx:whitespace-pre-wrap nx:select-text">
          {message.text}
        </span>
      ))}
      {reply.kind === 'referral' && <span className="nx:typography-body-default">Ask {firstName(reply.name)} to add the referral to the application you already have.</span>}
      <div className="nx:flex nx:flex-col nx:gap-1">
        <span className="nx:typography-label-caps nx:text-muted-foreground">{isFollowUp ? `Follow-up ${reply.followUps + 1} of ${MOST_FOLLOW_UPS}` : 'Reply'}</span>
        <Textarea
          aria-label={`${isFollowUp ? 'Follow-up' : 'Reply'} to ${reply.name}`}
          rows={Math.min(12, Math.max(4, text.split('\n').length + 1))}
          value={text}
          disabled={isSending}
          onChange={event => setText(event.target.value)}
          onBlur={() => text !== reply.draft && void attempt(() => api.replies.save(reply.id, text))}
        />
      </div>
      <div className="nx:flex nx:flex-wrap nx:items-center nx:gap-2">
        <span className="nx:grow nx:basis-[200px] nx:typography-body-small nx:text-muted-foreground">{foot}</span>
        <div className="nx:flex nx:flex-wrap nx:items-center nx:justify-end nx:gap-2 nx:ml-auto">
          {conversation && (
            <Button variant="ghost" size="sm" disabled={isSending} endIcon={<ArrowSquareOutIcon />} aria-label={`Open the conversation with ${reply.name} on LinkedIn`} onClick={() => void attempt(() => api.chrome.openUrl(threadLink(conversation.thread)))}>
              LinkedIn
            </Button>
          )}
          {isFollowUp ? (
            <Button variant="ghost" size="sm" disabled={isSending} onClick={() => void attempt(() => api.replies.wait(reply.id), `It comes back in ${FOLLOW_UP_DAYS} days`)}>
              Wait {FOLLOW_UP_DAYS} more days
            </Button>
          ) : (
            <Button variant="ghost" size="sm" disabled={isSending} onClick={() => void attempt(() => api.replies.dismiss(reply.id))}>
              Dismiss
            </Button>
          )}
          <Button size="sm" startIcon={isSending ? <Spinner /> : <PaperPlaneTiltIcon />} disabled={isSending || !text.trim() || blanks.length > 0} onClick={() => void send()}>
            {isSending ? 'Sending' : 'Send'}
          </Button>
        </div>
      </div>
    </div>
  )
}
