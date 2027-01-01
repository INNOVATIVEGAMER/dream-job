import { useId, useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { CalendarBlankIcon } from '@phosphor-icons/react'

import { addDays, isDay } from '../../../shared/following'
import { localDay } from '../../../shared/routine'
import { day } from '../lib/format'
import { Button, Input, Label, Popover, PopoverContent, PopoverTrigger } from './nx'

type Props = {
  /** YYYY-MM-DD. */
  on: string
  label: string
  /** What the button says to a screen reader, with the date. */
  describe: string
  /** Days from today, each a button. */
  quick: readonly (readonly [string, number])[]
  onSave: (on: string) => void
  /** The side of the button the popover lines up with. */
  align?: 'start' | 'end'
  /** Where the date comes from, and what becomes of one you pick. */
  children?: ReactNode
}

/** A date on a button. Pressed, it can be set to another, today or later: it is saved as the popover closes. */
export function DayPicker({ on, label, describe, quick, onSave, align = 'end', children }: Props): JSX.Element {
  const id = useId()
  const [isOpen, setIsOpen] = useState(false)
  const [picked, setPicked] = useState(on)
  const today = localDay(new Date())
  const save = (to: string): void => {
    setIsOpen(false)
    if (to !== on && isDay(to) && to >= today) onSave(to)
  }
  return (
    <Popover
      open={isOpen}
      onOpenChange={open => {
        if (open) {
          setPicked(on)
          setIsOpen(true)
        } else save(picked)
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" startIcon={<CalendarBlankIcon />} aria-label={`${describe} ${day(on)}. Change the date`}>
          {day(on)}
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="nx:w-[344px]">
        <div className="nx:flex nx:flex-col nx:gap-3">
          <div className="nx:flex nx:flex-col nx:gap-1">
            <Label htmlFor={id}>{label}</Label>
            <Input id={id} type="date" min={today} value={picked} onChange={event => setPicked(event.target.value)} onKeyDown={event => event.key === 'Enter' && save(picked)} />
          </div>
          <div className="nx:flex nx:gap-2">
            {quick.map(([text, days]) => (
              <Button key={text} variant="outline" size="sm" onClick={() => save(addDays(today, days))}>
                {text}
              </Button>
            ))}
          </div>
          {children}
        </div>
      </PopoverContent>
    </Popover>
  )
}
