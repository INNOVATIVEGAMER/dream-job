import { contextBridge, ipcRenderer } from 'electron'

import type { JobAppApi } from '../shared/api'
import type { AppStatus, ChatState, DataTopic } from '../shared/types'

// The main process checks every input and answers the types in JobAppApi; `never` lets each entry take its own signature.
const call =
  (channel: string) =>
  (...args: unknown[]): Promise<never> =>
    ipcRenderer.invoke(channel, ...args) as Promise<never>

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: unknown, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

/** The only door from the screens to the main process. */
const api: JobAppApi = {
  status: call('status'),
  onStatus: listener => listen<AppStatus>('push:status', listener),
  onData: listener => listen<DataTopic[]>('push:data', listener),
  checkClaude: call('checkClaude'),
  chrome: {
    open: call('chrome:open'),
    close: call('chrome:close'),
    front: call('chrome:front'),
    openUrl: call('chrome:openUrl'),
    signIn: call('chrome:signIn'),
    info: call('chrome:info'),
  },
  home: call('home'),
  tracker: {
    companies: call('tracker:companies'),
    get: call('tracker:get'),
    following: call('tracker:following'),
    asking: call('tracker:asking'),
    setApplyOn: call('tracker:setApplyOn'),
    appliedBefore: call('tracker:appliedBefore'),
    setStatus: call('tracker:setStatus'),
    setNotes: call('tracker:setNotes'),
    setWorkMode: call('tracker:setWorkMode'),
    edit: call('tracker:edit'),
    add: call('tracker:add'),
    restore: call('tracker:restore'),
    setStarred: call('tracker:setStarred'),
  },
  companies: {
    get: call('companies:get'),
    names: call('companies:names'),
    setStage: call('companies:setStage'),
    setNotes: call('companies:setNotes'),
    setNeverShow: call('companies:setNeverShow'),
    edit: call('companies:edit'),
    merge: call('companies:merge'),
    neverShown: call('companies:neverShown'),
    addNeverShow: call('companies:addNeverShow'),
  },
  outreach: {
    setState: call('outreach:setState'),
    setDate: call('outreach:setDate'),
    done: call('outreach:done'),
    followUp: call('outreach:followUp'),
  },
  replies: {
    get: call('replies:get'),
    save: call('replies:save'),
    attach: call('replies:attach'),
    send: call('replies:send'),
    dismiss: call('replies:dismiss'),
    wait: call('replies:wait'),
  },
  funded: {
    list: call('funded:list'),
    setStage: call('funded:setStage'),
    setStarred: call('funded:setStarred'),
    review: call('funded:review'),
    editMessage: call('funded:editMessage'),
    decide: call('funded:decide'),
  },
  runs: {
    page: call('runs:page'),
    get: call('runs:get'),
    answer: call('runs:answer'),
    stop: call('runs:stop'),
    showTab: call('runs:showTab'),
    leave: call('runs:leave'),
    setField: call('runs:setField'),
    jobs: call('runs:jobs'),
    applied: call('runs:applied'),
    discarded: call('runs:discarded'),
    funded: call('runs:funded'),
    sent: call('runs:sent'),
  },
  flows: {
    hunt: call('flows:hunt'),
    apply: call('flows:apply'),
    checkPostings: call('flows:checkPostings'),
    connect: call('flows:connect'),
    refreshPeople: call('flows:refreshPeople'),
    referral: call('flows:referral'),
    checkAccepted: call('flows:checkAccepted'),
    replies: call('flows:replies'),
    email: call('flows:email'),
    fundingHunt: call('flows:fundingHunt'),
    outreach: call('flows:outreach'),
    sendApproved: call('flows:sendApproved'),
    rewrite: call('flows:rewrite'),
  },
  routine: {
    start: call('routine:start'),
    stop: call('routine:stop'),
    wake: call('routine:wake'),
    setWake: call('routine:setWake'),
    get: call('routine:get'),
    left: call('routine:left'),
    showTab: call('routine:showTab'),
    applied: call('routine:applied'),
    finished: call('routine:finished'),
    accounts: call('routine:accounts'),
    password: call('routine:password'),
    forget: call('routine:forget'),
  },
  email: {
    detail: call('email:detail'),
    undo: call('email:undo'),
  },
  chat: {
    state: call('chat:state'),
    onState: listener => listen<ChatState>('push:chat', listener),
    onNavigate: listener => listen<string>('push:navigate', listener),
    list: call('chat:list'),
    open: call('chat:open'),
    startNew: call('chat:startNew'),
    send: call('chat:send'),
    stop: call('chat:stop'),
    answer: call('chat:answer'),
    remove: call('chat:remove'),
    showTab: call('chat:showTab'),
    setModel: call('chat:setModel'),
  },
  settings: {
    get: call('settings:get'),
    setPreferences: call('settings:setPreferences'),
    setProfile: call('settings:setProfile'),
    setReferral: call('settings:setReferral'),
    setPortals: call('settings:setPortals'),
    setEmail: call('settings:setEmail'),
    setFunded: call('settings:setFunded'),
    setRoutine: call('settings:setRoutine'),
    setModel: call('settings:setModel'),
    finishSetup: call('settings:finishSetup'),
    answers: call('settings:answers'),
    saveAnswer: call('settings:saveAnswer'),
    removeAnswer: call('settings:removeAnswer'),
    sites: call('settings:sites'),
    chooseResume: call('settings:chooseResume'),
    removeResume: call('settings:removeResume'),
    openResume: call('settings:openResume'),
    importResume: call('settings:importResume'),
  },
}

contextBridge.exposeInMainWorld('jobApp', api)
