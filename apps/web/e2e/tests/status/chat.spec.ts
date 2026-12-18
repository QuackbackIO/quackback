/**
 * Status events in chat: a posted incident is one plain message in each
 * connected chat integration's channel.
 *
 * Journeys: STA-M-02.
 *
 * Slack and Discord answer from the provider fake (support/fake-provider-client.ts).
 * The integration rows are shared by the workspace, and a channel mapped to
 * status events hears every test's incidents, so each test has its own
 * channel and reads only that channel's messages that name its own incident.
 */
import { test, expect } from '../../support/fixtures'
import { callServerFn, personApi } from '../../support/server-fns'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { createIncident, createService, deleteMadeIncidents } from '../../product/status'

test(
  'STA-M-02 a posted incident sends one plain message to each connected chat integration',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const admin = await personApi(playwright, 'admin')
    const slack = await connectIntegration(request, { type: 'slack' })
    const discord = await connectIntegration(request, {
      type: 'discord',
      config: { guildId: 'G0FAKE', guildName: 'Fake' },
    })
    const slackChannel = `C${marker
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase()
      .slice(-20)}`
    const discordChannel = String(Date.now())
    const channels = [
      { integrationId: slack.integrationId, channelId: slackChannel },
      { integrationId: discord.integrationId, channelId: discordChannel },
    ]
    // The channel lookups (when the channel is added, and before each
    // message) answer: a text channel in the connected server.
    await fakeProvider.script({
      marker: `/channels/${discordChannel}`,
      host: 'discord.com',
      json: { id: discordChannel, guild_id: 'G0FAKE', type: 0 },
    })
    try {
      for (const channel of channels) {
        const added = await callServerFn(admin, 'addNotificationChannelFn', {
          ...channel,
          events: ['status.incident_created'],
        })
        expect(added.ok, added.error).toBe(true)
      }
      const svc = await createService(admin, `${marker} Checkout`)
      const title = `${marker} checkout is slow`
      await createIncident(admin, { title, services: [[svc.id, 'major_outage']] })

      // Only this channel's copy of this test's incident: the channel hears
      // other tests' incidents while it is mapped, and other channels this one.
      const slackPosts = () =>
        fakeProvider
          .requests({ contains: slackChannel, host: 'slack.com' })
          .then((calls) => calls.filter((c) => c.text.includes(title)))
      await expect.poll(async () => (await slackPosts()).length).toBe(1)
      const [slackCall] = await slackPosts()
      expect(slackCall.path).toBe('/api/chat.postMessage')
      expect((slackCall.json as { channel: string; text: string }).channel).toBe(slackChannel)
      expect((slackCall.json as { text: string }).text).toBe(`New incident: ${title}`)

      const posts = () =>
        fakeProvider
          .requests({ contains: marker, host: 'discord.com' })
          .then((calls) => calls.filter((c) => c.method === 'POST'))
      await expect.poll(async () => (await posts()).length).toBe(1)
      const [discordCall] = await posts()
      expect(discordCall.path).toBe(`/api/v10/channels/${discordChannel}/messages`)

      // One message each, not one per service or per retry.
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      expect(await slackPosts()).toHaveLength(1)
      expect(await posts()).toHaveLength(1)
    } finally {
      for (const channel of channels) {
        await callServerFn(admin, 'removeNotificationChannelFn', channel)
      }
      await deleteMadeIncidents(admin)
      await admin.dispose()
    }
  }
)
