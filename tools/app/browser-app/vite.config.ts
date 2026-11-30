import legacy from '@vitejs/plugin-legacy';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

function readAppMeta() {
  const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };
  let changelog: string;
  try {
    changelog = readFileSync(resolve(import.meta.dirname, '../CHANGELOG.md'), 'utf8').trim();
  } catch {
    changelog = '';
  }
  const versionMatch = changelog.match(/^##\s+\[([^\]]+)\]/m);
  const version = versionMatch?.[1] || pkg.version || '0.1.0';
  let commit: string;
  try {
    commit = execSync('git rev-parse --short HEAD', { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    commit = 'dev';
  }
  return { version, commit, changelog };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const firebaseAuthDomain = env.VITE_FIREBASE_AUTH_DOMAIN;
  const { version, commit, changelog } = readAppMeta();

  return {
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __APP_COMMIT__: JSON.stringify(commit),
      __APP_CHANGELOG__: JSON.stringify(changelog),
    },
    plugins: [
      react(),
      legacy(),
      {
        name: 'clear-cache-endpoint',
        configureServer(server) {
          server.middlewares.use('/__clear-cache', (req, res) => {
            res.setHeader('Clear-Site-Data', '"cache"');
            res.setHeader('Cache-Control', 'no-store');
            if (req.headers.accept?.includes('text/html')) {
              res.statusCode = 302;
              res.setHeader('Location', `/?_cb=${Date.now()}`);
              res.end();
              return;
            }
            res.statusCode = 204;
            res.end();
          });
        },
      },
    ],
    server: {
      host: '0.0.0.0',
      port: 8100,
      allowedHosts: true,
      headers: {
        'Cache-Control': 'no-store',
      },
      proxy: {
        ...(firebaseAuthDomain
          ? {
              '/__/auth': {
                target: `https://${firebaseAuthDomain}`,
                changeOrigin: true,
              },
              '/__/firebase': {
                target: `https://${firebaseAuthDomain}`,
                changeOrigin: true,
              },
            }
          : {}),
        '/api': {
          target: 'http://127.0.0.1:8765',
          configure: (proxy) => {
            proxy.on('error', (_err, _req, res) => {
              if ('writeHead' in res && !res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Backend chưa chạy (127.0.0.1:8765)' }));
              }
            });
          },
        },
      },
    },
    test: {
      environment: 'jsdom',
      setupFiles: './src/setupTests.ts',
      // Playwright e2e specs live in e2e/.
      include: ['src/**/*.test.{ts,tsx}'],
    },
  };
});
