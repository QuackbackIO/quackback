import { channelDestination } from '@/lib/server/integrations/destination'
import type { IntegrationDefinition } from '@/lib/server/integrations/types'
import { listTrelloBoards, listTrelloLists } from '@/integrations/trello/server/boards'
import { fetchTrelloStatuses } from '@/integrations/trello/server/statuses'
import { trelloHook } from '@/integrations/trello/server/hook'
import { getTrelloOAuthUrl, exchangeTrelloCode } from '@/integrations/trello/server/oauth'
import { trelloCatalog } from '@/integrations/trello/server/catalog'
import { trelloInboundHandler } from '@/integrations/trello/server/inbound'
import {
  registerTrelloWebhook,
  deleteTrelloWebhook,
} from '@/integrations/trello/server/webhook-registration'
import { ValidationError } from '@/lib/shared/errors'

export const trelloIntegration: IntegrationDefinition = {
  id: 'trello',
  destination: channelDestination(['boardId']),
  catalog: trelloCatalog,
  oauth: {
    callbackMode: 'fragment',
    stateType: 'trello_oauth',
    buildAuthUrl: getTrelloOAuthUrl,
    exchangeCode: exchangeTrelloCode,
  },
  hook: trelloHook,
  inbound: trelloInboundHandler,
  linkedItems: true,
  webhookRegistration: {
    register: async ({ accessToken, config, callbackUrl }) => {
      const boardId = typeof config.boardId === 'string' ? config.boardId : ''
      if (!boardId) throw new ValidationError('INTEGRATION_TARGET_REQUIRED', 'Choose a board first')
      const apiKey = config.apiKey as string
      const externalWebhookId = await registerTrelloWebhook(
        apiKey,
        accessToken,
        boardId,
        callbackUrl
      )
      return { externalWebhookId }
    },
    unregister: async ({ accessToken, config, externalWebhookId }) =>
      deleteTrelloWebhook(config.apiKey as string, accessToken, externalWebhookId),
  },
  listExternalStatuses: fetchTrelloStatuses,
  destinations: {
    board: {
      label: 'Board',
      list: async ({ accessToken, config }) => {
        const apiKey = config.apiKey as string
        return listTrelloBoards(apiKey, accessToken)
      },
    },
    list: {
      label: 'List',
      childOf: 'board',
      list: async ({ accessToken, config, parentId }) => {
        if (!parentId) return []
        const apiKey = config.apiKey as string
        return listTrelloLists(apiKey, accessToken, parentId)
      },
    },
  },
  platformCredentials: [
    {
      key: 'clientId',
      label: 'API Key',
      sensitive: false,
      helpUrl: 'https://trello.com/power-ups/admin',
    },
    {
      key: 'clientSecret',
      label: 'API Secret',
      sensitive: true,
      helpUrl: 'https://trello.com/power-ups/admin',
    },
  ],
}
