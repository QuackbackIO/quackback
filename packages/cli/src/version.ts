import pkg from '../package.json'

declare const __CLI_COMMIT__: string

export const buildInfo = {
  version: pkg.version,
  commit: typeof __CLI_COMMIT__ === 'undefined' ? 'unknown' : __CLI_COMMIT__,
}
export const versionLabel = `${buildInfo.version} (${buildInfo.commit})`
