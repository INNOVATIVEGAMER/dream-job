import type { JSX } from 'react'

import type { FollowedJob, NextStep } from '../../../shared/following'
import { api } from '../lib/api'
import { initials } from '../lib/format'
import { go } from '../lib/router'
import { useAppStatus } from '../lib/status'
import { MOVE, stepLines } from '../lib/steps'
import { attempt, Hidden } from '../ui/common'
import { Avatar, AvatarFallback, Badge, Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/nx'

/** What to press for a step: nothing for someone who is on it. */
function StepAction({ step }: { step: NextStep }): JSX.Element | null {
  const status = useAppStatus()
  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting' || status?.routine?.status === 'running'
  const open = (): void => go(`/job/${step.jobId}`)
  switch (step.kind) {
    case 'reply':
      return (
        <Button variant="outline" size="sm" onClick={open}>
          Reply
        </Button>
      )
    case 'todo':
      return (
        <Button variant="outline" size="sm" onClick={() => void attempt(() => api.outreach.done(step.askId!), 'Done')}>
          Done
        </Button>
      )
    case 'quiet':
      return (
        <Button variant="outline" size="sm" onClick={() => void attempt(async () => (step.replyId === null ? api.outreach.followUp(step.askId!) : undefined)).then(open)}>
          Follow up
        </Button>
      )
    case 'link':
      return (
        <Button variant="outline" size="sm" disabled={isBusy} onClick={() => void attempt(() => api.flows.apply([step.jobId])).then(id => id && go('/run'))}>
          Apply now
        </Button>
      )
    case 'wait':
      return null
  }
}

/** The jobs someone is helping with: who, what is open, whose move it is, and what to press. Yours come first. */
export function FollowingTable({ rows }: { rows: FollowedJob[] }): JSX.Element {
  return (
    <Table aria-label="Jobs someone is helping with" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Job</TableHead>
          <TableHead>Who</TableHead>
          <TableHead>Next step</TableHead>
          <TableHead>Whose move</TableHead>
          <TableHead>
            <Hidden>Action</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ job, steps }) => {
          const step = steps[0]
          const lines = step && stepLines(step)
          return (
            <TableRow key={job.id} className="nx:cursor-pointer" onClick={() => go(`/job/${job.id}`)}>
              <TableCell>
                <div className="nx:flex nx:flex-col nx:max-w-[150px]">
                  <span className="nx:typography-label-default nx:line-clamp-2 nx:whitespace-normal" title={job.company}>
                    {job.company}
                  </span>
                  <span className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-1" title={job.role}>
                    {job.role}
                  </span>
                  {job.applyOn && <span className="nx:typography-body-small nx:text-muted-foreground">Not applied yet</span>}
                </div>
              </TableCell>
              <TableCell>
                {step?.name && (
                  <div className="nx:flex nx:items-center nx:gap-2">
                    <Avatar size="xs">
                      <AvatarFallback>{initials(step.name)}</AvatarFallback>
                    </Avatar>
                    <span className="nx:typography-label-default nx:max-w-[108px] nx:whitespace-normal">{step.name}</span>
                    {steps.length > 1 && (
                      <span className="nx:typography-body-small nx:text-muted-foreground" title={`${steps.length - 1} more open here`}>
                        +{steps.length - 1}
                      </span>
                    )}
                  </div>
                )}
              </TableCell>
              <TableCell>
                <div className="nx:flex nx:flex-col nx:min-w-[160px] nx:max-w-[270px] nx:whitespace-normal nx:wrap-anywhere">
                  <span className="nx:typography-body-small nx:line-clamp-3" title={lines?.what}>
                    {lines?.what ?? 'Nothing is open: set where it stands on the job'}
                  </span>
                  {lines?.when && <span className={`nx:typography-body-small ${lines.isLate ? 'nx:text-warning-subtle-foreground' : 'nx:text-muted-foreground'}`}>{lines.when}</span>}
                </div>
              </TableCell>
              <TableCell>
                {step && (
                  <Badge variant={MOVE[step.kind].variant} fill="light" isCaps={false}>
                    {MOVE[step.kind].label}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="nx:text-end">
                <span className="nx:inline-flex" onClick={event => event.stopPropagation()}>
                  {step && <StepAction step={step} />}
                </span>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
