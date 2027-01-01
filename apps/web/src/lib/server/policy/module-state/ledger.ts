/**
 * The module-scope mutable state ledger (SAAS-HOSTING-STACK.md §4.4).
 *
 * Every site `scan.ts` reports must appear here with a category and a reason.
 * A site the scanner finds and this file does not name **fails CI**, and so
 * does an entry naming a site that no longer exists. That is the whole control:
 * adding a singleton to server code becomes a deliberate edit to a reviewed
 * file, and removing one is not allowed to leave a stale justification behind.
 *
 * ## Categories, and which ones the scanner checks rather than believes
 *
 * The cheap way to defeat a ledger is to write the reassuring word next to the
 * dangerous code. Three of the six categories are therefore verified against
 * the source, so the label cannot be wrong on its own:
 *
 * | category | meaning | verified? |
 * | --- | --- | --- |
 * | `workspace-keyed` | partitioned by the active workspace | **yes** — the initializer must be `new WorkspaceKeyedCache` (`factory` sites excepted; see below) |
 * | `workspace-scoped-key` | keyed by something that already identifies one workspace | **yes** — `keyedBy` must name a token that appears in the declaring file |
 * | `refuses-pooled` | only correct single-workspace, and the code refuses to run pooled | **yes** — the declaring file must reference `isPooledTenancy` |
 * | `content-addressed` | the value is a function of the key, so a cross-workspace hit is byte-identical to a recompute | no |
 * | `fleet-wide` | holds only values that are the same for every workspace | no |
 * | `process-lifetime` | a genuine per-process singleton: a latch, a timer, a connection handle | no |
 *
 * `factory` sites are exempt from the `WorkspaceKeyedCache` check because the
 * cache is inside the factory, not at the declaration — `makeStash()` and
 * `createStreamLimiter()` are the two, and both are read by dedicated tests.
 *
 * The three unverified categories are claims a human made, which is why each
 * carries a reason stating the failure that WOULD occur if it were shared. A
 * reason that only says "safe" tells a later reader nothing they can check.
 *
 * ## Adding an entry
 *
 * If the honest category is `process-lifetime`, `fleet-wide` or
 * `content-addressed`, say what a cross-workspace hit would return and why that is
 * the same thing the requesting workspace would have computed. If you cannot write
 * that sentence, the answer is a `WorkspaceKeyedCache`.
 */

export type StateCategory =
  | 'workspace-keyed'
  | 'workspace-scoped-key'
  | 'refuses-pooled'
  | 'content-addressed'
  | 'fleet-wide'
  | 'process-lifetime'

export interface LedgerEntry {
  /** Repo-root-relative, posix. */
  file: string
  /** Declared name, or `globalThis.x` for a global assignment. */
  name: string
  category: StateCategory
  /**
   * For `workspace-scoped-key`: a token that must appear in the declaring file,
   * naming the code that composes the key. Points at the mechanism rather than
   * asserting it exists.
   */
  keyedBy?: string
  /** Another workstream owns the remaining work. Stated, not implied. */
  owner?: string
  /** What would go wrong if this were shared, or why it cannot be. */
  reason: string
}

