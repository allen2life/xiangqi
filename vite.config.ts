import { defineConfig, type Plugin } from 'vite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'child_process';
import path from 'path';

// git 从 cwd 向上定位仓库根：monorepo 子目录与独立仓库都能取到 hash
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

// Pages receives only runtime assets. Do not follow public/tools or copy
// arbitrary backups from the working tree. Vite bundles the engine with hashes.
function pagesAssets(): Plugin {
  return {
    name: 'xiangqi-pages-assets',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const root = path.join(__dirname, 'public');
      const files = ['manifest.webmanifest', 'logos/logo.jpg', 'logos/logo_xiangqi_128.jpg', 'logos/icon-192.png', 'logos/icon-512.png'];
      for (const dir of ['audio', 'icons', 'icons/seal']) {
        for (const file of readdirSync(path.join(root, dir), { withFileTypes: true })) {
          if (file.isFile() && /\.(png|jpg|mp3|wav)$/.test(file.name)) files.push(`${dir}/${file.name}`);
        }
      }
      for (let i = 1; i <= 20; i++) files.push(`levels/level_${1000 + i}.json`);
      // Emit root-level *.txt verification files and og-card.jpg (kept outside SW precache)
      for (const file of readdirSync(root, { withFileTypes: true })) {
        if (file.isFile() && (/\.txt$/.test(file.name) || file.name === 'og-card.jpg' || file.name === 'sitemap.xml' || file.name === '_headers')) {
          this.emitFile({ type: 'asset', fileName: file.name, source: readFileSync(path.join(root, file.name)) });
        }
      }
      const digest = createHash('sha256');
      for (const fileName of files) {
        const source = readFileSync(path.join(root, fileName));
        digest.update(source);
        this.emitFile({ type: 'asset', fileName, source });
      }
      const assets = Object.keys(bundle).filter(name => name.startsWith('assets/'));
      const cache = ['index.html', ...new Set([...assets, ...files])];
      const worker = readFileSync(path.join(root, 'sw.js'), 'utf8');
      const version = digest.update(JSON.stringify(cache)).update(worker).digest('hex').slice(0, 16);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker
        .replace('xiangqi-blast-v1', 'xiangqi-blast-' + version)
        .replace('const PRECACHE = [];', `const PRECACHE = ${JSON.stringify(cache)};`) });
    },
  };
}

export default defineConfig(({ mode }) => ({
  publicDir: mode === 'pages' ? false : 'public',
  plugins: mode === 'pages' ? [pagesAssets()] : [],
  define: {
    // 未提交修改时标记 -dirty，避免版本号与已发布版本混淆
    __BUILD_HASH__: JSON.stringify(buildHash()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  base: './',
  worker: { format: 'es' },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'wasm': path.resolve(__dirname, mode === 'pages' ? 'public' : 'engine/dist'),
    },
  },
  server: {
    port: 3002,
    host: '0.0.0.0',
    allowedHosts: ['allenlinux','192.168.0.5'],
    proxy: {
      '/api': {
        target: 'http://localhost:8010',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2020',
    outDir: mode === 'pages' ? 'dist-pages' : 'dist',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/pixi.js') || id.includes('node_modules/@pixi/') || id.includes('node_modules/earcut') || id.includes('node_modules/eventemitter3')) {
            return 'vendor-pixi';
          }
          if (id.includes('node_modules/gsap')) {
            return 'vendor-gsap';
          }
          return undefined;
        },
      },
    },
  },
}));
