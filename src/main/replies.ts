import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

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

  /** Changes what goes with an answer: the resume, a copy of the PDF at `source`, or nothing. */
  attach(id: number, what: 'resume' | 'none' | { source: string }): void {
    const { store } = this.deps
    if (!store.replies.get(id)) throw new Error('That answer was sent or dismissed already.')
    if (what === 'resume' && !store.settings.resume()) throw new Error('There is no resume in Settings yet.')
    this.dropFile(id)
    let file: string | null = null
    if (typeof what === 'object') {
      // A copy, so it still goes when the original is moved, and Chrome can read it wherever it was.
      mkdirSync(this.folder(id), { recursive: true })
      file = join(this.folder(id), basename(what.source))
      copyFileSync(what.source, file)
    }
    store.replies.attach(id, { resume: what === 'resume', file })
  }

  /** Deletes the copy of a PDF kept for an answer, once it is not needed. */
  dropFile(id: number): void {
    rmSync(this.folder(id), { recursive: true, force: true })
  }

  private folder(id: number): string {
    return join(dirname(this.deps.resumePath), 'attach', `reply-${id}`)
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
      const file = reply.file ?? (reply.resume ? namedResume(ctx) : null)
      if (reply.resume && !file) throw new Error('This goes with your resume, and there is none in Settings.')
      if (reply.file && !existsSync(reply.file)) throw new Error(`${basename(reply.file)} is gone. Attach it again.`)
      const last = conversation?.messages.filter(message => message.by === 'them').at(-1)?.text ?? null
      const problem = conversation
        ? await answerConversation(ctx, { thread: conversation.thread, name: conversation.name, last }, text, file)
        : await sendLinkedInMessage(ctx, { name: reply.name, profileUrl: reply.profileUrl! }, text, file)
      if (problem) throw new Error(forUser(problem))
      store.answered(id, text)
      this.dropFile(id)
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
