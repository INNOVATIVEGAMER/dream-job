import { bestOption, queriesFor } from '../../shared/options'
import type { PageDriver } from './chrome'
import {
  BLUR_SCRIPT,
  chooseScript,
  dropdownScript,
  dropdownShowsScript,
  fieldScript,
  focusScript,
  optionPointScript,
  optionPressScript,
  optionsScript,
  pointScript,
} from './page-scripts'
import type { Dropdown, FieldKind } from './page-scripts'

/** Whatever holds the tab to act in: a run's context, or the form the app follows. */
type InTab = { chrome: PageDriver }

type Point = { x?: number; y?: number; error?: string }

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** How long a list may take to open, and to answer what was typed: suggestions often come from a server. */
const OPEN_MS = 1500
const SUGGEST_MS = 4000

/** Clicks element `ref` at its centre, with no checks: for the app's own tools, after their own checks. */
export async function pressRef(ctx: InTab, ref: number): Promise<void> {
  const point = await ctx.chrome.evaluate<Point>(pointScript(ref))
  if (point.error) throw new Error(point.error)
  if (point.x === undefined || point.y === undefined) throw new Error('The element has no position on screen.')
  await ctx.chrome.clickAt(point.x, point.y)
}

/** Replaces what text field `ref` holds with `text`, as typing; no text empties it. Says whether the field is a dropdown, where typing alone picks nothing. */
export async function typeInto(ctx: InTab, ref: number, text: string): Promise<{ isDropdown: boolean }> {
  const focus = await ctx.chrome.evaluate<{ ok?: boolean; isDropdown?: boolean; error?: string }>(focusScript(ref))
  if (focus.error) throw new Error(focus.error)
  // What the field held is selected: typing replaces it, and Backspace clears it.
  if (text) await ctx.chrome.insertText(text)
  else await ctx.chrome.pressKey('Backspace')
  return { isDropdown: !!focus.isDropdown }
}

/** Thrown when a dropdown opened and holds no such choice; `shown` is what it does hold. */
export class NoSuchOption extends Error {
  constructor(
    wanted: string,
    readonly shown: readonly string[],
  ) {
    super(shown.length ? `No choice says "${wanted}". It offers: ${shown.slice(0, 40).join(' | ')}${shown.length > 40 ? ` | and ${shown.length - 40} more` : ''}` : `It showed no choices for "${wanted}".`)
  }
}

/** Waits for the open list to hold a match, up to `ms`; answers the match, if any, and the choices last seen. */
async function findOption(ctx: InTab, ref: number, wanted: string, isPlace: boolean, ms: number): Promise<{ hit: number | null; options: string[] }> {
  const deadline = Date.now() + ms
  let options: string[] = []
  for (;;) {
    const seen = await ctx.chrome.evaluate<string[]>(optionsScript(ref), true).catch(() => [])
    if (seen.length) options = seen
    const hit = seen.length ? bestOption(seen, wanted, isPlace) : null
    if (hit !== null || Date.now() >= deadline) return { hit, options }
    await sleep(250)
  }
}

/**
 * Picks the choice that says `value` in dropdown `ref`, of any make: the
 * browser's own, a styled one, or a field that suggests as you type. Opens it
 * with a real click, types to narrow it when the choice isn't in sight, clicks
 * the choice, and checks the field took it. A choice that only looks a little
 * like the answer is never taken: it throws with what the list offers.
 */
