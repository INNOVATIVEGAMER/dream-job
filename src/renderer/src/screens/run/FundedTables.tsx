import type { JSX } from 'react'

import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'

import { FUNDED_STAGE_NAMES, FUNDING_SOURCE_NAMES, ROUND_NAMES, RULE_REASON_NAMES } from '../../../../shared/funded'
import type { FundedMessageRow, FundedRow, FundedRun } from '../../../../shared/funded'
import { api } from '../../lib/api'
import { useData } from '../../lib/data'
import { attempt, Group, Hidden } from '../../ui/common'
import { Badge, Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/nx'
import { messageStatus, StartupName } from '../Funded'

const quiet = (text: string): JSX.Element => <span className="nx:typography-body-small nx:text-muted-foreground">{text}</span>

/** What a funding hunt shortlisted and ruled out, kept current as it goes. Empty for any other run. */
export function useFundedRun(runId: number, isFunding: boolean): FundedRun {
  const run = useData(() => (isFunding ? api.runs.funded(runId) : Promise.resolve({ shortlisted: [], ruledOut: [] } as FundedRun)), [runId, isFunding], ['funded'])
  return run.data ?? { shortlisted: [], ruledOut: [] }
}

/** The startups a funding hunt shortlisted, best first. */
function ShortlistedTable({ rows, live, withSource }: { rows: FundedRow[]; live: boolean; withSource: boolean }): JSX.Element {
  if (!rows.length) return quiet(live ? 'Nothing shortlisted yet.' : 'Nothing new fit this time.')
  return (
    <Table aria-label="Shortlisted by this hunt" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Company</TableHead>
          <TableHead>Round</TableHead>
          {withSource && <TableHead>Source</TableHead>}
          <TableHead className="nx:text-end">Score</TableHead>
          <TableHead>
            <Hidden>Stage</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(row => (
          <TableRow key={row.companyId}>
            <TableCell>
              <StartupName companyId={row.companyId} name={row.name} />
            </TableCell>
            <TableCell>
              <Badge variant="secondary" fill={row.round === 'not-stated' ? 'outline' : 'light'} isCaps={false}>
                {ROUND_NAMES[row.round]}
              </Badge>
            </TableCell>
            {withSource && <TableCell className="nx:typography-body-small nx:whitespace-nowrap">{FUNDING_SOURCE_NAMES[row.source]}</TableCell>}
            <TableCell className="nx:text-end nx:tabular-nums nx:typography-body-small">{row.score ?? ''}</TableCell>
            <TableCell className="nx:text-end">
              <Badge variant={row.stage === 'shortlisted' ? 'information' : 'secondary'} fill="light" isCaps={false}>
                {FUNDED_STAGE_NAMES[row.stage]}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** The startups a funding hunt ruled out: the source's own words that did it, the reason, and a way to shortlist it anyway. */
function RuledOutTable({ rows, live, withSource }: { rows: FundedRow[]; live: boolean; withSource: boolean }): JSX.Element {
  if (!rows.length) return quiet(live ? 'Nothing ruled out yet.' : 'Nothing was ruled out.')
  return (
    <Table aria-label="Ruled out by this hunt" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Company</TableHead>
          <TableHead>The line that ruled it out</TableHead>
          <TableHead>Reason</TableHead>
          {withSource && <TableHead>Source</TableHead>}
          <TableHead>
            <Hidden>Shortlist</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(row => (
          <TableRow key={row.companyId}>
            <TableCell>
              <StartupName companyId={row.companyId} name={row.name} />
            </TableCell>
            <TableCell>{row.ruleLine ? <q className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-2">{row.ruleLine}</q> : quiet('–')}</TableCell>
            <TableCell>
              {row.ruleReason && (
                <Badge variant="secondary" fill="light" isCaps={false}>
                  {RULE_REASON_NAMES[row.ruleReason]}
                </Badge>
              )}
            </TableCell>
            {withSource && <TableCell className="nx:typography-body-small nx:whitespace-nowrap">{FUNDING_SOURCE_NAMES[row.source]}</TableCell>}
            <TableCell className="nx:text-end">
              <Button variant="outline" size="sm" startIcon={<ArrowCounterClockwiseIcon />} onClick={() => void attempt(() => api.funded.setStage([row.companyId], 'shortlisted'), 'Shortlisted')}>
                Shortlist
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** A funding hunt's shortlisted and ruled-out startups: every source's, or one source's. */
export function FundedTables({ funded, source, live }: { funded: FundedRun; source: string | null; live: boolean }): JSX.Element {
  const mine = (row: FundedRow): boolean => !source || row.source === source
  // One the user shortlisted from the list below shows above from then on.
  const all = [...funded.shortlisted, ...funded.ruledOut].filter(mine)
  const shortlisted = all.filter(row => row.stage !== 'ruled-out')
  const ruledOut = all.filter(row => row.stage === 'ruled-out')
  return (
    <>
      <Group title={`${live ? 'Shortlisted so far' : 'Shortlisted'} ${shortlisted.length}`}>
        <ShortlistedTable rows={shortlisted} live={live} withSource={!source} />
      </Group>
      <Group title={`Ruled out ${ruledOut.length}`}>
        <RuledOutTable rows={ruledOut} live={live} withSource={!source} />
      </Group>
    </>
  )
}

/** What a send run sent, in order: who to, how, and where it stands. */
export function SentByRun({ runId, live }: { runId: number; live: boolean }): JSX.Element {
  const sent = useData(() => api.runs.sent(runId), [runId], ['funded'])
  const rows: FundedMessageRow[] = sent.data ?? []
  return (
    <Group title={`${live ? 'Sent so far' : 'Sent'} ${rows.length}`}>
      {rows.length === 0 ? (
        quiet(live ? 'Nothing sent yet.' : 'Nothing was sent.')
      ) : (
        <Table aria-label="Sent by this run" density="compact">
          <TableHeader>
            <TableRow>
              <TableHead>Company</TableHead>
              <TableHead>Sent to</TableHead>
              <TableHead>By</TableHead>
              <TableHead>
                <Hidden>Status</Hidden>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(row => {
              const status = messageStatus(row)
              return (
                <TableRow key={row.id}>
                  <TableCell>
                    <StartupName companyId={row.companyId} name={row.company} />
                  </TableCell>
                  <TableCell className="nx:typography-body-small nx:whitespace-nowrap">{row.person}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" fill={row.channel === 'email' ? 'light' : 'outline'} isCaps={false}>
                      {row.channel === 'email' ? 'Email' : 'LinkedIn'}
                    </Badge>
                  </TableCell>
                  <TableCell className="nx:text-end">
                    <Badge variant={status.variant} fill="light" isCaps={false}>
                      {status.label}
                    </Badge>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
    </Group>
  )
}
