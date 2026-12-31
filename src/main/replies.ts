import { blanksIn } from '../shared/types'
import type { DataTopic } from '../shared/types'
import type { ChromeController, Tab } from './browser/chrome'
import { namedResume } from './browser/tools'
import type { Store } from './db/store'
import { answerConversation } from './portals/linkedin-inbox'
import { sendLinkedInMessage } from './portals/linkedin-network'
import type { RunContext } from './runs/engine'

export type ReplySenderDeps = {
  store: Store
  chrome: ChromeController
  resumePath: string
  ensureChrome: () => Promise<void>
  onData: (topics: DataTopic[]) => void
}

/** What a refusal says to the user: without what is meant for Claude. */
const forUser = (problem: string): string =>
  /signed out/i.test(problem) ? "LinkedIn is signed out in the app's Chrome. Sign in from Settings, Accounts, then send it again." : problem.replace(/\s*Skipped\.$/, '')

/**
 * Sends the answers the user presses Send on: word for word, one at a time,
 * each in a tab of its own, beside whatever run is going. Nothing here
 * decides to send, or changes what is sent.
 */
export class ReplySender {
  private turn: Promise<void> = Promise.resolve()

  constructor(private readonly deps: ReplySenderDeps) {}

  send(id: number, text: string): Promise<void> {
    const mine = this.turn.then(() => this.go(id, text.trim()))
    this.turn = mine.catch(() => undefined)
    return mine
  }

  private async go(id: number, text: string): Promise<void> {
    const { store, chrome, ensureChrome } = this.deps
    const reply = store.replies.get(id)
    if (!reply) throw new Error('That answer was sent or dismissed already.')
    if (!text) throw new Error('Write something first.')
    const blanks = blanksIn(text)
    if (blanks.length) throw new Error(`Fill in ${blanks.join(' and ')} first.`)
    if (!store.settings.portals().linkedin.enabled) throw new Error('LinkedIn is turned off in Settings.')
    const conversation = reply.conversationId ? store.conversations.get(reply.conversationId) : null
    if (!conversation && !reply.profileUrl) throw new Error(`There is no way to write to ${reply.name} from here.`)

    await ensureChrome()
    const tab = await chrome.openTab()
    try {
      const ctx = this.context(tab)
      const resume = reply.resume ? namedResume(ctx) : null
      if (reply.resume && !resume) throw new Error('This goes with your resume, and there is none in Settings.')
      const last = conversation?.messages.filter(message => message.by === 'them').at(-1)?.text ?? null
      const problem = conversation
        ? await answerConversation(ctx, { thread: conversation.thread, name: conversation.name, last }, text, resume)
        : await sendLinkedInMessage(ctx, { name: reply.name, profileUrl: reply.profileUrl! }, text, resume)
      if (problem) throw new Error(forUser(problem))
      store.answered(id, text)
    } finally {
      await tab.close().catch(() => undefined)
    }
  }

  /** What the portal's tools need to work in a tab, outside any run. */
  private context(tab: Tab): RunContext {
    const { store, resumePath, onData } = this.deps
    return {
      runId: 0,
      lane: '',
      form: null,
      store,
      chrome: tab,
      resumePath,
      log: () => undefined,
      progress: () => undefined,
      count: () => undefined,
      ask: () => Promise.resolve({ kind: 'cancel' }),
      portal: site => (site === 'gmail' ? store.settings.email() : store.settings.portals()[site]),
      changed: (...topics) => onData(topics),
      halt: () => undefined,
      halted: () => null,
      stopped: () => false,
      away: null,
      helpers: null,
    }
  }
}
