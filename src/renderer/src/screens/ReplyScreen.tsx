import type { JSX } from 'react'

import { api } from '../lib/api'
import { useData } from '../lib/data'
import { ErrorNote, Loading, Page } from '../ui/common'
import { ReplyBox } from './job/ReplyBox'

/** An answer about no job in the tracker, such as to a recruiter who only asked whether you are looking. */
export function ReplyScreen({ id }: { id: number }): JSX.Element {
  const found = useData(() => api.replies.get(id), [id], ['jobs', 'routine'])
  const crumbs = [{ label: 'Home', to: '/' }]
  if (found.error) return <Page title="Reply" crumbs={crumbs}><ErrorNote text={found.error} /></Page>
  if (!found.data) return <Page title="Reply" crumbs={crumbs}>{found.isLoading ? <Loading /> : <span className="nx:typography-body-default">Sent or dismissed.</span>}</Page>
  const { reply, conversation } = found.data
  return (
    <Page title={reply.name} crumbs={crumbs} narrow>
      <ReplyBox key={reply.id} reply={reply} conversation={conversation} />
    </Page>
  )
}
