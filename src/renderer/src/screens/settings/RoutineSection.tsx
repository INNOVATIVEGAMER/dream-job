import { useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { ArrowsClockwiseIcon, ChatCircleIcon, ChatTextIcon, EnvelopeIcon, MagnifyingGlassIcon, PaperPlaneTiltIcon, PlayIcon, UserPlusIcon } from '@phosphor-icons/react'

import { isTime, MESSAGES_FROM_BEFORE, MESSAGES_PER_COMPANY, ROUTINE_STEP_NAMES, ROUTINE_STEPS, wakeTime } from '../../../../shared/routine'
import type { RoutineSettings, RoutineStepKey } from '../../../../shared/routine'
import { REQUESTS_PER_COMPANY } from '../../../../shared/types'
import type { Settings as SettingsValue } from '../../../../shared/types'
import { api } from '../../lib/api'
import { useAutosaved } from '../../lib/autosave'
import { useData } from '../../lib/data'
import { go } from '../../lib/router'
import { useAppStatus } from '../../lib/status'
import { attempt } from '../../ui/common'
import { End, ListBox, ListRow, Rows } from '../../ui/fields'
import { Button, Input, Label, Switch } from '../../ui/nx'
import { nextText } from '../Routine'

const STEP: Record<RoutineStepKey, { icon: ReactNode; does: string }> = {
  email: { icon: <EnvelopeIcon size={18} />, does: 'Newest 100' },
  accepted: { icon: <ArrowsClockwiseIcon size={18} />, does: 'Everyone with a request out' },
  replies: { icon: <ChatCircleIcon size={18} />, does: 'Everything new on LinkedIn. Replies and follow-ups wait for you' },
  referral: { icon: <ChatTextIcon size={18} />, does: `One for each who accepted, and ${MESSAGES_FROM_BEFORE} more. ${MESSAGES_PER_COMPANY} a company` },
  hunt: { icon: <MagnifyingGlassIcon size={18} />, does: 'Every board turned on' },
  apply: { icon: <PaperPlaneTiltIcon size={18} />, does: 'Every found job, and those whose wait is over' },
  connect: { icon: <UserPlusIcon size={18} />, does: `Up to ${REQUESTS_PER_COMPANY} a company` },
}

const isValid = (value: RoutineSettings): boolean => isTime(value.time) && Number.isInteger(value.requestsPerDay) && value.requestsPerDay >= 0 && value.requestsPerDay <= 200 && Number.isInteger(value.askDays) && value.askDays >= 1 && value.askDays <= 14

/** Whether macOS wakes the computer for the routine. macOS keeps the time itself and asks for a password to change it, so a new routine time is sent to it with a press. */
function WakeControl({ time }: { time: string }): JSX.Element {
  const wake = useData(() => api.routine.wake(), [], ['routine'])
  const [isAsking, setIsAsking] = useState(false)
  const at = wake.data?.at ?? null
  const set = async (isOn: boolean): Promise<void> => {
    setIsAsking(true)
    await attempt(() => api.routine.setWake(isOn))
    setIsAsking(false)
    wake.reload()
  }
  return (
    <End>
      <div className="nx:flex nx:items-center nx:gap-3">
        {at && <span className="nx:typography-body-small nx:text-muted-foreground">Wakes at {at}</span>}
        {at && isTime(time) && at !== wakeTime(time) && (
          <Button variant="outline" size="sm" disabled={isAsking} onClick={() => void set(true)}>
            Change to {wakeTime(time)}
          </Button>
        )}
        <Switch id="routine-wake" checked={at !== null} disabled={isAsking || !wake.data} onCheckedChange={isOn => void set(isOn)} />
      </div>
    </End>
  )
}

/** The daily routine: whether it runs, when, and how many requests it sends. Everything goes without a review. */
export function RoutineSection({ settings }: { settings: SettingsValue }): JSX.Element {
  const [routine, setRoutine] = useAutosaved(settings.routine, value => api.settings.setRoutine(value), { isValid })
  const set = (patch: Partial<RoutineSettings>): void => setRoutine(current => ({ ...current, ...patch }))
  const home = useData(() => api.home(), [], ['routine', 'settings'])
  const status = useAppStatus()
  const isRunning = status?.routine?.status === 'running'
  const next = home.data?.nextRoutine

  return (
    <>
      <div className="nx:flex nx:items-center nx:justify-between nx:gap-3 nx:min-h-9">
        <h1 className="nx:typography-heading-medium nx:m-0">Daily routine</h1>
        <div className="nx:flex nx:items-center nx:gap-3">
          {next && !isRunning && <span className="nx:typography-body-small nx:text-muted-foreground">Next: {nextText(next, status?.isOffline)}</span>}
          {isRunning ? (
            <Button variant="outline" size="sm" onClick={() => go('/routine')}>
              Open
            </Button>
          ) : (
            <Button variant="outline" size="sm" startIcon={<PlayIcon />} onClick={() => void attempt(() => api.routine.start()).then(id => id && go('/routine'))}>
              Run now
            </Button>
          )}
        </div>
      </div>
      <Rows
        items={[
          {
            label: 'Run every day',
            id: 'routine-on',
            tip: 'It applies and writes to people without asking you. The app has to be open: it opens when you log in, and stays open with its window closed.',
            control: (
              <End>
                <Switch id="routine-on" checked={routine.enabled} onCheckedChange={enabled => set({ enabled })} />
              </End>
            ),
          },
          {
            label: 'Starts at',
            id: 'routine-time',
            tip: 'If your Mac is asleep then, it starts a minute after you open it, later the same day.',
            control: (
              <End>
                <div className="nx:w-32">
                  <Input id="routine-time" type="time" value={routine.time} onChange={event => set({ time: event.target.value })} />
                </div>
              </End>
            ),
          },
          {
            label: 'Wake the Mac',
            id: 'routine-wake',
            tip: 'A minute before, so it runs while you are away. Leave the lid open and the Mac plugged in: with the lid closed it cannot run. macOS asks for your password.',
            control: <WakeControl time={routine.time} />,
          },
          {
            label: 'Requests a day',
            id: 'routine-requests',
            tip: 'Connection requests, those you send yourself included. It stops earlier when LinkedIn says you reached its limit.',
            control: (
              <End>
                <div className="nx:w-32">
                  <Input
                    id="routine-requests"
                    type="number"
                    min={0}
                    max={200}
                    value={Number.isNaN(routine.requestsPerDay) ? '' : String(routine.requestsPerDay)}
                    onChange={event => set({ requestsPerDay: event.target.value === '' ? Number.NaN : Number(event.target.value) })}
                  />
                </div>
              </End>
            ),
          },
          {
            label: 'Ask for a referral first',
            id: 'routine-ask-first',
            tip: 'At scaleups and large companies: an application sent first can keep a referral from counting. Startups are applied to the same day. Turned off, jobs that wait now are applied to in the next routine.',
            control: (
              <End>
                <div className="nx:flex nx:items-center nx:gap-3">
                  {routine.askFirst && (
                    <>
                      <Label htmlFor="routine-ask-days" className="nx:typography-body-small nx:text-muted-foreground">
                        Then apply after
                      </Label>
                      <div className="nx:w-16">
                        <Input
                          id="routine-ask-days"
                          type="number"
                          min={1}
                          max={14}
                          value={Number.isNaN(routine.askDays) ? '' : String(routine.askDays)}
                          onChange={event => set({ askDays: event.target.value === '' ? Number.NaN : Number(event.target.value) })}
                        />
                      </div>
                      <span className="nx:typography-body-small nx:text-muted-foreground">{routine.askDays === 1 ? 'day' : 'days'}</span>
                    </>
                  )}
                  <Switch id="routine-ask-first" checked={routine.askFirst} onCheckedChange={askFirst => set({ askFirst })} />
                </div>
              </End>
            ),
          },
        ]}
      />
      <section className="nx:flex nx:flex-col nx:gap-2">
        <span className="nx:typography-label-caps nx:text-muted-foreground">What it does, in order</span>
        <ListBox label="Steps">
          {ROUTINE_STEPS.map(key => (
            <ListRow key={key} media={STEP[key].icon} title={ROUTINE_STEP_NAMES[key]} actions={<span className="nx:typography-body-small nx:text-muted-foreground">{STEP[key].does}</span>} />
          ))}
        </ListBox>
      </section>
    </>
  )
}
