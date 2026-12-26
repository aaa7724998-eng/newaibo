#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PWA_SRC_DIR = path.join(REPO_ROOT, 'src', 'pwa');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
// Self-hosted handwriting font (OFL-1.1), split by unicode-range so phones only fetch what they show.
const FONT_DIR = path.join(REPO_ROOT, 'node_modules', '@fontsource', 'lxgw-marker-gothic');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'dist-pages');
const STATIC_ASSETS = ['index.html', 'manifest.webmanifest', 'sw.js', 'icon.svg'];
const PUBLIC_ASSET_DIRS = ['vendor', 'models/ug'];

function copyDirRecursive(srcDir, dstDir, relPrefix, outList) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const rel = `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath, rel, outList);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      outList.push(rel);
    }
  }
}

/**
 * Browser shim replacing Node-only builtins (node:fs, node:path) that live in
 * unused CLI helper functions of src/core/llm.ts and src/core/notebook.ts.
 * Keeps src/core/ 100% untouched while sharing the exact same engine code.
 */
const nodeBuiltinsShimPlugin = {
  name: 'node-builtins-browser-shim',
  setup(build) {
    build.onResolve({ filter: /^node:(fs|path)$/ }, (args) => ({
      path: args.path,
      namespace: 'browser-shim',
    }));
    build.onLoad({ filter: /^node:fs$/, namespace: 'browser-shim' }, () => ({
      contents: `
        const notSupported = () => { throw new Error('node:fs is unavailable in browser builds'); };
        export default { existsSync: () => false, readFileSync: notSupported, writeFileSync: notSupported, mkdirSync: notSupported };
      `,
      loader: 'js',
    }));
    build.onLoad({ filter: /^node:path$/, namespace: 'browser-shim' }, () => ({
      contents: `
        export default { join: (...parts) => parts.join('/'), dirname: (p) => String(p).split('/').slice(0, -1).join('/') || '.' };
      `,
      loader: 'js',
    }));
  },
};

/**
 * Bundles src/pwa/app.ts and copies static PWA shell + Live2D assets into outDir.
 * @param {string} [outDir]
 */
export async function buildPages(outDir = DEFAULT_OUT_DIR) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(PWA_SRC_DIR, 'app.ts')],
    outfile: path.join(outDir, 'app.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    charset: 'utf8',
    minify: true,
    banner: {
      js: 'const __nbProcess={env:{},cwd:()=>"/"};',
    },
    define: {
      'process.env': '__nbProcess.env',
      'process.cwd': '__nbProcess.cwd',
    },
    plugins: [nodeBuiltinsShimPlugin],
  });

  const assetFiles = [];
  for (const relDir of PUBLIC_ASSET_DIRS) {
    copyDirRecursive(
      path.join(PUBLIC_DIR, relDir),
      path.join(outDir, relDir),
      relDir,
      assetFiles,
    );
  }
  const roomCssSrc = path.join(REPO_ROOT, 'src', 'stage', 'cozy-room.css');
  if (fs.existsSync(roomCssSrc)) {
    fs.mkdirSync(path.join(outDir, 'stage'), { recursive: true });
    fs.copyFileSync(roomCssSrc, path.join(outDir, 'stage', 'cozy-room.css'));
    assetFiles.push('stage/cozy-room.css');
  }
  fs.copyFileSync(path.join(PWA_SRC_DIR, 'comic.css'), path.join(outDir, 'comic.css'));
  assetFiles.push('comic.css');
  copyDirRecursive(path.join(PWA_SRC_DIR, 'faces'), path.join(outDir, 'faces'), 'faces', assetFiles);
  copyDirRecursive(path.join(PWA_SRC_DIR, 'icons'), path.join(outDir, 'icons'), 'icons', assetFiles);
  copyDirRecursive(path.join(FONT_DIR, 'files'), path.join(outDir, 'fonts', 'files'), 'fonts/files', assetFiles);
  for (const [from, to] of [['index.css', 'marker-gothic.css'], ['LICENSE', 'LICENSE']]) {
    fs.copyFileSync(path.join(FONT_DIR, from), path.join(outDir, 'fonts', to));
    assetFiles.push(`fonts/${to}`);
  }
  assetFiles.sort();

  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(path.join(outDir, 'app.js')));
  hash.update(fs.readFileSync(path.join(PWA_SRC_DIR, 'index.html')));
  hash.update(fs.readFileSync(path.join(PWA_SRC_DIR, 'manifest.webmanifest')));
  for (const rel of assetFiles) {
    hash.update(rel);
    hash.update(fs.readFileSync(path.join(outDir, rel)));
  }
  const buildHash = hash.digest('hex').slice(0, 8);

  for (const file of STATIC_ASSETS) {
    if (file === 'sw.js') {
      const swSource = fs.readFileSync(path.join(PWA_SRC_DIR, file), 'utf8');
      fs.writeFileSync(
        path.join(outDir, file),
        swSource.replaceAll('__BUILD_HASH__', buildHash),
        'utf8',
      );
    } else {
      fs.copyFileSync(path.join(PWA_SRC_DIR, file), path.join(outDir, file));
    }
  }

  return { outDir, files: ['app.js', ...STATIC_ASSETS], assetFiles };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = await buildPages();
  console.log(
    `[build:pages] Built ${result.files.length} shell files + ${result.assetFiles.length} Live2D assets into ${path.relative(REPO_ROOT, result.outDir)}/.`,
  );
}
