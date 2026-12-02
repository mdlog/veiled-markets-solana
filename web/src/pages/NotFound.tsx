import { Link } from 'react-router-dom'
import { Page } from '@/components/AppShell'
import { Button, Veil } from '@/components/primitives'

export default function NotFound() {
  return (
    <Page className="flex flex-col items-start gap-6 py-16">
      <Veil label="Nothing here" className="h-8 min-w-[12rem]" />
      <h1 className="font-serif text-display-lg text-ivory">This page is not on the record.</h1>
      <p className="text-body text-text">The address may be mistyped, or the page moved.</p>
      <div className="flex gap-2">
        <Button asChild variant="primary"><Link to="/markets">Markets</Link></Button>
        <Button asChild variant="ghost"><Link to="/">Home</Link></Button>
      </div>
    </Page>
  )
}
