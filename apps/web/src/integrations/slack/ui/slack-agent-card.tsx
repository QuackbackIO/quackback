import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { getSlackAgentSettingsFn, setSlackAssistantEnabledFn } from '../server/agent/settings'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { errorText } from '@/lib/client/error-text'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

const WORDS = {
  title: {
    id: 'admin.integrationProviders.slack.agent.title',
    defaultMessage: 'AI assistant in Slack',
  },
  description: {
    id: 'admin.integrationProviders.slack.agent.description',
    defaultMessage:
      'Mention @Quackback in a thread, DM it, or use /quackback. Team members can ask questions and approve proposed feedback or tickets.',
  },
  needsPermission: {
    id: 'admin.integrationProviders.slack.agent.needsPermission',
    defaultMessage: 'An administrator with AI settings permission can enable this.',
  },
  routing: {
    id: 'admin.integrationProviders.slack.agent.routing',
    defaultMessage: 'Routing: {state}',
  },
  routingRegistered: {
    id: 'admin.integrationProviders.slack.agent.routingRegistered',
    defaultMessage: 'registered ✓',
  },
  routingUnavailable: {
    id: 'admin.integrationProviders.slack.agent.routingUnavailable',
    defaultMessage: 'could not be checked',
  },
  routingMissing: {
    id: 'admin.integrationProviders.slack.agent.routingMissing',
    defaultMessage: 'not registered. Reconnect Slack',
  },
  scopesGranted: {
    id: 'admin.integrationProviders.slack.agent.scopesGranted',
    defaultMessage: 'Assistant permissions granted ✓',
  },
  loadFailed: {
    id: 'admin.integrationProviders.slack.agent.loadFailed',
    defaultMessage: 'Failed to load assistant settings. Please try again.',
  },
} satisfies Record<string, MessageDescriptor>

export function SlackAgentCard() {
  const intl = useIntl()
  const allowed = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['slack-agent-settings'],
    queryFn: () => getSlackAgentSettingsFn(),
    enabled: allowed,
  })
  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      setSlackAssistantEnabledFn({ data: { expectedRevision: query.data!.revision, enabled } }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['slack-agent-settings'] }),
        client.invalidateQueries({ queryKey: ['assistant', 'settings'] }),
        client.invalidateQueries({ queryKey: ['admin', 'integrations', 'slack'] }),
      ])
    },
  })
  return (
    <section id="ai-assistant" className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="slack-assistant-toggle" className="font-medium">
          {intl.formatMessage(WORDS.title)}
        </Label>
        <Switch
          id="slack-assistant-toggle"
          checked={query.data?.enabled ?? false}
          disabled={
            !allowed ||
            !query.data ||
            save.isPending ||
            (!query.data.enabled && (!query.data.active || query.data.missingScopes.length > 0))
          }
          onCheckedChange={(value) => save.mutate(value)}
        />
      </div>
      <p className="text-sm text-muted-foreground">{intl.formatMessage(WORDS.description)}</p>
      {!allowed && (
        <p className="text-sm text-muted-foreground">{intl.formatMessage(WORDS.needsPermission)}</p>
      )}
      {query.data && query.data.routing !== 'direct' && (
        <p className="text-xs text-muted-foreground">
          {intl.formatMessage(WORDS.routing, {
            state: intl.formatMessage(
              query.data.routing === 'registered'
                ? WORDS.routingRegistered
                : query.data.routing === 'unavailable'
                  ? WORDS.routingUnavailable
                  : WORDS.routingMissing
            ),
          })}
        </p>
      )}
      {query.data && query.data.missingScopes.length === 0 && (
        <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.scopesGranted)}</p>
      )}
      {(query.error || save.error) && (
        <p role="alert" className="text-sm text-destructive">
          {save.error
            ? errorText(save.error, intl.formatMessage(PROVIDER_WORDS.saveFailed))
            : errorText(query.error, intl.formatMessage(WORDS.loadFailed))}
        </p>
      )}
    </section>
  )
}
