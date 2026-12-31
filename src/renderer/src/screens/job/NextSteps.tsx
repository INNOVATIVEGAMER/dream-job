import { useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { CalendarBlankIcon, ClockIcon, EnvelopeIcon, HandPalmIcon } from '@phosphor-icons/react'

import { addDays, addressIn, FOLLOW_UP_DAYS, isDay } from '../../../../shared/following'
import type { NextStep } from '../../../../shared/following'
import { firstName } from '../../../../shared/referral'
import { localDay } from '../../../../shared/routine'
import { api } from '../../lib/api'
import { day } from '../../lib/format'
import { dueText, MOVE } from '../../lib/steps'
import { attempt } from '../../ui/common'
import { Badge, Button, Input, Label, Popover, PopoverContent, PopoverTrigger } from '../../ui/nx'

const quiet = 'nx:typography-body-small nx:text-muted-foreground'

const QUICK: [string, number][] = [
  ['Tomorrow', 1],
  [`In ${FOLLOW_UP_DAYS} days`, FOLLOW_UP_DAYS],
  ['In 2 weeks', 14],
]

/** The day a follow-up is due, and where it comes from. Pressed, it can be set to another. */
function DueDate({ step }: { step: NextStep }): JSX.Element {
  const [isOpen, setIsOpen] = useState(false)
  const [picked, setPicked] = useState(step.on ?? '')
  const today = localDay(new Date())
  const save = (on: string): void => {
    setIsOpen(false)
    if (on !== step.on && isDay(on) && on >= today) void attempt(() => api.outreach.setDate(step.askId!, on), `Follow up ${day(on)}`)
  }
  const why = step.from === 'words' ? 'The day after the date they gave' : step.from === 'days' ? `They gave no date, so ${FOLLOW_UP_DAYS} days after the last message` : ''
  return (
    <Popover
      open={isOpen}
      onOpenChange={open => {
        if (open) {
          setPicked(step.on ?? '')
          setIsOpen(true)
        } else save(picked)
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" startIcon={<CalendarBlankIcon />} aria-label={`Follow up with ${step.name} on ${day(step.on)}. Change the date`}>
          {day(step.on)}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="nx:w-[344px]">
        <div className="nx:flex nx:flex-col nx:gap-3">
          <div className="nx:flex nx:flex-col nx:gap-1">
            <Label htmlFor="follow-up-date">Follow up on</Label>
            <Input id="follow-up-date" type="date" min={today} value={picked} onChange={event => setPicked(event.target.value)} onKeyDown={event => event.key === 'Enter' && save(picked)} />
          </div>
          <div className="nx:flex nx:gap-2">
            {QUICK.map(([label, days]) => (
              <Button key={label} variant="outline" size="sm" onClick={() => save(addDays(today, days))}>
                {label}
              </Button>
            ))}
          </div>
          {why && (
            <div className="nx:flex nx:flex-col nx:gap-1 nx:p-3 nx:rounded-md nx:bg-muted">
              {step.quote && <span className="nx:typography-body-small">“{step.quote}”</span>}
              <span className={quiet}>{why}</span>
            </div>
          )}
          <span className={quiet}>A date you pick stays until they write again.</span>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Strip({ icon, title, detail, children }: { icon: ReactNode; title: string; detail: string; children: ReactNode }): JSX.Element {
  return (
    <div className="nx:flex nx:items-center nx:gap-2 nx:px-4 nx:py-3 nx:rounded-md nx:border-default nx:border-border-default nx:bg-container">
      <span className="nx:inline-flex nx:shrink-0">{icon}</span>
      <div className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
        <span className="nx:typography-label-default nx:select-text">{title}</span>
        {detail && <span className={quiet}>{detail}</span>}
      </div>
      <div className="nx:flex nx:items-center nx:gap-2 nx:shrink-0">{children}</div>
    </div>
  )
}

function Step({ step }: { step: NextStep }): JSX.Element {
  const warn = 'nx:text-warning-subtle-foreground'
  if (step.kind === 'todo') {
    const address = addressIn(step.text)
    return (
      <Strip icon={address ? <EnvelopeIcon size={16} className={warn} /> : <HandPalmIcon size={16} className={warn} />} title={step.text} detail={`${step.name} asked${step.since ? `, ${day(step.since)}` : ''}`}>
        <Badge variant={MOVE.todo.variant} fill="light" isCaps={false}>
          {MOVE.todo.label}
        </Badge>
        {address && (
          <Button variant="ghost" size="sm" onClick={() => void attempt(() => navigator.clipboard.writeText(address), 'Address copied')}>
            Copy address
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={() => void attempt(() => api.outreach.done(step.askId!), `Now it is ${firstName(step.name)}'s move`)}>
          Done
        </Button>
      </Strip>
    )
  }
  const isQuiet = step.kind === 'quiet'
  const detail = isQuiet
    ? `Follow-up ${dueText(step.on).text.replace('Due', 'due')}`
    : step.from === 'words'
      ? `They said “${step.quote}”`
      : step.from === 'you'
        ? 'The date you picked'
        : `No date given, so ${FOLLOW_UP_DAYS} days after the last message`
  return (
    <Strip icon={<ClockIcon size={16} className={isQuiet ? warn : 'nx:text-muted-foreground'} />} title={isQuiet ? `${step.name} has gone quiet` : step.text} detail={detail}>
      {isQuiet && (
        <Badge variant={MOVE.quiet.variant} fill="light" isCaps={false}>
          {MOVE.quiet.label}
        </Badge>
      )}
      <Button variant={isQuiet ? 'outline' : 'ghost'} size="sm" onClick={() => void attempt(() => api.outreach.followUp(step.askId!))}>
        {isQuiet ? 'Follow up' : 'Follow up now'}
      </Button>
      <DueDate step={step} />
    </Strip>
  )
}

/** What is open with the people helping, one line each. A reply to send has its own box, and a referral link its own section. */
export function NextSteps({ steps }: { steps: NextStep[] }): JSX.Element | null {
  const shown = steps.filter(step => step.replyId === null && step.kind !== 'link')
  if (!shown.length) return null
  return (
    <>
      {shown.map(step => (
        <Step key={`${step.askId}-${step.kind}`} step={step} />
      ))}
    </>
  )
}
