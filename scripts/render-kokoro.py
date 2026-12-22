"""Render only the missing Kokoro turns requested by prepare-kokoro.mjs."""
import json
import os
from pathlib import Path
import subprocess
import sys

import imageio_ffmpeg
import numpy as np
import onnxruntime as ort

cache = Path("tmp/kokoro-build")
options = ort.SessionOptions()
options.intra_op_num_threads = min(4, os.cpu_count() or 1)
model = ort.InferenceSession(str(cache / "model-q8.onnx"), options, providers=["CPUExecutionProvider"])
ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
turns = json.load(sys.stdin)
voices = {}
for index, turn in enumerate(turns, 1):
    name = turn["voice"]
    if name not in voices:
        voices[name] = np.fromfile(cache / (name + ".bin"), np.float32).reshape(510, 256)
    sentences = []
    for ids in turn["ids"]:
        waveform, = model.run(None, {
            "input_ids": np.array([[0, *ids, 0]], dtype=np.int64),
            "style": voices[name][min(len(ids), 509)][None, :],
            "speed": np.array([turn["rate"]], np.float32),
        })
        if not waveform.size or not np.isfinite(waveform).all() or np.abs(waveform).max() < 0.005:
            raise ValueError("Invalid speech for " + turn["file"])
        sentences.append(waveform.ravel())
    audio = np.concatenate(sentences)
    audio /= max(1, np.abs(audio).max() / 0.97)
    encoded = subprocess.check_output([
        ffmpeg, "-loglevel", "error", "-f", "f32le", "-ar", "24000", "-ac", "1",
        "-i", "pipe:0", "-c:a", "libopus", "-b:a", "48k", "-vbr", "constrained",
        "-f", "ogg", "pipe:1",
    ], input=audio.tobytes())
    if not encoded.startswith(b"OggS") or b"OpusHead" not in encoded[:64]:
        raise ValueError("Invalid Opus output")
    target = Path("public/kokoro/clips") / turn["file"]
    temporary = target.with_suffix(".part")
    temporary.write_bytes(encoded)
    temporary.replace(target)
    if index % 20 == 0 or index == len(turns):
        print(f"Rendered {index}/{len(turns)} clips", flush=True)
