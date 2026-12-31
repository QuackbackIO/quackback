/**
 * The https stand-ins' certificates, made with openssl (present on CI runners
 * and developer machines) and signed by one certificate authority of the
 * suite's own:
 *
 * - the webhook sink and the OIDC provider fake share one certificate (one
 *   name each), made once per checkout;
 * - the monitor fake target gets one per host name, so a test can choose how
 *   many days its certificate has left (`issueCertificate`).
 *
 * The app trusts the CA, and only it, through NODE_EXTRA_CA_CERTS, so
 * certificate checks stay on. Generated rather than committed so no private
 * key lives in the repo.
 */
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { OIDC_FAKE_HOSTNAME, WEBHOOK_SINK_HOSTNAME, type SupportEnv } from '../env'

export interface StandInCa {
  certPath: string
  keyPath: string
}

const SINK_CERT_DAYS = 365

/** Write beside the final path, then rename, so a reader never sees half a file. */
function writeAtomically(path: string, contents: string): void {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, contents)
  renameSync(tmp, path)
}

function ensureCa(ca: StandInCa): void {
  if (existsSync(ca.certPath) && existsSync(ca.keyPath)) return
  mkdirSync(dirname(ca.certPath), { recursive: true })
  const tmpCert = `${ca.certPath}.${process.pid}.tmp`
  const tmpKey = `${ca.keyPath}.${process.pid}.tmp`
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      tmpKey,
      '-out',
      tmpCert,
      '-days',
      '3650',
      '-subj',
      '/CN=Acme e2e stand-ins CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
    ],
    { stdio: 'pipe' }
  )
  renameSync(tmpKey, ca.keyPath)
  renameSync(tmpCert, ca.certPath)
}

function signedBy(certPath: string, ca: StandInCa): boolean {
  try {
    execFileSync('openssl', ['verify', '-CAfile', ca.certPath, certPath], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

/**
 * The CA, and the webhook sink's and OIDC fake's certificate signed by it.
 * Idempotent; run before the app or any https stand-in starts. A sink
 * certificate from before the CA (self-signed) is replaced.
 */
export function ensureStandInCertificates(env: SupportEnv): void {
  const ca = { certPath: env.caCertPath, keyPath: env.caKeyPath }
  ensureCa(ca)
  if (existsSync(env.sinkCertPath) && existsSync(env.sinkKeyPath)) {
    if (signedBy(env.sinkCertPath, ca)) return
  }
  const issued = issueCertificate([WEBHOOK_SINK_HOSTNAME, OIDC_FAKE_HOSTNAME], SINK_CERT_DAYS, ca)
  writeAtomically(env.sinkKeyPath, issued.key)
  writeAtomically(env.sinkCertPath, issued.cert)
}

/** A certificate for `names` signed by the stand-ins' CA, valid for `days` days from now. */
export function issueCertificate(
  names: readonly string[],
  days: number,
  ca: StandInCa
): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'stand-in-cert-'))
  try {
    const key = join(dir, 'key.pem')
    const csr = join(dir, 'req.csr')
    const cert = join(dir, 'cert.pem')
    const ext = join(dir, 'ext.cnf')
    writeFileSync(
      ext,
      `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}\nbasicConstraints=CA:FALSE\n`
    )
    execFileSync(
      'openssl',
      [
        'req',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        csr,
        '-subj',
        `/CN=${names[0]}`,
      ],
      { stdio: 'pipe' }
    )
    execFileSync(
      'openssl',
      [
        'x509',
        '-req',
        '-in',
        csr,
        '-CA',
        ca.certPath,
        '-CAkey',
        ca.keyPath,
        '-CAcreateserial',
        '-CAserial',
        join(dir, 'ca.srl'),
        '-out',
        cert,
        '-days',
        String(days),
        '-extfile',
        ext,
      ],
      { stdio: 'pipe' }
    )
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
