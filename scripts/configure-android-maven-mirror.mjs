#!/usr/bin/env node
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'android');
const marker = '// VOW_MAVEN_CENTRAL_MIRROR';
const mirror = 'maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }';

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile() && /\.gradle(?:\.kts)?$/.test(entry.name)) files.push(full);
  }
  return files;
}

let patched = 0;
for (const file of await walk(root)) {
  const original = await readFile(file, 'utf8');
  const lines = original.split(/\r?\n/);
  const output = [];
  let changed = false;
  for (const line of lines) {
    const hasMavenCentral = /mavenCentral\(\)/.test(line);
    const alreadyMirrored = output.at(-1)?.includes(marker) &&
      output.at(-1)?.includes('storage-download.googleapis.com');
    if (hasMavenCentral && !alreadyMirrored) {
      const indent = line.match(/^\s*/)?.[0] || '';
      // Capacitor plugins sometimes declare repositories inline, e.g.
      // "repositories { google(); mavenCentral() }". Split before each
      // declaration so the mirror is registered first in either DSL form.
      output.push(line.replace(/mavenCentral\(\)/g, token =>
        `${indent}${mirror} // ${marker}\n${indent}${token}`));
      changed = true;
    } else {
      output.push(line);
    }
  }
  if (changed) {
    await writeFile(file, output.join('\n'));
    patched++;
  }
}
if (patched === 0) {
  const files = await walk(root);
  if (!files.length) throw new Error(`No Gradle files found under ${root}`);
  // A second invocation is valid only when the mirror is already present.
  let existing = false;
  for (const file of files) if ((await readFile(file, 'utf8')).includes(marker)) existing = true;
  if (!existing) throw new Error(`No mavenCentral() repository declarations found under ${root}`);
}
console.log(`Configured Maven Central mirror in ${patched} Gradle file(s)`);
