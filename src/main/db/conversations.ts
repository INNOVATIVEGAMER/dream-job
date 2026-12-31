import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

import { MEANINGS } from '../../shared/types'
import type { ChatMessage, Conversation, Meaning, Reply, ReplyKind } from '../../shared/types'
import { now } from './database'

const COLUMNS = `v.id, v.thread, v.person_id AS personId, v.job_id AS jobId, v.name, v.headline, v.profile_url AS profileUrl,
  v.messages, v.meaning, v.note, v.read_at AS readAt, v.run_id AS runId`

type Row = Omit<Conversation, 'messages'> & { messages: string }

function messagesOf(text: string): ChatMessage[] {
  try {
    const messages: unknown = JSON.parse(text)
    return Array.isArray(messages) ? (messages as ChatMessage[]) : []
  } catch {
    return []
  }
}

const toConversation = (row: unknown): Conversation => {
  const { messages, meaning, ...rest } = row as Row
  return { ...rest, meaning: (MEANINGS as readonly string[]).includes(meaning ?? '') ? (meaning as Meaning) : null, messages: messagesOf(messages) }
}

/** Messages kept of one conversation: its newest. */
const KEPT_MESSAGES = 30

/** What a run read of one conversation on LinkedIn. */
export type ReadConversation = {
  /** LinkedIn's own id for it. */
  thread: string
  personId: number | null
  name: string
  headline: string
  profileUrl: string | null
  messages: ChatMessage[]
  /** The line LinkedIn's list showed for it: another one means something new was said. */
  seen: string
}

/**
 * Conversations on LinkedIn, as the app last read them: who with, what was
 * said, and what it came to. Only those someone else wrote in are kept.
 */
export class Conversations {
  constructor(private readonly db: DatabaseSync) {}

  /** Who each kept conversation is with, and the line LinkedIn's list showed for it when it was read: the list gives no id. */
  seen(): { name: string; seen: string }[] {
    return this.db.prepare('SELECT name, seen FROM conversations').all().map(row => ({ ...(row as { name: string; seen: string }) }))
  }

  /** Keeps a conversation as read now. What it was about stays until it is judged again. */
  save(read: ReadConversation, runId: number | null): number {
    this.db
      .prepare(
        `INSERT INTO conversations (thread, person_id, name, headline, profile_url, messages, seen, read_at, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (thread) DO UPDATE SET person_id = COALESCE(excluded.person_id, conversations.person_id), name = excluded.name, headline = excluded.headline,
           profile_url = COALESCE(excluded.profile_url, conversations.profile_url), messages = excluded.messages, seen = excluded.seen, read_at = excluded.read_at, run_id = excluded.run_id`,
      )
      .run(read.thread, read.personId, read.name, read.headline, read.profileUrl, JSON.stringify(read.messages.slice(-KEPT_MESSAGES)), read.seen, now(), runId)
    return Number((this.db.prepare('SELECT id FROM conversations WHERE thread = ?').get(read.thread) as { id: number }).id)
  }

  /** What it came to, and the job it is about. */
  judge(id: number, meaning: Meaning, note: string, jobId: number | null): void {
    this.db.prepare('UPDATE conversations SET meaning = ?, note = ?, job_id = ? WHERE id = ?').run(meaning, note.trim(), jobId, id)
  }

  /** Adds a message the user sent from the app. The list on LinkedIn changes with it, which is nothing new. */
  add(id: number, message: ChatMessage): void {
    const conversation = this.get(id)
    if (conversation) this.db.prepare('UPDATE conversations SET messages = ? WHERE id = ?').run(JSON.stringify([...conversation.messages, message].slice(-KEPT_MESSAGES)), id)
  }

  get(id: number): Conversation | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM conversations v WHERE v.id = ?`).get(id)
    return row ? toConversation(row) : null
  }

  byThread(thread: string): Conversation | null {
    return this.list('v.thread = ?', [thread])[0] ?? null
  }

  private list(where: string, params: SQLInputValue[]): Conversation[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM conversations v WHERE ${where} ORDER BY v.read_at DESC, v.id DESC`).all(...params).map(toConversation)
  }

  /** Those about a job: with everyone asked about it, and any that brought it. */
  forJob(jobId: number): Conversation[] {
    return this.list('v.job_id = ? OR v.person_id IN (SELECT person_id FROM outreach WHERE job_id = ?)', [jobId, jobId])
  }

  /** The newest with one person. */
  withPerson(personId: number): Conversation | null {
    return this.list('v.person_id = ?', [personId])[0] ?? null
  }

  /** Whether anyone there said a job is filled, closed or on hold. */
  isCalledClosed(jobId: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM conversations WHERE job_id = ? AND meaning = 'filled'").get(jobId)
  }

  /** When someone last wrote, or null when they have not. */
  lastFrom(personId: number): string | null {
    return this.withPerson(personId)?.messages.filter(message => message.by === 'them').at(-1)?.at || null
  }

  /** Those a run read, in the order it did. */
  ofRun(runId: number): Conversation[] {
    return this.list('v.run_id = ?', [runId]).reverse()
  }

  /** When a run last got through everything new: from there the next one looks. Null while none has. */
  lastChecked(): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'conversations.checked'").get() as { value: string } | undefined
    return row ? (JSON.parse(row.value) as string) : null
  }

  markChecked(at: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('conversations.checked', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(at))
  }
}