export const MODULE_STATE_LEDGER: readonly LedgerEntry[] = [
  {
    file: 'apps/web/src/lib/server/domains/ai/structured-chat.ts',
    name: 'fallbackLevels',
    category: 'fleet-wide',
    reason:
      'Maps an AI endpoint (the process-wide OPENAI_BASE_URL plus the model name) to how far structured requests had to fall back from json_schema. The base URL is process config and the model is a per-feature setting, neither is workspace data, and every workspace in the process talks to the same endpoints. A cross-workspace hit returns only "this endpoint and model reject json_schema (or response_format)", which is exactly what the requesting workspace would learn from its own first request; the worst case is one extra fallback request.',
  },
  {
    file: 'apps/web/src/lib/server/db.ts',
    name: 'reportedPoolUseSites',
    category: 'fleet-wide',
    reason:
      'Remembers which source locations (two stack frames) have already logged the "shared db used inside a transaction" warning, so each one logs once per process. It holds code positions, not data: every workspace running that code produces the same frames. A cross-workspace hit only suppresses a repeat of a warning this process already wrote for the same line of code.',
  },
  {
    file: 'apps/web/src/lib/server/functions/read-batch.ts',
    name: 'registeredReads',
    category: 'fleet-wide',
    reason:
      'Maps the query key of each registered read to its query factory, built once from the static BATCHED_READS list. It holds code, not data: every workspace resolves the same keys to the same factories, and each factory runs its own gated server function for the calling workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/files/preview/mupdf.ts',
    name: 'loading',
    category: 'fleet-wide',
    reason:
      'Memoizes the import of the bundled PDF and raster engine (a WebAssembly module), so it initializes once per process. It holds library code, not data: every workspace would load the same module, and each preview opens its own document from its own bytes and frees it.',
  },
  {
    file: 'apps/web/src/lib/shared/intl-calendar.ts',
    name: 'PENDING',
    category: 'fleet-wide',
    reason:
      'CLDR locale and time zone data from the bundled formatjs data modules, held only until the shipped formatter classes register at start. The data ships with the app and is the same for every workspace.',
  },
  {
    file: 'apps/web/src/lib/shared/intl-calendar.ts',
    name: 'SHIPPED',
    category: 'fleet-wide',
    reason:
      'The bundled formatjs formatter classes, registered once at start. They are the same code for every workspace, so a cross-workspace read returns the class any workspace would use.',
  },
  {
    file: 'apps/web/src/lib/shared/intl-calendar.ts',
    name: 'SHIPPED_LANGUAGES',
    category: 'fleet-wide',
    reason:
      'The product languages whose bundled CLDR data has loaded (all of them on the server at start). Which languages format with shipped data is a property of the build, the same for every workspace.',
  },
  {
    file: 'apps/web/src/lib/shared/content-emoji.ts',
    name: 'byChar',
    category: 'fleet-wide',
    reason:
      'Indexes the bundled emoji dataset by character, built once on first lookup. The dataset ships with the app and is the same for every workspace, so a cross-workspace hit returns the emoji any workspace would look up.',
  },
  {
    file: 'apps/web/src/lib/shared/content-emoji.ts',
    name: 'byEmoticon',
    category: 'fleet-wide',
    reason:
      'Indexes the bundled emoji dataset by emoticon, built once on first lookup. The dataset ships with the app and is the same for every workspace, so a cross-workspace hit returns the emoji any workspace would look up.',
  },
  {
    file: 'apps/web/src/lib/server/domains/conversation/conversation.inbound-notifications.ts',
    name: 'active',
    category: 'process-lifetime',
    reason:
      'Counts occupied SMTP slots for inbound notifications in this process. Workspaces share connection capacity, so another workspace can make a sender wait. The count carries no recipient or message data.',
  },
  {
    file: 'apps/web/src/lib/server/domains/conversation/conversation.inbound-notifications.ts',
    name: 'waiting',
    category: 'process-lifetime',
    reason:
      'Queues only the functions that resolve pending slot requests. Releasing a slot wakes the next waiter with no value. Its continuation runs in its original async context and calls its own sender, even when a different workspace releases the slot.',
  },
  {
    file: 'apps/web/src/lib/server/domains/plan-limits/plan-limits.service.ts',
    name: 'evaluating',
    category: 'process-lifetime',
    reason:
      'The AsyncLocalStorage instance marking one plan limits evaluation in progress. evaluate() opens a new store per call and the store holds only `true`, so concurrent workspaces and requests never see each other’s evaluation; the instance holds no value outside those contexts.',
  },
  {
    file: 'apps/web/src/lib/server/domains/assistant/connectors/connector-tokens.ts',
    name: 'callDeadline',
    category: 'process-lifetime',
    reason:
      'The AsyncLocalStorage instance carrying the time by which one connector tool call must have sent its requests. withCallDeadline opens a new store per call and the store holds only that time, so concurrent workspaces and calls never read each other’s deadline; the instance holds no value outside those contexts.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/monitor/probe-limiter.ts',
    name: 'shared',
    category: 'process-lifetime',
    reason:
      'The process-wide uptime probe limiter: in-flight counts and waiters keyed by target host name and address. Sharing it across workspaces is the point, since the cap protects a target from this process as a whole. A cross-workspace hit only makes one probe wait for a slot; it returns no data, and nothing in it names a workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'runtime',
    category: 'process-lifetime',
    reason:
      "The one prober this process runs, started and stopped with the process. It holds shard leases for its source, not for a workspace; each workspace it checks is loaded and written inside that workspace's own scope, and its fence row is in that workspace's database. A cross-workspace hit returns the runtime itself, which names no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'runtimeSourceId',
    category: 'process-lifetime',
    reason:
      'The source the running prober checks for, set and cleared with `runtime`. It names a source (a location), never a workspace; a cross-workspace hit returns that source id, the same for every workspace the prober checks.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.heartbeat.ts',
    name: 'unknownTokens',
    category: 'process-lifetime',
    reason:
      "Counts of heartbeat token lookups that found no monitor, by sender address and by the request's workspaceKey(). It holds no token, monitor or workspace data, only counts. A sender's count is shared across workspaces on purpose: one sender guessing tokens is one guesser wherever it guesses, so a cross-workspace hit only makes it wait sooner.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.inbound-alert.ts',
    name: 'unknownTokens',
    category: 'process-lifetime',
    reason:
      "Counts of inbound alert token lookups that found no monitor, by sender address and by the request's workspaceKey(). It holds no token, monitor or workspace data, only counts. A sender's count is shared across workspaces on purpose: one sender guessing tokens is one guesser wherever it guesses, so a cross-workspace hit only makes it wait sooner.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.push-tokens.ts',
    name: 'pushTokens',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      "This process's set of valid push monitor token hashes, one set per workspace, keyed by the request's workspaceKey() and read only inside that workspace's scope. A cross-workspace hit could only report a token hash of the workspace it was loaded for, which the database lookup that follows still checks against the request's own workspace. Bounded to 5,000 workspaces; only a known token makes a set the most recent or pushes the least recently known one out, so a miss never displaces a kept set.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.heartbeat.ts',
    name: 'recentPings',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      "The per-token ping throttle, for tokens that named a heartbeat monitor. Each key is the request's workspaceKey() joined to the token's hash, so a hit is only ever for the same token in the same workspace, and it holds only a time.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.inbound-alert.ts',
    name: 'budget',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      "The per-token inbound alert rate budget. Each key is the request's workspaceKey() joined to the token's hash, so a hit is only ever for the same token in the same workspace, and it holds only a count and a time.",
  },
  {
    file: 'apps/web/src/lib/server/translation/in-flight.ts',
    name: 'inFlight',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceScopedKey',
    reason:
      'One model call per translation or language detection at a time: a second request for the ' +
      'same one waits for the first. Each key is workspaceScopedKey() of the item and its ' +
      "language, so a hit only ever joins the same workspace's own call, and the entry is removed " +
      'when the call settles.',
  },
  {
    file: 'apps/web/src/lib/server/domains/posts/post-language.detect.ts',
    name: 'detector',
    category: 'process-lifetime',
    reason:
      'A memoized dynamic import() of the language detector and its fixed n-gram database. It ' +
      'holds no workspace data and no configuration; a cross-workspace hit returns the same ' +
      'detector any workspace would load.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.inbound-alert.ts',
    name: 'inFlight',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      "Deliveries for one monitor queued one at a time. Each key is the request's workspaceKey() joined to the monitor id, so a hit only ever waits behind the same monitor's own alert, and it holds only a promise that resolves to nothing.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.uptime-cache.ts',
    name: 'entries',
    category: 'workspace-scoped-key',
    keyedBy: 'currentWorkspaceNamespace',
    reason:
      "Each component's public uptime series, kept for a minute. Each key starts with the request's currentWorkspaceNamespace(), then the window and the component's id and check, so a hit only ever returns the same workspace's own public series. Entries expire after the window and the map is bounded to 10,000.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/prober-coverage.ts',
    name: 'watchTimers',
    category: 'process-lifetime',
    reason:
      'The timers of the watch that warns when no process checks this location. It runs only on a single-database worker, and belongs to the process, not a workspace; a cross-workspace hit returns timer handles, which name no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.ingest-liveness.ts',
    name: 'stampTimer',
    category: 'process-lifetime',
    reason:
      'The timer that stamps this process as accepting heartbeat pings. Liveness belongs to the process (one row per role), not a workspace; a cross-workspace hit returns a timer handle, which names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.ingest-liveness.ts',
    name: 'warnedMissing',
    category: 'process-lifetime',
    reason:
      "A latch so the missing registry liveness table is logged once per process. The table is the registry database's, shared by every workspace; a cross-workspace hit returns a boolean that names no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'indexTimer',
    category: 'process-lifetime',
    reason:
      "The timer that reads the registry database's monitoring index for this process's prober. It belongs to the process, not a workspace; a cross-workspace hit returns the timer handle, which names no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'freshCheckTimer',
    category: 'process-lifetime',
    reason:
      "The timer that answers fresh check requests for this process's prober. It belongs to the process, not a workspace; each workspace's requests are read and answered inside that workspace's own scope. A cross-workspace hit returns the timer handle, which names no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.monitor-words.ts',
    name: 'byLocale',
    category: 'process-lifetime',
    reason:
      "The words a monitor posts, built once per language from the app's own catalogues. Keyed by language, never by workspace, and holding no workspace data; a cross-workspace hit returns the same translated phrases any workspace with that main language gets.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'preflightTimer',
    category: 'process-lifetime',
    reason:
      "The timer that retries the prober's registry preflight at start. Process-level startup state; a cross-workspace hit returns a timer handle, which names no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'generation',
    category: 'process-lifetime',
    reason:
      'A counter bumped by every prober start and stop, so a preflight that lands after a stop starts nothing. A cross-workspace hit returns a number that names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/prober-api.ts',
    name: 'api',
    category: 'process-lifetime',
    reason:
      "The prober HTTP interface's handler, built once per process. It holds the failure budget by caller address, the call budget by source id, and on a pooled deployment the monitoring index (workspace keys and config revisions, the same list the registry database gives every prober). It holds no workspace data; each request opens the scope of the workspace it names. A cross-workspace hit returns the handler, which names no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/prober-local.ts',
    name: 'pooledState',
    category: 'process-lifetime',
    reason:
      "A pooled deployment's prober state: the registry database's lease store and source registry, and the function that opens a workspace's scope. Built once per process and keyed by nothing; a cross-workspace hit returns the same registry-backed stores, which name no workspace.",
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/index.ts',
    name: 'started',
    category: 'process-lifetime',
    reason:
      'Whether this process has started its prober. Process-level; a cross-workspace hit returns a boolean that names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/integrations/sync/transport.ts',
    name: 'evidence',
    category: 'process-lifetime',
    reason:
      'The AsyncLocalStorage instance carries transport evidence for exactly one sync attempt. withSyncTransport creates a new store on every call; concurrent workspaces and attempts cannot read each other’s response counts or failures. No provider data is cached outside that async context.',
  },
  {
    file: 'apps/web/src/lib/server/domains/platform-credentials/platform-credential.service.ts',
    name: '_controlPlaneSource',
    category: 'fleet-wide',
    reason:
      'CloudCredentialSource reads only the process environment populated before startup. Cross-workspace calls return the same centrally managed OAuth application credentials; per-workspace installation tokens remain in workspace databases.',
  },
  {
    file: 'apps/web/src/lib/server/domains/assistant/workspace-semantic-search.ts',
    name: 'vectors',
    category: 'workspace-keyed',
    reason:
      'Query embeddings for workspace search, kept a few minutes so paging reuses one request. ' +
      'A cross-workspace hit would reveal that another workspace searched the same words and ' +
      'skip the embedding request billed to this one.',
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'authConfigVersions',
    category: 'workspace-keyed',
    reason:
      'auth_config_version is a small per-workspace counter, so two workspaces sitting on the same ' +
      'number is routine; compared across workspaces the guard reads "unchanged" and hands back an ' +
      'instance built for someone else.',
  },
  {
    file: 'apps/web/src/lib/server/domains/changelog/changelog-email-version.ts',
    name: 'rendered',
    category: 'workspace-keyed',
    reason:
      "A changelog entry's email body rendered to HTML, by entry, language and the text's last " +
      'change, so a broadcast renders each language once. Keyed per workspace like every content cache.',
  },
  {
    file: 'apps/web/src/lib/server/domains/ai/translate-call.ts',
    name: 'overAllowanceWarned',
    category: 'workspace-keyed',
    reason:
      'Remembers which allowance windows already logged the over-allowance warning, per translation ' +
      'pipeline step. Window start ' +
      'times are shared by every workspace on calendar months, so a cross-workspace hit would ' +
      "silence another workspace's one warning for the period.",
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'authBuilds',
    category: 'workspace-keyed',
    reason:
      'The auth instance build in flight, shared by concurrent cold requests. It resolves to an ' +
      "instance closed over one workspace's database adapter and providers (see authInstances), so " +
      'a caller joining another workspace build would authenticate against the wrong workspace.',
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'authInstances',
    category: 'workspace-keyed',
    reason:
      "A built better-auth instance closes over one workspace's database adapter and its registered " +
      'OAuth/OIDC providers, which are read from that workspace rows. Shared, every workspace ' +
      'authenticates against whichever one built it. Note what this does NOT cover: auth/index.ts ' +
      'reads `config.baseUrl` and `process.env.TRUSTED_ORIGINS`, both process-wide, so partitioning ' +
      'the instance does not make those per-workspace. See the config.ts entry.',
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'magicLinkStash',
    category: 'workspace-keyed',
    reason:
      'makeStash() wraps a WorkspaceKeyedCache. Entries are live sign-in credentials keyed by lowercased ' +
      'email, and an address is not unique across workspaces.',
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'otpStash',
    category: 'workspace-keyed',
    reason:
      'Same shape and same reasoning as magicLinkStash; the OTP half is the one whose asymmetric ' +
      'coverage hid a planted leak from the probe suite.',
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'rateLimitCounters',
    category: 'workspace-keyed',
    reason:
      "Backs better-auth's built-in limiter, whose own store is a module-scope Map keyed by ip+path " +
      'shared across every betterAuth() instance in a process.',
  },
  {
    file: 'apps/web/src/lib/server/auth/resolved-claims-stash.ts',
    name: 'entries',
    category: 'workspace-keyed',
    reason:
      'Keyed by providerId + IdP subject, and neither half is unique across workspaces. Not on the ' +
      '§4.1 list; found by this scanner.',
  },
  {
    file: 'apps/web/src/lib/server/domains/analytics/visitor-hash.ts',
    name: 'cachedSalts',
    category: 'workspace-keyed',
    reason:
      'The daily PII-hashing salt. Shared, the same visitor hashes to the same key in every ' +
      'workspace, which is the cross-site correlation the daily rotation exists to make impossible, ' +
      'reintroduced across workspaces instead of across days.',
  },
  {
    file: 'apps/web/src/lib/server/domains/assistant/assistant.orchestrator.ts',
    name: 'memoizedAssistantPrincipalId',
    category: 'workspace-keyed',
    reason:
      "Written as the author foreign key on every message the assistant sends, so one workspace's id " +
      "memoized process-wide is another workspace's rows pointing at a principal that does not exist " +
      'in its database.',
  },
  {
    file: 'apps/web/src/lib/server/domains/settings/tier-limits.service.ts',
    name: 'cachedLimits',
    category: 'workspace-keyed',
    reason:
      "The billing ceiling. Shared, whichever workspace is read first sets everyone's limits, and " +
      'nothing errors: the wrong number is simply believed.',
  },
  {
    file: 'apps/web/src/lib/server/domains/workflows/workflow.service.ts',
    name: 'hasLiveWorkflowCache',
    category: 'workspace-keyed',
    reason:
      'A shared false makes a workspace with live workflows stop running them: the gate is read ' +
      'before the enqueue, so nothing dispatches, nothing errors, and no run row is written to notice ' +
      'was missing.',
  },
  {
    file: 'apps/web/src/lib/server/domains/workflows/workflow.service.ts',
    name: 'liveAttributeKeysCache',
    category: 'workspace-keyed',
    reason:
      "Attribute keys read out of one workspace's stored workflow graphs. Shared, one workspace's " +
      'vocabulary decides which conversation attributes another re-classifies, spending its AI budget ' +
      'on keys its own workflows never branch on.',
  },
  {
    file: 'apps/web/src/lib/server/encryption.ts',
    name: 'derivedKeys',
    category: 'workspace-keyed',
    owner: 'Piece 18 (saas/workspace-secrets)',
    reason:
      'HKDF keys were keyed by purpose alone. Partitioned by Piece 5; the SECRET_KEY they derive FROM ' +
      'is still one fleet value until per-workspace app-secret resolution lands.',
  },
  {
    file: 'apps/web/src/lib/server/messages/assistant-principal.ts',
    name: 'cachedAssistantPrincipalId',
    category: 'workspace-keyed',
    reason:
      "A principal id is a row in one workspace's database, so a shared memo flags a foreign id as " +
      '"this is the assistant" everywhere else, mislabelling human agents\' turns.',
  },
  {
    file: 'apps/web/src/lib/server/realtime/stream-connection-limit.ts',
    name: 'streamLimiter',
    category: 'workspace-keyed',
    reason:
      'Concurrency gauge. The GLOBAL cap stays shared on purpose (file descriptors are a property of ' +
      'the process), but the per-workspace and per-(workspace, IP) buckets are what stop one workspace ' +
      "consuming the whole budget or one office IP's use of workspace A refusing its streams in " +
      'workspace B.',
  },
  {
    file: 'apps/web/src/lib/server/storage/s3.ts',
    name: 's3Clients',
    category: 'content-addressed',
    owner: 'Piece 18 (saas/workspace-secrets)',
    reason:
      'The S3/R2 client, keyed by the connection parameters it is built from — region, endpoint, ' +
      'path style, and a hash of the credential pair. A cross-workspace hit therefore returns a ' +
      'client constructed from byte-identical arguments to the ones the asking workspace would have ' +
      'passed, which is the only thing an SDK client is: a signer and a connection pool. It was ' +
      'keyed by the active workspace, which sounds stricter and was in fact weaker — a client is not ' +
      'a function of who asked, so a WorkspaceStorage captured under one scope and used under ' +
      "another picked up the LATER scope's client, reaching its own bucket through somebody " +
      "else's endpoint and credentials. The bucket is no longer read from here at all: it is " +
      'captured with the credentials at construction.',
  },
  {
    file: 'apps/web/src/lib/server/storage/s3.ts',
    name: 'preNamespaceHits',
    category: 'refuses-pooled',
    reason:
      'Bare bucket-root key → when its pre-namespace original was last seen present; bounded and LRU-evicted, kept apart from misses so a flood of made-up keys cannot evict it. ' +
      'It decides whether a token-less link is served, so a shared entry would let one ' +
      "workspace's bucket vouch for a key in another workspace's namespace. " +
      'isPreNamespaceObject, its only writer, returns false before touching it under pooled ' +
      'tenancy or inside any workspace scope, so it only ever describes the one bucket a ' +
      "single-workspace process's only workspace owns.",
  },
  {
    file: 'apps/web/src/lib/server/storage/s3.ts',
    name: 'preNamespaceMisses',
    category: 'refuses-pooled',
    reason:
      'Bare bucket-root key → when its pre-namespace original was last seen absent (HEAD 403 or 404); bounded and LRU-evicted, short TTL. ' +
      'It decides whether a token-less link is served, so a shared entry would let one ' +
      "workspace's bucket vouch for a key in another workspace's namespace. " +
      'isPreNamespaceObject, its only writer, returns false before touching it under pooled ' +
      'tenancy or inside any workspace scope, so it only ever describes the one bucket a ' +
      "single-workspace process's only workspace owns.",
  },
  {
    file: 'apps/web/src/lib/server/storage/workspace-scope.ts',
    name: 'workspaceIds',
    category: 'workspace-keyed',
    reason:
      'The resolved storage namespace — `settings.id`, which every object name in the bucket is ' +
      'composed from. Shared, one workspace composes another workspace prefix, and under one ' +
      'fleet bucket that reads another customer objects with no error and no alarm: §3 exactly, ' +
      'on the storage surface. This was a bare module-level binding in the first revision of ' +
      'that file, which is how it reached review unledgered.',
  },
  {
    file: 'apps/web/src/lib/server/sweep-lock.ts',
    name: 'inFlightSweeps',
    category: 'workspace-keyed',
    reason:
      'The in-process reentrancy latch for the long AI sweeps. It was a bare boolean: under a fleet ' +
      'pass the first workspace to start suppresses the sweep for EVERY other workspace for as long ' +
      'as it runs, and the suppression is invisible.',
  },
  {
    file: 'apps/web/src/routes/api/auth/$.ts',
    name: 'registrationAttempts',
    category: 'workspace-keyed',
    reason:
      'The OAuth client registration budget is a per-workspace resource. Shared, one address exhausts ' +
      "every workspace's allowance at once and a legitimate registration is refused because of " +
      'traffic aimed elsewhere.',
  },
  {
    file: 'apps/web/src/lib/server/realtime/pubsub.ts',
    name: 'listeners',
    category: 'workspace-scoped-key',
    keyedBy: 'registryKey',
    reason:
      'Keyed by registryKey(currentWorkspaceNamespace(), channel), captured at subscribe time while the ' +
      'request scope that named the workspace is still open — an SSE stream outlives that scope by ' +
      "minutes. Keyed by the logical channel alone it would hand one workspace's inbox stream " +
      "another workspace's messages on a bus with no authorization layer of its own.",
  },
  {
    file: 'apps/web/src/lib/server/test-data.ts',
    name: 'testOwners',
    category: 'workspace-keyed',
    reason:
      "Which principals are a teammate's test customer, by principal id. The answer is fixed when the " +
      'principal is created, but it is read from one workspace database: shared across workspaces a ' +
      "copied id could answer from the wrong workspace and leak or hide that workspace's test data.",
  },
  {
    file: 'apps/web/src/lib/server/local-cache.ts',
    name: 'localCopies',
    category: 'workspace-keyed',
    reason:
      "Short-lived copies of cached values, chiefly the workspace settings, which hold one workspace's " +
      'auth config, secrets and flags. Shared, one workspace would be served another workspace settings ' +
      'for up to the copy lifetime.',
  },
  {
    file: 'apps/web/src/lib/server/cache.ts',
    name: 'refusedFills',
    category: 'process-lifetime',
    reason:
      'A count of cache fills this process refused, logged so a fill that never lands is visible. It holds no workspace data; shared across workspaces it only sums their refusals in one log field.',
  },
  {
    file: 'apps/web/src/lib/server/local-cache.ts',
    name: 'dropStamps',
    category: 'workspace-keyed',
    reason:
      'Per cache key, when this process last dropped it, so a read that overlapped the drop does not keep its copy. Shared, a drop in one workspace would only make another workspace skip keeping one copy (a cache read, never wrong data); keyed, it does not even do that.',
  },
  {
    file: 'apps/web/src/lib/server/local-cache.ts',
    name: 'lastStamp',
    category: 'process-lifetime',
    reason:
      'The last stamp handed to dropStamps: a plain counter holding no workspace data. Shared across workspaces it only makes stamps unique; no value read from it says anything about a workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/settings/settings.service.ts',
    name: 'derivedFromSettings',
    category: 'workspace-scoped-key',
    keyedBy: 'WorkspaceSettings',
    reason:
      "Keyed by one workspace's cached settings copy, which the workspace-keyed settings cache and " +
      'the request memo hand out only to that workspace, so a lookup can only find values derived ' +
      "from its own row. Shared, one workspace would read another's custom hostnames. It is a " +
      'WeakMap, so an entry goes when its copy does.',
  },
  {
    file: 'apps/web/src/lib/server/mcp/untrusted.ts',
    name: 'itemFacts',
    category: 'workspace-scoped-key',
    keyedBy: 'CallToolResult',
    reason:
      "Keyed by one MCP tool call's result object, which exists only for the request that produced " +
      'it, so a lookup can only ever find facts about its own result. It is a WeakMap, so nothing ' +
      'outlives the result once the response is sent.',
  },
  {
    file: 'apps/web/src/lib/server/domains/settings/settings.after-commit.ts',
    name: 'pending',
    category: 'workspace-scoped-key',
    keyedBy: 'executor',
    reason:
      "Keyed by one settings write's transaction object, which exists only for the request that " +
      'opened it, so a lookup can only find its own write. It is a WeakMap and the entry is removed ' +
      'when run or dropped, so nothing outlives the transaction.',
  },
  {
    file: 'apps/web/src/lib/server/response-hooks.ts',
    name: 'bodyEndHooks',
    category: 'workspace-scoped-key',
    keyedBy: 'response.body',
    reason:
      "Keyed by one response's body stream, an object that exists only for the request that produced " +
      'it, so a lookup can only ever find its own request. It is a WeakMap and the entry is removed ' +
      'when taken, so nothing outlives the response.',
  },
  {
    file: 'apps/web/src/lib/server/middleware/stale-build.ts',
    name: 'loggedStaleIds',
    category: 'fleet-wide',
    reason:
      'Holds server function ids a page from an older build asked for, only so each is logged once ' +
      'per process. An id names code in a build, not workspace data, and the set never changes an ' +
      'answer: a cross-workspace hit only skips a repeat warn line. It is capped and resets when full.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/pool-cache.ts',
    name: 'pools',
    category: 'workspace-scoped-key',
    keyedBy: 'workspace.workspaceKey',
    reason:
      'The per-workspace connection pools. Keyed by workspaceKey, and every checkout re-asserts the settings ' +
      'fingerprint before the pool is handed out (§3).',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/quarantine.ts',
    name: 'quarantined',
    category: 'workspace-scoped-key',
    keyedBy: 'workspace.workspaceKey',
    reason:
      'Workspaces a tier has stopped reconnecting to, keyed by workspaceKey and holding the revision the ' +
      'refusal was seen at. A cross-workspace hit would say one workspace is refused because another is, ' +
      'which the revision check makes impossible: the entry is discarded the moment the record it ' +
      'accuses changes.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/unknown-host-log.ts',
    name: 'recent',
    category: 'fleet-wide',
    reason:
      'When this process last logged a hostname no workspace claims, keyed by that hostname. An entry ' +
      'exists only for a host that resolved to no workspace, so it belongs to none; a shared or stale ' +
      'entry only delays one warning line and never changes the 404 the request gets. Bounded at 1,000 ' +
      'hosts because the Host header is client-chosen.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/activity.ts',
    name: 'lastStampedAt',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'When this process last wrote a workspace\u2019s activity stamp to the control plane, keyed by ' +
      'workspaceKey, so a busy workspace costs one UPDATE per five minutes. A cross-workspace hit would ' +
      'suppress a stamp for the wrong workspace, letting the worker park one that has traffic; the key ' +
      'is the workspaceKey the request scope already resolved, so there is no other key to hit.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/activity.ts',
    name: 'standingWork',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'Workspaces the job worker found idle but holding a pending job or a deadline, keyed by ' +
      'workspaceKey, so a fleet pass in the same process keeps visiting them. Written only by the ' +
      'worker\u2019s refresh from a probe run inside that workspace\u2019s own scope; a wrong entry would ' +
      'keep an idle workspace awake, never park a busy one.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/activity.ts',
    name: 'dormant',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'Workspaces whose job loop this worker has parked, keyed by workspaceKey. Read for the status ' +
      'payload and to skip re-probing an already parked workspace; the decision itself is re-derived ' +
      'every refresh from the registry\u2019s last_active_at, so a stale entry costs at most one refresh ' +
      'interval.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/resolver.ts',
    name: 'byHostname',
    category: 'workspace-scoped-key',
    keyedBy: 'hostname',
    reason:
      'The Host to workspace lookup cache, keyed by hostname. This IS the resolution step, so its key is ' +
      'the workspace discriminator rather than something needing one.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/resolver.ts',
    name: 'byWorkspaceKey',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'The same records keyed by workspace id, for background scopes that already know which workspace they ' +
      'want.',
  },
  {
    file: 'apps/web/src/routes/api/storage/$.ts',
    name: 'proxyCache',
    category: 'workspace-scoped-key',
    keyedBy: 'proxyCacheKey',
    reason:
      "Holds file BYTES keyed by storage key. The bucket is the workspace boundary, so two workspaces' " +
      "keys share this heap the moment one process serves both, and a hit returns the other workspace's " +
      'file with a 200.',
  },
  {
    file: 'apps/web/src/lib/server/db.ts',
    name: 'globalThis.__db',
    category: 'refuses-pooled',
    reason:
      'The single-workspace memoized handle. getDatabase() throws WorkspaceScopeMissingError under pooled ' +
      'workspaces before this is read, so it can only ever hold the one database a single-workspace install ' +
      'has.',
  },
  {
    file: 'apps/web/src/routes/api/health.ready.ts',
    name: 'migrationsKnownUpToDate',
    category: 'refuses-pooled',
    reason:
      'A "migrations are fine" memo that would cache the first workspace it happened to see forever. ' +
      'checkMigrations() returns before reading it under pooled workspaces: fleet readiness stops ' +
      'asserting anything about workspace schemas (§10.5), so the probe cannot go blind during the ' +
      'rolling migration it exists to catch.',
  },
  {
    file: 'apps/web/src/lib/server/domains/analytics/track.service.ts',
    name: 'uaCache',
    category: 'content-addressed',
    reason:
      'Parsed User-Agent keyed by the User-Agent string. A cross-workspace hit returns exactly what the ' +
      'other workspace would have computed.',
  },
  {
    file: 'apps/web/src/lib/server/domains/help-center/help-center-embedding.service.ts',
    name: 'queryEmbeddingCache',
    category: 'content-addressed',
    reason:
      'Keyed by (embedding model, query text). Embeddings are a deterministic function of that pair ' +
      'and the model is env-only (§8), so a cross-workspace hit is byte-identical to a recompute.',
  },
  {
    file: 'apps/web/src/lib/server/policy/permissions.ts',
    name: 'SET_BY_ROLE',
    category: 'content-addressed',
    reason:
      'Role to permission-set memo derived from the static RBAC catalogue. No database read, ' +
      'identical for every workspace.',
  },
  {
    file: 'apps/web/src/lib/shared/theme/theme-css.ts',
    name: 'WRITTEN',
    category: 'content-addressed',
    reason:
      'Up to 32 theme stylesheets this module generated, as a set of their exact text, so reading one back trusts its picked colours. A cross-workspace hit means another workspace has byte-identical generated theme text, which reads back to the same palettes either way.',
  },
  {
    file: 'apps/web/src/lib/server/email/email-locale.ts',
    name: 'locales',
    category: 'content-addressed',
    reason:
      'Email formatters keyed by locale, built from the static message catalogues in the bundle; ' +
      'the same for every workspace.',
  },
  {
    file: 'packages/email/src/i18n.ts',
    name: 'registry',
    category: 'process-lifetime',
    reason:
      'The email templates register their message ids and English at import time; static code, ' +
      'the same for every workspace.',
  },
  {
    file: 'apps/web/src/lib/shared/i18n.ts',
    name: 'messageCache',
    category: 'content-addressed',
    reason: 'Message catalogues keyed by locale, imported from static files in the bundle.',
  },
  {
    file: 'apps/web/src/lib/shared/country.ts',
    name: 'regionNames',
    category: 'content-addressed',
    reason:
      'Intl.DisplayNames instances keyed by locale. Each is a pure function of that locale and ' +
      'the fixed region type, so a cross-workspace hit returns the names the requesting ' +
      'workspace would have built for the same locale.',
  },
  {
    file: 'apps/web/src/lib/shared/utils/date.ts',
    name: 'monthYearFormatters',
    category: 'content-addressed',
    reason:
      'Intl.DateTimeFormat instances keyed by locale. The formatter is a pure function of that ' +
      'locale and the fixed month/year UTC options, so a cross-workspace hit returns the formatter ' +
      'the requesting workspace would have built for the same locale.',
  },
  {
    file: 'apps/web/src/lib/shared/office-hours.ts',
    name: 'zonedFormatterCache',
    category: 'content-addressed',
    reason:
      'Intl.DateTimeFormat instances keyed by IANA timezone. The formatter is a pure function of ' +
      'that timezone and the fixed format options, so it carries nothing about who asked for it.',
  },
  {
    file: 'apps/web/src/routes/api/widget/sdk[.]js.ts',
    name: 'encodedCache',
    category: 'content-addressed',
    reason:
      'Pre-compressed gzip/brotli variants keyed by the response body string itself, which already ' +
      "bakes in the workspace's base URL and widget config.",
  },
  {
    file: 'apps/web/src/lib/server/config.ts',
    name: '_config',
    category: 'process-lifetime',
    reason:
      'The parsed process configuration. NOT fleet-wide, which an earlier version of this entry ' +
      'claimed: the pooled schema refuses exactly one per-workspace variable (DATABASE_URL), while ' +
      'BASE_URL stays REQUIRED and is per-workspace by this branch own registry contract, deriving ' +
      'cookie domain and secure flags, trusted origins, email links and every absolute asset URL. ' +
      'Of the ~56 config.baseUrl readers exactly one consults the workspace record, so on the pooled ' +
      'fleet both workspaces render the same __QUACKBACK_URL__. Host-derived BASE_URL is ' +
      'SAAS-HOSTING-STACK.md section 9 work and is deliberately NOT done here; this entry exists so ' +
      'the gap is written down rather than implied to be closed.',
  },
  {
    file: 'apps/web/src/lib/server/domains/ai/config.ts',
    name: 'openai',
    category: 'fleet-wide',
    reason:
      'Constructed from OPENAI_API_KEY and OPENAI_BASE_URL alone. §8 established the AI key is ' +
      'fleet-wide (the control plane writes one key into every workspace); no workspace value reaches ' +
      'the constructor and no request attaches per-caller headers.',
  },
  {
    file: 'apps/web/src/lib/server/github-star-count.ts',
    name: 'readStarCount',
    category: 'fleet-wide',
    reason:
      "The public repo's star count and its backoff, shown on the star prompt's button. It is the " +
      'same number for every workspace, so a cross-workspace hit returns the right answer.',
  },
  {
    file: 'apps/web/src/lib/server/functions/version.ts',
    name: 'lastFailureAt',
    category: 'fleet-wide',
    reason:
      'Backoff timestamp for the same fleet-wide release check. One fleet runs one image, so the ' +
      'last failure is a fact about this process talking to the releases feed, not about a workspace.',
  },
  {
    file: 'apps/web/src/lib/server/functions/version.ts',
    name: 'versionCache',
    category: 'fleet-wide',
    reason:
      "The running build's own release version, checked against the public releases feed. One fleet " +
      'runs one image.',
  },
  {
    file: 'packages/email/src/index.ts',
    name: 'resendClient',
    category: 'fleet-wide',
    reason:
      'Built from EMAIL_RESEND_API_KEY/RESEND_API_KEY, a process environment value (§8: written ' +
      'fleet-wide into every workspace), and stored beside the key it was built from so a key ' +
      'change rebuilds it. A cross-workspace hit returns the client the requesting workspace ' +
      'would have built from the same key. It fetches inbound bodies by provider id and, when ' +
      'Resend is the outbound provider, sends; every per-message field (From, To, headers) is ' +
      'passed per call, so it holds nothing of any workspace.',
  },
  {
    file: 'packages/email/src/idempotency.ts',
    name: 'scope',
    category: 'process-lifetime',
    reason:
      "The AsyncLocalStorage instance carrying one logical send's idempotency key. " +
      'withEmailIdempotencyKey opens a new store per send (a hook job id, or a fresh uuid around ' +
      "the conversation retry loop), so concurrent workspaces and sends never read each other's " +
      'key, and the instance itself holds no value outside those contexts. Only dispatch reads it, ' +
      'at send time; work armed inside a send that later sends mail of its own would inherit the ' +
      'key, and nothing inside either scope does.',
  },
  {
    file: 'packages/email/src/preview.ts',
    name: 'scope',
    category: 'process-lifetime',
    reason:
      'The AsyncLocalStorage instance marking a send as an email preview or a test send. ' +
      "previewEmail and sendTestEmail open a new store per call, holding only that call's " +
      "rendered email and test address, so concurrent workspaces never read each other's " +
      'store, and the instance holds no value outside those calls. Only the send point reads it.',
  },
  {
    file: 'packages/email/src/ses.ts',
    name: 'cachedClient',
    category: 'fleet-wide',
    reason:
      'Built from EMAIL_SES_ACCESS_KEY_ID/SECRET/REGION. One fleet credential signs for every ' +
      'workspace identity, so the client holds no workspace of its own; a cross-workspace hit ' +
      'returns the same signer either workspace would have built. Holds an HTTP connection pool, ' +
      'which is the reason it is cached rather than rebuilt per send.',
  },
  {
    file: 'packages/email/src/ses.ts',
    name: 'cachedClientKey',
    category: 'fleet-wide',
    reason:
      'Region plus key id of the client cached beside it, so a credential change rebuilds rather ' +
      'than being served stale. Fleet-wide for the same reason the client is, and carries no ' +
      'secret: the key id names a principal, the secret is never part of it.',
  },
  {
    file: 'packages/email/src/ses.ts',
    name: 'sharedLimiter',
    category: 'process-lifetime',
    reason:
      'The per-process SES send pacer: holds only its rate and the monotonic time of the next free ' +
      'send slot. It is shared across workspaces on purpose, because the quota it protects belongs ' +
      'to the one SES credential the whole process sends with, not to any workspace; a per-workspace ' +
      'limiter would let N busy workspaces send at N times the account rate. It carries no ' +
      'workspace data (no recipient, message or key), so a cross-workspace hit can only delay a ' +
      "send behind another workspace's sends by at most the 30s wait cap, never read or alter them.",
  },
  {
    file: 'apps/web/src/lib/server/dns/resolver.ts',
    name: 'resolvers',
    category: 'fleet-wide',
    reason:
      'DNS resolvers keyed by try count, each built from fixed options (two second timeout) and the system ' +
      'nameservers. It holds no answers and no workspace: every lookup is a fresh public DNS ' +
      'query, so a cross-workspace hit asks the same question of the same nameservers that ' +
      'either workspace would have built a resolver to ask.',
  },
  {
    file: 'packages/email/src/ses-identity.ts',
    name: 'cachedClient',
    category: 'fleet-wide',
    reason:
      'Built from EMAIL_SES_IDENTITY_ACCESS_KEY_ID/SECRET and EMAIL_SES_REGION. One fleet ' +
      'credential provisions identities for every workspace, so the client holds no workspace of ' +
      'its own; a cross-workspace hit returns the same signer, against the same region, that ' +
      'either workspace would have built. What a workspace owns about a sending domain is the ' +
      'row and the ownership token in its own database, and neither is in here.',
  },
  {
    file: 'packages/email/src/ses-identity.ts',
    name: 'cachedClientKey',
    category: 'fleet-wide',
    reason:
      'Region plus key id of the client cached beside it, so a rotated credential rebuilds rather ' +
      'than being served stale. Fleet-wide for the same reason the client is, and carries no ' +
      'secret: the key id names a principal, the secret is never part of it.',
  },
  {
    file: 'packages/email/src/powered-by.ts',
    name: 'resolver',
    category: 'process-lifetime',
    reason:
      'Holds a function pointer installed at boot. Each send awaits it, and the function reads ' +
      'live workspace cloud config through the scoped db Proxy, so sharing the pointer is not a ' +
      'cross-workspace cache.',
  },
  {
    file: 'packages/email/src/tenant-hooks.ts',
    name: 'hooks',
    category: 'process-lifetime',
    reason:
      'Holds two function pointers installed at boot. Each send awaits the tenant lookup, which ' +
      'derives the tenant name from getCurrentWorkspace() and reads that workspace row through ' +
      'the scoped db Proxy, so two workspaces in one process get their own tenants. Nothing about ' +
      'a workspace is kept in here.',
  },
  {
    file: 'packages/email/src/branding.ts',
    name: 'resolver',
    category: 'process-lifetime',
    reason:
      'Holds a function pointer installed at boot. Each send awaits it, and the function reads ' +
      'the workspace brand and logo settings through the settings cache, so sharing the pointer is ' +
      'not a cross-workspace cache.',
  },
  {
    file: 'packages/email/src/default-from.ts',
    name: 'resolver',
    category: 'process-lifetime',
    reason:
      'Holds a function pointer installed at boot. Each send calls it synchronously; the ' +
      'function reads getCurrentWorkspace()?.email.from, so two workspaces in one process get ' +
      'different From addresses. Null falls through to EMAIL_FROM, which is the self-host path.',
  },
  {
    file: 'packages/email/src/default-from.ts',
    name: 'shared',
    category: 'process-lifetime',
    reason:
      'Holds a function pointer installed at boot that answers one question about the process: ' +
      'whether it serves many workspaces. The answer is the same for every workspace in it, and ' +
      'nothing about a workspace is kept in here.',
  },
  {
    file: 'packages/email/src/index.ts',
    name: 'smtpTransporter',
    category: 'fleet-wide',
    reason:
      'Built from EMAIL_SMTP_HOST/PORT/USER/PASS. A transport, not an identity, so the client ' +
      'itself is fleet-wide. The per-workspace From is resolved separately: getEmailFrom() ' +
      'consults the default-from resolver, which a pooled process installs to read registry ' +
      'email.from, and self-host keeps EMAIL_FROM.',
  },
  {
    file: 'apps/web/src/lib/server/domains/api/openapi.ts',
    name: 'registeredPaths',
    category: 'process-lifetime',
    reason:
      'OpenAPI path registrations accumulated at import time from static zod schemas. The document is ' +
      'identical for every workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/api/rate-limit.ts',
    name: 'lastEdgeRejectionWarnAt',
    category: 'process-lifetime',
    reason:
      'Timestamp throttling the rejected-edge-address warning to one line a minute. It holds a ' +
      'single number about the PROCESS and no workspace data: the edge secret and trusted origins ' +
      'are process configuration, so a rejection seen in one workspace is the same misconfiguration ' +
      'in every other, and sharing the throttle across workspaces costs at most a minute of ' +
      'suppressed duplicate log lines.',
  },
  {
    file: 'apps/web/src/lib/server/domains/api/rate-limit.ts',
    name: 'lastTrustedHeaderWarnAt',
    category: 'process-lifetime',
    reason:
      'Timestamp throttling the unusable TRUSTED_CLIENT_IP_HEADER warning to one line a minute. It ' +
      'holds a single number about the PROCESS and no workspace data, never the header value: the ' +
      'header name is process configuration and the proxy that fails to set it fronts every ' +
      'workspace alike, so sharing the throttle across workspaces costs at most a minute of ' +
      'suppressed duplicate log lines.',
  },
  {
    file: 'apps/web/src/lib/server/domains/api/rate-limit.ts',
    name: 'warnedForwardedHeaders',
    category: 'process-lifetime',
    reason:
      'Warn-once latch for the missing TRUSTED_PROXY_HOPS setting. It holds a single boolean about the ' +
      'PROCESS and no workspace data: TRUSTED_PROXY_HOPS is process configuration, so the condition ' +
      'it describes has no workspace dimension, and sharing the latch across workspaces costs one ' +
      'suppressed duplicate log line.',
  },
  {
    file: 'apps/web/src/lib/server/domains/api-keys/api-key-authority.ts',
    name: 'reportedCreatorless',
    category: 'process-lifetime',
    reason:
      'A log-once set of API key ids refused for having no recorded creator. Ids are TypeIDs over ' +
      'UUIDs, so there is no cross-workspace collision to have; the only shared effect would be ' +
      'suppressing a duplicate diagnostic. It never decides authority (the empty creator column ' +
      'does), and it grows only with keys whose creator column is empty.',
  },
  {
    file: 'apps/web/src/lib/server/domains/conversation/conversation.email-imap-queue.ts',
    name: 'warnedPooled',
    category: 'process-lifetime',
    reason:
      'Warn-once latch for the pooled IMAP refusal, and the exact analogue of process-role.ts ' +
      'warnedInvalid: what it holds is a fact about the PROCESS, and what sharing it costs is one ' +
      'suppressed duplicate log line. IMAP credentials are read from process.env, so the condition ' +
      'the latch describes has no workspace dimension to get wrong. What the latch is not is the ' +
      'control - the guard it sits inside is. The mailbox is configured once per process while the ' +
      'job queue is per workspace, so without that refusal every workspace loop would poll the SAME ' +
      'mailbox and ingest each message into its own database, giving every workspace a copy of ' +
      "every other workspace's inbound email. Losing the latch prints twice; losing the guard " +
      'around it is the leak.',
  },
  {
    file: 'apps/web/src/lib/server/domains/conversation/routing/routing.registry.ts',
    name: 'STRATEGIES',
    category: 'process-lifetime',
    reason:
      'Routing strategy objects registered at import. Stateless implementations, identical for every ' +
      'workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/platform-credentials/platform-credential.service.ts',
    name: '_dbSource',
    category: 'process-lifetime',
    reason:
      "A stateless strategy object. Its get()/has() read the ACTIVE workspace's " +
      'integration_platform_credentials rows through the db Proxy on every call; it caches nothing.',
  },
  {
    file: 'apps/web/src/lib/server/domains/platform-credentials/platform-credential.service.ts',
    name: '_envSource',
    category: 'process-lifetime',
    reason:
      'The env-backed sibling of the above, equally stateless. Reads process.env at call time, which ' +
      '§8 establishes is fleet-wide for the 24 integrations it governs.',
  },
  {
    file: 'apps/web/src/lib/server/domains/workflows/dispatcher.guards.ts',
    name: 'warnedAudienceWorkflowIds',
    category: 'process-lifetime',
    reason:
      'A log-once set of workflow ids with an unenforceable stored audience. Ids are TypeIDs over ' +
      'UUIDs, so there is no cross-workspace collision to have; the only shared effect would be ' +
      'suppressing a duplicate diagnostic. It grows only when a stored audience is malformed.',
  },
  {
    file: 'apps/web/src/lib/server/events/catalogue/define.ts',
    name: 'registry',
    category: 'process-lifetime',
    reason:
      'Event definitions registered at import from static declarations. Identical for every workspace.',
  },
  {
    file: 'apps/web/src/lib/server/events/registry.ts',
    name: 'builtinHooks',
    category: 'process-lifetime',
    reason:
      'Built-in hook handler implementations. NOT merely registered at import and NOT stateless: ' +
      'registerHook() is an exported mutator and getHook() writes a resolved handler back into the ' +
      'map, so it changes at runtime. The category still holds because the VALUES are ' +
      'workspace-agnostic module functions - every workspace resolves the same handler for the same ' +
      'hook type - but "stateless" was the wrong reason for a right answer.',
  },
  {
    file: 'apps/web/src/lib/server/events/resolvers/index.ts',
    name: 'registered',
    category: 'process-lifetime',
    reason:
      'Register-once latch for the sink resolver registry. The resolvers themselves are stateless ' +
      'implementations.',
  },
  {
    file: 'apps/web/src/lib/server/events/resolvers/registry.ts',
    name: 'resolvers',
    category: 'process-lifetime',
    reason:
      "The registered sink resolver implementations. Stateless; each reads the active workspace's " +
      'database when asked.',
  },
  {
    file: 'apps/web/src/lib/server/functions/bootstrap.ts',
    name: '_initialized',
    category: 'process-lifetime',
    reason:
      'A once-per-process latch gating telemetry startup, and process-lifetime is exactly what it ' +
      'should mean. An earlier version of this entry said the worst shared effect was a missing log ' +
      'line; that was wrong. The latch is fine - the WORK it gated was not, because the timer it ' +
      'arms is scheduled inside a request and AsyncLocalStorage carried that request workspace scope ' +
      'into it, into startTelemetry and into its hourly interval for the life of the pod. ' +
      'withSweepLock fans out only when no scope is active, so the first workspace to render a page ' +
      'owned the fleet telemetry: an hourly claim in ITS database and an unlocked ' +
      'read-modify-write of ITS settings.metadata, the write section 3 names as able to drop the ' +
      'fingerprint stamp. Fixed by detaching with runWithoutLogContext; pinned by ' +
      '__tests__/background-work-armed-in-request.test.ts.',
  },
  {
    file: 'apps/web/src/lib/server/functions/recovery-codes-consume.ts',
    name: 'fakeHashPromise',
    category: 'process-lifetime',
    reason:
      'A scrypt hash of the literal string FAKE-FAKE-FAKE, computed once so the unknown-email branch ' +
      'spends the same cost as the matching one. No workspace value is an input.',
  },
  {
    file: 'apps/web/src/lib/server/process-role.ts',
    name: 'warnedInvalid',
    category: 'process-lifetime',
    reason:
      'Warn-once latch for an invalid QUACKBACK_ROLE, which is a process-level environment variable.',
  },
  {
    file: 'apps/web/src/lib/server/process-role.ts',
    name: 'warnedInvalidProber',
    category: 'process-lifetime',
    reason:
      'Warn-once latch for an invalid QUACKBACK_PROBER, which is a process-level environment variable.',
  },
  {
    file: 'apps/web/src/lib/server/realtime/pubsub.ts',
    name: 'connections',
    category: 'workspace-scoped-key',
    keyedBy: 'currentWorkspaceNamespace',
    reason:
      "One dedicated LISTEN connection per workspace, to that workspace's own database on its DIRECT DSN " +
      '(a pooled DSN registers the LISTEN and delivers nothing — §7.3, measured). A shared handle ' +
      "would put every workspace's realtime traffic on one socket and one database. Deliberately NOT a " +
      'WorkspaceKeyedCache: that class evicts, and evicting here closes a socket out from under live ' +
      'SSE streams. Bounded instead by ref-counted release when a workspace loses its last subscriber.',
  },
  {
    file: 'apps/web/src/lib/server/realtime/inbox-publish.ts',
    name: 'chains',
    category: 'workspace-scoped-key',
    keyedBy: 'currentWorkspaceNamespace',
    reason:
      "The tail of each inbox item's publish chain, so frames for one item leave in call order. " +
      'Keyed by the workspace namespace (taken at call time), the item kind and the id, so two ' +
      'workspaces never share a chain even for equal ids. Deliberately NOT a WorkspaceKeyedCache: ' +
      'evicting a live tail would let the next frame overtake it. Bounded by in-flight publishes: ' +
      'an entry is deleted the moment its tail settles.',
  },
  {
    file: 'apps/web/src/lib/server/realtime/pubsub.ts',
    name: 'opening',
    category: 'workspace-scoped-key',
    keyedBy: 'currentWorkspaceNamespace',
    reason:
      'In-flight connection opens, so N concurrent subscribes for one workspace share one connection ' +
      'instead of racing to open N. Holds a promise for the same key as `connections` and is deleted ' +
      'the moment that promise settles, so it can never outlive the entry it is standing in for.',
  },
  {
    file: 'apps/web/src/lib/server/telemetry/index.ts',
    name: 'started',
    category: 'process-lifetime',
    reason:
      'Once-per-process latch so startTelemetry() from the worker boot path and from bootstrap.ts ' +
      'on the first page cannot arm two hourly intervals. The ping itself is already ' +
      'cross-replica-deduped by withSweepLock; this only stops a second timer in the same process.',
  },
  {
    file: 'apps/web/src/lib/server/upgrade/instance-lease.ts',
    name: 'running',
    category: 'process-lifetime',
    reason:
      "This process's lease on the database: its instance id, the wait before its next renewal and " +
      'the tick in flight. Never started under pooled tenancy (startInstanceLease returns before ' +
      'setting it), so it only ever exists in a single-database process; a cross-workspace hit ' +
      'returns a timer and a random instance id, which name no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/upgrade/startup-gate.ts',
    name: 'gate',
    category: 'process-lifetime',
    reason:
      'Two facts about the process, not about any workspace: whether its first app-floor check has ' +
      'an answer (a promise and a flag, armed only by the single-database instance lease) and ' +
      'whether shutdown has begun. A cross-workspace hit returns a settled promise or a boolean, ' +
      'which name no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/startup.ts',
    name: '_logged',
    category: 'process-lifetime',
    reason: 'Log-once latch. Named explicitly by §4.4 as a genuine process-lifetime case.',
  },
  {
    file: 'apps/web/src/lib/server/startup.ts',
    name: 'emailSettingsInstalled',
    category: 'process-lifetime',
    reason:
      'Once-per-process memo of installing the email resolvers (log sink, default From, SES ' +
      'tenant hooks). It is about this replica, not a workspace: the resolvers it installs read ' +
      'the workspace scope on every send, so it is safe under pooled tenancy.',
  },
  {
    file: 'apps/web/src/lib/server/startup.ts',
    name: '_shutdownWired',
    category: 'process-lifetime',
    reason:
      'Signal-handler-once latch, so a second startup call does not wire a second SIGTERM handler. ' +
      'Named explicitly by §4.4 as a genuine process-lifetime case; shutdown is a process event.',
  },
  {
    file: 'apps/web/src/lib/server/storage/s3.ts',
    name: '_presignerModule',
    category: 'process-lifetime',
    owner: 'Piece 18 (saas/workspace-secrets)',
    reason:
      'A memoized dynamic import() of the presigner module. Carries no configuration and no ' +
      'credential.',
  },
  {
    file: 'apps/web/src/lib/server/storage/s3.ts',
    name: '_s3Module',
    category: 'process-lifetime',
    owner: 'Piece 18 (saas/workspace-secrets)',
    reason:
      'A memoized dynamic import() of the AWS SDK module object. Carries no configuration and no ' +
      'credential.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/pool-cache.ts',
    name: 'stats',
    category: 'process-lifetime',
    reason: 'Eviction and checkout counters for the pool cache. Diagnostics about the process.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/quarantine.ts',
    name: 'lastReportAt',
    category: 'process-lifetime',
    reason:
      'When this process last logged the quarantine heartbeat. A clock for a log line, carrying no ' +
      'workspace data; the worst a wrong value does is repeat or delay one report.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/deadlines.ts',
    name: 'providers',
    category: 'process-lifetime',
    reason:
      'Queue name to deadline function, registered at module load before any workspace scope is open. ' +
      "The functions are pure code; every call runs inside the caller's scope and reads that " +
      "workspace's own database, so the ambient scope supplies the workspace rather than this map.",
  },
  {
    file: 'apps/web/src/lib/server/workspaces/registry.ts',
    name: 'controlRead',
    category: 'fleet-wide',
    reason:
      'When the CONTROL database last answered, and with what. The control database is one shared ' +
      'database for the whole fleet, so this is fleet-wide by construction. It exists so the ' +
      'readiness probe can observe rather than connect: a probe that ran SELECT 1 every few seconds ' +
      'was the client keeping that compute awake.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/pool-cache.ts',
    name: 'sweeper',
    category: 'process-lifetime',
    reason:
      'The idle-eviction interval handle. One timer per process drives eviction across every ' +
      "workspace's pool, which is the intent: eviction is what lets an idle workspace compute suspend.",
  },
  {
    file: 'apps/web/src/lib/server/workspaces/registry.ts',
    name: 'controlSql',
    category: 'process-lifetime',
    reason:
      'The control-plane database connection handle. One control store per fleet by definition.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'current',
    category: 'fleet-wide',
    reason:
      'The fleet directory: every registry record of this process\u2019s fleet, keyed by hostname and by ' +
      'workspace key, swapped whole on each pull. It IS the resolution step for a process with a fleet ' +
      'id, so its keys are the workspace discriminators rather than something needing one; a lookup ' +
      'returns the record the registry holds for that hostname or key, the same answer the ' +
      'single-host registry read would give.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'inFlight',
    category: 'fleet-wide',
    reason:
      'The pull in progress, so a second tick joins it instead of starting another. It resolves to ' +
      'nothing and names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'lastPullFailed',
    category: 'fleet-wide',
    reason:
      'Whether the last pull of the shared control database failed. A fact about the one control ' +
      'database every workspace of the fleet is read from; it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'controlMisconfigured',
    category: 'fleet-wide',
    reason:
      'Whether that failure was one retrying will not fix (authentication, configuration). Read by ' +
      'readiness; a fact about the shared control database, naming no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'lastStaleLogAt',
    category: 'fleet-wide',
    reason:
      'When the stale-directory error was last logged, so it fires at most once a minute. A fact about ' +
      'this process\u2019s one directory; it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/pool-cache.ts',
    name: 'sweepHooks',
    category: 'process-lifetime',
    reason:
      'Callbacks registered once at module load by modules that hold their own per-workspace ' +
      'connections (realtime LISTEN), run after each pool sweep. Code, not data: it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'lastMisconfiguredLogAt',
    category: 'fleet-wide',
    reason:
      'When the misconfigured-pull error was last logged, so it fires at most once a minute. A fact ' +
      'about this process\u2019s one directory; it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'sqlFactory',
    category: 'process-lifetime',
    reason:
      'A test seam that builds the directory\u2019s control-database handle. Null in production; when ' +
      'set it builds the same single fleet-wide handle the driver would.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'timer',
    category: 'process-lifetime',
    reason:
      'The directory refresh interval handle. One loop per process pulls for the whole fleet.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'directorySql',
    category: 'process-lifetime',
    reason:
      'The directory\u2019s own one-connection handle to the control database, kept apart from the ' +
      'request path\u2019s so a slow pull cannot starve it. One control store per fleet by definition.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/prober/prober-status.ts',
    name: 'refusedTables',
    category: 'fleet-wide',
    reason:
      'The registry tables this process\u2019s prober found missing at its last preflight, reported ' +
      'by readiness. A fact about the one registry database; it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.fleet-state.ts',
    name: 'refusedAt',
    category: 'fleet-wide',
    reason:
      'Which per-fleet uptime tables (ingest liveness, breakers) this process found missing in the ' +
      'registry database, and when it last logged so; reported by readiness. A fact about the one ' +
      'registry database and this process\u2019s fleet; it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/status/status.fleet-state-check.ts',
    name: 'timer',
    category: 'process-lifetime',
    reason:
      'The timer that looks for the per-fleet uptime tables each minute. It belongs to the process; ' +
      'a cross-workspace hit returns a timer handle, which names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/directory.ts',
    name: 'firstSeen',
    category: 'fleet-wide',
    reason:
      'When this process\u2019s fleet directory first held each workspace, keyed by workspace key. ' +
      'Every workspace reads its own entry; a cross-workspace hit is a timestamp, the same for ' +
      'whichever workspace asks about that key.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/resolver.ts',
    name: 'clusterCheckInFlight',
    category: 'fleet-wide',
    reason:
      'The one registry listing a cluster count is waiting on, shared by concurrent callers so a ' +
      'burst of probes and wakes lists the registry once. Names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/resolver.ts',
    name: 'clusterCheck',
    category: 'fleet-wide',
    reason:
      'The last count of database clusters the shared registry\u2019s active rows name, with when it ' +
      'was made, reused for 30 seconds by readiness, the prober index and job wakes. A fact about ' +
      'the one registry every workspace is read from; it names no workspace.',
  },
  {
    file: 'apps/web/src/lib/server/fleet/schema-state.ts',
    name: 'controlDbMemo',
    category: 'process-lifetime',
    reason:
      'A drizzle handle wrapped around the connection above, so it inherits its scope exactly: one ' +
      'control store per fleet. It is memoized lazily rather than at module scope because ' +
      'getControlSql() throws when QUACKBACK_CONTROL_DATABASE_URL is unset, and a single-workspace ' +
      'install that will never reconcile a fleet must still be able to import this file.',
  },
  {
    file: 'apps/web/src/lib/server/fleet/schema-floor.ts',
    name: 'floorMemo',
    category: 'fleet-wide',
    reason:
      "This process's own MIN_SCHEMA_VERSION, not any workspace's schema. The value is a pure function " +
      'of process.env.MIN_SCHEMA_VERSION and the journal bundled into this build, both frozen for ' +
      'the life of the process, and the memo is keyed on the raw string it was resolved from — so a ' +
      'cross-workspace hit returns the identical number the requesting workspace would have computed. ' +
      'What it deliberately does NOT hold is the per-workspace answer: assertSchemaFloor() re-reads ' +
      "each workspace's own drizzle.__drizzle_migrations on every pool checkout and memoizes nothing " +
      'about it. Caching that instead would be the §10.5 gate certifying one workspace on the strength ' +
      "of another workspace's ledger.",
  },
  {
    file: 'apps/web/src/lib/shared/i18n.ts',
    name: 'isRtlForced',
    category: 'process-lifetime',
    reason:
      'Memoizes whether ?rtl=1 was set on the page URL. Browser-side debug affordance; on the server ' +
      'it evaluates to false because there is no window.',
  },
  {
    file: 'apps/web/src/lib/server/db.ts',
    name: 'db',
    category: 'workspace-scoped-key',
    keyedBy: 'getScopedDatabase',
    reason:
      'The Proxy that 537 files import. It holds no connection of its own: the get trap calls ' +
      'getDatabase() on every property access, which returns the ACTIVE workspace scope handle and ' +
      'throws under pooled workspaces when there is none. The instance is shared precisely so the ' +
      'resolution behind it does not have to be.',
  },
  {
    file: 'packages/logger/src/context.ts',
    name: 'storage',
    category: 'process-lifetime',
    reason:
      'The AsyncLocalStorage that CARRIES workspace identity, so it is the one instance that must be ' +
      'shared: one store per process is what lets the web app, @quackback/db and @quackback/email ' +
      'read the same request scope. Partitioning it by workspace would be circular, since the store is ' +
      'how the workspace is known. What it holds is per-async-context, never process-global.',
  },
  {
    file: 'apps/web/src/lib/server/markdown-tiptap.ts',
    name: 'manager',
    category: 'process-lifetime',
    reason:
      'A MarkdownManager built once from the static SERVER_EXTENSIONS schema. No workspace value ' +
      'reaches it and parse/serialize retain nothing. Constructing it calls setOptions on the ' +
      'module-global `marked` singleton with compile-time constants, identically for every ' +
      'workspace, which is why the category stands, but "static configuration, no shared effect" ' +
      'would be wrong.',
  },
  {
    file: 'apps/web/src/lib/server/markdown-tokenizers.ts',
    name: 'chargeParse',
    category: 'process-lifetime',
    reason:
      'The counter of the one parse under way. countRereading sets it, runs a parse that is ' +
      'synchronous end to end, and puts back what was there in a finally, so nothing else runs ' +
      'while it is set and no request finds it set. It holds a closure over a number, never content ' +
      'or a workspace value. An await inside that call would break this.',
  },
  {
    file: 'apps/web/src/lib/server/auth/sso-test-callback.ts',
    name: 'SCRIPT_BREAKERS',
    category: 'process-lifetime',
    reason:
      'A global-flagged RegExp, so it carries a mutable lastIndex and is not the value type a bare ' +
      'new RegExp looks like. Safe here only because its single use is String.replace, which resets ' +
      'lastIndex on every call; an .exec() loop over the same instance would interleave across ' +
      'requests. Ledgered rather than exempted so the next use of it is a visible diff.',
  },
  {
    file: 'apps/web/src/lib/shared/workflows/interpolate.ts',
    name: 'TOKEN_PATTERN',
    category: 'process-lifetime',
    reason:
      'The same shape as SCRIPT_BREAKERS: a g-flagged RegExp with a mutable lastIndex, used once ' +
      'through String.replace, which resets it. Holds no workspace value - the pattern is built from a ' +
      'compile-time token grammar.',
  },
  {
    file: 'apps/web/src/lib/server/policy/migration-contract/scan.ts',
    name: 'DROP_COLUMN_CLAUSE',
    category: 'process-lifetime',
    reason:
      'A g-flagged RegExp built with new RegExp, so it is a site for the same reason SCRIPT_BREAKERS ' +
      'is: the global flag gives it a mutable lastIndex, which is state a bare new RegExp does not ' +
      'look like it has. The REASONING is not the same, and the difference is the part worth ' +
      'writing down. SCRIPT_BREAKERS is safe because its only use is String.replace, which resets ' +
      'lastIndex on every call; this one is used through findClauses, which is precisely the ' +
      '.exec() loop that entry names as the shape that would interleave. What makes it safe here is ' +
      'the loop rather than the API: findClauses assigns re.lastIndex = 0 before iterating and runs ' +
      'to exhaustion, and an exec that returns null resets lastIndex to 0 anyway, so the instance is ' +
      'always left where it started. scanMigrationFile is synchronous end to end - no await between ' +
      'the reset and the final iteration - so no second caller can interleave into a half-consumed ' +
      'lastIndex. And its input is migration SQL read from disk by policy tooling: no request, no ' +
      'workspace value, nothing to carry across even if it did. Ledgered rather than exempted so that ' +
      'a second .exec() site, or an await inside that loop, is a visible diff.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'loops',
    category: 'workspace-scoped-key',
    keyedBy: 'workspace.workspaceKey',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'One drain loop per workspace, keyed by workspace id, each pass wrapped in ' +
      'withWorkspaceScopeById(...) so a handler always runs inside the scope of the workspace whose ' +
      'row it claimed. The per-workspace partition IS the design here rather than a retrofit - ' +
      'this is the pooled-safe job worker that replaced the BullMQ workers whose run loops ' +
      'inherited whichever request armed them.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'drainingLoops',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Each workspace waits for its own retired loops before claiming again, so a replacement ' +
      'cannot exceed the queue limit or block a different workspace. Shutdown waits for all drains.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'stats',
    category: 'workspace-scoped-key',
    keyedBy: 'opts.workspaceKey',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Per-workspace loop counters (passes, claimed, succeeded, failed, wake latency) keyed by ' +
      'workspace id, for the readiness and diagnostics surfaces. Shared, one workspace s throughput ' +
      'would be reported as another s, which is the kind of wrong number an operator acts on.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'scheduledWakes',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'The next instant each parked workspace has clock-driven work, as the worker last asked it, ' +
      'so the refresh pass can start that workspace loop when the work falls due. One ' +
      'entry per parked workspace, deleted when the loop wakes or the workspace leaves the active ' +
      'set. Per-process and safe to lose on restart: the dormancy marks are in memory too, so a ' +
      'boot asks every idle workspace again, one at a time on the clock lane. ' +
      'Each replica holds the schedule for the loops it runs, so replicas never need to agree on it. ' +
      'A wrong entry costs one extra probe if it is early, and delays that workspace clock-driven ' +
      'work until the stored instant if it is late.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'clockQuestions',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'A token for the latest question each parked workspace was asked about its clock-driven ' +
      'work, so a slow answer is dropped instead of undoing a later one. Never read for another ' +
      'workspace, removed when the workspace leaves the active set, and safe to lose on restart, ' +
      'when every idle workspace is asked again.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'unansweredProbes',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'Workspaces whose last question about clock-driven work timed out and is still waiting on ' +
      'their own database, so no second one is added behind it. An entry goes when that question ' +
      'ends. Until then only that workspace is treated as having work, which keeps its loop.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'visitLane',
    category: 'process-lifetime',
    reason:
      'The one lane this worker process visits parked workspaces on, made by startJobWorker and ' +
      'dropped by stopJobWorker. One per process is the point: it is what keeps visits to one at a ' +
      'time. Which month each workspace was visited for lives inside the lane, keyed by ' +
      'workspaceKey, and each visit runs inside that workspace\u2019s own scope.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'clockLane',
    category: 'process-lifetime',
    reason:
      'The one lane this worker process asks workspaces it parked unopened on, made by ' +
      'startJobWorker and dropped by stopJobWorker. One per process is the point: it keeps those ' +
      'questions to one at a time. Which workspaces still wait lives inside the lane, keyed by ' +
      'workspaceKey, and each question runs inside that workspace\u2019s own scope.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'running',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Start-once latch for the job worker. Holds a boolean that is a fact about this process, ' +
      'and startJobWorker() returns early on it so a second call cannot double-start the loops.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'refreshTimer',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'The interval handle that re-reads the active workspace list so loops appear and disappear ' +
      'with the fleet. One timer per process by construction; the workspace dimension lives in the ' +
      'loops it maintains, not in the handle.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'storedConfig',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'RunnerConfig captured at startJobWorker so a job-wake can start a parked loop with the same ' +
      'poll/batch/cap numbers. A fact about this process, not a workspace.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'unsubscribeCommit',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Handle for the after-commit start-by-id sink registered from startJobWorker. Cleared on stop ' +
      'so a restarted worker does not double-subscribe.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/worker.ts',
    name: 'loopSetTail',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Promise chain that serializes loops Map mutations (wake vs refresh). Process-local; the ' +
      'workspace key lives in the map entries, not in this tail.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/wake.ts',
    name: 'pending',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Coalesce buffer for Cloud web job-wake POSTs, keyed by workspaceKey. Lives on ROLE=web only; ' +
      'values are ids, not workspace-derived secrets, and flush in 10ms.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/wake.ts',
    name: 'unsubscribe',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason: 'Start-once latch for the HTTP job-wake publisher on ROLE=web.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'handlerMemo',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Job name to handler function, primed by primeJobHandlers() at tier start and deliberately ' +
      'BEFORE any workspace scope is open - a handler module imported under a scope would bind ' +
      'whatever module-scope state its own import graph builds to that workspace. The values are ' +
      'workspace-agnostic module functions, and the priming order is the contract this scanner ' +
      'exists to keep honest: primeJobHandlers() logs an error if it is called inside a scope.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'fleetInFlight',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Slots reserved by claims in flight or held by running jobs, per queue name, across ' +
      'every workspace pool in this process - what fleetConcurrency caps. Being shared ' +
      'across workspaces is its purpose: a ' +
      'per-workspace count would cap nothing a fleet does at once. It holds queue names and ' +
      'counts only, never a payload or a workspace identity, so a cross-workspace read reveals ' +
      'nothing but how busy the process is.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'turns',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Turns in use: how many workspaces run scheduled work at once in this process. Being ' +
      'shared across workspaces is its purpose. A turn holds a count and its expiry timer, never ' +
      'a payload or a workspace identity.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'turnLine',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Job pools waiting for a turn. Shared because the limit is per process. Each pool stays ' +
      'bound to its own workspace, a call only asks it to look for work again, and a closed pool ' +
      'leaves the line.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'turnLoggedAt',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'When the process last logged that scheduled work is waiting for a turn, so the line is ' +
      'logged at most once a minute. A timestamp only.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'recall',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'The one timer that calls the line again while turns are free. Holds a timer handle only.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/runner.ts',
    name: 'cronCache',
    category: 'content-addressed',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Parsed cron expressions and their slot spread windows, keyed by the pattern string. ' +
      'Both are pure functions of that string, so a cross-workspace hit returns exactly what the ' +
      'requesting workspace would have computed - and the patterns are compile-time constants in ' +
      'jobs/definitions.ts anyway. The per-workspace offset is derived from the spread key at ' +
      'call time and is never cached here.',
  },
  {
    file: 'apps/web/src/lib/server/jobs/job-queue.ts',
    name: 'workerIdMemo',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'This process s identity for locked_by, composed once from hostname, pid and a random ' +
      'suffix. Identifying the PROCESS is exactly what it is for: a per-workspace worker id would ' +
      'make the lease column unable to answer "which replica holds this row".',
  },
  {
    file: 'apps/web/src/lib/server/jobs/definitions.ts',
    name: 'overrides',
    category: 'process-lifetime',
    owner: 'Piece 6 (saas/queue-lease)',
    reason:
      'Test seam holding a replacement job-definition list, null in production so jobDefinitions() ' +
      'returns the compile-time JOB_DEFINITIONS constant. Deliberately a whole-list swap rather ' +
      'than a merge, so a test cannot accidentally run the real sweeps alongside its own.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/workspace-secrets.ts',
    name: 'cache',
    category: 'workspace-scoped-key',
    keyedBy: 'workspace.workspaceKey',
    owner: 'Piece 18 (saas/workspace-secrets)',
    reason:
      'Resolved per-workspace SECRET_KEY and object-storage credentials, keyed by workspace id and ' +
      'refreshed on the same cadence as the pool it hangs off. This is the singleton whose ' +
      'absence made storage non-functional under pooling and left the encryption boundary as ' +
      'one HKDF info string rather than one key; shared, it would be the whole boundary.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/workspace-secrets.ts',
    name: 'injected',
    category: 'process-lifetime',
    owner: 'Piece 18 (saas/workspace-secrets)',
    reason:
      'The installed custodian resolver, not a credential: a function the deployment plugs in ' +
      'once, which is then called per workspace. Setting it clears the cache above, so a swapped ' +
      'custodian cannot serve secrets the previous one resolved.',
  },
  {
    file: 'apps/web/src/lib/server/events/event-dispatch-queue.ts',
    name: 'convertedWorkspaces',
    category: 'workspace-scoped-key',
    keyedBy: 'workspaceKey',
    reason:
      'Workspaces this process has already converted leftover relay-owned events for. Keyed by ' +
      'workspaceKey so a hit for the wrong key would only skip a one-shot convert, not mix rows. ' +
      'A capped batch leaves the key unmarked so the next pass continues.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/after-commit.ts',
    name: 'frames',
    category: 'process-lifetime',
    reason:
      'AsyncLocalStorage that CARRIES the pending workspace-key set for the open transaction. ' +
      'One store per process is required so db.transaction wrapping and enqueueJob see the same ' +
      'frame. What it holds is per-async-context, never a cross-workspace value: each frame is ' +
      'a Set of workspace keys recorded during that transaction.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/after-commit.ts',
    name: 'holds',
    category: 'process-lifetime',
    reason:
      'AsyncLocalStorage that marks code whose durable work does not ring the scheduler. What it ' +
      'holds is one open/closed flag per async context, closed when the code it was made for ' +
      'settles, never a workspace value.',
  },
  {
    file: 'apps/web/src/lib/server/workspaces/after-commit.ts',
    name: 'sinks',
    category: 'process-lifetime',
    reason:
      'The process-level list of after-commit listeners (the job scheduler). Not workspace data: ' +
      'each sink is a function this replica registered at start. A second workspace hitting the ' +
      'same list is the point — one scheduler serves every workspace.',
  },
  {
    file: 'apps/web/src/lib/server/domains/channels/registry.ts',
    name: 'ADAPTERS',
    category: 'process-lifetime',
    reason:
      'Process-wide channel adapter table, keyed by channel id. The same adapter implementation ' +
      'serves every workspace; a cross-workspace hit returns the same code module, not another ' +
      "workspace's data.",
  },
  {
    file: 'apps/web/src/lib/server/domains/channels/github-deliver.ts',
    name: 'postedThisInvocation',
    category: 'workspace-scoped-key',
    keyedBy: 'conversationId',
    reason:
      'A one-tick latch so notify fan-out posts one GitHub comment per message. Keyed by ' +
      'conversationId:messageId TypeIDs, which name one conversation in one workspace. A ' +
      "cross-workspace hit cannot skip another workspace's send because those ids do not collide, " +
      'and the entry is deleted at the next macrotask so it does not persist across requests.',
  },
  {
    file: 'apps/web/src/lib/shared/channels/registry.ts',
    name: 'DESCRIPTORS',
    category: 'process-lifetime',
    reason:
      'Process-wide channel descriptor table, keyed by channel id. Descriptors are compile-time ' +
      'product metadata, identical for every workspace.',
  },
  {
    file: 'apps/web/src/lib/server/email/email-log.sink.ts',
    name: 'registered',
    category: 'process-lifetime',
    reason:
      'Once-per-process latch that the email log sink has been installed. It is a boolean about ' +
      'this replica, not about a workspace.',
  },
  {
    file: 'apps/web/src/lib/server/email/sns-signature.ts',
    name: 'certCache',
    category: 'content-addressed',
    reason:
      'SNS signing cert PEM keyed by the certificate URL. A cross-workspace hit returns the same ' +
      'bytes the requesting workspace would have fetched.',
  },
  {
    file: 'apps/web/src/integrations/slack/server/agent/turns.ts',
    name: 'inflight',
    category: 'workspace-scoped-key',
    keyedBy: 'slackInflightTurnKey',
    reason:
      'AbortControllers for in-flight Slack turns, keyed by Slack team, channel and thread. A Slack ' +
      'team is bound to one workspace install, so a cross-workspace hit misses (different team id) ' +
      'rather than cancelling another tenant’s turn.',
  },
  {
    file: 'packages/email/src/index.ts',
    name: 'emailPurposeGate',
    category: 'process-lifetime',
    reason:
      'Holds a function pointer installed at boot. Each switchable send awaits it, and the ' +
      'function reads the email switches from the active workspace settings, so sharing the ' +
      'pointer is not a cross-workspace cache.',
  },
  {
    file: 'packages/email/src/index.ts',
    name: 'emailLogSink',
    category: 'process-lifetime',
    reason:
      'The installed email-log callback for this process. apps/web plugs it in once; every ' +
      'workspace uses the same function, which then writes through the active workspace scope.',
  },
  {
    file: 'apps/web/src/lib/server/domains/user-attributes/user-attribute.service.ts',
    name: 'service',
    category: 'process-lifetime',
    reason:
      'A stateless closure bundle from createAttributeDefinitionService. Every method reads and ' +
      'writes the ACTIVE workspace\u2019s user_attribute_definitions rows through the db proxy on ' +
      'each call; it caches nothing, so a cross-workspace hit cannot return another tenant\u2019s data.',
  },
  {
    file: 'apps/web/src/lib/server/domains/company-attributes/company-attribute.service.ts',
    name: 'service',
    category: 'process-lifetime',
    reason:
      'A stateless closure bundle from createAttributeDefinitionService. Every method reads and ' +
      'writes the ACTIVE workspace\u2019s company_attribute_definitions rows through the db proxy ' +
      'on each call; it caches nothing, so a cross-workspace hit cannot return another tenant\u2019s data.',
  },
  {
    file: 'apps/web/src/lib/server/auth/provider-trust.ts',
    name: 'reportedObservations',
    category: 'workspace-scoped-key',
    keyedBy: 'row.id',
    reason:
      'The last connection-test state this process logged for each untested identity provider, ' +
      'keyed by the provider row id (a random uuid, unique across workspaces) and holding only ' +
      'that row’s two test timestamps, so an auth rebuild does not repeat the same info line. ' +
      'One entry per row, dropped once the provider is trusted, so it is bounded by the number ' +
      'of untested providers across the fleet. It holds no workspace data and gates nothing but ' +
      'a log line: a wrong hit would drop one informational line, never change which providers ' +
      'are trusted.',
  },
  {
    file: 'apps/web/src/lib/server/auth/index.ts',
    name: 'pendingClientScopeReconciles',
    category: 'workspace-keyed',
    reason:
      'Whether this workspace has an MCP client scope reconcile to retry, and when it last tried. ' +
      'A cross-workspace hit would retry the update against the wrong workspace, or skip the ' +
      'retry a workspace still needs.',
  },
  {
    file: 'apps/web/src/lib/server/backfills/batched.ts',
    name: 'backfillState',
    category: 'workspace-keyed',
    reason:
      'The registry this process last saw every startup backfill done for, per workspace. A ' +
      'cross-workspace hit would shut the startup-backfill schedule for a workspace whose ' +
      'backfills have not finished.',
  },
  {
    file: 'apps/web/src/lib/server/backfills/upgrade-done.ts',
    name: 'notedBuild',
    category: 'workspace-keyed',
    reason:
      'The build whose upgrade work this process has noted done, per workspace. A cross-workspace ' +
      'hit would drop the one "upgrade work done" line for a workspace that has not logged it.',
  },
  {
    file: 'apps/web/src/lib/server/backfills/batched.ts',
    name: 'overrides',
    category: 'process-lifetime',
    reason:
      'Test seam holding a replacement backfill registry, null in production so ' +
      'registeredBackfills() returns the compile-time BATCHED_BACKFILLS constant. Holds no ' +
      'workspace value.',
  },
  {
    file: 'apps/web/src/lib/server/backfills/deferred-indexes.ts',
    name: 'overrides',
    category: 'process-lifetime',
    reason:
      'Test seam holding a replacement background index list, null in production so ' +
      'deferredIndexSpecs() returns the compile-time DEFERRED_INDEX_SPECS constant. Holds no ' +
      'workspace value.',
  },
  {
    file: 'apps/web/src/lib/server/backfills/deferred-indexes.ts',
    name: 'indexPassState',
    category: 'workspace-keyed',
    reason:
      "What this worker process knows about one workspace's background indexes: whether it has " +
      'made its first pass (which is how a restart retries a stopped build), which stopped builds ' +
      'it has warned about, and the list it last saw fully built. A cross-workspace hit would skip ' +
      'a restart retry, drop a warning, or shut the build schedule for a workspace whose indexes ' +
      'are still missing.',
  },
  {
    file: 'apps/web/src/lib/server/database-unavailable.ts',
    name: 'storage',
    category: 'process-lifetime',
    reason:
      'The AsyncLocalStorage instance noting, for one request, that a failure inside it said the ' +
      'database was not there. trackDatabaseAvailability opens a new store per request holding a ' +
      "single boolean, so concurrent workspaces and requests never read each other's flag, and the " +
      'instance holds no value outside those contexts. A shared flag would turn an unrelated ' +
      "request's 500 into a 503.",
  },
]
