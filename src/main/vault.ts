import { randomInt } from 'node:crypto'

import type { Accounts } from './db/routine'

/** Locks and opens a password with a key the system keychain holds; the app gives Electron's, a test its own. */
export type Cipher = { isReady: () => boolean; lock: (text: string) => string; open: (locked: string) => string }

const LOWER = 'abcdefghijkmnpqrstuvwxyz'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '23456789'
/** The symbols sign-up forms agree on. */
const SYMBOLS = '!@#$%'

const pick = (from: string): string => from[randomInt(from.length)]!

/** A password most sites' rules accept: 16 characters, with each kind, starting with a letter. */
export function newPassword(): string {
  const rest = [pick(LOWER), pick(DIGITS), pick(DIGITS), pick(SYMBOLS), ...Array.from({ length: 11 }, () => pick(LOWER + UPPER + DIGITS))]
  for (let i = rest.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[rest[i], rest[j]] = [rest[j]!, rest[i]!]
  }
  return pick(UPPER) + rest.join('')
}

/**
 * The passwords of the accounts the app makes on companies' careers sites, or
 * resets there, one per site. Each is saved, locked, before it is typed anywhere, and never
 * leaves the main process but to the page it is for, or to the user in
 * Settings. Claude never sees one.
 */
export class Vault {
  constructor(
    private readonly accounts: Accounts,
    private readonly cipher: Cipher,
  ) {}

  /**
   * The password for a site: the one kept, or, for a sign-up, a new one. A
   * `reset` always gets a new one. Null when there is none the site may take,
   * or the keychain is not open.
   */
  passwordFor(host: string, email: string, purpose: 'sign-in' | 'sign-up' | 'reset'): string | null {
    if (!this.cipher.isReady()) return null
    const known = this.accounts.byHost(host)
    if (known?.secret && known.state !== 'refused' && purpose !== 'reset') {
      const password = this.open(known.secret)
      if (password) {
        this.accounts.touch(host)
        return password
      }
    }
    if (purpose === 'sign-in') return null
    const password = newPassword()
    this.accounts.save({ host, email, how: purpose === 'reset' ? 'reset' : 'password', secret: this.cipher.lock(password) })
    return password
  }

  /** For the user, in Settings. */
  reveal(id: number): string {
    const account = this.accounts.get(id)
    if (!account?.secret) throw new Error('That account has no password: it signs in with Google.')
    const password = this.open(account.secret)
    if (!password) throw new Error('The keychain did not open this password. Use "forgot password" on the site.')
    return password
  }

  private open(locked: string): string | null {
    try {
      return this.cipher.open(locked) || null
    } catch {
      return null
    }
  }
}