type ReplyRow = Omit<Reply, 'resume'> & { resume: number }

const REPLY = `r.id, r.kind, r.person_id AS personId, r.job_id AS jobId, r.conversation_id AS conversationId, COALESCE(p.name, v.name) AS name,
  COALESCE(NULLIF(v.headline, ''), p.headline, '') AS headline, COALESCE(p.profile_url, v.profile_url) AS profileUrl, r.draft, r.resume, r.file, r.at, r.run_id AS runId, o.id AS askId, o.next_on AS due, COALESCE(o.follow_ups, 0) AS followUps`
const REPLY_FROM = 'replies r LEFT JOIN people p ON p.id = r.person_id LEFT JOIN conversations v ON v.id = r.conversation_id LEFT JOIN outreach o ON o.person_id = r.person_id AND o.job_id = r.job_id'

/**
 * Answers written for the user and not sent yet: only they send one. A
 * person has one of each kind at a time; a newer one takes its place.
 */
export class Replies {
  constructor(private readonly db: DatabaseSync) {}

  /** Keeps an answer for the user to look at, in place of any other that waits for the same person. */
  add(entry: { kind: ReplyKind; personId: number | null; jobId: number | null; conversationId: number | null; draft: string; resume: boolean }, runId: number | null): number {
    this.drop(entry.kind, entry)
    const result = this.db
      .prepare('INSERT INTO replies (kind, person_id, job_id, conversation_id, draft, resume, at, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(entry.kind, entry.personId, entry.jobId, entry.conversationId, entry.draft.trim(), entry.resume ? 1 : 0, now(), runId)
    return Number(result.lastInsertRowid)
  }

  /** Forgets an answer that waited for someone: they wrote again, or the user answered on LinkedIn. */
  drop(kind: ReplyKind, of: { personId: number | null; conversationId: number | null }): void {
    this.db.prepare("UPDATE replies SET state = 'dropped', done = ? WHERE state IN ('waiting', 'later') AND kind = ? AND (person_id = ? OR conversation_id = ?)").run(now(), kind, of.personId, of.conversationId)
  }

  /** Puts a follow-up aside until it is due again. */
  putAside(personId: number): void {
    this.db.prepare("UPDATE replies SET state = 'later' WHERE state = 'waiting' AND kind = 'follow-up' AND person_id = ?").run(personId)
  }

  /** Brings back a follow-up put aside. False when there is none. */
  bringBack(personId: number): boolean {
    const result = this.db.prepare("UPDATE replies SET state = 'waiting', at = ? WHERE state = 'later' AND kind = 'follow-up' AND person_id = ?").run(now(), personId)
    return Number(result.changes) > 0
  }

  /** Whether an answer waits for the user to send it to someone. */
  isWaiting(personId: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM replies WHERE state = 'waiting' AND person_id = ?").get(personId)
  }

  private list(where: string, params: SQLInputValue[]): Reply[] {
    return this.db
      .prepare(`SELECT ${REPLY} FROM ${REPLY_FROM} WHERE ${where} ORDER BY r.at DESC, r.id DESC`)
      .all(...params)
      .map(row => ({ ...(row as ReplyRow), resume: Boolean((row as ReplyRow).resume) }))
  }

  get(id: number): Reply | null {
    return this.list("r.id = ? AND r.state = 'waiting'", [id])[0] ?? null
  }

  /** Every answer waiting for the user, newest first. */
  waiting(): Reply[] {
    return this.list("r.state = 'waiting'", [])
  }

  forJob(jobId: number): Reply[] {
    return this.list("r.state = 'waiting' AND r.job_id = ?", [jobId])
  }

  /** The user's own words in place of the draft. */
  edit(id: number, draft: string): void {
    this.db.prepare("UPDATE replies SET draft = ? WHERE id = ? AND state = 'waiting'").run(draft, id)
  }

  /** What goes with it: the resume, another PDF by its path, or nothing. */
  attach(id: number, what: { resume: boolean; file: string | null }): void {
    this.db.prepare("UPDATE replies SET resume = ?, file = ? WHERE id = ? AND state = 'waiting'").run(what.resume ? 1 : 0, what.file, id)
  }

  finish(id: number, state: 'sent' | 'dismissed'): void {
    this.db.prepare("UPDATE replies SET state = ?, done = ? WHERE id = ? AND state = 'waiting'").run(state, now(), id)
  }
}
