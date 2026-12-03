import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

const shared = resolve(__dirname, 'src/shared');

/**
 * Production CSP: nothing but the app's own files, and no network at all
 * (`connect-src 'none'`). Inline style *attributes* are allowed because the
 * virtualised queue table positions rows with them.
 */
const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Dev CSP: same shape, relaxed only as far as Vite's dev server and HMR need. */
const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' ws://localhost:* http://localhost:*",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'file-utilities:csp',
    transformIndexHtml(html, ctx) {
      return html.replace('__CSP__', ctx.server ? DEV_CSP : PROD_CSP);
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    // A sandboxed preload cannot `require` node_modules, so bundle everything
    // into one file. It only imports `electron` and type-free constants anyway.
    build: { externalizeDeps: false },
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(__dirname, 'src/renderer/src'),
      },
    },
    plugins: [react(), tailwindcss(), cspPlugin()],
  },
});
