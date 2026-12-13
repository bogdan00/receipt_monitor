/// <reference types="vite/client" />

declare module 'virtual:proxy-key' {
  import type { ObfuscatedKeyPayload } from './utils/keyObfuscation';
  export const OBFUSCATED_PROXY_KEY: ObfuscatedKeyPayload;
}
