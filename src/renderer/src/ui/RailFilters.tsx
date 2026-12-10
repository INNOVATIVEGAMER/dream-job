/*
 * The filters a rail shows under its stages, on the tracker and on Funded
 * alike: each one that is on as a chip, Add filter for the rest, and Clear all.
 */

import type { JSX } from 'react'

import { PlusIcon, XIcon } from '@phosphor-icons/react'

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './nx'

/** Ticks one choice on or off. None ticked, or every one, is no filter at all, so that comes back empty. */
export function toggled<T extends string>(all: readonly T[], chosen: readonly T[], value: T, on: boolean): T[] {
  const next = all.filter(one => (one === value ? on : chosen.includes(one)))
  return next.length === all.length ? [] : next
}

/** Names that fit in a filter chip: the first two, then how many more. */
export const fitList = (names: string[]): string => (names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '))

/** One filter as the rail shows it: what it is set to, the choices that change it, and how to take it off. */
export type RailFilter = {
  key: string
  name: string
  isOn: boolean
  /** The whole value, and the part that fits in the chip. */
  value: string
  short: string
  /** Several choices at once (Mode), or one. */
  isMulti: boolean
  choices: { value: string; label: string }[]
  chosen: string[]
  choose: (value: string, on: boolean) => void
  clear: () => void
}

/** A filter that is on: its name, its value (click to change it there), and × to take it off. */
function RailFilterChip({ filter }: { filter: RailFilter }): JSX.Element {
  return (
    <div className="nx:flex nx:items-stretch nx:h-8 nx:box-border nx:rounded-md nx:border-default nx:border-border-default nx:bg-background">
      <span className="nx:flex nx:shrink-0 nx:items-center nx:px-2 nx:typography-body-small nx:text-muted-foreground nx:border-r-default nx:border-border-default">{filter.name}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title={filter.value}
            aria-label={`Change ${filter.name}: ${filter.value}`}
            className="nx:flex nx:flex-1 nx:min-w-0 nx:items-center nx:px-2 nx:border-0 nx:bg-transparent nx:hover:bg-background-hover nx:data-[state=open]:bg-muted nx:text-foreground nx:text-left nx:cursor-pointer"
          >
            <span className="nx:truncate nx:typography-label-small">{filter.short}</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="nx:min-w-[204px]">
          <DropdownMenuLabel>{filter.isMulti ? 'Any of these' : `One ${filter.name.toLowerCase()}`}</DropdownMenuLabel>
          {filter.isMulti ? (
            filter.choices.map(choice => (
              <DropdownMenuCheckboxItem
                key={choice.value}
                checked={filter.chosen.includes(choice.value)}
                onCheckedChange={on => filter.choose(choice.value, on === true)}
                onSelect={event => event.preventDefault()}
              >
                {choice.label}
              </DropdownMenuCheckboxItem>
            ))
          ) : (
            <DropdownMenuRadioGroup value={filter.chosen[0]} onValueChange={value => filter.choose(value, true)}>
              {filter.choices.map(choice => (
                <DropdownMenuRadioItem key={choice.value} value={choice.value}>
                  {choice.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        aria-label={`Remove ${filter.name} filter`}
        className="nx:flex nx:w-7 nx:shrink-0 nx:items-center nx:justify-center nx:border-0 nx:border-l-default nx:border-border-default nx:rounded-r-md nx:bg-transparent nx:hover:bg-background-hover nx:text-muted-foreground nx:cursor-pointer"
        onClick={filter.clear}
      >
        <XIcon size={14} />
      </button>
    </div>
  )
}

/** The filters under the pipeline: each one that is on as a chip, Add filter for the rest, and Clear all. */
export function RailFilters({ filters }: { filters: RailFilter[] }): JSX.Element {
  const on = filters.filter(filter => filter.isOn)
  const off = filters.filter(filter => !filter.isOn)
  return (
    <>
      <div aria-hidden="true" className="nx:h-px nx:mx-2 nx:my-3 nx:bg-border-default" />
      <div className="nx:flex nx:items-center nx:justify-between nx:gap-2 nx:px-2 nx:py-1">
        <span className="nx:typography-label-small nx:text-muted-foreground">Filters</span>
        {on.length > 0 && (
          <button
            type="button"
            className="nx:p-0 nx:border-0 nx:bg-transparent nx:cursor-pointer nx:typography-label-small nx:text-muted-foreground nx:underline nx:underline-offset-[3px]"
            onClick={() => on.forEach(filter => filter.clear())}
          >
            Clear all
          </button>
        )}
      </div>
      <div className="nx:flex nx:flex-col nx:gap-[6px]">
        {on.map(filter => (
          <RailFilterChip key={filter.key} filter={filter} />
        ))}
        {off.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="nx:flex nx:items-center nx:gap-1 nx:h-8 nx:box-border nx:px-2 nx:rounded-md nx:border-dashed nx:border-default nx:border-border-default nx:bg-transparent nx:hover:bg-background-hover nx:text-muted-foreground nx:cursor-pointer nx:typography-label-small"
              >
                <PlusIcon size={14} /> Add filter
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="nx:min-w-[204px]">
              {off.map(filter => (
                <DropdownMenuSub key={filter.key}>
                  <DropdownMenuSubTrigger>{filter.name}</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {filter.choices.map(choice => (
                      <DropdownMenuItem key={choice.value} onSelect={() => filter.choose(choice.value, true)}>
                        {choice.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </>
  )
}
