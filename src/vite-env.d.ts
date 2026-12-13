/// <reference types="vite/client" />

declare module 'virtual:proxy-key' {
  import type { ObfuscatedKeyPayload } from './utils/keyObfuscation';
  export const OBFUSCATED_PROXY_KEY: ObfuscatedKeyPayload;
}

declare module 'virtual:app-version' {
  export const APP_VERSION: string;
  export const APP_COMMIT_SHA: string;
  export const APP_BUILT_AT: string;
}
