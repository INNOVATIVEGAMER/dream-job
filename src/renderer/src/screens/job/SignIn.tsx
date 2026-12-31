import { useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { ArrowSquareOutIcon, CopyIcon, EnvelopeIcon, EyeIcon, EyeSlashIcon, GoogleLogoIcon, KeyIcon, UserCircleIcon, WarningIcon } from '@phosphor-icons/react'

import { portalOf } from '../../../../shared/links'
import type { Application, JobLogin, LoginKind, Portal } from '../../../../shared/types'
import { PORTAL_NAMES } from '../../../../shared/types'
import { api } from '../../lib/api'
import { attempt } from '../../ui/common'
import { Badge, Button } from '../../ui/nx'

const HOW: Record<LoginKind, { title: string; icon: ReactNode }> = {
  password: { title: 'Account the app made', icon: <KeyIcon size={16} /> },
  google: { title: 'Signed in with Google', icon: <GoogleLogoIcon size={16} /> },
  reset: { title: 'Your account, with a new password from the app', icon: <KeyIcon size={16} /> },
  own: { title: 'Your own account', icon: <UserCircleIcon size={16} /> },
  none: { title: 'No sign-in needed', icon: <EnvelopeIcon size={16} /> },
}

const copy = (text: () => Promise<string>, what: string): void => void attempt(async () => navigator.clipboard.writeText(await text()), `${what} copied`)

function Box({ icon, title, site, end, children }: { icon: ReactNode; title: string; site: string; end?: ReactNode; children?: ReactNode }): JSX.Element {
  return (
    <div className="nx:flex nx:flex-col nx:gap-1 nx:px-4 nx:py-3 nx:rounded-md nx:border-default nx:border-border-default">
      <div className="nx:flex nx:items-center nx:gap-2">
        <span className="nx:inline-flex nx:text-muted-foreground">{icon}</span>
        <div className="nx:flex nx:flex-col nx:flex-1 nx:min-w-0">
          <span className="nx:typography-label-default">{title}</span>
          <span className="nx:typography-body-small nx:text-muted-foreground nx:truncate">{site}</span>
        </div>
        {end}
      </div>
      {children}
    </div>
  )
}

function Line({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div className="nx:grid nx:items-center nx:gap-2 nx:min-h-8 nx:pl-6" style={{ gridTemplateColumns: '72px minmax(0, 1fr) auto' }}>
      <span className="nx:typography-body-small nx:text-muted-foreground">{label}</span>
      <span className="nx:typography-body-small nx:truncate">{value}</span>
      <div className="nx:flex nx:items-center nx:gap-1">{children}</div>
    </div>
  )
}

/** The password of an account the app made, or reset: dots until you ask for it. */
function Password({ accountId }: { accountId: number }): JSX.Element {
  const [shown, setShown] = useState<string | null>(null)
  const toggle = async (): Promise<void> => setShown(shown === null ? ((await attempt(() => api.routine.password(accountId))) ?? null) : null)
  return (
    <Line label="Password" value={<span className="nx:font-mono nx:select-text">{shown ?? '••••••••••'}</span>}>
      <Button variant="ghost" size="sm" startIcon={shown === null ? <EyeIcon /> : <EyeSlashIcon />} aria-label={shown === null ? 'Show the password' : 'Hide the password'} onClick={() => void toggle()}>
        {shown === null ? 'Show' : 'Hide'}
      </Button>
      <Button variant="ghost" size="sm" startIcon={<CopyIcon />} aria-label="Copy the password" onClick={() => copy(() => api.routine.password(accountId), 'Password')}>
        Copy
      </Button>
    </Line>
  )
}

/** How the app got into one site for this job: with which account, and its password a click away. */
export function SignIn({ login, url }: { login: JobLogin; url?: string | undefined }): JSX.Element {
  const { title, icon } = HOW[login.how]
  const { email } = login
  return (
    <Box
      icon={login.hasFailed ? <WarningIcon size={16} className="nx:text-warning-subtle-foreground" /> : icon}
      title={login.hasFailed ? "Sign-in didn't work" : title}
      site={login.host}
      end={
        <>
          {login.hasFailed && (
            <Badge variant="warning" fill="light" isCaps={false}>
              Needs you
            </Badge>
          )}
          <Button variant="ghost" size="sm" endIcon={<ArrowSquareOutIcon />} onClick={() => void attempt(() => api.chrome.openUrl(url ?? `https://${login.host}/`))}>
            Open site
          </Button>
        </>
      }
    >
      {email && (
        <Line label="Email" value={<span className="nx:select-text">{email}</span>}>
          <Button variant="ghost" size="sm" startIcon={<CopyIcon />} aria-label="Copy the email" onClick={() => copy(async () => email, 'Email')}>
            Copy
          </Button>
        </Line>
      )}
      {login.accountId !== null && <Password key={login.accountId} accountId={login.accountId} />}
    </Box>
  )
}

/** Routes that go out on the portal itself, where the user is signed in as themselves. */
const PORTAL_ROUTES: Record<string, Portal> = { 'easy-apply': 'linkedin', wellfound: 'wellfound', instahyre: 'instahyre', workatastartup: 'workatastartup', weekday: 'weekday' }

/** The page an application's form was on, when it is on the site signed in to. */
const pageOn = (application: Application, host: string): string | undefined => (application.url.startsWith(`https://${host}/`) ? application.url : undefined)

/** The sign-ins behind one application: the sites the app got into, or the portal it went through. */
export function SignIns({ application, logins }: { application: Application; logins: JobLogin[] }): JSX.Element | null {
  const portal = PORTAL_ROUTES[application.route] ?? portalOf(application.url)
  if (portal) return <Box icon={<UserCircleIcon size={16} />} title={`On ${PORTAL_NAMES[portal]}`} site={`Your own ${PORTAL_NAMES[portal]} sign-in`} />
  if (logins.length === 0) return null
  return (
    <>
      {logins.map(login => (
        <SignIn key={login.id} login={login} url={pageOn(application, login.host)} />
      ))}
    </>
  )
}
