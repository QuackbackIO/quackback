import { createServerFn } from '@tanstack/react-start'

/** The status banner on the messenger home, for the widget's own caller. */
export const widgetGetStatusBannerFn = createServerFn({ method: 'GET' }).handler(async () => {
  const { getOptionalWidgetAuth } = await import('../widget-auth')
  const { runGetWidgetStatusBanner } = await import('../status')
  return runGetWidgetStatusBanner(await getOptionalWidgetAuth())
})
