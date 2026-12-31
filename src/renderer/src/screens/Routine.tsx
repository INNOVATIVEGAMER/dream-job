import { useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { CheckCircleIcon, ClockIcon, EnvelopeIcon, MinusCircleIcon, SquaresFourIcon, StopIcon, TableIcon, XCircleIcon } from '@phosphor-icons/react'

import { LEFT_REASON_NAMES, ROUTINE_STEP_NAMES } from '../../../shared/routine'
import type { LeftJob, ReadReply, RoutineDetail, RoutineState, RoutineStep, RoutineStepKey } from '../../../shared/routine'
import { MEANING_NAMES, SOURCE_NAMES } from '../../../shared/types'
import type { JobRow, LaneStatus, RunState } from '../../../shared/types'
import { api } from '../lib/api'
import { useData } from '../lib/data'
import { duration, initials, when } from '../lib/format'
import { go } from '../lib/router'
import { useAppStatus } from '../lib/status'
import { attempt, ErrorNote, Group, Hidden, Loading, Page, RunStatusBadge, StatusBadge } from '../ui/common'
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  Progress,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../ui/nx'
import { HuntTables, useHuntJobs } from './run/RunScreen'

const quiet = (text: string): JSX.Element => <span className="nx:typography-body-small nx:text-muted-foreground">{text}</span>

const MARK: Record<LaneStatus, ReactNode> = {
  running: <Spinner />,
  waiting: <Spinner />,
  done: <CheckCircleIcon size={14} className="nx:text-success-subtle-foreground" />,
  failed: <XCircleIcon size={14} className="nx:text-error-subtle-foreground" />,
  stopped: <MinusCircleIcon size={14} className="nx:text-muted-foreground" />,
  queued: <ClockIcon size={14} className="nx:text-muted-foreground" />,
}

const isEnded = (status: LaneStatus): boolean => status === 'done' || status === 'failed' || status === 'stopped'

/** A company's name, opening its job. */
function JobName({ job }: { job: JobRow }): JSX.Element {
  return (
    <button type="button" className="nx:bg-transparent nx:border-0 nx:p-0 nx:cursor-pointer nx:typography-label-default nx:text-foreground nx:whitespace-nowrap" onClick={() => go(`/job/${job.id}`)}>
      {job.company}
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Left for you                                                        */
/* ------------------------------------------------------------------ */

/** The questions a form asked that had no saved answer. Once each has one, the job can be applied to, now or by the next routine. */
function AnswerDialog({ left, onClose }: { left: LeftJob; onClose: () => void }): JSX.Element {
  const [texts, setTexts] = useState(left.questions.map(() => ''))
  const [isSaving, setIsSaving] = useState(false)
  const save = async (isApplying: boolean): Promise<void> => {
    setIsSaving(true)
    const isSaved = await attempt(async () => {
      for (const [i, one] of left.questions.entries()) await api.settings.saveAnswer(one.question, texts[i]!.trim())
      return true
    }, isApplying ? undefined : 'Saved')
    setIsSaving(false)
    if (!isSaved) return
    onClose()
    if (isApplying && (await attempt(() => api.flows.apply([left.job.id])))) go('/run')
  }
  return (
    <Dialog open onOpenChange={isOpen => !isOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{left.job.company} asks</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <FieldGroup>
            {left.questions.map((one, i) => (
              <Field key={one.question}>
                <FieldLabel htmlFor={`left-${i}`}>{one.question}</FieldLabel>
                <Input id={`left-${i}`} autoFocus={i === 0} placeholder={one.hint || undefined} value={texts[i] ?? ''} onChange={event => setTexts(now => now.map((text, j) => (j === i ? event.target.value : text)))} />
              </Field>
            ))}
          </FieldGroup>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={isSaving || texts.some(text => !text.trim())} onClick={() => void save(false)}>
            Save
          </Button>
          <Button disabled={isSaving || texts.some(text => !text.trim())} onClick={() => void save(true)}>
            Save and apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** What to press for a job left over: its open form, its questions, the page to check, or an application you are there for. */
function LeftActions({ left, onAnswer }: { left: LeftJob; onAnswer: () => void }): JSX.Element {
  const { job, reason } = left
  const [hasChecked, setHasChecked] = useState(false)
  const apply = (label: string): JSX.Element => (
    <Button variant="outline" size="sm" onClick={() => void attempt(() => api.flows.apply([job.id], true)).then(id => id && go('/run'))}>
      {label}
    </Button>
  )
  const applied = (
    <Button variant="ghost" size="sm" onClick={() => void attempt(() => api.routine.applied(job.id), `${job.company} is applied`)}>
      I applied
    </Button>
  )
  if (reason === 'no-answer' && left.questions.length) {
    if (left.isAnswered) {
      return (
        <Button variant="outline" size="sm" onClick={() => void attempt(() => api.flows.apply([job.id])).then(id => id && go('/run'))}>
          Apply
        </Button>
      )
    }
    return (
      <Button variant="outline" size="sm" onClick={onAnswer}>
        Answer
      </Button>
    )
  }
  if (reason === 'unfinished') {
    return (
      <>
        <Button variant="ghost" size="sm" onClick={() => void attempt(() => api.routine.finished(job.id), `${job.company} is finished`)}>
          Done
        </Button>
        {left.link && (
          <Button variant="outline" size="sm" onClick={() => void attempt(() => api.chrome.openUrl(left.link!))}>
            Open email
          </Button>
        )}
      </>
    )
  }
  if (left.hasTab) {
    return (
      <>
        {applied}
        <Button variant="outline" size="sm" onClick={() => void attempt(() => api.routine.showTab(job.id))}>
          Finish
        </Button>
      </>
    )
  }
  const link = job.link ?? job.portalLink
  if (reason === 'unconfirmed' && link) {
    return (
      <>
        {applied}
        {hasChecked ? (
          apply('Apply again')
        ) : (
          <Button variant="outline" size="sm" onClick={() => void attempt(() => api.chrome.openUrl(link)).then(() => setHasChecked(true))}>
            Check
          </Button>
        )}
      </>
    )
  }
  return apply('Apply')
}

/** Jobs an apply run could not finish on its own: what each needs, and what to press. */
export function LeftTable({ left }: { left: LeftJob[] }): JSX.Element {
  const [answering, setAnswering] = useState<LeftJob | null>(null)
  return (
    <>
      <Table aria-label="Left for you" density="compact">
        <TableHeader>
          <TableRow>
            <TableHead>Company</TableHead>
            <TableHead>What it needs</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead>
              <Hidden>Action</Hidden>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {left.map(one => (
            <TableRow key={one.job.id}>
              <TableCell>
                <JobName job={one.job} />
              </TableCell>
              {/* Takes the room the other columns leave, and cuts what doesn't fit: the buttons always show. */}
              <TableCell className="nx:w-full nx:max-w-0 nx:typography-body-small nx:text-muted-foreground">
                <span className="nx:block nx:truncate" title={one.need}>
                  {one.need}
                </span>
              </TableCell>
              <TableCell>
                <Badge variant="secondary" fill="light" isCaps={false}>
                  {LEFT_REASON_NAMES[one.reason]}
                </Badge>
              </TableCell>
              <TableCell className="nx:text-end">
                <span className="nx:inline-flex nx:gap-1">
                  <LeftActions left={one} onAnswer={() => setAnswering(one)} />
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {answering && <AnswerDialog left={answering} onClose={() => setAnswering(null)} />}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Steps                                                               */
/* ------------------------------------------------------------------ */

/** Jobs of the apply step, or those it applied to: company, role, where from, score, and how each stands. */
export function JobsTable({ jobs, label, badge }: { jobs: JobRow[]; label: string; badge: (job: JobRow) => ReactNode }): JSX.Element {
  return (
    <Table aria-label={label} density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Company</TableHead>
          <TableHead>Role</TableHead>
          <TableHead>Source</TableHead>
          <TableHead className="nx:text-end">Score</TableHead>
          <TableHead>
            <Hidden>Status</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {jobs.map(job => (
          <TableRow key={job.id}>
            <TableCell>
              <JobName job={job} />
            </TableCell>
            <TableCell className="nx:typography-body-small">
              <span className="nx:line-clamp-1">{job.role}</span>
            </TableCell>
            <TableCell className="nx:typography-body-small nx:whitespace-nowrap">{SOURCE_NAMES[job.portal] ?? job.portal}</TableCell>
            <TableCell className="nx:text-end nx:tabular-nums nx:typography-body-small">{job.score ?? ''}</TableCell>
            <TableCell className="nx:text-end">{badge(job)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

const LANE_BADGE: Record<LaneStatus, { label: string; variant: 'information' | 'success' | 'error' | 'secondary' }> = {
  running: { label: 'Working', variant: 'information' },
  waiting: { label: 'Working', variant: 'information' },
  queued: { label: 'Up next', variant: 'secondary' },
  done: { label: 'Done', variant: 'success' },
  failed: { label: 'Failed', variant: 'error' },
  stopped: { label: 'Stopped', variant: 'secondary' },
}

/** Sessions of a step that isn't about jobs: each company or batch, and what it came to. */
function SessionsTable({ run }: { run: RunState }): JSX.Element {
  return (
    <Table aria-label="Sessions" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Session</TableHead>
          <TableHead>Result</TableHead>
          <TableHead>
            <Hidden>Status</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {run.lanes.map(lane => (
          <TableRow key={lane.key}>
            <TableCell className="nx:typography-label-default nx:whitespace-nowrap">{lane.title}</TableCell>
            <TableCell className="nx:w-full nx:max-w-0 nx:typography-body-small nx:text-muted-foreground">
              <span className="nx:block nx:truncate" title={lane.result ?? undefined}>
                {lane.result ?? lane.last ?? ''}
              </span>
            </TableCell>
            <TableCell className="nx:text-end">
              <Badge variant={LANE_BADGE[lane.status].variant} fill="light" isCaps={false}>
                {LANE_BADGE[lane.status].label}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** What a conversation came to, as a badge, and what follows from it in a few words. */
function outcomeOf({ conversation, job, reply }: ReadReply): { label: string; variant: 'success' | 'warning' | 'error' | 'information' | 'secondary'; does: string } {
  const { meaning, note } = conversation
  if (reply) return { label: 'Needs your reply', variant: 'warning', does: job ? 'A reply is ready on the job' : 'A reply is ready on Home' }
  switch (meaning) {
    case 'referred':
      return { label: MEANING_NAMES.referred, variant: 'success', does: 'Applies through their link once an email brings it' }
    case 'will-refer':
      return { label: MEANING_NAMES['will-refer'], variant: 'information', does: note }
    case 'filled':
      return { label: MEANING_NAMES.filled, variant: 'secondary', does: 'Nobody else is asked about it' }
    case 'declined':
      return { label: MEANING_NAMES.declined, variant: 'secondary', does: 'Nothing more is sent' }
    case 'left':
      return { label: MEANING_NAMES.left, variant: 'secondary', does: job ? `Not asked about ${job.company} again` : note }
    case 'opportunity':
      if (!job) return { label: MEANING_NAMES.opportunity, variant: 'secondary', does: note }
      if (job.status === 'discarded') return { label: 'Ruled out', variant: 'secondary', does: job.discardLine ?? note }
      return { label: job.status === 'found' ? 'Added to Found' : 'In your tracker', variant: 'success', does: `${job.company}, ${job.role}${job.score === null ? '' : `. Scored ${job.score}`}` }
    case 'scam':
      return { label: MEANING_NAMES.scam, variant: 'error', does: 'No link opened, nothing sent' }
    default:
      return { label: MEANING_NAMES[meaning ?? 'other'], variant: 'secondary', does: note }
  }
}

function RepliesTable({ replies, label }: { replies: ReadReply[]; label: string }): JSX.Element {
  return (
    <Table aria-label={label} density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Person</TableHead>
          <TableHead>They said</TableHead>
          <TableHead>What it means</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {replies.map(one => {
          const { conversation, job, reply } = one
          const said = conversation.messages.filter(message => message.by === 'them').at(-1)?.text ?? ''
          const outcome = outcomeOf(one)
          const to = job ? `/job/${job.id}` : reply ? `/reply/${reply.id}` : null
          return (
            <TableRow key={conversation.id} className={to ? 'nx:cursor-pointer' : undefined} onClick={to ? () => go(to) : undefined}>
              <TableCell>
                <div className="nx:flex nx:items-center nx:gap-2">
                  <Avatar size="xs">
                    <AvatarFallback>{initials(conversation.name)}</AvatarFallback>
                  </Avatar>
                  <div className="nx:flex nx:flex-col nx:min-w-0 nx:max-w-[200px]">
                    <span className="nx:typography-label-default nx:whitespace-nowrap">{conversation.name}</span>
                    <span className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-1">{one.isAsked && job ? job.company : conversation.headline}</span>
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <div className="nx:max-w-[260px] nx:whitespace-normal">
                  <span className="nx:typography-body-small nx:line-clamp-2">“{said}”</span>
                </div>
              </TableCell>
              <TableCell>
                <div className="nx:flex nx:flex-col nx:items-start nx:gap-1">
                  <Badge variant={outcome.variant} fill="light" isCaps={false}>
                    {outcome.label}
                  </Badge>
                  <span className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-2">{outcome.does}</span>
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

/** The conversations a routine read: the people it had asked, then everyone who wrote about a job or tried a scam. */
function RepliesStep({ replies }: { replies: ReadReply[] }): JSX.Element {
  const asked = replies.filter(one => one.isAsked)
  const others = replies.filter(one => !one.isAsked && one.conversation.meaning !== 'other')
  const rest = replies.length - asked.length - others.length
  return (
    <>
      {asked.length > 0 && (
        <Group title={`People you asked ${asked.length}`}>
          <RepliesTable replies={asked} label="What people you asked said" />
        </Group>
      )}
      {others.length > 0 && (
        <Group title={`Others ${others.length}`}>
          <RepliesTable replies={others} label="What others said" />
        </Group>
      )}
      {rest > 0 && quiet(`${rest} ${rest === 1 ? 'conversation was' : 'conversations were'} not about a job, and left alone.`)}
    </>
  )
}

function HuntStep({ runId, live }: { runId: number; live: boolean }): JSX.Element {
  return <HuntTables jobs={useHuntJobs(runId, true)} portal={null} live={live} />
}

/** One step: what its run did, and a way to the run itself with every session's steps. */
function StepBody({ step, detail }: { step: RoutineStep; detail: RoutineDetail }): JSX.Element {
  const status = useAppStatus()
  const running = status?.run
  const past = useData(() => (step.runId ? api.runs.get(step.runId) : Promise.resolve(null)), [step.runId], ['runs'])
  const run = running && running.id === step.runId ? running : (past.data?.state ?? null)
  const isLive = step.status === 'running'
  const left = new Set(detail.left.map(one => one.job.id))
  const laneOf = new Map((run?.lanes ?? []).map(lane => [lane.jobId, lane]))
  const jobBadge = (job: JobRow): ReactNode => {
    const lane = laneOf.get(job.id)
    if (job.status !== 'found') return <StatusBadge status={job.status} />
    if (lane && !isEnded(lane.status)) return <Badge variant={LANE_BADGE[lane.status].variant} fill="light" isCaps={false}>{lane.status === 'queued' ? 'Up next' : 'Applying'}</Badge>
    return (
      <Badge variant={left.has(job.id) ? 'warning' : 'secondary'} fill="light" isCaps={false}>
        {left.has(job.id) ? 'Left for you' : 'Not applied'}
      </Badge>
    )
  }
  const progress = isLive && status?.isOffline ? 'No internet. It goes on when the internet is back.' : isLive && run?.progress ? `${run.progress.done} of ${run.progress.total} done · ${run.atOnce} at a time` : ''
  return (
    <>
      <div className="nx:flex nx:items-start nx:justify-between nx:gap-2">
        <div className="nx:flex nx:flex-col nx:min-w-0">
          <span className="nx:typography-label-default">{ROUTINE_STEP_NAMES[step.key]}</span>
          {quiet(progress || (step.result ?? (step.status === 'queued' ? 'Starts when the steps before it are done' : 'Starting')))}
        </div>
        <div className="nx:flex nx:items-center nx:gap-2 nx:shrink-0">
          {step.key === 'email' && step.runId && step.status === 'done' && (
            <Button variant="outline" size="sm" startIcon={<EnvelopeIcon />} onClick={() => go(`/email/${step.runId}`)}>
              See what changed
            </Button>
          )}
          {step.runId && (
            <Button variant="ghost" size="sm" onClick={() => go(`/runs/${step.runId}`)}>
              Open run
            </Button>
          )}
        </div>
      </div>
      {step.runId && step.key === 'hunt' && <HuntStep runId={step.runId} live={isLive} />}
      {step.runId && step.key === 'apply' && (
        <Group title={`Jobs ${detail.tried.length}`}>
          <JobsTable jobs={detail.tried} label="Jobs in this routine" badge={jobBadge} />
        </Group>
      )}
      {step.runId && step.key === 'replies' && detail.replies.length > 0 && <RepliesStep replies={detail.replies} />}
      {run && step.key !== 'hunt' && step.key !== 'apply' && !(step.key === 'replies' && detail.replies.length > 0) && <SessionsTable run={run} />}
    </>
  )
}

const OVERALL = 'overall'

const item = (isPicked: boolean): string =>
  `nx:flex nx:items-start nx:gap-2 nx:px-3 nx:py-2 nx:rounded-md nx:border-0 nx:text-left nx:cursor-pointer nx:text-foreground ${isPicked ? 'nx:bg-muted' : 'nx:bg-transparent nx:hover:bg-container-hover'}`

const GROUPS: { title: string; has: (step: RoutineStep) => boolean }[] = [
  { title: 'Working', has: step => step.status === 'running' || step.status === 'waiting' },
  { title: 'Up next', has: step => step.status === 'queued' },
  { title: 'Done', has: step => isEnded(step.status) },
]

/** A routine as it runs and once it is done: its steps on the left, the picked one on the right, and Overall with what it left. */
function RoutineView({ detail, routine }: { detail: RoutineDetail; routine: RoutineState }): JSX.Element {
  const [picked, setPicked] = useState<RoutineStepKey | typeof OVERALL | null>(null)
  const isRunning = routine.status === 'running'
  const current = routine.steps.find(step => step.status === 'running')
  const shown = picked ?? (isRunning && current ? current.key : OVERALL)
  const step = routine.steps.find(one => one.key === shown)
  const done = routine.steps.filter(one => isEnded(one.status)).length
  const { left, applied } = detail

  return (
    <div className="nx:flex nx:flex-col nx:flex-1 nx:min-h-0">
      {!isRunning && (
        <Alert variant={routine.status === 'done' ? 'success' : routine.status === 'failed' ? 'destructive' : 'default'} presentation="banner" layout="inline" role="status">
          <AlertIcon>{routine.status === 'done' ? <CheckCircleIcon /> : routine.status === 'failed' ? <XCircleIcon /> : <MinusCircleIcon />}</AlertIcon>
          <AlertContent>
            <AlertTitle>{routine.status === 'done' ? 'Routine done' : routine.status === 'failed' ? 'The routine did not run' : 'Routine stopped'}</AlertTitle>
            {routine.result && <AlertDescription>{routine.result}</AlertDescription>}
          </AlertContent>
        </Alert>
      )}
      <div className="nx:flex nx:flex-1 nx:items-stretch nx:min-h-0">
        <nav aria-label="Steps" className="nx:w-[320px] nx:shrink-0 nx:box-border nx:border-r-default nx:border-border-default nx:px-2 nx:py-3 nx:flex nx:flex-col">
          <div className="nx:flex nx:flex-col nx:gap-2 nx:px-3 nx:pb-2">
            <span className="nx:typography-body-small">
              {done} of {routine.steps.length} steps done
            </span>
            <Progress aria-label="Steps done" value={Math.round((done / Math.max(1, routine.steps.length)) * 100)} />
          </div>
          <button type="button" aria-pressed={shown === OVERALL} onClick={() => setPicked(OVERALL)} className={`${item(shown === OVERALL)} nx:mt-2`}>
            <span className="nx:inline-flex nx:pt-0.5">
              <SquaresFourIcon size={14} className="nx:text-muted-foreground" />
            </span>
            <span className="nx:flex nx:flex-col nx:min-w-0 nx:flex-1">
              <span className="nx:typography-label-default">Overall</span>
              {quiet(`${applied.length} applied, ${left.length} left for you`)}
            </span>
          </button>
          {GROUPS.map(group => {
            const steps = routine.steps.filter(group.has)
            if (!steps.length) return null
            return (
              <div key={group.title} className="nx:flex nx:flex-col">
                <span className="nx:typography-label-caps nx:text-muted-foreground nx:px-3 nx:pt-3 nx:pb-1">
                  {group.title} {steps.length}
                </span>
                {steps.map(one => (
                  <button key={one.key} type="button" aria-pressed={shown === one.key} onClick={() => setPicked(one.key)} className={item(shown === one.key)}>
                    <span className="nx:inline-flex nx:pt-0.5">{MARK[one.status]}</span>
                    <span className="nx:flex nx:flex-col nx:min-w-0 nx:flex-1">
                      <span className="nx:typography-label-default">{ROUTINE_STEP_NAMES[one.key]}</span>
                      {one.result && <span className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-2">{one.result}</span>}
                    </span>
                  </button>
                ))}
              </div>
            )
          })}
          {routine.ended && <span className="nx:typography-body-small nx:text-muted-foreground nx:mt-auto nx:px-3 nx:pt-4">{duration(Date.parse(routine.ended) - Date.parse(routine.started))}</span>}
        </nav>
        <div className="nx:flex-1 nx:min-w-0 nx:px-8 nx:py-6">
          <div className="nx:max-w-[960px] nx:flex nx:flex-col nx:gap-5">
            {step ? (
              <StepBody key={`${routine.id}-${step.key}`} step={step} detail={detail} />
            ) : (
              <>
                <Group title={`Left for you ${left.length}`}>{left.length ? <LeftTable left={left} /> : quiet('Nothing.')}</Group>
                <Group title={`Applied ${applied.length}`}>
                  {applied.length ? <JobsTable jobs={applied} label="Applied by this routine" badge={job => <StatusBadge status={job.status} />} /> : quiet(isRunning ? 'Nothing yet.' : 'Nothing this time.')}
                </Group>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** The daily routine going now, the last one, or one from run history. */
export function RoutineScreen({ id }: { id: number | null }): JSX.Element {
  const detail = useData(() => api.routine.get(id), [id], ['routine', 'jobs', 'answers'])
  const live = useAppStatus()?.routine
  const crumbs = id === null ? undefined : [{ label: 'Run history', to: '/runs' }]
  if (detail.error) return <Page title="Daily routine" crumbs={crumbs}><ErrorNote text={detail.error} /></Page>
  if (detail.data === undefined) return <Page title="Daily routine" crumbs={crumbs}><Loading /></Page>
  if (detail.data === null) {
    return (
      <Page title="Daily routine">
        <EmptyState>
          <EmptyStateHeader>
            <EmptyStateTitle>No routine yet</EmptyStateTitle>
            <EmptyStateDescription>Turn it on and set a time in Settings.</EmptyStateDescription>
          </EmptyStateHeader>
          <Button onClick={() => go('/settings/routine')}>Open Settings</Button>
        </EmptyState>
      </Page>
    )
  }
  const routine = live && live.id === detail.data.routine.id ? live : detail.data.routine
  return (
    <Page
      title="Daily routine"
      crumbs={crumbs}
      badge={<RunStatusBadge status={routine.status} />}
      meta={`Run ${routine.id} · ${when(routine.started)}`}
      layout="bare"
      actions={
        routine.status === 'running' ? (
          <Button variant="outline" size="sm" startIcon={<StopIcon />} onClick={() => void attempt(() => api.routine.stop())}>
            Stop
          </Button>
        ) : (
          <Button variant="outline" size="sm" startIcon={<TableIcon />} onClick={() => go('/tracker')}>
            Open tracker
          </Button>
        )
      }
    >
      <RoutineView key={routine.id} detail={detail.data} routine={routine} />
    </Page>
  )
}

/** "today, 09:00" or "tomorrow, 09:00", from the moment the routine starts next. One that is due waits for the internet. */
export function nextText(next: string, isOffline = false): string {
  const at = new Date(next)
  if (at.getTime() <= Date.now() + 60_000) return isOffline ? 'when the internet is back' : 'in a moment'
  return when(next).startsWith('Today') ? `today, ${at.toTimeString().slice(0, 5)}` : `tomorrow, ${at.toTimeString().slice(0, 5)}`
}
