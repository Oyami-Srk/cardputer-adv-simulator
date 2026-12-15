import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { prepareDemo, prepareRom } from './tools/assets.mjs';

const project = fileURLToPath(new URL('.', import.meta.url));
const web = join(project, 'web');
const target = 'target/browser';
const triple = 'wasm32-unknown-unknown';
const wasm = join(project, target, triple, 'release/cardputer_sim.wasm');

// The JS host and the Rust JIT must come from the same locked revision.
function esp32simRoot() {
  const metadata = JSON.parse(execFileSync('cargo', [
    'metadata', '--locked', '--offline', '--format-version=1', '--filter-platform', triple,
  ], { cwd: project, encoding: 'utf8' }));
  const soc = metadata.packages.find(pkg => pkg.name === 'esp32s3');
  return dirname(dirname(soc.manifest_path));
}

function buildWasm() {
  return new Promise((resolve, reject) => {
    const cargo = spawn('cargo', [
      'build', '--release', '--locked', '--lib', '--target', triple, '--target-dir', target,
    ], { cwd: project, stdio: 'inherit' });
    cargo.once('error', reject);
    cargo.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error('Cargo WASM build failed (' + (signal ?? code) + ')'));
    });
  });
}

function watchRust() {
  const paths = ['src', 'build.rs', 'Cargo.toml', 'Cargo.lock', '.cargo/config.toml', 'rust-toolchain.toml']
    .map(path => join(project, path));
  return {
    name: 'cardputer-rust',
    configureServer(server) {
      let timer;
      let builds = Promise.resolve();
      server.watcher.add(paths);
      server.watcher.on('all', (event, filename) => {
        if (!['add', 'change', 'unlink'].includes(event)) return;
        if (!paths.some(path => {
          const child = relative(path, filename);
          return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
        })) return;

        clearTimeout(timer);
        timer = setTimeout(() => {
          builds = builds.then(async () => {
            try {
              await buildWasm();
              server.environments.client.moduleGraph.invalidateAll();
              server.ws.send({ type: 'full-reload' });
            } catch (error) {
              server.config.logger.error(error.message);
              server.ws.send({ type: 'error', err: { message: error.message, stack: error.stack } });
            }
          });
        }, 150);
      });
      server.watcher.once('close', () => clearTimeout(timer));
    },
  };
}

function licenseNotices(simRoot) {
  const files = {
    'LICENSE-esp-rom-elfs': join(project, 'tools/LICENSE-esp-rom-elfs'),
    'LICENSE-M5Cardputer-UserDemo': join(project, 'tools/LICENSE-M5Cardputer-UserDemo'),
    'LICENSE-esp32sim': join(simRoot, 'LICENSE'),
    'LICENSE-M5Stack': join(project, 'web/assets/LICENSE-M5Stack'),
    'LICENSE-Octicons': join(project, 'web/assets/LICENSE-Octicons'),
    'LICENSE-Three': join(project, 'node_modules/three/LICENSE'),
  };
  return {
    name: 'cardputer-licenses',
    apply: 'build',
    async generateBundle() {
      for (const [fileName, path] of Object.entries(files)) {
        const source = await readFile(path);
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
  };
}

export default defineConfig(async ({ isPreview }) => {
  if (isPreview) return { root: web, build: { outDir: join(project, 'dist') } };
  await buildWasm();
  const rom = prepareRom(join(project, target));
  const demo = prepareDemo(join(project, target));
  const simRoot = esp32simRoot();
  const jit = join(simRoot, 'web/wasm/jit.mjs');
  return {
    root: web,
    base: './',
    resolve: {
      alias: [
        { find: /^@cardputer\/demo(?=\?|$)/, replacement: demo },
        { find: /^@cardputer\/rom(?=\?|$)/, replacement: rom },
        { find: /^@cardputer\/wasm(?=\?|$)/, replacement: wasm },
        { find: '@esp32sim/jit', replacement: jit },
      ],
    },
    server: {
      host: '127.0.0.1',
      port: 8000,
      strictPort: true,
      fs: { allow: [project, dirname(jit)] },
      watch: { ignored: /[/\\]target[/\\]/ },
    },
    build: { outDir: join(project, 'dist'), emptyOutDir: true },
    plugins: [watchRust(), licenseNotices(simRoot)],
  };
});
