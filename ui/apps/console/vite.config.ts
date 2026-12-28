import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import stylex from '@stylexjs/unplugin';

function fromRoot(relPath: string): string {
  return decodeURIComponent(new URL(relPath, import.meta.url).pathname).replace(
    /^\/([A-Za-z]:)/,
    '$1',
  );
}

const rootDir = fromRoot('../..');

const aliases = {
  '@zenvora/styles/tokens.stylex': fromRoot('../../packages/styles/src/tokens.stylex.ts'),
  '@zenvora/styles/themes.stylex': fromRoot('../../packages/styles/src/themes.stylex.ts'),
  '@zenvora/design-system': fromRoot('../../packages/design-system/src/index.ts'),
  '@zenvora/metric-kit': fromRoot('../../packages/metric-kit/src/index.ts'),
  '@zenvora/shell': fromRoot('../../packages/shell/src/index.ts'),
  '@zenvora/mfe-metrics': fromRoot('../../packages/mfe-metrics/src/index.ts'),
  '@zenvora/mfe-hosts': fromRoot('../../packages/mfe-hosts/src/index.ts'),
  '@zenvora/mfe-logs': fromRoot('../../packages/mfe-logs/src/index.ts'),
  '@zenvora/mfe-traces': fromRoot('../../packages/mfe-traces/src/index.ts'),
  '@zenvora/mfe-alerts': fromRoot('../../packages/mfe-alerts/src/index.ts'),
  '@zenvora/mfe-incidents': fromRoot('../../packages/mfe-incidents/src/index.ts'),
  '@zenvora/mfe-topology': fromRoot('../../packages/mfe-topology/src/index.ts'),
  '@zenvora/mfe-admin': fromRoot('../../packages/mfe-admin/src/index.ts'),
  '@zenvora/mfe-connections': fromRoot('../../packages/mfe-connections/src/index.ts'),
  '@zenvora/mfe-overview': fromRoot('../../packages/mfe-overview/src/index.ts'),
  '@zenvora/mfe-dashboards': fromRoot('../../packages/mfe-dashboards/src/index.ts'),
  '@zenvora/mfe-service-health': fromRoot('../../packages/mfe-service-health/src/index.ts'),
  '@zenvora/mfe-storage': fromRoot('../../packages/mfe-storage/src/index.ts'),
};

export default defineConfig(({ mode }) => {
  const isTest = mode === 'test';
  return {
    plugins: [
      stylex.vite({
        devMode: isTest ? 'off' : 'full',
        aliases,
        unstable_moduleResolution: {
          type: 'commonJS',
          rootDir,
        },
      }),
      react(),
    ],
    resolve: {
      alias: aliases,
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('@babylonjs/core')) return 'vendor-babylon';
            if (id.includes('echarts')) return 'vendor-echarts';
            if (id.includes('cytoscape')) return 'vendor-cytoscape';
            if (id.includes('@tanstack/')) return 'vendor-tanstack';
            if (
              id.includes('node_modules/react') ||
              id.includes('node_modules/react-dom') ||
              id.includes('node_modules/react-router')
            ) {
              return 'vendor-react';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      fs: {
        allow: [rootDir],
      },
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      },
    },
    test: {
      root: rootDir,
      environment: 'jsdom',
      globals: true,
      setupFiles: [fromRoot('../../packages/shell/src/vitest.setup.ts')],
      include: ['packages/**/*.test.{ts,tsx}'],
    },
  };
});
