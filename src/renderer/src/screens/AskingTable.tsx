import type { JSX } from 'react'

import { askedText, soFarText, whenText } from '../../../shared/asking'
import type { AskingJob } from '../../../shared/asking'
import { localDay } from '../../../shared/routine'
import { api } from '../lib/api'
import { day } from '../lib/format'
import { go } from '../lib/router'
import { useAppStatus } from '../lib/status'
import { attempt, Hidden } from '../ui/common'
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/nx'

const quiet = 'nx:typography-body-small nx:text-muted-foreground'

/** The jobs waiting for a referral before they are applied to: who was asked, when the routine applies without one, and a way not to wait. */
export function AskingTable({ rows }: { rows: AskingJob[] }): JSX.Element {
  const status = useAppStatus()
  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting' || status?.routine?.status === 'running'
  const today = localDay(new Date())
  return (
    <Table aria-label="Jobs waiting for a referral" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Job</TableHead>
          <TableHead>Company size</TableHead>
          <TableHead>Asked</TableHead>
          <TableHead>Applies on</TableHead>
          <TableHead>
            <Hidden>Action</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ job, stage, wait }) => (
          <TableRow key={job.id} className="nx:cursor-pointer" onClick={() => go(`/job/${job.id}`)}>
            <TableCell>
              <div className="nx:flex nx:flex-col nx:max-w-[190px]">
                <span className="nx:typography-label-default nx:line-clamp-2 nx:whitespace-normal" title={job.company}>
                  {job.company}
                </span>
                <span className={`${quiet} nx:line-clamp-1 nx:whitespace-normal`} title={job.role}>
                  {job.role}
                </span>
              </div>
            </TableCell>
            <TableCell>
              <span className={quiet}>{stage.charAt(0).toUpperCase() + stage.slice(1)}</span>
            </TableCell>
            <TableCell>
              <div className="nx:flex nx:flex-col nx:max-w-[260px] nx:whitespace-normal">
                <span className="nx:typography-body-small">{askedText(wait)}</span>
                <span className={quiet}>{soFarText(wait)}</span>
              </div>
            </TableCell>
            <TableCell>
              <div className="nx:flex nx:flex-col">
                <span className="nx:typography-label-default">{wait.on ? day(wait.on) : 'Now'}</span>
                <span className={`nx:typography-body-small ${wait.isNext ? 'nx:text-warning-subtle-foreground' : 'nx:text-muted-foreground'}`}>{whenText(wait, today)}</span>
              </div>
            </TableCell>
            <TableCell className="nx:text-end">
              <span className="nx:inline-flex" onClick={event => event.stopPropagation()}>
                <Button variant="outline" size="sm" disabled={isBusy} onClick={() => void attempt(() => api.flows.apply([job.id])).then(id => id && go('/run'))}>
                  Apply now
                </Button>
              </span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
