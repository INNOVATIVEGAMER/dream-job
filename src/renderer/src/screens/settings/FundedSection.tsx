import type { JSX } from 'react'

import { EMAILS_PER_DAY, FOLLOW_UP_DAYS, ROUND_NAMES, ROUNDS } from '../../../../shared/funded'
import type { FundedSettings, Round } from '../../../../shared/funded'
import type { Settings as SettingsValue } from '../../../../shared/types'
import { api } from '../../lib/api'
import { useAutosaved } from '../../lib/autosave'
import { Tip } from '../../ui/common'
import { End, MultiSegments, Rows, Segments, Tags } from '../../ui/fields'
import { Field, FieldGroup, FieldLabel, Switch, Textarea } from '../../ui/nx'

/** Kinds of company offered when nothing is picked yet: a start, not a list to choose from. */
const KINDS = ['AI agents', 'Workflow automation', 'B2B SaaS', 'Developer tools', 'Fintech', 'Healthcare', 'Robotics', 'Hardware', 'Biotech', 'Crypto', 'Consumer apps', 'E-commerce']

/**
 * What the funding hunt keeps, how people there are reached, and how the
 * user's emails read. Every email still waits for their approval.
 */
export function FundedSection({ settings }: { settings: SettingsValue }): JSX.Element {
  const [funded, setFunded] = useAutosaved(settings.funded, value => api.settings.setFunded(value))
  const set = (patch: Partial<FundedSettings>): void => setFunded(current => ({ ...current, ...patch }))

  return (
    <>
      <div className="nx:flex nx:items-center nx:gap-2 nx:min-h-9">
        <h1 className="nx:typography-heading-medium nx:m-0">Funded outreach</h1>
        <Tip text="What the funding hunt keeps, who it writes to, and how. Every email waits for your approval." />
      </div>

      <Rows
        title="Companies that fit"
        items={[
          {
            label: 'Kinds you want',
            id: 'funded-want',
            tip: 'In your words. These score highest. Any other startup that builds software is kept too, with a lower score.',
            control: <Tags id="funded-want" ariaLabel="Kinds of company you want" values={funded.want} suggestions={KINDS} onChange={want => set({ want })} placeholder="Add a kind of company" />,
          },
          {
            label: 'Kinds you skip',
            id: 'funded-skip',
            tip: 'A startup that is mainly one of these is ruled out, whatever else matches.',
            control: <Tags id="funded-skip" ariaLabel="Kinds of company you skip" values={funded.skip} suggestions={KINDS} onChange={skip => set({ skip })} placeholder="Add a kind to skip" />,
          },
          {
            label: 'Rounds',
            tip: 'A round outside these is ruled out. A YC batch company counts as pre-seed.',
            control: (
              <End>
                <MultiSegments
                  values={funded.rounds}
                  ariaLabel="Rounds"
                  options={ROUNDS.map(round => ({ value: round, label: ROUND_NAMES[round] }))}
                  onChange={values => set({ rounds: ROUNDS.filter(round => values.includes(round)) as Round[] })}
                />
              </End>
            ),
          },
          {
            label: 'Startups abroad',
            tip: 'Your country and cities come from Preferences. A startup there is always kept.',
            control: (
              <End>
                <Segments
                  value={funded.abroad}
                  ariaLabel="Startups abroad"
                  options={[
                    { value: 'remote', label: 'If they hire remotely' },
                    { value: 'always', label: 'Always' },
                    { value: 'never', label: 'Never' },
                  ]}
                  onChange={value => set({ abroad: value as FundedSettings['abroad'] })}
                />
              </End>
            ),
          },
          {
            label: 'Shortlist from a score of',
            tip: '6 keeps any startup that builds software. 7 keeps the ones whose product is an app or a platform. 8 keeps only the kinds you want.',
            control: (
              <End>
                <Segments value={String(funded.minScore)} ariaLabel="Shortlist from a score of" options={[5, 6, 7, 8].map(score => ({ value: String(score), label: String(score) }))} onChange={value => set({ minScore: Number(value) })} />
              </End>
            ),
          },
        ]}
      />

      <Rows
        title="Reaching people"
        items={[
          {
            label: 'A likely address',
            tip: 'Nothing is published for the person, but another address at the company shows the pattern.',
            control: (
              <End>
                <Segments
                  value={funded.likely}
                  ariaLabel="What to do with a likely address"
                  options={[
                    { value: 'send', label: 'Email it, marked Likely' },
                    { value: 'linkedin', label: 'Use LinkedIn' },
                  ]}
                  onChange={value => set({ likely: value as FundedSettings['likely'] })}
                />
              </End>
            ),
          },
          {
            label: 'No email found',
            tip: 'A blank connection request. The message you approved goes once they accept.',
            control: (
              <End>
                <Segments
                  value={funded.noEmail}
                  ariaLabel="What to do when no email is found"
                  options={[
                    { value: 'linkedin', label: 'LinkedIn request' },
                    { value: 'skip', label: 'Skip the person' },
                  ]}
                  onChange={value => set({ noEmail: value as FundedSettings['noEmail'] })}
                />
              </End>
            ),
          },
        ]}
      />

      <Rows
        title="Sending"
        items={[
          {
            label: 'Send from Gmail',
            id: 'funded-send',
            tip: 'Off: the app fills in each approved email in Gmail and hands it to you to press Send.',
            control: (
              <End>
                <Switch id="funded-send" checked={funded.sendFromGmail} onCheckedChange={sendFromGmail => set({ sendFromGmail })} />
              </End>
            ),
          },
          {
            label: 'Emails a day',
            control: (
              <End>
                <Segments value={String(funded.perDay)} ariaLabel="Emails a day" options={EMAILS_PER_DAY.map(count => ({ value: String(count), label: String(count) }))} onChange={value => set({ perDay: Number(value) as FundedSettings['perDay'] })} />
              </End>
            ),
          },
          {
            label: 'Follow up after',
            tip: 'One follow-up, written by Update from Gmail when the time comes and approved by you. Never a second one.',
            control: (
              <End>
                <Segments
                  value={String(funded.followUpDays)}
                  ariaLabel="Follow up after"
                  options={FOLLOW_UP_DAYS.map(days => ({ value: String(days), label: days ? `${days} days` : 'Never' }))}
                  onChange={value => set({ followUpDays: Number(value) as FundedSettings['followUpDays'] })}
                />
              </End>
            ),
          },
          {
            label: 'Attach your resume',
            id: 'funded-resume',
            control: (
              <End>
                <Switch id="funded-resume" checked={funded.attachResume} onCheckedChange={attachResume => set({ attachResume })} />
              </End>
            ),
          },
        ]}
      />

      <div className="nx:flex nx:flex-col nx:gap-2">
        <span className="nx:typography-label-caps nx:text-muted-foreground">Your email</span>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="funded-voice">How you write</FieldLabel>
            <Textarea id="funded-voice" rows={3} placeholder="Short and plain, the way I talk. Their news first, then what I built that matches, then one ask." value={funded.voice} onChange={event => set({ voice: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="funded-signoff">Sign-off, added word for word</FieldLabel>
            <Textarea id="funded-signoff" rows={3} placeholder={`${settings.profile.name || 'Your name'}\n${settings.profile.links.linkedin || 'Your LinkedIn link'}`} value={funded.signOff} onChange={event => set({ signOff: event.target.value })} />
          </Field>
        </FieldGroup>
      </div>
    </>
  )
}
