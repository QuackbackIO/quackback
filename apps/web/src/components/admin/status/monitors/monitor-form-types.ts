import type { ReactNode } from 'react'
import type { MonitorFormError, MonitorFormValues } from './monitor-model'

export interface MonitorFields {
  values: MonitorFormValues
  set: <K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) => void
  errorFor: (field: MonitorFormError['field']) => MonitorFormError | undefined
  fieldError: (field: MonitorFormError['field']) => ReactNode
}

export interface MonitorGroupOption {
  id: string
  name: string
  shareIncident?: boolean
}
