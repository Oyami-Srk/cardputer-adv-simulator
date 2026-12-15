import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const project = fileURLToPath(new URL('.', import.meta.url));
const web = join(project, 'web');
const target = 'target/browser';
const triple = 'wasm32-unknown-unknown';
const wasm = join(project, target, triple, 'release/cardputer_sim.wasm');

// The JS host and the Rust JIT must come from the same locked revision.
function jitPath() {
  const metadata = JSON.parse(execFileSync('cargo', [
    'metadata', '--locked', '--offline', '--format-version=1', '--filter-platform', triple,
  ], { cwd: project, encoding: 'utf8' }));
  const soc = metadata.packages.find(pkg => pkg.name === 'esp32s3');
  return join(dirname(soc.manifest_path), '../web/wasm/jit.mjs');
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

function localRom() {
  function register(server) {
    server.middlewares.use(async (request, response, next) => {
      if (request.method !== 'GET' || request.url !== '/esp32s3-rom.elf') return next();
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) {
        response.writeHead(404).end();
        return;
      }
      try {
        const rom = await readFile(join(project, '.deps/esp32s3_rev0_rom.elf'));
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
        }).end(rom);
      } catch (error) {
        if (error.code !== 'ENOENT') return next(error);
        response.writeHead(404).end();
      }
    });
  }
  return { name: 'cardputer-local-rom', configureServer: register, configurePreviewServer: register };
}

function licenseNotices() {
  const files = {
    'LICENSE-esp32sim': 'LICENSE-esp32sim',
    'LICENSE-M5Stack': 'web/assets/LICENSE-M5Stack',
    'LICENSE-Three': 'node_modules/three/LICENSE',
  };
  return {
    name: 'cardputer-licenses',
    apply: 'build',
    async generateBundle() {
      for (const [fileName, path] of Object.entries(files)) {
        const source = await readFile(join(project, path));
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
  };
}

export default defineConfig(async ({ isPreview }) => {
  if (isPreview) return { root: web, build: { outDir: join(project, 'dist') }, plugins: [localRom()] };
  await buildWasm();
  const jit = jitPath();
  return {
    root: web,
    base: './',
    resolve: {
      alias: [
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
    plugins: [watchRust(), localRom(), licenseNotices()],
  };
});
