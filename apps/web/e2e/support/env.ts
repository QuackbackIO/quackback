/**
 * The support suite's environment: `support.env`, then any `E2E_SUPPORT_<KEY>`
 * override from the shell, then the values derived from those (URLs built from
 * ports, the stand-ins' certificate paths).
 *
 * One function so the app server, the stand-ins, the helper scripts and the
 * test workers all read the same values.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** Absolute path of the committed env file. */
export const SUPPORT_ENV_FILE = resolve(here, 'support.env')

/** Where run-time files live (certificate, stored sessions). Gitignored. */
export const SUPPORT_RUN_DIR = resolve(here, '../.auth/support')

/** The name the webhook sink answers on. Must be a `*.localhost` name. */
export const WEBHOOK_SINK_HOSTNAME = 'webhook-sink.localhost'

/** The name the OIDC provider fake answers on. Must be a `*.localhost` name. */
export const OIDC_FAKE_HOSTNAME = 'oidc-fake.localhost'

export const OIDC_ADMISSION_FIXTURE = {
  providerId: 'oidc_e2eadmission',
  claim: 'portal_access',
  segmentId: 'segment_01h0000000e008000000000001',
}

/**
 * The name the monitor fake target answers on, and every name under it
 * (`h1.monitor-target.localhost`). Must be a `*.localhost` name.
 */
export const MONITOR_TARGET_HOSTNAME = 'monitor-target.localhost'

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}

export interface SupportEnv {
  /** Everything the app server process gets (plus PATH and HOME). */
  app: Record<string, string>
  baseUrl: string
  port: number
  databaseUrl: string
  fakeAiUrl: string
  fakeAiPort: number
  sinkPort: number
  sinkControlPort: number
  sinkControlUrl: string
  /** The https origin webhooks are pointed at, e.g. https://webhook-sink.localhost:4011 */
  sinkOrigin: string
  /** The webhook sink's and OIDC provider fake's certificate. */
  sinkCertPath: string
  sinkKeyPath: string
  /** The provider fake (Slack, Discord, Linear, GitHub, Jira): http on loopback. */
  providerFakePort: number
  providerFakeUrl: string
  /** The OIDC provider fake's https origin, e.g. https://oidc-fake.localhost:4014 */
  oidcFakePort: number
  oidcFakeOrigin: string
  oidcFakeControlPort: number
  oidcFakeControlUrl: string
  mailpitApiUrl: string
  /** The monitor fake target: http and https on every name under MONITOR_TARGET_HOSTNAME. */
  monitorTargetHttpPort: number
  monitorTargetHttpsPort: number
  monitorTargetControlPort: number
  monitorTargetControlUrl: string
  /** The monitor fake target's TCP listener (Port monitors) and DNS stub (DNS monitors). */
  monitorTargetTcpPort: number
  monitorDnsPort: number
  /** The CA that signs every https stand-in's certificate; NODE_EXTRA_CA_CERTS points at it. */
  caCertPath: string
  caKeyPath: string
}

