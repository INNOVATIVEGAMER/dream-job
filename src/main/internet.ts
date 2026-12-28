/** Where it looks: any answer at all, from either, means the internet is there. */
const PLACES = ['https://api.anthropic.com/', 'https://www.linkedin.com/']
/** The longest one look may take. */
const LOOK_MS = 8_000
/** Between looks while it is away. */
const EVERY_MS = 20_000
/** Waited for at least this long, however late in the day it went. */
const LEAST_HOURS = 3

export type InternetDeps = {
  /** Asks an address for anything, and throws when nothing answers. */
  reach: (url: string, signal: AbortSignal) => Promise<unknown>
  /** It went away, or came back. */
  onChange: () => void
  clock?: () => Date
  everyMs?: number
}

/** When waiting for it ends: once the day it went is over, and never within a few hours. */
export function giveUpAt(wentAway: Date): Date {
  const midnight = new Date(wentAway.getFullYear(), wentAway.getMonth(), wentAway.getDate() + 1)
  return new Date(Math.max(midnight.getTime(), wentAway.getTime() + LEAST_HOURS * 60 * 60 * 1000))
}

/**
 * Whether the internet can be reached. The computer may say it is connected
 * when nothing answers, so it asks a site the app uses anyway.
 */
export class Internet {
  /** When it was first found away; null while it is there. */
  private away: Date | null = null

  constructor(private readonly deps: InternetDeps) {}

  /** What the last look found. */
  get isOff(): boolean {
    return this.away !== null
  }

  /** Looks now. */
  async isOn(): Promise<boolean> {
    for (const place of PLACES) {
      try {
        await this.deps.reach(place, AbortSignal.timeout(LOOK_MS))
        this.found(true)
        return true
      } catch {
        // The next place may answer.
      }
    }
    this.found(false)
    return false
  }

  /**
   * Waits until it is there. False when `isStopped` says so first, or when
   * the wait is over: from then on it answers at once, until it is back.
   */
  async back(isStopped: () => boolean): Promise<boolean> {
    const every = this.deps.everyMs ?? EVERY_MS
    const step = Math.min(every, 1000)
    while (!isStopped()) {
      if (await this.isOn()) return true
      if (!this.away || this.now() >= giveUpAt(this.away)) return false
      // In short steps, so a stop is heard at once.
      for (let waited = 0; waited < every && !isStopped(); waited += step) await new Promise(resolve => setTimeout(resolve, step))
    }
    return false
  }

  private now(): Date {
    return this.deps.clock?.() ?? new Date()
  }

  private found(isThere: boolean): void {
    if (isThere === !this.isOff) return
    this.away = isThere ? null : this.now()
    this.deps.onChange()
  }
}
