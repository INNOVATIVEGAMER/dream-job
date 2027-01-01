import { copyFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename } from 'node:path'

import { dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { z } from 'zod'

import type { Channel, JobDetail, RunDetail } from '../shared/api'
import { isDay } from '../shared/following'
import { isEmail } from '../shared/funded'
import { cleanLink } from '../shared/links'
import { ATTACHABLE, OUTREACH_STATES, SIGN_IN_SITES, SIGN_IN_URLS, STAGES, STATUSES, WORK_MODES } from '../shared/types'
import type { AppStatus, DataTopic, ResumeInfo } from '../shared/types'
import type { ChromeController } from './browser/chrome'
import { findChrome } from './browser/chrome'
import { readSignIns } from './browser/signins'
import { modelOption } from './claude'
import type { ChatService } from './chat/service'
import { now } from './db/database'
import { ModelSchema } from './db/settings'
import type { Store } from './db/store'
import type { Flows } from './flows'
import { importResume } from './flows/resume'
import type { Routine } from './routine'
import type { ReplySender } from './replies'
import type { Wake } from './wake'
import type { RunEngine } from './runs/engine'
import type { Vault } from './vault'
import { CardAnswerSchema, CompanyEdit, CompanyQuery, ConnectOptions, FundedQuery, FundingHuntOptions, HuntOptions, id, JobEdit, MessageEdit, NewJob, ReferralOptions, RunQuery, short } from './schemas'

export type IpcDeps = {
  store: Store
  chrome: ChromeController
  engine: RunEngine
  chat: ChatService
  flows: Flows
  routine: Routine
  wake: Wake
  vault: Vault
  replies: ReplySender
  /** The routine's settings changed: whether the app opens at log-in follows them. */
  routineChanged: () => void
  window: () => BrowserWindow | null
  status: () => AppStatus
  checkClaude: () => Promise<void>
  openChrome: (mode: 'signin' | 'controlled', url?: string) => Promise<void>
  sendData: (topics: DataTopic[]) => void
  resumePath: string
  chromeProfileDir: string
  dataDir: string
}

/** Counts the pages of a PDF from its page objects: close enough to tell 1 page from 2. */
function pdfPages(path: string): number | null {
  const count = (readFileSync(path).toString('latin1').match(/\/Type\s*\/Page(?!s)/g) ?? []).length
  return count > 0 ? count : null
}

/** The longest message the app sends: well within LinkedIn's own limit. */
const MESSAGE_CHARS = 4000

/** Registers every request the screens can make. Inputs are checked here, since the screens are a separate world. */
export function registerIpc(deps: IpcDeps): void {
  const { store } = deps
  /** A PDF the user picks, or null when they pick none. */
  const pickPdf = async (title: string, tooBig: string): Promise<string | null> => {
    const win = deps.window()
    const options = { title, filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['openFile' as const] }
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const source = picked.filePaths[0]
    if (picked.canceled || !source) return null
    if (statSync(source).size > 10 * 1024 * 1024) throw new Error(tooBig)
    return source
  }
  const handlers: Record<Channel, (...args: unknown[]) => unknown> = {
    status: () => deps.status(),
    checkClaude: () => deps.checkClaude(),

    'chrome:open': mode => deps.openChrome(z.enum(['signin', 'controlled']).parse(mode)),
    'chrome:close': () => deps.chrome.close(),
    'chrome:front': () => deps.chrome.bringToFront(),
    'chrome:openUrl': async url => {
      const target = z.url({ protocol: /^https?$/ }).parse(url)
      if (deps.chrome.current().mode === 'closed') await deps.openChrome('controlled', target)
      else if (deps.chrome.current().mode === 'controlled') await deps.chrome.navigate(target)
      else await shell.openExternal(target)
    },
    'chrome:signIn': async site => {
      const url = SIGN_IN_URLS[z.enum(SIGN_IN_SITES).parse(site)]
      const mode = deps.chrome.current().mode
      if (mode === 'signin') return deps.chrome.openInSignin(url)
      if (mode === 'controlled') {
        if (deps.engine.isBusy()) throw new Error('A run is using Chrome. Sign in when it finishes, or stop it first.')
        await deps.chrome.close()
      }
      await deps.openChrome('signin', url)
    },
    'chrome:info': () => ({ chromePath: findChrome(), profileDir: deps.chromeProfileDir }),

    home: () => store.home(),

    'tracker:companies': query => store.trackerList(CompanyQuery.parse(query)),
    'tracker:get': (jobId): JobDetail | null => store.jobDetail(id.parse(jobId)),
    'tracker:following': () => store.following.list(),
    'tracker:asking': () => store.asking.list(),
    'tracker:setApplyOn': (jobId, on) => {
      store.asking.setDate(id.parse(jobId), z.string().refine(isDay, 'Pick a date.').parse(on))
      deps.sendData(['jobs'])
    },
    'tracker:appliedBefore': jobId => {
      store.appliedBefore(id.parse(jobId))
      deps.sendData(['jobs', 'people', 'routine'])
    },
    'tracker:setStatus': (jobId, status) => {
      store.setStatus(id.parse(jobId), z.enum(STATUSES).parse(status))
      deps.sendData(['jobs'])
    },
    'tracker:setNotes': (jobId, notes) => {
      store.jobs.setNotes(id.parse(jobId), short(20_000).parse(notes))
      deps.sendData(['jobs'])
    },
    'tracker:edit': (jobId, change) => {
      store.editJob(id.parse(jobId), JobEdit.parse(change))
      deps.sendData(['jobs'])
    },
    'tracker:setWorkMode': (jobId, workMode) => {
      store.jobs.setWorkMode(id.parse(jobId), z.enum(WORK_MODES).parse(workMode))
      deps.sendData(['jobs'])
    },
    'tracker:add': input => {
      const job = NewJob.parse(input)
      const jobId = store.addManual({ ...job, link: cleanLink(job.link) })
      deps.sendData(['jobs'])
      return jobId
    },
    'tracker:restore': jobId => {
      store.jobs.restore(id.parse(jobId))
      deps.sendData(['jobs'])
    },
    'tracker:setStarred': (jobIds, starred) => {
      store.jobs.setStarred(z.array(id).max(5000).parse(jobIds), z.boolean().parse(starred))
      deps.sendData(['jobs'])
    },

    'companies:get': companyId => store.companyDetail(id.parse(companyId)),
    'companies:names': () => store.companies.names(),
    'companies:setStage': (companyId, stage) => {
      store.companies.setStage(id.parse(companyId), z.enum(STAGES).parse(stage))
      deps.sendData(['jobs'])
    },
    'companies:setNotes': (companyId, notes) => {
      store.companies.setNotes(id.parse(companyId), short(20_000).parse(notes))
      deps.sendData(['jobs'])
    },
    'companies:setNeverShow': (companyId, on, why) => {
      store.companies.setNeverShow(id.parse(companyId), z.boolean().parse(on), short(500).parse(why ?? ''))
      deps.sendData(['jobs'])
    },
    'companies:edit': (companyId, change) => {
      store.editCompany(id.parse(companyId), CompanyEdit.parse(change))
      deps.sendData(['jobs', 'people'])
    },
    'companies:merge': (fromId, intoId) => {
      store.transaction(() => store.companies.merge(id.parse(fromId), id.parse(intoId)))
      deps.sendData(['jobs', 'people'])
    },
    'companies:neverShown': () => store.neverShow.list(),
    'companies:addNeverShow': (company, why) => {
      store.neverShow.add(short().parse(company), short(500).parse(why))
      deps.sendData(['jobs'])
    },

    'outreach:setState': (outreachId, state) => {
      store.setOutreachState(id.parse(outreachId), z.enum(OUTREACH_STATES).parse(state))
      deps.sendData(['jobs', 'people'])
    },
    'outreach:setDate': (outreachId, on) => {
      const day = z.string().refine(isDay, 'Pick a date.').parse(on)
      store.transaction(() => store.following.setDate(id.parse(outreachId), day))
      deps.sendData(['jobs'])
    },
    'outreach:done': outreachId => {
      store.transaction(() => store.following.done(id.parse(outreachId)))
      deps.sendData(['jobs'])
    },
    'outreach:followUp': outreachId => {
      store.transaction(() => store.following.followUpNow(id.parse(outreachId)))
      deps.sendData(['jobs'])
    },

    'replies:get': replyId => {
      const reply = store.replies.get(id.parse(replyId))
      return reply && { reply, conversation: reply.conversationId ? store.conversations.get(reply.conversationId) : null }
    },
    'replies:save': (replyId, draft) => store.replies.edit(id.parse(replyId), short(MESSAGE_CHARS).parse(draft)),
    'replies:attach': async (replyId, what) => {
      const wanted = z.enum(ATTACHABLE).parse(what)
      const source = wanted === 'file' ? await pickPdf('Choose a PDF to attach', 'That PDF is over 10 MB. Pick a smaller one.') : null
      if (wanted === 'file' && !source) return
      deps.replies.attach(id.parse(replyId), source ? { source } : wanted === 'resume' ? 'resume' : 'none')
      deps.sendData(['jobs', 'routine'])
    },
    'replies:send': async (replyId, text) => {
      await deps.replies.send(id.parse(replyId), short(MESSAGE_CHARS).parse(text))
      deps.sendData(['jobs', 'people', 'routine'])
    },
    'replies:dismiss': replyId => {
      store.dismissReply(id.parse(replyId))
      deps.replies.dropFile(id.parse(replyId))
      deps.sendData(['jobs', 'routine'])
    },
    'replies:wait': replyId => {
      store.waitWithReply(id.parse(replyId))
      deps.sendData(['jobs', 'routine'])
    },

    'funded:list': query => {
      const wanted = FundedQuery.parse(query)
      return {
        rows: store.funded.list(wanted),
        messages: wanted.stage === 'sent' || wanted.stage === 'replied' ? store.funded.out({ ...wanted, stage: wanted.stage }) : [],
        counts: store.funded.counts(),
      }
    },
    'funded:setStage': (companyIds, stage, why) => {
      const to = z.enum(['shortlisted', 'closed', 'ruled-out']).parse(stage)
      const reason = short(300).parse(why ?? '')
      store.transaction(() => {
        for (const companyId of z.array(id).min(1, 'Pick at least one startup.').parse(companyIds)) store.funded.setStage(companyId, to, reason)
      })
      deps.sendData(['funded'])
    },
    'funded:setStarred': (companyIds, starred) => {
      store.funded.setStarred(z.array(id).max(5000).parse(companyIds), z.boolean().parse(starred))
      deps.sendData(['funded'])
    },
    'funded:review': () => store.funded.review(),
    'funded:editMessage': (messageId, change) => {
      const edit = MessageEdit.parse(change)
      if (edit.to !== undefined && edit.to && !isEmail(edit.to)) throw new Error('That is not an email address.')
      store.funded.editMessage(id.parse(messageId), edit)
      deps.sendData(['funded'])
    },
    'funded:decide': (messageId, state) => {
      store.transaction(() => store.funded.decide(id.parse(messageId), z.enum(['draft', 'approved', 'skipped']).parse(state)))
      deps.sendData(['funded'])
    },

    'runs:page': query => store.runs.page(RunQuery.parse(query)),
    'runs:get': (runId): RunDetail | null => {
      const summary = store.runs.get(id.parse(runId))
      return summary ? { summary, events: store.runs.events(summary.id), state: store.runState(summary.id) } : null
    },
    'runs:answer': (cardId, answer) => deps.engine.answer(short().parse(cardId), CardAnswerSchema.parse(answer)),
    // Stopping a step of the daily routine stops the routine: the next one would start at once otherwise.
    'runs:stop': () => (deps.routine.isRunning() ? deps.routine.stop() : deps.engine.stop()),
    'runs:showTab': key => deps.engine.showTab(short().parse(key)),
    'runs:leave': key => deps.engine.leave(short().parse(key)),
    'runs:setField': async (key, field, value) => {
      await deps.engine.setField(short().parse(key), short().parse(field), z.string().max(20_000).nullable().parse(value), 'you')
    },
    'runs:jobs': runId => store.jobs.byRun(id.parse(runId)),
    'runs:applied': runId => store.jobs.appliedByRun(id.parse(runId)),
    'runs:discarded': runId => store.jobs.discardedByRun(id.parse(runId)),
    'runs:funded': runId => store.funded.byRun(id.parse(runId)),
    'runs:sent': runId => store.funded.sentByRun(id.parse(runId)),

    'flows:hunt': options => deps.flows.hunt(HuntOptions.parse(options)),
    // With the user there it stops for them; otherwise it goes on its own.
    'flows:apply': (jobIds, withUser) => deps.flows.apply(z.array(id).min(1, 'Pick at least one job.').parse(jobIds), z.boolean().optional().parse(withUser) ? {} : undefined),
    'flows:checkPostings': jobIds => deps.flows.checkPostings(z.array(id).parse(jobIds ?? [])),
    'flows:connect': options => deps.flows.connect(ConnectOptions.parse(options)),
    'flows:refreshPeople': companyIds => deps.flows.refreshPeople(z.array(id).min(1, 'Pick at least one company.').parse(companyIds)),
    'flows:referral': options => deps.flows.referral(ReferralOptions.parse(options)),
    'flows:checkAccepted': () => deps.flows.checkAccepted(),
    'flows:replies': () => deps.flows.replies(),
    'flows:email': options => deps.flows.email(z.object({ count: z.number().int().optional() }).parse(options ?? {})),
    'flows:fundingHunt': options => deps.flows.fundingHunt(FundingHuntOptions.parse(options)),
    'flows:outreach': companyIds => deps.flows.outreach(z.array(id).min(1, 'Pick at least one startup.').parse(companyIds)),
    'flows:sendApproved': () => deps.flows.sendApproved(),
    'flows:rewrite': (messageId, note) => deps.flows.rewrite(id.parse(messageId), short(1000).parse(note ?? '')),

    'routine:start': () => deps.routine.start(),
    'routine:stop': () => deps.routine.stop(),
    'routine:wake': () => deps.wake.state(),
    'routine:setWake': isOn => deps.wake.set(z.boolean().parse(isOn) ? store.settings.routine().time : null),
    'routine:get': routineId => deps.routine.detail(routineId === null || routineId === undefined ? null : id.parse(routineId)),
    'routine:left': runId => {
      const kept = deps.engine.keptJobs()
      return store.routine.left(runId === null || runId === undefined ? null : id.parse(runId)).map(one => ({ ...one, hasTab: kept.has(one.job.id) }))
    },
    'routine:showTab': jobId => deps.engine.showKept(id.parse(jobId)),
    'routine:applied': jobId => {
      store.appliedByHand(id.parse(jobId))
      deps.sendData(['jobs', 'routine'])
    },
    'routine:finished': jobId => {
      store.routine.clear(id.parse(jobId))
      deps.sendData(['jobs', 'routine'])
    },
    'routine:accounts': () => store.accounts.list(),
    'routine:password': accountId => deps.vault.reveal(id.parse(accountId)),
    'routine:forget': accountId => {
      store.accounts.remove(id.parse(accountId))
      deps.sendData(['sites'])
    },

    'email:detail': runId => store.emailDetail(id.parse(runId)),
    'email:undo': activityId => {
      store.undoEmailChange(id.parse(activityId))
      deps.sendData(['email', 'jobs', 'people'])
    },

    'chat:state': () => deps.chat.state(),
    'chat:list': () => deps.chat.list(),
    'chat:open': chatId => deps.chat.open(id.parse(chatId)),
    'chat:startNew': () => deps.chat.startNew(),
    'chat:send': (text, route) => deps.chat.send(short(20_000).parse(text), short(200).parse(route)),
    'chat:stop': () => deps.chat.stop(),
    'chat:answer': (cardId, answer) => deps.chat.answer(short().parse(cardId), CardAnswerSchema.parse(answer)),
    'chat:remove': chatId => deps.chat.remove(id.parse(chatId)),
    'chat:showTab': () => deps.chat.showTab(),
    'chat:setModel': model => deps.chat.setModel(ModelSchema.nullable().parse(model)),

    'settings:get': () => store.settings.all(),
    'settings:setPreferences': value => {
      store.settings.setPreferences(value)
      deps.sendData(['settings'])
    },
    'settings:setProfile': value => {
      store.settings.setProfile(value)
      deps.sendData(['settings'])
    },
    'settings:setReferral': value => {
      store.settings.setReferral(value)
      deps.sendData(['settings'])
    },
    'settings:setEmail': value => {
      store.settings.setEmail(value)
      deps.sendData(['settings'])
    },
    'settings:setFunded': value => {
      store.settings.setFunded(value)
      deps.sendData(['settings'])
    },
    'settings:setRoutine': value => {
      store.settings.setRoutine(value)
      deps.routineChanged()
      deps.sendData(['settings', 'routine'])
    },
    'settings:setModel': async value => {
      store.settings.setModel(value)
      deps.sendData(['settings'])
      await deps.chat.defaultChanged()
    },
    'settings:setPortals': value => {
      store.settings.setPortals(value)
      deps.sendData(['settings'])
    },
    'settings:finishSetup': () => {
      store.settings.setSetUp(true)
      deps.sendData(['settings'])
    },
    'settings:answers': () => store.settings.answers(),
    'settings:saveAnswer': (question, answer) => {
      store.settings.saveAnswer(short(300).parse(question), short(2000).parse(answer))
      deps.sendData(['answers'])
    },
    'settings:removeAnswer': answerId => {
      store.settings.removeAnswer(id.parse(answerId))
      deps.sendData(['answers'])
    },
    'settings:sites': () => {
      for (const [site, state] of Object.entries(readSignIns(deps.chromeProfileDir))) store.settings.setSite(site, state)
      return store.settings.sites()
    },
    'settings:chooseResume': async (): Promise<ResumeInfo | null> => {
      const source = await pickPdf('Choose your resume', 'That PDF is over 10 MB. Most forms take 2 MB at most.')
      if (!source) return null
      copyFileSync(source, deps.resumePath)
      const info: ResumeInfo = { fileName: basename(source), addedAt: now(), pages: pdfPages(deps.resumePath), bytes: statSync(deps.resumePath).size }
      store.settings.setResume(info)
      deps.sendData(['settings'])
      return info
    },
    'settings:removeResume': () => {
      if (existsSync(deps.resumePath)) rmSync(deps.resumePath)
      store.settings.setResume(null)
      deps.sendData(['settings'])
    },
    'settings:openResume': async () => {
      if (!existsSync(deps.resumePath)) throw new Error('There is no resume yet.')
      const problem = await shell.openPath(deps.resumePath)
      if (problem) throw new Error(problem)
    },
    'settings:importResume': () => {
      if (!existsSync(deps.resumePath)) throw new Error('Add your resume first.')
      return importResume(deps.resumePath, deps.dataDir, modelOption(store.settings.model()))
    },
  }

  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
      try {
        return await handler(...args)
      } catch (error) {
        // A schema failure becomes its first message, not the whole report.
        if (error instanceof z.ZodError) throw new Error(error.issues[0]?.message ?? 'That input is not valid.')
        throw error
      }
    })
  }
}
