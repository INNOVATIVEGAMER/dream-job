import { useEffect, useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { ArchiveIcon, ArrowCounterClockwiseIcon, EnvelopeIcon, MagnifyingGlassIcon, StarIcon, UsersIcon, XCircleIcon, XIcon } from '@phosphor-icons/react'

import {
  FUNDED_PIPELINE,
  FUNDED_PLACES,
  FUNDED_SCORES,
  FUNDED_STAGE_NAMES,
  isFundedStage,
  NO_FUNDED_FILTERS,
  placeName,
  RAISED_RANGE_NAMES,
  RAISED_RANGES,
  ROUND_NAMES,
  RULE_REASON_NAMES,
  RULE_REASONS,
} from '../../../shared/funded'
import type { FundedFilters, FundedList, FundedMessageRow, FundedPlace, FundedQuery, FundedRow, FundedStage, RaisedRange, RuleReason } from '../../../shared/funded'
import { AT_ONCE } from '../../../shared/types'
import { api } from '../lib/api'
import { useData } from '../lib/data'
import { day, plural } from '../lib/format'
import { go } from '../lib/router'
import { useAppStatus } from '../lib/status'
import { attempt, ErrorNote, Hidden, Loading, Page } from '../ui/common'
import { fitList, RailFilters, toggled } from '../ui/RailFilters'
import type { RailFilter } from '../ui/RailFilters'
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateTitle,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSelectionCell,
  TableSelectionHead,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from '../ui/nx'
import { FundedReview, SendApproved } from './FundedReview'

const HOVER = 'nx:opacity-0 nx:group-hover:opacity-100 nx:focus-within:opacity-100 nx:transition-opacity'

const EXITS: { stage: FundedStage; icon: JSX.Element }[] = [
  { stage: 'closed', icon: <XCircleIcon /> },
  { stage: 'ruled-out', icon: <ArchiveIcon /> },
]

/** A round and what was raised, as one line: "Seed · $4.2M". */
export const roundText = (row: Pick<FundedRow, 'round' | 'raised'>): string => [row.round === 'not-stated' ? '' : ROUND_NAMES[row.round], row.raised].filter(Boolean).join(' · ') || 'Not stated'

type Variant = 'information' | 'default' | 'success' | 'error' | 'secondary' | 'warning'

/** Where a message that went stands, as its badge says it. */
export function messageStatus(row: FundedMessageRow): { label: string; variant: Variant } {
  if (row.state === 'replied') return { label: 'Replied', variant: 'success' }
  if (row.state === 'bounced') return { label: 'Bounced', variant: 'error' }
  if (row.state === 'requested') return { label: 'Request sent', variant: 'secondary' }
  if (row.followUp === 'draft' || row.followUp === 'approved') return { label: 'Follow-up ready', variant: 'warning' }
  if (row.followUp === 'sent') return { label: 'Followed up', variant: 'secondary' }
  return { label: 'Sent', variant: 'default' }
}

/** The stages down the left: the pipeline on a line from Shortlisted to Replied, Closed and Ruled out below it, then the filters. */
function FundedRail({ stage, counts, children }: { stage: FundedStage; counts: FundedList['counts'] | undefined; children?: ReactNode }): JSX.Element {
  const item = (one: FundedStage, mark: JSX.Element): JSX.Element => {
    const isOn = one === stage
    const count = counts?.[one] ?? ''
    const look = isOn ? 'nx:bg-primary-subtle nx:text-primary-subtle-foreground' : `nx:bg-transparent nx:hover:bg-background-hover ${count === 0 ? 'nx:text-muted-foreground' : 'nx:text-foreground'}`
    return (
      <button
        key={one}
        type="button"
        aria-current={isOn ? 'page' : undefined}
        className={`nx:relative nx:flex nx:items-center nx:gap-2 nx:h-9 nx:px-2 nx:border-0 nx:rounded-md nx:cursor-pointer nx:text-left nx:typography-label-default ${look}`}
        onClick={() => go(`/funded/${one}`)}
      >
        <span aria-hidden="true" className="nx:flex nx:w-4 nx:shrink-0 nx:justify-center">
          {mark}
        </span>
        <span className="nx:flex-1 nx:min-w-0 nx:truncate">{FUNDED_STAGE_NAMES[one]}</span>
        <span className={`nx:typography-body-small nx:tabular-nums ${isOn ? '' : 'nx:text-muted-foreground'}`}>{count}</span>
      </button>
    )
  }
  const dot = (one: FundedStage): JSX.Element => {
    const color = one === stage ? 'var(--nx-color-primary-background)' : 'var(--nx-color-muted-foreground)'
    return <span style={{ width: 10, height: 10, boxSizing: 'border-box', borderRadius: 999, border: `2px solid ${color}`, background: one === stage ? color : 'var(--nx-color-background)' }} />
  }
  return (
    <aside className="nx:w-[220px] nx:shrink-0 nx:box-border nx:border-r-default nx:border-border-default">
      <nav aria-label="Funded stages and filters" className="nx:sticky nx:top-12 nx:max-h-[calc(100svh-3rem)] nx:overflow-y-auto nx:box-border nx:flex nx:flex-col nx:gap-1 nx:px-2 nx:py-3">
        <span className="nx:typography-label-small nx:text-muted-foreground nx:px-2 nx:py-1">Pipeline</span>
        <div className="nx:relative nx:flex nx:flex-col nx:gap-[2px]">
          <span aria-hidden="true" className="nx:absolute nx:left-[15px] nx:top-[18px] nx:bottom-[18px] nx:w-[2px] nx:bg-border-default" />
          {FUNDED_PIPELINE.map(one => item(one, dot(one)))}
        </div>
        <div aria-hidden="true" className="nx:h-px nx:mx-2 nx:my-3 nx:bg-border-default" />
        <span className="nx:typography-label-small nx:text-muted-foreground nx:px-2 nx:py-1">Out of the pipeline</span>
        {EXITS.map(({ stage: one, icon }) => item(one, icon))}
        {children}
      </nav>
    </aside>
  )
}

/** A startup's name, opening its company page: what it does, and everything else known of it, is there. */
export function StartupName({ companyId, name }: { companyId: number; name: string }): JSX.Element {
  return (
    <button type="button" className="nx:bg-transparent nx:border-0 nx:p-0 nx:cursor-pointer nx:typography-label-default nx:text-foreground nx:whitespace-nowrap" onClick={() => go(`/company/${companyId}`)}>
      {name}
    </button>
  )
}

/** The star on a startup, to come back to it. A click stars it, or takes the star off. */
function StarButton({ row }: { row: FundedRow }): JSX.Element {
  return (
    <button
      type="button"
      aria-label={row.starred ? `Unstar ${row.name}` : `Star ${row.name}`}
      aria-pressed={row.starred}
      title={row.starred ? 'Starred' : 'Star'}
      className={`nx:flex nx:size-7 nx:items-center nx:justify-center nx:p-0 nx:border-0 nx:rounded-md nx:bg-transparent nx:hover:bg-background-hover nx:cursor-pointer ${row.starred ? 'nx:text-warning-background' : 'nx:text-muted-foreground'}`}
      onClick={() => void attempt(() => api.funded.setStarred([row.companyId], !row.starred))}
    >
      <StarIcon size={16} weight={row.starred ? 'fill' : 'regular'} />
    </button>
  )
}

/** A cell's text on one line, cut short where it runs long: the whole of it shows on hover, and on the company page. */
function OneLine({ text, width }: { text: string; width: string }): JSX.Element {
  return text ? (
    <span className={`nx:block nx:truncate ${width}`} title={text}>
      {text}
    </span>
  ) : (
    <span className="nx:text-muted-foreground">–</span>
  )
}

/** Startups a hunt ruled out, newest first: the source's own words that did it, and a way back to Shortlisted. */
function RuledOutTable({ rows }: { rows: FundedRow[] }): JSX.Element {
  return (
    <Table aria-label="Startups ruled out" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Company</TableHead>
          <TableHead>The line that ruled it out</TableHead>
          <TableHead>Reason</TableHead>
          <TableHead>Ruled out</TableHead>
          <TableHead>
            <Hidden>Shortlist</Hidden>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(row => (
          <TableRow key={row.companyId} className="nx:group">
            <TableCell>
              <StartupName companyId={row.companyId} name={row.name} />
            </TableCell>
            <TableCell>{row.ruleLine ? <q className="nx:typography-body-small nx:text-muted-foreground nx:line-clamp-2">{row.ruleLine}</q> : <span className="nx:text-muted-foreground">–</span>}</TableCell>
            <TableCell>
              {row.ruleReason && (
                <Badge variant="secondary" fill="light" isCaps={false}>
                  {RULE_REASON_NAMES[row.ruleReason]}
                </Badge>
              )}
            </TableCell>
            <TableCell className="nx:typography-body-small nx:text-muted-foreground nx:tabular-nums nx:whitespace-nowrap">{day(row.updated)}</TableCell>
            <TableCell className="nx:text-end">
              <div className={HOVER}>
                <Button variant="outline" size="sm" startIcon={<ArrowCounterClockwiseIcon />} onClick={() => void attempt(() => api.funded.setStage([row.companyId], 'shortlisted'), 'Shortlisted')}>
                  Shortlist
                </Button>
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** Each message that went: who to, how, when, and where it stands. */
function SentTable({ messages }: { messages: FundedMessageRow[] }): JSX.Element {
  return (
    <Table aria-label="Startups you have written to" density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Startup</TableHead>
          <TableHead>Sent to</TableHead>
          <TableHead>By</TableHead>
          <TableHead>Sent</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {messages.map(message => {
          const status = messageStatus(message)
          return (
            <TableRow key={message.id} className="nx:cursor-pointer" onClick={() => go(`/company/${message.companyId}`)}>
              <TableCell className="nx:typography-label-default nx:whitespace-nowrap">{message.company}</TableCell>
              <TableCell className="nx:typography-body-small nx:whitespace-nowrap">{message.person}</TableCell>
              <TableCell className="nx:typography-body-small">{message.channel === 'email' ? 'Email' : 'LinkedIn'}</TableCell>
              <TableCell className="nx:typography-body-small nx:text-muted-foreground nx:tabular-nums nx:whitespace-nowrap">{day(message.sent)}</TableCell>
              <TableCell>
                <Badge variant={status.variant} fill="light" isCaps={false}>
                  {status.label}
                </Badge>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

const EMPTY: Record<FundedStage, { title: string; text: string }> = {
  shortlisted: { title: 'Nothing shortlisted', text: 'A funding hunt adds startups here.' },
  review: { title: 'Nothing to review', text: 'Emails written for you wait here.' },
  sent: { title: 'Nothing sent yet', text: 'Startups you have written to show here.' },
  replied: { title: 'No replies yet', text: 'Update from Gmail finds them.' },
  closed: { title: 'Nothing closed', text: 'Startups that never wrote back end here.' },
  'ruled-out': { title: 'Nothing ruled out', text: 'Startups a hunt rules out land here, with the words that ruled them out.' },
}

const LAST_STAGE_KEY = 'dream-job:funded-stage'

function lastStage(): FundedStage {
  try {
    const saved = localStorage.getItem(LAST_STAGE_KEY) ?? undefined
    return isFundedStage(saved) ? saved : 'shortlisted'
  } catch {
    return 'shortlisted'
  }
}

const FILTERS_KEY = 'dream-job:funded-filters'

/** The values of `all` a saved list still holds; a choice the app no longer has is dropped. */
const kept = <T extends string>(all: readonly T[], saved: unknown): T[] => (Array.isArray(saved) ? all.filter(one => saved.includes(one)) : [])

/** The filters and the search as Funded last had them, remembered between screens and launches like its stage; none the first time. */
function savedFilters(): { filters: FundedFilters; search: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? 'null') as Record<string, unknown> | null
    if (!saved || typeof saved !== 'object') return { filters: NO_FUNDED_FILTERS, search: '' }
    return {
      filters: {
        starred: typeof saved['starred'] === 'boolean' ? saved['starred'] : null,
        minScore: FUNDED_SCORES.find(one => one === saved['minScore']) ?? null,
        raised: kept(RAISED_RANGES, saved['raised']),
        places: kept(FUNDED_PLACES, saved['places']),
        reason: RULE_REASONS.find(one => one === saved['reason']) ?? null,
      },
      search: typeof saved['search'] === 'string' ? saved['search'] : '',
    }
  } catch {
    return { filters: NO_FUNDED_FILTERS, search: '' }
  }
}

/** Funded, by its address: the page on one stage, the one last open when the address names none. */
export function FundedRoute({ part }: { part?: string }): JSX.Element {
  return <Funded stage={isFundedStage(part) ? part : lastStage()} />
}

/** Funded startups, a pipeline of its own beside the tracker: shortlisted by a hunt, written to, replied. */
function Funded({ stage }: { stage: FundedStage }): JSX.Element {
  const status = useAppStatus()
  const settings = useData(() => api.settings.get(), [], ['settings'])
  const country = settings.data?.preferences.country ?? ''
  // Each screen is drawn afresh, so the filters come back from where they were saved.
  const [saved] = useState(savedFilters)
  const [filters, setFilters] = useState<FundedFilters>(saved.filters)
  const [search, setSearch] = useState(saved.search)
  const [picked, setPicked] = useState<number[]>([])
  const query: FundedQuery = { ...filters, stage, search }
  const list = useData(() => api.funded.list(query), [JSON.stringify(query)], ['funded'])
  const data = list.data
  // To review shows each email written, not a row for each startup.
  const isReview = stage === 'review'
  const review = useData(() => (isReview ? api.funded.review() : Promise.resolve([] as FundedMessageRow[])), [isReview], ['funded'])

  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify({ ...filters, search }))
    } catch {
      // not remembered; Funded opens with no filters next time
    }
  }, [filters, search])

  useEffect(() => {
    setPicked([])
    try {
      localStorage.setItem(LAST_STAGE_KEY, stage)
    } catch {
      // Remembering the stage is a nicety.
    }
  }, [stage])

  const isBusy = status?.run?.status === 'running' || status?.run?.status === 'waiting'
  const rows = data?.rows ?? []
  const messages = data?.messages ?? []
  const isOut = stage === 'sent' || stage === 'replied'
  const canPick = stage === 'shortlisted'
  // The emails of the startups the filters and the search let through.
  const emails = (review.data ?? []).filter(message => rows.some(row => row.companyId === message.companyId))
  const approved = (review.data ?? []).filter(message => message.state === 'approved').length
  const isEmpty = isReview ? emails.length === 0 : isOut ? messages.length === 0 : rows.length === 0
  const here = picked.filter(id => rows.some(row => row.companyId === id))
  const pick = (ids: number[], on: boolean): void => setPicked(current => (on ? [...new Set([...current, ...ids])] : current.filter(id => !ids.includes(id))))
  const total = data ? plural(FUNDED_PIPELINE.reduce((sum, one) => sum + (one === 'review' ? 0 : data.counts[one]), 0), 'startup') : undefined

  const outreach = async (): Promise<void> => {
    if (await attempt(() => api.flows.outreach(here))) go('/run')
  }
  const ruleOut = async (): Promise<void> => {
    await attempt(() => api.funded.setStage(here, 'ruled-out'), `${plural(here.length, 'startup')} ruled out`)
    setPicked([])
  }
  const isAllStarred = here.length > 0 && rows.filter(row => here.includes(row.companyId)).every(row => row.starred)
  const starPicked = async (): Promise<void> => {
    const next = !isAllStarred
    await attempt(() => api.funded.setStarred(here, next), `${plural(here.length, 'startup')} ${next ? 'starred' : 'unstarred'}`)
    setPicked([])
  }

  const starName = filters.starred === null ? '' : filters.starred ? 'Starred' : 'Not starred'
  const raisedNames = filters.raised.map(one => RAISED_RANGE_NAMES[one])
  const placeNames = filters.places.map(one => placeName(one, country))
  // Ruled-out startups carry no star, score, amount or place worth filtering by: there the reason is the filter.
  const railFilters: RailFilter[] =
    stage === 'ruled-out'
      ? [
          {
            key: 'reason',
            name: 'Reason',
            isOn: filters.reason !== null,
            value: filters.reason ? RULE_REASON_NAMES[filters.reason] : '',
            short: filters.reason ? RULE_REASON_NAMES[filters.reason] : '',
            isMulti: false,
            choices: RULE_REASONS.map(one => ({ value: one, label: RULE_REASON_NAMES[one] })),
            chosen: filters.reason ? [filters.reason] : [],
            choose: (value: string) => setFilters(current => ({ ...current, reason: value as RuleReason })),
            clear: () => setFilters(current => ({ ...current, reason: null })),
          },
        ]
      : [
          {
            key: 'star',
            name: 'Star',
            isOn: filters.starred !== null,
            value: starName,
            short: starName,
            isMulti: false,
            choices: [
              { value: 'starred', label: 'Starred' },
              { value: 'unstarred', label: 'Not starred' },
            ],
            chosen: filters.starred === null ? [] : [filters.starred ? 'starred' : 'unstarred'],
            choose: (value: string) => setFilters(current => ({ ...current, starred: value === 'starred' })),
            clear: () => setFilters(current => ({ ...current, starred: null })),
          },
          {
            key: 'raised',
            name: 'Raised',
            isOn: filters.raised.length > 0,
            value: raisedNames.join(', '),
            short: fitList(raisedNames),
            isMulti: true,
            choices: RAISED_RANGES.map(one => ({ value: one, label: RAISED_RANGE_NAMES[one] })),
            chosen: filters.raised,
            choose: (value: string, on: boolean) => setFilters(current => ({ ...current, raised: toggled(RAISED_RANGES, current.raised, value as RaisedRange, on) })),
            clear: () => setFilters(current => ({ ...current, raised: [] })),
          },
          {
            key: 'location',
            name: 'Location',
            isOn: filters.places.length > 0,
            value: placeNames.join(', '),
            short: fitList(placeNames),
            isMulti: true,
            choices: FUNDED_PLACES.map(one => ({ value: one, label: placeName(one, country) })),
            chosen: filters.places,
            choose: (value: string, on: boolean) => setFilters(current => ({ ...current, places: toggled(FUNDED_PLACES, current.places, value as FundedPlace, on) })),
            clear: () => setFilters(current => ({ ...current, places: [] })),
          },
          {
            key: 'score',
            name: 'Score',
            isOn: filters.minScore !== null,
            value: filters.minScore === null ? '' : `${filters.minScore} and above`,
            short: filters.minScore === null ? '' : filters.minScore === 10 ? '10' : `${filters.minScore}+`,
            isMulti: false,
            choices: FUNDED_SCORES.map(score => ({ value: String(score), label: score === 10 ? '10' : `${score} and above` })),
            chosen: filters.minScore === null ? [] : [String(filters.minScore)],
            choose: (value: string) => setFilters(current => ({ ...current, minScore: Number(value) })),
            clear: () => setFilters(current => ({ ...current, minScore: null })),
          },
        ]
  const isFiltered = !!search.trim() || railFilters.some(filter => filter.isOn)
  // The stage's count is its total; the list is what the filters and the search let through.
  const shown = new Set(isOut ? messages.map(message => message.companyId) : rows.map(row => row.companyId)).size

  return (
    <Page
      title="Funded"
      meta={total}
      layout="list"
      actions={
        <>
          <Button variant="ghost" size="sm" startIcon={<EnvelopeIcon />} onClick={() => go('/email')}>
            Update from Gmail
          </Button>
          <Button variant="outline" size="sm" startIcon={<MagnifyingGlassIcon />} onClick={() => go('/hunt/funded')}>
            New funding hunt
          </Button>
          {isReview && <SendApproved approved={approved} sendsItself={settings.data?.funded.sendFromGmail ?? false} />}
        </>
      }
    >
      <div className="nx:flex nx:flex-1 nx:items-stretch nx:min-h-0">
        <FundedRail stage={stage} counts={data?.counts}>
          <RailFilters filters={railFilters} />
        </FundedRail>
        <div className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
          <div className="nx:flex nx:flex-wrap nx:items-center nx:justify-between nx:gap-3 nx:px-4 nx:py-2">
            <div className="nx:flex nx:items-baseline nx:gap-2 nx:min-w-0">
              <span className="nx:typography-label-default">{FUNDED_STAGE_NAMES[stage]}</span>
              {data && <span className="nx:typography-body-small nx:text-muted-foreground nx:truncate">{`${isFiltered ? `${shown} of ` : ''}${plural(data.counts[stage], 'startup')}`}</span>}
            </div>
            <div className="nx:w-60">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <MagnifyingGlassIcon />
                </InputGroupAddon>
                <InputGroupInput type="search" aria-label="Search startups" placeholder="Search startups" value={search} onChange={event => setSearch(event.target.value)} />
              </InputGroup>
            </div>
          </div>

          {isReview && data && review.data && !isEmpty ? (
            <FundedReview messages={emails} resumeName={settings.data?.funded.attachResume ? (settings.data.resume?.fileName ?? null) : null} />
          ) : (
            <div className="nx:px-2 nx:pb-24">
              {list.error && <ErrorNote text={list.error} />}
              {review.error && <ErrorNote text={review.error} />}
              {!data || (isReview && !review.data) ? (
                <div className="nx:p-4">
                  <Loading />
                </div>
              ) : isEmpty ? (
                <div className="nx:p-8">
                  <EmptyState>
                    <EmptyStateHeader>
                      <EmptyStateTitle>{isFiltered ? 'Nothing matches' : EMPTY[stage].title}</EmptyStateTitle>
                      <EmptyStateDescription>{isFiltered ? 'Try another search, or take a filter off.' : EMPTY[stage].text}</EmptyStateDescription>
                    </EmptyStateHeader>
                    {stage === 'shortlisted' && !isFiltered && <Button onClick={() => go('/hunt/funded')}>Start a funding hunt</Button>}
                  </EmptyState>
                </div>
              ) : stage === 'ruled-out' ? (
                <RuledOutTable rows={rows} />
              ) : isOut ? (
                <SentTable messages={messages} />
              ) : (
                <Table aria-label={`${FUNDED_STAGE_NAMES[stage]} startups`} density="compact">
                  <TableHeader>
                    <TableRow>
                      {canPick && (
                        <TableSelectionHead>
                          <Checkbox
                            aria-label="Pick every startup at this stage"
                            checked={here.length === 0 ? false : here.length === rows.length ? true : 'indeterminate'}
                            onCheckedChange={on => pick(rows.map(row => row.companyId), on === true)}
                          />
                        </TableSelectionHead>
                      )}
                      <TableHead className="nx:w-0 nx:pe-0">
                        <Hidden>Star</Hidden>
                      </TableHead>
                      <TableHead>Startup</TableHead>
                      <TableHead>Raised</TableHead>
                      <TableHead>Where</TableHead>
                      <TableHead>Open roles</TableHead>
                      <TableHead className="nx:text-end">Score</TableHead>
                      <TableHead>Announced</TableHead>
                      {stage === 'closed' && (
                        <TableHead>
                          <Hidden>Reopen</Hidden>
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map(row => {
                      const isPicked = picked.includes(row.companyId)
                      return (
                        <TableRow key={row.companyId} className="nx:group" data-state={isPicked ? 'selected' : undefined}>
                          {canPick && (
                            <TableSelectionCell>
                              <Checkbox aria-label={`Pick ${row.name}`} checked={isPicked} onCheckedChange={on => pick([row.companyId], on === true)} />
                            </TableSelectionCell>
                          )}
                          <TableCell className="nx:w-0 nx:pe-0">
                            <StarButton row={row} />
                          </TableCell>
                          <TableCell>
                            <StartupName companyId={row.companyId} name={row.name} />
                          </TableCell>
                          <TableCell className="nx:typography-body-small nx:whitespace-nowrap">{roundText(row)}</TableCell>
                          <TableCell className="nx:typography-body-small">
                            <OneLine text={row.location} width="nx:max-w-[260px]" />
                          </TableCell>
                          <TableCell className={`nx:typography-body-small ${/fit/i.test(row.roles) && !/none fit/i.test(row.roles) ? '' : 'nx:text-muted-foreground'}`}>
                            <OneLine text={row.roles} width="nx:max-w-[200px]" />
                          </TableCell>
                          <TableCell className="nx:text-end nx:tabular-nums nx:typography-body-small">{row.score ?? ''}</TableCell>
                          <TableCell className="nx:typography-body-small nx:text-muted-foreground nx:tabular-nums nx:whitespace-nowrap">{day(row.announced)}</TableCell>
                          {stage === 'closed' && (
                            <TableCell className="nx:text-end">
                              <div className={HOVER}>
                                <Button variant="outline" size="sm" startIcon={<ArrowCounterClockwiseIcon />} onClick={() => void attempt(() => api.funded.setStage([row.companyId], 'shortlisted'), 'Reopened')}>
                                  Reopen
                                </Button>
                              </div>
                            </TableCell>
                          )}
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </div>
          )}
        </div>
      </div>

      {canPick && here.length > 0 && (
        <div className="nx:fixed nx:bottom-6 nx:left-0 nx:right-0 nx:flex nx:justify-center nx:pointer-events-none">
          <div className="nx:pointer-events-auto">
            <Toolbar variant="floating" aria-label="Picked startups">
              <span className="nx:typography-label-default nx:px-2">{plural(here.length, 'startup')}</span>
              <ToolbarSeparator />
              <ToolbarButton size="sm" disabled={isBusy} onClick={() => void outreach()} title={here.length > 1 ? `${Math.min(AT_ONCE, here.length)} at a time, each in its own tab. Nothing is sent: every email waits for you.` : 'Nothing is sent: every email waits for you.'}>
                <UsersIcon />
                <span>Find people and write emails</span>
              </ToolbarButton>
              <ToolbarButton size="sm" variant="ghost" onClick={() => void starPicked()}>
                <StarIcon weight={isAllStarred ? 'regular' : 'fill'} />
                <span>{isAllStarred ? 'Unstar' : 'Star'}</span>
              </ToolbarButton>
              <ToolbarButton size="sm" variant="ghost" onClick={() => void ruleOut()}>
                <ArchiveIcon />
                <span>Rule out</span>
              </ToolbarButton>
              <ToolbarSeparator />
              <ToolbarButton size="icon-sm" variant="ghost" aria-label="Clear the selection" onClick={() => setPicked([])}>
                <XIcon />
              </ToolbarButton>
            </Toolbar>
          </div>
        </div>
      )}
    </Page>
  )
}
