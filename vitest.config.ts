import { dirname, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * electron-vite turns `import file from './x.ttf?asset'` into the path of a
 * copy shipped with the build. Under test, the path of the file itself.
 */
function assetPaths(): Plugin {
  const prefix = '\0asset:';
  return {
    name: 'file-utilities:asset-paths',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!id.endsWith('?asset') || !importer) return null;
      return prefix + resolve(dirname(importer), id.slice(0, -'?asset'.length));
    },
    load(id) {
      return id.startsWith(prefix)
        ? `export default ${JSON.stringify(id.slice(prefix.length))};`
        : null;
    },
  };
}

export default defineConfig({
  plugins: [assetPaths()],
  resolve: {
    alias: { '@shared': resolve(__dirname, 'src/shared') },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
