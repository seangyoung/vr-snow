import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import type { Request, Result, Voice } from "./voicePreview";

// Leave the GPU to WebXR. The Pages deployment does not require cross-origin isolation.
env.wasm.numThreads = 1;
env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
const base = new URL(import.meta.env.BASE_URL + "kokoro/", self.location.href);
async function asset(name: string) {
  const response = await fetch(new URL(name, base));
  if (!response.ok) throw Error(name + " failed to load (" + response.status + ")");
  return response;
}
async function initialize() {
  const [session, lines] = await Promise.all([
    asset("model-q8.onnx").then(r => r.arrayBuffer()).then(buffer =>
      InferenceSession.create(new Uint8Array(buffer), {
        executionProviders:["wasm"], enableMemPattern:false, enableCpuMemArena:false,
      })),
    asset("lines.json").then(r => r.json() as Promise<Record<string, number[][]>>),
  ]);
  return {session, lines};
}

const voices = new Map<Voice, Float32Array>();
let engine: ReturnType<typeof initialize> | undefined;
let opening: {text:string; voice:Voice; rate:number; samples:Float32Array} | undefined;
let latest = -1;
let queue = Promise.resolve();
self.onmessage = ({data}: MessageEvent<Request | null>) => {
  latest = data?.id ?? -1;
  if (!data) return;
  // Serialize inference and skip superseded turns, including during the first download.
  queue = queue.then(async () => {
    if (latest !== data.id) return;
    const {session, lines} = await (engine ??= initialize());
    if (latest !== data.id) return;
    const sentences = lines[data.text];
    if (!sentences?.length) throw Error("Missing pronunciation");
    let voice = voices.get(data.voice);
    if (!voice) {
      voice = new Float32Array(await (await asset(data.voice + ".bin")).arrayBuffer());
      if (voice.length !== 510 * 256) throw Error("Invalid voice data");
      voices.set(data.voice, voice);
    }
    for (const [index, tokens] of sentences.entries()) {
      if (latest !== data.id) return;
      const last = index===sentences.length-1;
      if (!index && opening && opening.text===data.text && opening.voice===data.voice && opening.rate===data.rate) {
        const samples = opening.samples;
        opening = undefined;
        self.postMessage({id:data.id,samples,last} satisfies Result, {transfer:[samples.buffer]});
        continue;
      }
      const offset = Math.min(tokens.length, 509) * 256;
      const { waveform } = await session.run({
        input_ids: new Tensor("int64", BigInt64Array.from([0,...tokens,0], BigInt), [1,tokens.length+2]),
        style: new Tensor("float32", voice.slice(offset,offset+256), [1,256]),
        speed: new Tensor("float32", [data.rate], [1]),
      });
      const samples = waveform.data;
      if (!(samples instanceof Float32Array) || !samples.length || !samples.every(Number.isFinite)) {
        throw Error("Invalid audio");
      }
      if (!data.id) {
        opening={...data,samples};
        return;
      }
      self.postMessage({id:data.id, samples, last} satisfies Result, {transfer:[samples.buffer]});
      // Let cancellation messages through between sentences even on a single CPU thread.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }).catch(error => self.postMessage({id:data.id, error:String(error)} satisfies Result));
};
