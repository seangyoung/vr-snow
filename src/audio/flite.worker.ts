import engineUrl from "@echogarden/flite-wasi/flite.wasm?url";
import { synthesize, type SpeechRequest, type SpeechResult } from "./flite";

async function loadEngine() {
  const response = await fetch(engineUrl);
  if (!response.ok) throw new Error("Speech download failed: " + response.status);
  return WebAssembly.compile(await response.arrayBuffer());
}

const engine = loadEngine();
let latest = 0;
self.onmessage = async ({ data }: MessageEvent<SpeechRequest | null>) => {
  const turn = ++latest;
  if (!data) return;
  const result: SpeechResult = { id: data.id };
  try {
    const module = await engine;
    // A fast reader may have advanced or closed the panel during download.
    if (turn !== latest) return;
    result.wav = await synthesize(module, data);
  } catch (error) {
    console.warn("Could not synthesize dialogue", error);
  }
  if (turn === latest) self.postMessage(result, { transfer: result.wav ? [result.wav] : [] });
};