export async function pickOption(ctx: InTab, ref: number, value: string): Promise<string> {
  const field = await ctx.chrome.evaluate<Dropdown>(dropdownScript(ref))
  if (field.error) throw new Error(field.error)
  if (field.isNative) {
    const result = await ctx.chrome.evaluate<{ chosen?: string; error?: string }>(chooseScript(ref, value))
    if (result.error) throw new Error(result.error)
    return result.chosen ?? value
  }
  if (field.x === undefined || field.y === undefined) throw new Error(`Element ${ref} has no position on screen.`)

  // A field that takes typing may suggest places; a plain list is matched on the whole answer only.
  const isPlace = !!field.canType && value.includes(',')
  if (!(await ctx.chrome.evaluate<string[]>(optionsScript(ref), true).catch(() => [])).length) await ctx.chrome.clickAt(field.x, field.y)
  let { hit, options } = await findOption(ctx, ref, value, false, OPEN_MS)
  let hasTyped = false
  if (hit === null && field.canType) {
    for (const query of queriesFor(value)) {
      await typeInto(ctx, ref, query)
      hasTyped = true
      const found = await findOption(ctx, ref, value, isPlace, SUGGEST_MS)
      if (found.options.length) options = found.options
      hit = found.hit
      if (hit !== null) break
    }
  }
  if (hit === null) {
    if (hasTyped) await typeInto(ctx, ref, '').catch(() => undefined)
    await ctx.chrome.evaluate(BLUR_SCRIPT, true).catch(() => undefined)
    // The list takes a moment to close: the next field must not find it open.
    await sleep(300)
    throw new NoSuchOption(value, options)
  }

  const chosen = (await ctx.chrome.evaluate<string[]>(optionsScript(ref), true))[hit] ?? options[hit]!
  const took = async (): Promise<boolean> => {
    await sleep(350)
    const shows = await ctx.chrome.evaluate<string | null>(dropdownShowsScript(ref), true).catch(() => null)
    const isOpen = (await ctx.chrome.evaluate<string[]>(optionsScript(ref), true).catch(() => [])).length > 0
    // A page that redrew the field gives no text to compare: the list having closed is the sign then.
    return shows === null ? !isOpen : bestOption([shows], chosen) !== null || (!isOpen && bestOption([chosen], shows) !== null)
  }
  const point = await ctx.chrome.evaluate<Point>(optionPointScript(hit))
  if (point.x !== undefined && point.y !== undefined) {
    await ctx.chrome.clickAt(point.x, point.y)
    if (await took()) return chosen
  }
  await ctx.chrome.evaluate(optionsScript(ref), true).catch(() => undefined)
  if ((await ctx.chrome.evaluate<boolean>(optionPressScript(hit), true).catch(() => false)) && (await took())) return chosen
  throw new Error(`"${chosen}" was clicked, but the field does not show it.`)
}

/**
 * Sets field `ref` from the last read to `value`, the way a person would:
 * types into a text field (and picks the matching suggestion of a type-ahead),
 * chooses a select's option, and ticks or unticks a radio or checkbox, where
 * "yes", "true" or "checked" ticks it.
 */
export async function setField(ctx: InTab, ref: number, value: string): Promise<string> {
  const field = await ctx.chrome.evaluate<{ kind?: FieldKind; checked?: boolean; x?: number; y?: number; error?: string }>(fieldScript(ref))
  if (field.error || !field.kind) throw new Error(field.error ?? `No element ${ref}.`)
  switch (field.kind) {
    case 'text':
      await typeInto(ctx, ref, value)
      return `typed into ${ref}`
    case 'combobox':
      try {
        return `picked "${await pickOption(ctx, ref, value)}" in ${ref}`
      } catch (error) {
        // A field that suggested nothing at all may take the words as typed.
        if (!(error instanceof NoSuchOption) || error.shown.length) throw error
        await typeInto(ctx, ref, value)
        return `typed into ${ref}; no suggestion showed`
      }
    case 'select': {
      const result = await ctx.chrome.evaluate<{ chosen?: string; error?: string }>(chooseScript(ref, value))
      if (result.error) throw new Error(result.error)
      return `chose "${result.chosen}" in ${ref}`
    }
    case 'radio':
    case 'checkbox': {
      const want = field.kind === 'radio' || /^(yes|true|checked|check|on|tick)$/i.test(value.trim())
      if (field.checked === want) return `${ref} was already ${want ? 'ticked' : 'unticked'}`
      if (field.x === undefined || field.y === undefined) throw new Error(`Element ${ref} has no position on screen.`)
      await ctx.chrome.clickAt(field.x, field.y)
      return `${want ? 'ticked' : 'unticked'} ${ref}`
    }
    case 'file':
      throw new Error(`Element ${ref} is a file field: use upload_resume.`)
    default:
      throw new Error(`Element ${ref} is not a field. Read the page again and give a field's number.`)
  }
}
