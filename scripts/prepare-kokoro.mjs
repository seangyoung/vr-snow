// Keep model weights out of the public build. Existing content-addressed clips need no Python or network.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { phonemize } from 'phonemizer';
import { createServer } from 'vite';
import { spawnSync } from 'node:child_process';

const root = 'tmp/kokoro-build/';
const folder = 'public/kokoro/clips/';
await mkdir(folder,{recursive:true});
const revision = '1939ad2a8e416c0acfeecc08a694d14ef25f2231';
const files = {
  'model-q8.onnx': 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478',
  'bf_alice.bin': '08afa6ba24da61ea5e8efa139e5aadc938d83f0a6da5a900adaf763ac1da5573',
  'bf_emma.bin': '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73',
  'bf_isabella.bin': '3754352c4aaa46d17f27654ab7518d65b62ad6163a0f55a5f4330c2da2c4e94f',
  'bf_lily.bin': '5e0ee32ebe64a467124976b14e69590746f1c4ce41a12b587a50c862edfea335',
  'bm_daniel.bin': '6b3194bbceffb746733cbc22c8f593dd44e401a71d53895a2dca891bc595a1e8',
  'bm_fable.bin': 'f889083196807b4adb15e9204252165f503b8d33d3982e681c52443c49d798f1',
  'bm_george.bin': 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc',
  'bm_lewis.bin': 'b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97',
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function prepare(name, expected) {
  const existing = await readFile(root + name).catch(() => null);
  if (existing && digest(existing) === expected) return;
  const path = name.endsWith('.bin') ? 'voices/' + name : 'onnx/model_quantized.onnx';
  const url = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/' + revision + '/' + path;
  const response = await fetch(url, {signal: AbortSignal.timeout(180000)});
  if (!response.ok) throw Error('Could not fetch ' + path + ' (' + response.status + ')');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== expected) throw Error('Checksum mismatch for ' + path);
  await writeFile(root + name, bytes);
}
// Older preview checkouts may still contain ignored runtime assets.
await mkdir(root,{recursive:true});
const published = await readdir('public/kokoro/');
for (const name of [...Object.keys(files),'lines.json']) {
  if (published.includes(name)) await rename('public/kokoro/'+name,root+'legacy-'+name);
}

const vite = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
const load = name => vite.ssrLoadModule('/src/' + name + '.ts');
const {turn, samples, clipKey} = await load('audio/voicePreview');
const {conversations} = await load('simulation/conversations');
const {GameState} = await load('simulation/gameState');
const {days} = await load('simulation/campaign');
const {hypothesisDefinitions} = await load('simulation/content');
const {surveyRoutes} = await load('simulation/fieldwork');
await vite.close();
const lines = new Map();
function include(actor,text) {
  const line = turn(actor,text);
  if (!files[line.voice+'.bin'] || !line.rate) throw Error('Uncast '+actor);
  lines.set(clipKey(line),line);
}
for (const [actor,text] of Object.entries(samples)) include(actor,text);
const game = new GameState();
// Include the text variants computed by the campaign as well as the authored beats.
for (const conversation of conversations) {
  for (const beat of conversation.beats) {
    const actor = beat.actorId ?? conversation.actorId;
    include(actor,beat.text);
    game.conversations.view = () => ({id:conversation.id,beatId:beat.id,actorId:conversation.actorId,
      complete:!!beat.conclusion,text:beat.text,choices:beat.choices});
    const variant = () => include(actor,game.getConversationView().text);
    if (conversation.id === 'board-hearing') {
      for (const hypothesis of hypothesisDefinitions) {
        game.selectedHypothesisId = hypothesis.id;
        variant();
      }
    } else if (conversation.id === 'snow-progress') {
      for (const day of days) {
        game.day = day.day;
        for (let mask=0; mask < (1 << day.objectives.length)-1; mask++) {
          game.objectives = new Set(day.objectives.filter((_,i)=>mask & (1<<i)).map(item=>item.id));
          variant();
        }
      }
    } else if (['pump-sample','workhouse-sample'].includes(conversation.id)) {
      game.hasEvidence = game.hasWorkhouseSample = () => true;
      for (const count of [1,2]) {
        game.getWaterSampleObservations = () => Array(count);
        variant();
      }
    }
  }
}
game.activeSurvey='guided';
for (const {id} of surveyRoutes) for (const phase of ['origin','compare','feedback','done']) {
  game.surveyProgress={routeId:id,phase};
  include('john-snow',game.getFieldworkView().guided.text);
}

const {model:{vocab}} = JSON.parse(await readFile('scripts/kokoro-tokenizer.json','utf8'));
async function tokens(sentence) {
  const parts=sentence.replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/\bDr\./g,'Doctor')
    .replace(/\bMr\./g,'Mister').replace(/\bSt\.(?= [A-Z])/g,'Saint')
    .split(/([;:,.!?—…"()]+)/);
  for (let i=0;i<parts.length;i+=2) {
    const word=parts[i].trim();
    if (word) parts[i]=(await phonemize(word,'en')).join(' ');
  }
  const phones=parts.join(' ').replace(/\s+([;:,.!?])/g,'$1').replace(/\s+/g,' ').trim()
    .replace(/ʲ/g,'j').replace(/r/g,'ɹ').replace(/x/g,'k').replace(/ɬ/g,'l');
  const ids=Array.from(phones, char=>vocab[char]).filter(Number.isInteger);
  if (!ids.length || ids.length>510) throw Error('Unexpected Kokoro input length for '+sentence);
  return ids;
}
const manifest={};
const missing=[];
const existing=new Set(await readdir(folder));
for (const [key,{voice,text,rate}] of lines) {
  const sentences=text.trim().split(/(?<!(?:Dr|Mr|Mrs|St)\.)(?<=[.!?])\s+/);
  const ids=[];
  for (const sentence of sentences) ids.push(await tokens(sentence));
  const hash=digest(JSON.stringify([revision,'opus-48-v1',key,ids])).slice(0,24);
  const file=hash+'.ogg';
  manifest[key]=file;
  if (!existing.has(file)) missing.push({voice,rate,ids,file});
}
if (missing.length) {
  await Promise.all(Object.entries(files).map(([name, sha]) => prepare(name, sha)));
  const result=spawnSync(process.env.KOKORO_PYTHON || 'python3',['scripts/render-kokoro.py'],{
    input:JSON.stringify(missing),stdio:['pipe','inherit','inherit'],
  });
  if (result.status!==0) throw result.error ?? Error('Could not render speech. Install scripts/kokoro-requirements.txt and set KOKORO_PYTHON.');
}
for (const file of Object.values(manifest)) {
  const bytes=await readFile(folder+file);
  if (!bytes.subarray(0,64).includes('OpusHead') || bytes.length<1000) throw Error('Invalid clip '+file);
}
// Retire old hashes only after all replacements are ready. Keep them outside the site.
const target = 'src/audio/kokoro-clips.json';
const previous = await readFile(target,'utf8').catch(() => '{}');
const used = new Set(Object.values(manifest));
for (const file of Object.values(JSON.parse(previous))) {
  if (/^[a-f0-9]{24}\.ogg$/.test(file) && existing.has(file) && !used.has(file))
    await rename(folder+file,root+file);
}
const json = JSON.stringify(manifest,null,2)+'\n';
if (previous !== json) await writeFile(target,json);
console.log('Verified '+lines.size+' Kokoro clips, '+missing.length+' newly rendered.');