export function supportEnv(shell: NodeJS.ProcessEnv = process.env): SupportEnv {
  const file = parseEnvFile(readFileSync(SUPPORT_ENV_FILE, 'utf8'))
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(file)) {
    values[key] = shell[`E2E_SUPPORT_${key}`] ?? value
  }

  const port = Number(values.PORT)
  const fakeAiPort = Number(values.E2E_FAKE_AI_PORT)
  const sinkPort = Number(values.E2E_WEBHOOK_SINK_PORT)
  const sinkControlPort = Number(values.E2E_WEBHOOK_SINK_CONTROL_PORT)
  const providerFakePort = Number(values.E2E_PROVIDER_FAKE_PORT)
  const oidcFakePort = Number(values.E2E_OIDC_FAKE_PORT)
  const oidcFakeControlPort = Number(values.E2E_OIDC_FAKE_CONTROL_PORT)
  const monitorTargetHttpPort = Number(values.E2E_MONITOR_TARGET_HTTP_PORT)
  const monitorTargetHttpsPort = Number(values.E2E_MONITOR_TARGET_HTTPS_PORT)
  const monitorTargetControlPort = Number(values.E2E_MONITOR_TARGET_CONTROL_PORT)
  const monitorTargetTcpPort = Number(values.E2E_MONITOR_TARGET_TCP_PORT)
  const providerFakeUrl = `http://127.0.0.1:${providerFakePort}`
  const baseUrl = `http://acme.localhost:${port}`
  // One certificate for every https stand-in (it names each of them).
  const sinkCertPath = resolve(SUPPORT_RUN_DIR, 'stand-ins-cert.pem')
  const sinkKeyPath = resolve(SUPPORT_RUN_DIR, 'stand-ins-key.pem')
  const caCertPath = resolve(SUPPORT_RUN_DIR, 'stand-ins-ca-cert.pem')

  const app: Record<string, string> = {
    ...values,
    BASE_URL: baseUrl,
    OPENAI_BASE_URL: `http://127.0.0.1:${fakeAiPort}/v1`,
    E2E_WEBHOOK_SINK_HOST: `${WEBHOOK_SINK_HOSTNAME}:${sinkPort}`,
    // Provider requests (integrations) go to the provider fake, and identity
    // providers may live on the OIDC fake; both only behind the harness gate.
    E2E_PROVIDER_FAKE_URL: providerFakeUrl,
    E2E_OIDC_FAKE_HOST: `${OIDC_FAKE_HOSTNAME}:${oidcFakePort}`,
    ...(shell.E2E_SUPPORT_ISOLATED === '1'
      ? {
          OIDC_SEGMENT_ADMISSION_PROVIDER_ID: OIDC_ADMISSION_FIXTURE.providerId,
          OIDC_SEGMENT_ADMISSION_CLAIM: OIDC_ADMISSION_FIXTURE.claim,
          OIDC_SEGMENT_ADMISSION_SEGMENT_ID: OIDC_ADMISSION_FIXTURE.segmentId,
        }
      : {}),
    // Uptime probes may reach the monitor fake target on loopback, only
    // behind the harness gate.
    E2E_MONITOR_TARGETS: [monitorTargetHttpPort, monitorTargetHttpsPort, monitorTargetTcpPort]
      .map((p) => `${MONITOR_TARGET_HOSTNAME}:${p}`)
      .join(','),
    // The app trusts the stand-ins' certificates this way and no other:
    // certificate checks stay on.
    NODE_EXTRA_CA_CERTS: caCertPath,
  }

  return {
    app,
    baseUrl,
    port,
    databaseUrl: values.DATABASE_URL,
    fakeAiUrl: `http://127.0.0.1:${fakeAiPort}`,
    fakeAiPort,
    sinkPort,
    sinkControlPort,
    sinkControlUrl: `http://127.0.0.1:${sinkControlPort}`,
    sinkOrigin: `https://${WEBHOOK_SINK_HOSTNAME}:${sinkPort}`,
    sinkCertPath,
    sinkKeyPath,
    providerFakePort,
    providerFakeUrl,
    oidcFakePort,
    oidcFakeOrigin: `https://${OIDC_FAKE_HOSTNAME}:${oidcFakePort}`,
    oidcFakeControlPort,
    oidcFakeControlUrl: `http://127.0.0.1:${oidcFakeControlPort}`,
    mailpitApiUrl: values.MAILPIT_API_URL,
    monitorTargetHttpPort,
    monitorTargetHttpsPort,
    monitorTargetControlPort,
    monitorTargetControlUrl: `http://127.0.0.1:${monitorTargetControlPort}`,
    monitorTargetTcpPort,
    monitorDnsPort: Number(values.E2E_MONITOR_DNS_PORT),
    caCertPath,
    caKeyPath: resolve(SUPPORT_RUN_DIR, 'stand-ins-ca-key.pem'),
  }
}
