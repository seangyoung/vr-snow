import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'dist');
const manifest = JSON.parse(await readFile('src/audio/kokoro-clips.json', 'utf8'));
const files = Object.values(manifest);
const names = await readdir(root, { recursive:true });
assert.ok(files.length && new Set(files).size === files.length);
assert.deepEqual((await readdir(root+'/kokoro/clips')).sort(), files.sort());
assert.deepEqual(names.filter(name => /\.(onnx|wasm)$|^kokoro\/.*\.(bin|json)$|flite/i.test(name)), []);
let size = 0;
for (const name of files) {
  assert.match(name, /^[a-f0-9]{24}\.ogg$/);
  const data = await readFile(root+'/kokoro/clips/'+name);
  assert.ok(data.subarray(0,64).includes('OpusHead') && data.length > 1000, name);
  size += data.length;
}
console.log(files.length+' ready-to-play Kokoro clips, '+(size/1e6).toFixed(2)+' MB total.');
