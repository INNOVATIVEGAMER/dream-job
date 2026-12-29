/** How often it notes that the computer is running. */
export const BEAT_MS = 5_000
/** A note this late means the computer slept in between. Not much sooner: macOS holds back the timers of an app whose window is hidden. */
const LATE_MS = 60_000
/**
 * Awake for this long without a break, it is awake for good. A closed laptop
 * wakes for some eight seconds every quarter of an hour, and an app gets to
 * run in them: nothing may start there, or be left half done.
 */
const SETTLED_MS = 60_000

export type AwakeDeps = {
  /** It just woke, for good or only for a moment. */
  onWake: () => void
  clock?: () => number
  settledMs?: number
  everyMs?: number
}

/**
 * Whether the computer is properly awake, and how long it has slept. It goes
 * by its own clock: while the computer sleeps, nothing here runs, so a gap
 * between two notes is time asleep.
 */
export class Awake {
  private last: number
  /** When it last woke; null while it has not slept since the app opened. */
  private woke: number | null = null
  private slept = 0

  constructor(private readonly deps: AwakeDeps) {
    this.last = this.now()
  }

  /** Notes that the computer is running. Called on a timer, and before every answer: after a sleep, whichever comes first finds the gap. */
  beat(): void {
    const at = this.now()
    const gap = at - this.last
    this.last = at
    if (gap < LATE_MS) return
    this.slept += gap
    this.woke = at
    this.deps.onWake()
  }

  isAwake(): boolean {
    this.beat()
    return this.woke === null || this.now() - this.woke >= (this.deps.settledMs ?? SETTLED_MS)
  }

  /** Milliseconds asleep since the app opened. */
  asleep(): number {
    this.beat()
    return this.slept
  }

  /** Waits until it is properly awake; false when `isStopped` says so first. */
  async back(isStopped: () => boolean): Promise<boolean> {
    while (!isStopped()) {
      if (this.isAwake()) return true
      await new Promise(resolve => setTimeout(resolve, this.deps.everyMs ?? 1000))
    }
    return false
  }

  private now(): number {
    return this.deps.clock?.() ?? Date.now()
  }
}
