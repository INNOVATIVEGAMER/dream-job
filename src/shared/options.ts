/** Cities a site may list under their other name. */
const ALIASES: [string, string][] = [
  ['bengaluru', 'bangalore'],
  ['gurugram', 'gurgaon'],
  ['mumbai', 'bombay'],
]

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim()

const startsWithWords = (text: string, start: string): boolean => text === start || text.startsWith(`${start} `)

/** The wanted answer under each name a site may list it by, as first given first. */
export function namesOf(wanted: string): string[] {
  const names = [wanted.trim()]
  for (const [a, b] of ALIASES) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const match = new RegExp(`\\b${from}\\b`, 'i')
      if (match.test(wanted)) names.push(wanted.trim().replace(match, to.charAt(0).toUpperCase() + to.slice(1)))
    }
  }
  return names
}

/** What to type into a field that suggests: the answer whole, then only what comes before its first comma. */
export function queriesFor(wanted: string): string[] {
  return [...new Set(namesOf(wanted).flatMap(name => [name, name.split(',')[0]!.trim()]))].filter(Boolean)
}

/**
 * The option that says what is wanted, by whole words, closest first: the
 * same words, then an option that starts with them, then one they start with,
 * then one that holds them all. Null when none does: another option is never
 * a stand-in. `isPlace` also takes a place by its first part, since a site
 * may word the state or country in its own way.
 */
export function bestOption(options: readonly string[], wanted: string, isPlace = false): number | null {
  const listed = options.map(plain)
  const shortest = (match: (option: string) => boolean): number | null => {
    let best: number | null = null
    listed.forEach((option, i) => {
      if (option && match(option) && (best === null || option.length < listed[best]!.length)) best = i
    })
    return best
  }
  for (const name of namesOf(wanted).map(plain)) {
    if (!name) continue
    const words = name.split(' ')
    const hit =
      shortest(option => option === name) ??
      shortest(option => startsWithWords(option, name)) ??
      shortest(option => startsWithWords(name, option)) ??
      shortest(option => words.every(word => option.split(' ').includes(word)))
    if (hit !== null) return hit
  }
  if (!isPlace) return null
  for (const name of namesOf(wanted)) {
    const first = plain(name.split(',')[0] ?? '')
    const hit = first ? shortest(option => startsWithWords(option, first)) : null
    if (hit !== null) return hit
  }
  return null
}
