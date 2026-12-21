import { File, OpenFile, PreopenDirectory, WASI } from "@bjorn3/browser_wasi_shim";

export type SpeechRequest = { id: number; voice: "awb" | "rms" | "slt"; text: string; stretch: number };
export type SpeechResult = { id: number; wav?: ArrayBuffer };

/** Run the command-line synthesizer with an in-memory filesystem, isolated per turn. */
export async function synthesize(module: WebAssembly.Module, request: SpeechRequest): Promise<ArrayBuffer> {
  const text = request.text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, ", ").replace(/…/g, "...");
  const wav = new File([]);
  const stream = () => new OpenFile(new File([]));
  const wasi = new WASI([
    "flite", "-voice", request.voice, "--setf", "duration_stretch=" + request.stretch.toFixed(3),
    "-t", text, "-o", "line.wav",
  ], [], [stream(), stream(), stream(), new PreopenDirectory(".", new Map([["line.wav", wav]]))]);
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
  if (wasi.start(instance as Parameters<WASI["start"]>[0]) !== 0 || wav.data.length <= 44) {
    throw new Error("No speech generated");
  }
  return wav.data.slice().buffer;
}
