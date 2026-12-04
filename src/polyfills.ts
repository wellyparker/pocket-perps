// Buffer polyfill MUST load before any ESM import of Solana libs
// (ESM imports are hoisted, so this file is imported first in main.tsx).
import { Buffer } from 'buffer';

if (typeof globalThis.Buffer === 'undefined') {
  (globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
}
if (typeof (globalThis as unknown as { global: unknown }).global === 'undefined') {
  (globalThis as unknown as { global: typeof globalThis }).global = globalThis;
}
