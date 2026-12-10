import { describe, expect, it } from 'vitest'
import { render } from '@react-email/components'
import { StatusIncidentPublishedEmail } from '../templates/status-incident-published'
import { StatusMaintenanceScheduledEmail } from '../templates/status-maintenance-scheduled'
import {
  StatusIncidentUpdateEmail,
  statusUpdateEmailSubject,
} from '../templates/status-incident-update'

const incident = {
  workspaceName: 'Acme',
  incidentTitle: 'API errors',
  impact: 'major' as const,
  statusLabel: 'Investigating',
  affectedComponents: [{ name: 'API', status: 'Partial outage' }],
  incidentUrl: 'https://acme.example.com/status/status_incident_1',
  unsubscribeUrl: 'https://acme.example.com/unsubscribe?token=t',
}

describe('StatusIncidentPublishedEmail', () => {
  it('keeps the line breaks the update was written with', async () => {
    const html = await render(
      <StatusIncidentPublishedEmail
        {...incident}
        body={'We are seeing errors.\nA fix is rolling out.\r\nNext update in 30 minutes.'}
      />
    )
    expect(html).toMatch(/We are seeing errors\.<br\s*\/?>A fix is rolling out\.<br\s*\/?>Next/)
  })

  it('escapes markup in the body instead of rendering it', async () => {
    const html = await render(
      <StatusIncidentPublishedEmail {...incident} body={'<img src=x onerror=alert(1)>\nhello'} />
    )
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toMatch(/<br\s*\/?>hello/)
  })
})

const maintenance = {
  workspaceName: 'Acme',
  maintenanceTitle: 'Database upgrade',
  startLabel: 'October 12, 2026 at 02:00 UTC',
  endLabel: 'October 12, 2026 at 04:00 UTC',
  affectedComponents: ['API'],
  incidentUrl: 'https://acme.example.com/status/status_incident_2',
  unsubscribeUrl: 'https://acme.example.com/unsubscribe?token=t',
}

describe('StatusMaintenanceScheduledEmail', () => {
  it('keeps the line breaks the description was written with', async () => {
    const html = await render(
      <StatusMaintenanceScheduledEmail
        {...maintenance}
        body={'Writes pause briefly.\nReads stay up.'}
      />
    )
    expect(html).toMatch(/Writes pause briefly\.<br\s*\/?>Reads stay up\./)
  })
})

const update = {
  workspaceName: 'Acme',
  incidentTitle: 'API errors',
  impact: 'major' as const,
  affectedComponents: [{ name: 'API', status: 'Operational' }],
  incidentUrl: 'https://acme.example.com/status/status_incident_1',
  unsubscribeUrl: 'https://acme.example.com/unsubscribe?token=t',
}

describe('StatusIncidentUpdateEmail', () => {
  it('says the incident is resolved, with the update and the services as they stand', async () => {
    const html = await render(
      <StatusIncidentUpdateEmail
        {...update}
        kind="resolved"
        statusLabel="Resolved"
        body={'Fixed.\nThanks for waiting.'}
      />
    )
    expect(html).toContain('Incident resolved')
    expect(html).toContain('Acme has resolved this incident.')
    expect(html).toMatch(/Fixed\.<br\s*\/?>Thanks for waiting\./)
    expect(html).toMatch(/API(<!-- -->)?:<\/strong> (<!-- -->)?Operational/)
    expect(html).not.toContain('Major impact')
    expect(html).toContain('https://acme.example.com/status/status_incident_1')
  })

  it('names the impact and the new status on any other update', async () => {
    const html = await render(
      <StatusIncidentUpdateEmail {...update} kind="update" statusLabel="Identified" body="Found." />
    )
    expect(html).toContain('Status update')
    expect(html).toContain('Acme posted an update on its status page.')
    expect(html).toMatch(/Major impact.*Identified/s)
  })

  it('labels a maintenance update as maintenance', async () => {
    const html = await render(
      <StatusIncidentUpdateEmail
        {...update}
        impact="maintenance"
        kind="update"
        statusLabel="Completed"
        body="Done."
      />
    )
    expect(html).toMatch(/Maintenance.*Completed/s)
  })

  it('links the incident while the status page shows it', async () => {
    const email = (
      <StatusIncidentUpdateEmail {...update} kind="update" statusLabel="Identified" body="Found." />
    )
    const html = await render(email)
    const text = await render(email, { plainText: true })
    expect(html).toContain('View live status')
    expect(html).toContain('href="https://acme.example.com/status/status_incident_1"')
    expect(text).toContain('https://acme.example.com/status/status_incident_1')
  })

  it('offers no link to an incident the page no longer shows, and keeps the rest', async () => {
    const email = (
      <StatusIncidentUpdateEmail
        {...update}
        incidentUrl={null}
        kind="resolved"
        statusLabel="Resolved"
        body="Fixed."
      />
    )
    const html = await render(email)
    const text = await render(email, { plainText: true })
    for (const part of [html, text]) {
      expect(part).not.toContain('View live status')
      expect(part).not.toContain('/status/status_incident_1')
      expect(part).toContain('Fixed.')
      // The way out still works.
      expect(part).toContain('https://acme.example.com/unsubscribe?token=t')
    }
    expect(html).toContain('Incident resolved')
    expect(html).toContain('Acme has resolved this incident.')
  })

  it('does not say an update was posted on the status page when the page no longer shows it', async () => {
    const email = (
      <StatusIncidentUpdateEmail
        {...update}
        incidentUrl={null}
        kind="update"
        statusLabel="Identified"
        body="Found."
      />
    )
    for (const part of [await render(email), await render(email, { plainText: true })]) {
      expect(part).not.toContain('on its status page')
      expect(part).toContain('Found.')
    }
  })

  it('has a subject for each copy', () => {
    expect(statusUpdateEmailSubject('resolved', 'API errors')).toBe('Resolved: API errors')
    expect(statusUpdateEmailSubject('update', 'API errors')).toBe('Update: API errors')
  })
})

describe('status email wording', () => {
  const emails = {
    incident: () => <StatusIncidentPublishedEmail {...incident} body="We are seeing errors." />,
    maintenance: () => <StatusMaintenanceScheduledEmail {...maintenance} body="Writes pause." />,
    update: () => (
      <StatusIncidentUpdateEmail {...update} kind="resolved" statusLabel="Resolved" body="Fixed." />
    ),
  }

  for (const [name, email] of Object.entries(emails)) {
    it(`speaks of services, as the status page does (${name})`, async () => {
      const html = await render(email())
      expect(html).toContain('Affected services')
      expect(html).not.toContain('Affected components')
    })

    it(`offers to unsubscribe from status updates, not from a post (${name})`, async () => {
      const html = await render(email())
      expect(html).toMatch(
        /<a[^>]*href="https:\/\/acme\.example\.com\/unsubscribe\?token=t"[^>]*>Unsubscribe from status updates<\/a>/
      )
      expect(html).not.toContain('Unsubscribe from this post')
    })
  }
})
