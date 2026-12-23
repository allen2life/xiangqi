import { defineConfig, type Plugin } from 'vite';
import { readFileSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';

function buildHash(): string {
  try {
    const opts = { cwd: __dirname };
    const hash = execSync('git rev-parse --short HEAD', opts).toString().trim();
    const dirty = execSync('git status --porcelain', opts).toString().trim() ? '-dirty' : '';
    return hash + dirty;
  } catch {
    return 'unknown';
  }
}

/**
 * Emit ONLY the runtime static assets required by the standalone Maker app
 * (piece icons, combat audio, and logo) — excluding formal 20-level files,
 * dev tools, backups, and credentials.
 */
function makerRuntimeAssets(): Plugin {
  return {
    name: 'xiangqi-maker-assets',
    apply: 'build',
    enforce: 'post',
    generateBundle() {
      const pub = path.join(__dirname, 'public');
      const files: string[] = ['logos/logo_xiangqi_128.jpg', 'og-card.jpg'];
      for (const dir of ['audio', 'icons']) {
        for (const entry of readdirSync(path.join(pub, dir), { withFileTypes: true })) {
          if (entry.isFile() && /\.(png|jpg|mp3|wav)$/.test(entry.name)) {
            files.push(`${dir}/${entry.name}`);
          }
        }
      }
      for (const fileName of files) {
        this.emitFile({
          type: 'asset',
          fileName,
          source: readFileSync(path.join(pub, fileName)),
        });
      }
      // Emit a self-unregistering sw.js so browsers that previously visited the
      // formal game PWA on the same domain automatically purge stale caches.
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: [
          "self.addEventListener('install', () => self.skipWaiting());",
          "self.addEventListener('activate', (event) => {",
          '  event.waitUntil(',
          '    caches.keys()',
          '      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))',
          '      .then(() => self.registration.unregister())',
          '      .then(() => self.clients.matchAll({ type: "window" }))',
          '      .then((clients) => { for (const c of clients) c.navigate(c.url); }),',
          '  );',
          '});',
          '',
        ].join('\n'),
      });
    },
  };
}

export default defineConfig({
  root: path.resolve(__dirname, 'maker'),
  publicDir: false,
  plugins: [makerRuntimeAssets()],
  define: {
    __BUILD_HASH__: JSON.stringify(buildHash()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'wasm': path.resolve(__dirname, 'public'),
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 3003,
    host: '0.0.0.0',
    fs: {
      allow: [__dirname],
    },
  },
  build: {
    target: 'es2020',
    outDir: path.resolve(__dirname, 'dist-maker'),
    emptyOutDir: true,
  },
});
