// Only phonetic tokens are prepared at build time. All audio is generated in the browser.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { phonemize } from 'phonemizer';
import { createServer } from 'vite';

const root = 'public/kokoro/';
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
await Promise.all(Object.entries(files).map(([name, sha]) => prepare(name, sha)));

const vite = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
const load = name => vite.ssrLoadModule('/src/' + name + '.ts');
const {cast, samples, spokenText} = await load('audio/voicePreview');
const {conversations} = await load('simulation/conversations');
const {GameState} = await load('simulation/gameState');
const {days} = await load('simulation/campaign');
const {hypothesisDefinitions} = await load('simulation/content');
const {surveyRoutes} = await load('simulation/fieldwork');
await vite.close();
const lines = new Set(Object.values(samples));
const game = new GameState();
// Include the text variants computed by the campaign as well as the authored beats.
for (const conversation of conversations) {
  for (const beat of conversation.beats) {
    if (!files[cast[beat.actorId ?? conversation.actorId] + '.bin']) throw Error('Uncast ' + conversation.id);
    lines.add(beat.text);
    game.conversations.view = () => ({id:conversation.id,beatId:beat.id,actorId:conversation.actorId,
      complete:!!beat.conclusion,text:beat.text,choices:beat.choices});
    const include = () => lines.add(game.getConversationView().text);
    if (conversation.id === 'board-hearing') {
      for (const hypothesis of hypothesisDefinitions) {
        game.selectedHypothesisId = hypothesis.id;
        include();
      }
    } else if (conversation.id === 'snow-progress') {
      for (const day of days) {
        game.day = day.day;
        for (let mask=0; mask < (1 << day.objectives.length)-1; mask++) {
          game.objectives = new Set(day.objectives.filter((_,i)=>mask & (1<<i)).map(item=>item.id));
          include();
        }
      }
    } else if (['pump-sample','workhouse-sample'].includes(conversation.id)) {
      game.hasEvidence = game.hasWorkhouseSample = () => true;
      for (const count of [1,2]) {
        game.getWaterSampleObservations = () => Array(count);
        include();
      }
    }
  }
}
game.activeSurvey='guided';
for (const {id} of surveyRoutes) for (const phase of ['origin','compare','feedback','done']) {
  game.surveyProgress={routeId:id,phase};
  lines.add(game.getFieldworkView().guided.text);
}

const {model:{vocab}} = JSON.parse(await readFile(root+'tokenizer.json','utf8'));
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
const result={};
for (const line of lines) {
  const text=spokenText(line);
  const sentences=text.trim().split(/(?<!(?:Dr|Mr|Mrs|St)\.)(?<=[.!?])\s+/);
  result[text]=[];
  for (const sentence of sentences) result[text].push(await tokens(sentence));
}
await writeFile(root+'lines.json',JSON.stringify(result));
console.log('Prepared British English pronunciations for '+lines.size+' lines.');
