// Loaded by the isolated HTTP server *after* offline.mjs. Only the exact
// synthetic GitHub and Discord reads below are handled. All other off-host fetches fail.
if (
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.BASE_URL ?? '') ||
  !/^\/qb_cli_test_[a-f0-9]{12}_(?:gateread[a-z]+|opverified)$/.test(
    new URL(process.env.DATABASE_URL).pathname
  )
)
  throw Error('The tracker fixture requires the disposable local read suite.')
const localFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const verified = new URL(process.env.DATABASE_URL).pathname.endsWith('_opverified')
  if (verified && url.origin === 'https://discord.com') {
    const req = new Request(input, init)
    if (req.method !== 'GET' || req.headers.get('authorization') !== 'Bot synthetic-only')
      throw Error('Unexpected chat request')
    switch (url.pathname) {
      case '/api/v10/channels/2020':
        return Response.json({ id: '2020', name: 'feedback', type: 0, guild_id: '1010' })
      case '/api/v10/users/@me':
        return Response.json({ id: '1005' })
      case '/api/v10/guilds/1010/roles':
        return Response.json([{ id: '1010', permissions: '19456' }])
      case '/api/v10/guilds/1010/members/1005':
        return Response.json({ roles: [] })
      case '/api/v10/guilds/1010/channels':
        return Response.json([
          { id: '2020', type: 0, name: 'feedback', position: 1 },
          { id: '2021', type: 2, name: 'voice', position: 2 },
          {
            id: '2022',
            type: 0,
            name: 'announcements',
            position: 3,
            permission_overwrites: [{ id: '1010', type: 0, deny: '2048', allow: '0' }],
          },
        ])
    }
    throw Error('Unexpected channel endpoint')
  }
  if (url.origin !== 'https://api.github.com') return localFetch(input, init)
  const request = new Request(input, init)
  if (request.method !== 'GET' || request.headers.get('authorization') !== 'Bearer synthetic-only')
    throw Error('Unexpected tracker request')
  const match = {
    repository_url: 'https://api.github.com/repos/org/repo',
    html_url: 'https://github.com/org/repo/issues/23',
    number: 23,
    title: 'Example issue',
    body: 'private-endpoint',
  }
  // Linking a result verifies the item again in the selected repository.
  if (url.pathname === '/repos/org/repo/issues/23' && !url.search)
    return Response.json({
      ...match,
      state: 'open',
      updated_at: '2025-01-01T12:00:00Z',
      assignee: null,
    })
  if (url.pathname === '/user/repos')
    return Response.json([
      { id: 47, full_name: 'org/repo', private: true },
      ...(verified ? [{ id: 48, full_name: 'org/support', private: true }] : []),
    ])
  if (
    url.pathname === '/search/issues' &&
    url.searchParams.get('q') === 'repo:org/repo is:issue in:title "example"'
  ) {
    return Response.json({
      total_count: 3,
      incomplete_results: false,
      items: [
        match,
        {
          ...match,
          repository_url: 'https://api.github.com/repos/elsewhere/repo',
          html_url: 'https://github.com/elsewhere/repo/issues/24',
          number: 24,
          title: 'Foreign repo',
        },
        {
          ...match,
          html_url: 'https://github.com/org/repo/pull/25',
          number: 25,
          title: 'Pull request',
          pull_request: { url: 'https://api.github.com/repos/org/repo/pulls/25' },
        },
      ],
    })
  }
  throw Error('Unexpected tracker endpoint')
}, localFetch)
