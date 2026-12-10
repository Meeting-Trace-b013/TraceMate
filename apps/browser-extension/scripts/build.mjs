#!/usr/bin/env node
// Builds the unpacked Manifest V3 extension into dist/ (Task 2.15, ADR 026).
// Each entry becomes one self-contained classic script: content scripts
// cannot load modules, and the extension ships no remote code.

/* global console */

import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = fileURLToPath(new URL('../dist/', import.meta.url));
const entries = ['content', 'background', 'popup'];
const staticFiles = [
  ['manifest.json', 'manifest.json'],
  ['src/popup.html', 'popup.html'],
  ['src/popup.css', 'popup.css'],
];

const pkg = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);
const manifest = JSON.parse(
  await readFile(new URL('../manifest.json', import.meta.url), 'utf8'),
);
if (manifest.version !== pkg.version) {
  console.error(
    `manifest.json version ${manifest.version} does not match package.json ${pkg.version}.`,
  );
  process.exit(1);
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

for (const name of entries) {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      minify: false,
      sourcemap: false,
      target: 'chrome120',
      lib: {
        entry: `src/${name}.ts`,
        formats: ['iife'],
        name: `traceMate${name[0].toUpperCase()}${name.slice(1)}`,
        fileName: () => `${name}.js`,
      },
    },
  });
}

for (const [from, to] of staticFiles) {
  await copyFile(join(root, from), join(outDir, to));
}

console.log(`Built the TraceMate extension ${manifest.version} into ${outDir}`);
