import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { wakeTime } from '../shared/routine'
import type { WakeState } from '../shared/routine'

/*
 * macOS can wake the computer at a set time each day: `pmset repeat`. It
 * keeps one such time for the whole computer, takes an administrator's
 * password to change it, and says what it is to anyone who asks. The password
 * goes into macOS's own window: the app never sees it. With the lid closed
 * the computer only wakes for a moment, whatever is set.
 */

const run = promisify(execFile)

const SCHEDULE = '/Library/Preferences/SystemConfiguration/com.apple.AutoWake.plist'
const EVERY_DAY = 127
const DAYS = 'MTWRFSU'

type Event = { type: string; minutes: number; days: number }
type Schedule = { on: Event | null; off: Event | null }

/** One repeating event in the schedule, as macOS writes it down. */
function eventIn(xml: string, name: 'RepeatingPowerOn' | 'RepeatingPowerOff'): Event | null {
  const body = new RegExp(`<key>${name}</key>\\s*<dict>([\\s\\S]*?)</dict>`).exec(xml)?.[1]
  if (!body) return null
  const number = (key: string): number => Number(new RegExp(`<key>${key}</key>\\s*<integer>(\\d+)</integer>`).exec(body)?.[1] ?? NaN)
  const type = /<key>eventtype<\/key>\s*<string>(\w+)<\/string>/.exec(body)?.[1]
  const [minutes, days] = [number('time'), number('weekdays')]
  return type && Number.isInteger(minutes) && Number.isInteger(days) ? { type, minutes, days } : null
}

export const scheduleIn = (xml: string): Schedule => ({ on: eventIn(xml, 'RepeatingPowerOn'), off: eventIn(xml, 'RepeatingPowerOff') })

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** An event as pmset takes it back: "shutdown MTWRF 23:00:00". Sunday is the highest of the seven bits. */
const asArguments = (event: Event): string => `${event.type} ${[...DAYS].filter((_, i) => event.days & (1 << i)).join('')} ${clock(event.minutes)}:00`

/** Whether the daily wake is one this app set: every day, and a wake only. */
const isOurs = (event: Event): boolean => event.type === 'wake' && event.days === EVERY_DAY

export type WakeDeps = {
  /** Runs a program and answers what it printed. */
  run?: (program: string, args: string[]) => Promise<string>
}

/** The time macOS wakes the computer for the routine. */
export class Wake {
  constructor(private readonly deps: WakeDeps = {}) {}

  async state(): Promise<WakeState> {
    const { on } = await this.schedule()
    if (!on) return { at: null, other: null }
    return isOurs(on) ? { at: clock(on.minutes), other: null } : { at: null, other: clock(on.minutes) }
  }

  /** Wakes the computer a minute before `time` each day, or no longer with null. Asks for an administrator's password; saying no to that changes nothing. */
  async set(time: string | null): Promise<WakeState> {
    const { on, off } = await this.schedule()
    if (on && !isOurs(on)) throw new Error(`Your Mac already wakes itself at ${clock(on.minutes)}, and it keeps only one such time. Clear that one first: sudo pmset repeat cancel`)
    // The one command sets both: an evening shutdown the user has is given back as it was.
    const events = [time ? `wake ${DAYS} ${wakeTime(time)}:00` : '', off ? asArguments(off) : ''].filter(Boolean)
    const command = `/usr/bin/pmset repeat ${events.join(' ') || 'cancel'}`
    const why = time ? `Dream Job wants to wake your Mac at ${wakeTime(time)} each day, for the daily routine.` : 'Dream Job no longer wakes your Mac for the daily routine.'
    try {
      await this.run('/usr/bin/osascript', ['-e', `do shell script "${command}" with prompt "${why}" with administrator privileges`])
    } catch (error) {
      if (!/-128|cancel/i.test(error instanceof Error ? error.message : String(error))) throw new Error('macOS did not change when your Mac wakes. Try again.', { cause: error })
    }
    return this.state()
  }

  private async schedule(): Promise<Schedule> {
    // No file yet means no schedule.
    const xml = await this.run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', SCHEDULE]).catch(() => '')
    return scheduleIn(xml)
  }

  private run(program: string, args: string[]): Promise<string> {
    return this.deps.run ? this.deps.run(program, args) : run(program, args, { timeout: 5 * 60_000 }).then(({ stdout }) => stdout)
  }
}

/** Whether the lid is closed and that sends the computer to sleep: not so with a screen of its own attached. */
export async function isLidShut(): Promise<boolean> {
  const { stdout } = await run('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1'], { timeout: 5000 }).catch(() => ({ stdout: '' }))
  return /"AppleClamshellState" = Yes/.test(stdout) && /"AppleClamshellCausesSleep" = Yes/.test(stdout)
}

/** Turns the screen on, as touching the keyboard would: a computer woken by its clock may otherwise stay half asleep. */
export const wakeScreen = (): void => void run('/usr/bin/caffeinate', ['-u', '-t', '5'], { timeout: 10_000 }).catch(() => undefined)
