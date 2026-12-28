// The part of Settings about the agent's own browser.
import { useState } from 'react'
import { api } from '../api.ts'
import { Button } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { ErrorText, Section, useAction } from './page.tsx'

export function Browsing() {
  const { error, run } = useAction()
  const [state, setState] = useState<'' | 'busy' | 'done'>('')
  const clear = async () => {
    const body = 'You will be signed out of every website in it, and its open pages close.'
    if (!(await ask({ title: 'Clear browsing data?', body, action: 'Clear', danger: true }))) return
    setState('busy')
    setState((await run(api('browser/clear', {}))) ? 'done' : '')
  }
  return (
    <Section title="Browser of the AI">
      <p className="note">
        When you sign in to a website there, you stay signed in, and the AI can use that website in later chats. Clear
        the browsing data to sign out everywhere. Your normal browser is a separate one and stays as it is.
      </p>
      <Button disabled={state === 'busy'} onClick={clear}>
        {state === 'busy' ? 'Clearing' : 'Clear browsing data'}
      </Button>
      {state === 'done' && (
        <p className="note" role="status">
          The browsing data is gone.
        </p>
      )}
      <ErrorText text={error} />
    </Section>
  )
}
