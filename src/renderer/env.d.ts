/// <reference types="vite/client" />
import type { OmniConvertAPI } from '@shared/types'

declare global {
  interface Window {
    api: OmniConvertAPI
  }
}

export {}
