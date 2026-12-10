import { useEffect, useState } from 'react'
import type { JSX } from 'react'

import { ArrowRightIcon, MagnifyingGlassIcon, WarningIcon } from '@phosphor-icons/react'

import { FUNDING_SOURCE_INFO, FUNDING_SOURCE_NAMES, FUNDING_SOURCES, FUNDING_WINDOW_NAMES, FUNDING_WINDOWS, ROUND_NAMES, ROUNDS } from '../../../shared/funded'
import type { FundingSource, FundingWindow, Round } from '../../../shared/funded'
import { api } from '../lib/api'
import { useData } from '../lib/data'
import { duration, when } from '../lib/format'
import { go } from '../lib/router'
import { useAppStatus } from '../lib/status'
import { attempt, Group, Hidden, Loading, Page, RunStatusBadge, Tip } from '../ui/common'
import { MultiSegments, Segments } from '../ui/fields'
import { Alert, AlertContent, AlertDescription, AlertIcon, Button, Checkbox, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/nx'

/** The two kinds of hunt, side by side at the top of the Hunt page. */
export function HuntKind({ kind }: { kind: 'jobs' | 'funded' }): JSX.Element {
  return (
    <div>
      <Segments
        value={kind}
        ariaLabel="What to hunt"
        options={[
          { value: 'jobs', label: 'Job boards' },
          { value: 'funded', label: 'Funded startups' },
        ]}
        onChange={value => go(value === 'funded' ? '/hunt/funded' : '/hunt')}
      />
    </div>
  )
}

/** The funding hunt, before it starts: which sources, how far back, which rounds, then the last few hunts. */
export function FundingHuntStart(): JSX.Element {
  const status = useAppStatus()
  const settings = useData(() => api.settings.get(), [], ['settings'])
  const hunts = useData(() => api.runs.page({ flow: 'funding', portal: 'all', page: 0 }), [], ['runs'])
  const [sources, setSources] = useState<FundingSource[]>([...FUNDING_SOURCES])
  const [window, setWindow] = useState<FundingWindow>('2weeks')

  useEffect(() => {
    if (settings.data) setWindow(settings.data.funded.window)
  }, [settings.data])

  const funded = settings.data?.funded
  if (!settings.data || !funded) {
    return (
      <Page title="Hunt">
        <Loading />
      </Page>
    )
  }

  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting'
  const problem =
    funded.want.length === 0
      ? 'Say what kinds of company you want first: the hunt scores every startup against them.'
      : status?.claude.state !== 'ok' && status?.claude.state !== 'checking'
        ? 'Claude Code needs attention: see Settings, Accounts.'
        : null

  const start = async (): Promise<void> => {
    if (window !== funded.window) await attempt(() => api.settings.setFunded({ ...funded, window }))
    if (await attempt(() => api.flows.fundingHunt({ sources, window }))) go('/run')
  }

  return (
    <Page
      title="Hunt"
      actions={
        <Button variant="ghost" size="sm" endIcon={<ArrowRightIcon />} onClick={() => go('/settings/funded')}>
          What fits
        </Button>
      }
    >
      <div className="nx:max-w-[680px] nx:flex nx:flex-col nx:gap-8">
        <HuntKind kind="funded" />
        {problem && (
          <Alert variant="warning" layout="inline">
            <AlertIcon>
              <WarningIcon />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{problem}</AlertDescription>
            </AlertContent>
            {funded.want.length === 0 && (
              <Button variant="outline" size="sm" onClick={() => go('/settings/funded')}>
                Open Settings
              </Button>
            )}
          </Alert>
        )}
        <div className="nx:flex nx:flex-col nx:gap-2">
          <div className="nx:flex nx:items-center nx:gap-1">
            <span className="nx:typography-label-default">Sources</span>
            <Tip text="Each source runs in its own session, all at once. None needs a sign-in." />
          </div>
          <div className="nx:rounded-md nx:border-default nx:border-border-default">
            {FUNDING_SOURCES.map((source, i) => (
              <div key={source} className={`nx:flex nx:items-center nx:gap-3 nx:px-4 nx:py-3 ${i < FUNDING_SOURCES.length - 1 ? 'nx:border-b-default nx:border-border-default' : ''}`}>
                <Checkbox
                  id={`source-${source}`}
                  aria-label={`Read ${FUNDING_SOURCE_NAMES[source]}`}
                  checked={sources.includes(source)}
                  onCheckedChange={value => setSources(current => (value === true ? FUNDING_SOURCES.filter(one => one === source || current.includes(one)) : current.filter(one => one !== source)))}
                />
                <label htmlFor={`source-${source}`} className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0 nx:cursor-pointer">
                  <span className="nx:typography-label-default">{FUNDING_SOURCE_NAMES[source]}</span>
                  <span className="nx:typography-body-small nx:text-muted-foreground">{FUNDING_SOURCE_INFO[source].reads}</span>
                </label>
                <span className="nx:typography-body-small nx:text-muted-foreground nx:whitespace-nowrap">{FUNDING_SOURCE_INFO[source].where}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="nx:flex nx:flex-wrap nx:gap-8">
          <div className="nx:flex nx:flex-col nx:gap-2">
            <span className="nx:typography-label-default">Raised in</span>
            <div>
              <Segments value={window} ariaLabel="Raised in" options={FUNDING_WINDOWS.map(one => ({ value: one, label: FUNDING_WINDOW_NAMES[one] }))} onChange={value => setWindow(value as FundingWindow)} />
            </div>
          </div>
          <div className="nx:flex nx:flex-col nx:gap-2">
            <div className="nx:flex nx:items-center nx:gap-1">
              <span className="nx:typography-label-default">Rounds</span>
              <Tip text="A round outside these is ruled out. A YC batch company counts as pre-seed." />
            </div>
            <div>
              <MultiSegments
                values={funded.rounds}
                ariaLabel="Rounds"
                options={ROUNDS.map(round => ({ value: round, label: ROUND_NAMES[round] }))}
                onChange={values => void attempt(() => api.settings.setFunded({ ...funded, rounds: ROUNDS.filter(round => values.includes(round)) as Round[] }))}
              />
            </div>
          </div>
        </div>
        <div className="nx:flex nx:items-center nx:gap-3">
          <Button startIcon={<MagnifyingGlassIcon />} disabled={isBusy || sources.length === 0 || !!problem} onClick={() => void start()}>
            Start funding hunt
          </Button>
          <span className="nx:typography-body-small nx:text-muted-foreground">
            {isBusy ? 'Another run is going.' : sources.length ? `${sources.length} ${sources.length === 1 ? 'session' : 'sessions'}, one per source` : 'Pick a source.'}
          </span>
        </div>

        <Group
          title="Recent funding hunts"
          action={
            <Button variant="ghost" size="sm" onClick={() => go('/runs')}>
              Run history
            </Button>
          }
        >
          {hunts.data && hunts.data.rows.length > 0 ? (
            <Table aria-label="Recent funding hunts" density="compact">
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead>Found</TableHead>
                  <TableHead>Took</TableHead>
                  <TableHead>
                    <Hidden>Status</Hidden>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {hunts.data.rows.slice(0, 5).map(run => (
                  <TableRow key={run.id} className="nx:cursor-pointer" onClick={() => go(`/runs/${run.id}`)}>
                    <TableCell className="nx:typography-label-default nx:whitespace-nowrap">{when(run.started)}</TableCell>
                    <TableCell className="nx:typography-body-small">{run.result ?? ''}</TableCell>
                    <TableCell className="nx:typography-body-small nx:text-muted-foreground nx:whitespace-nowrap">{run.usage.ms ? duration(run.usage.ms) : ''}</TableCell>
                    <TableCell className="nx:text-end">
                      <RunStatusBadge status={run.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <span className="nx:typography-body-small nx:text-muted-foreground">No funding hunts yet.</span>
          )}
        </Group>
      </div>
    </Page>
  )
}
