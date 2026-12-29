import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'dotenv';
import { describe, expect, it } from 'vitest';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, '..', '..');

describe('published package files contract', () => {
  it('locks the same native runtimes for the package and Transformers', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(path.join(repoRoot, 'npm-shrinkwrap.json'), 'utf8'));
    const transformers = lock.packages['node_modules/@huggingface/transformers'];
    const onnx = pkg.dependencies['onnxruntime-node'];
    expect(onnx).toMatch(/^\d+\.\d+\.\d+$/);
    expect(transformers.dependencies['onnxruntime-node']).toBe(onnx);
    expect(transformers.version).toBe(pkg.dependencies['@huggingface/transformers']);
    expect(pkg.dependencies.sharp).toBe(transformers.dependencies.sharp);
    for (const name of ['@huggingface/transformers', 'onnxruntime-node', 'sharp']) {
      expect(lock.packages[''].dependencies[name]).toBe(pkg.dependencies[name]);
      expect(
        lock.packages['node_modules/@huggingface/transformers/node_modules/' + name],
      ).toBeUndefined();
    }
    expect(lock.packages['node_modules/onnxruntime-node'].version).toBe(onnx);
  });

  it('ships the tracked public first-run configuration template', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      files?: string[];
    };
    expect(existsSync(path.join(repoRoot, '.env.example'))).toBe(true);
    expect(pkg.files).toContain('.env.example');
    const config = parse(readFileSync(path.join(repoRoot, '.env.example'), 'utf8'));
    expect(config.DEFAULT_PROVIDER).toBe('ollama');
    expect(config.MEMPHIS_PROVIDER_CASCADE).toBe('ollama,local-fallback');
    expect(config.RUST_EMBED_MODE).toBe('local');
    expect(config.OLLAMA_MODEL).toBe('qwen2.5-coder:0.5b');
    for (const script of ['install.sh', 'check-ollama.js']) {
      expect(readFileSync(path.join(repoRoot, 'scripts', script), 'utf8')).toContain(
        config.OLLAMA_MODEL,
      );
    }
  });

  it('packs its Node install hooks and the files served by the public gateway', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    for (const hook of ['preinstall', 'postinstall', 'prepare']) {
      expect(pkg.files).toContain(pkg.scripts[hook].replace(/^node /, ''));
    }
    for (const file of [
      'scripts/public-chat-gateway.mjs',
      'sites/memphis-v5/chat/index.html',
      'sites/memphis-v5/chat/chat.js',
      'sites/memphis-v5/chat/style.css',
      'sites/memphis-v5/favicon.svg',
    ]) {
      expect(pkg.files).toContain(file);
    }
  });

  it('keeps deprecated OpenClaw docs out of the published package file list', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      files?: string[];
    };

    expect(Array.isArray(pkg.files)).toBe(true);
    expect(pkg.files).not.toContain('docs/OPENCLAW-INTEGRATION.md');
    // v1.4.0 release deliberately dropped docs/ from the npm package
    // (see release commit f551665: "minimal files array — drop docs/").
    expect(pkg.files).not.toContain('docs/GETTING-STARTED.md');
  });

  it('prepack uses release build, not debug — Codex P1 round 1 caught prepack clobbering release binary', () => {
    // Codex round 1: prior revision had the release CI build the
    // bridge then `npm pack` re-ran `prepack: npm run build` which
    // clobbered it with a 52MB debug-mode workspace build. Now
    // prepack→build:release→build:rust:release ships the 6.4MB
    // stripped release artifact.
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts?: { prepack?: string; 'build:release'?: string; 'build:rust:release'?: string };
    };
    expect(pkg.scripts?.prepack).toBe('npm run build:release');
    expect(pkg.scripts?.['build:release']).toContain('build:rust:release');
    // Release-mode rust build is targeted at the napi crate only +
    // explicit --release; if either token disappears, package size
    // regresses to ~50MB compressed (debug + workspace).
    const rustRelease = pkg.scripts?.['build:rust:release'] ?? '';
    expect(rustRelease).toContain('--release');
    expect(rustRelease).toContain('memphis-napi');
  });

  it('ships the NAPI bridge binary (S9-0 — fresh-install npm package was broken without it)', () => {
    // 2026-05-01 audit found the 52MB committed Linux x64 binary at
    // crates/memphis-napi/index.node was NOT in files[], so
    // `npm install -g @memphis-chains/memphis` shipped TS code only —
    // every consumer machine silently failed on vault/chain/embed at
    // runtime. v1.8.0 release blocker fix: include the binary so at
    // least Linux x64 npm installs work. macOS/arm64/Windows
    // build-from-source via the postinstall guidance until S9-1
    // adopts napi-rs CLI for per-platform sub-packages.
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      files?: string[];
      scripts?: { postinstall?: string };
    };
    expect(pkg.files).toContain('crates/memphis-napi/index.node');
    expect(pkg.files).toContain('scripts/postinstall-check-native.mjs');
    expect(pkg.scripts?.postinstall).toMatch(/postinstall-check-native\.mjs/);
  });
});
