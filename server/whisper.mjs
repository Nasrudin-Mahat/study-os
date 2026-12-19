import { spawn } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import ffmpegPath from 'ffmpeg-static';
import wavefilePkg from 'wavefile';
const { WaveFile } = wavefilePkg;
import { pipeline } from '@huggingface/transformers';
import { collapseRepeats } from './textCleanup.cjs';

// Local, offline transcription — no API key, nothing leaves the machine.
// Model stays loaded once initialized so repeat transcriptions are fast.
//
// Using whisper-medium, not -small: @huggingface/transformers' Whisper
// implementation doesn't have the anti-hallucination decoding safeguards
// that OpenAI's reference Whisper / whisper.cpp have (temperature fallback,
// compression-ratio and logprob checks, no-speech detection) — checked the
// installed package's source directly, none of that exists here. That makes
// this specific library more prone to garbled/looping output than "Whisper"
// generally is, especially on real lecture-hall audio in a language other
// than English — using a bigger model is the practical mitigation available.
let transcriberPromise = null;
function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = pipeline('automatic-speech-recognition', 'Xenova/whisper-medium');
  }
  return transcriberPromise;
}

function toWav16kMono(inputPath) {
  const outPath = path.join(os.tmpdir(), `study-os-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-y', '-i', inputPath, '-ar', '16000', '-ac', '1', '-f', 'wav', outPath], {
      // Same Windows console-process-group issue as the backend spawn in
      // main.cjs — this grandchild process was seen getting killed by a
      // stray signal near the end of converting a long file. Give it its
      // own process group too.
      detached: process.platform === 'win32',
    });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve(outPath);
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`));
    });
  });
}

async function readWavAsFloat32(wavPath) {
  const buf = await readFile(wavPath);
  const wav = new WaveFile(buf);
  wav.toBitDepth('32f');
  let samples = wav.getSamples(false, Float32Array);
  if (Array.isArray(samples)) samples = samples[0]; // mono: first channel
  return samples;
}

/**
 * Transcribes an audio file on disk. Returns { text }.
 * Throws on failure — caller is responsible for recording the error state.
 */
export async function transcribeFile(inputPath) {
  const wavPath = await toWav16kMono(inputPath);
  try {
    const audio = await readWavAsFloat32(wavPath);
    const transcriber = await getTranscriber();
    const result = await transcriber(audio, {
      language: 'norwegian',
      task: 'transcribe',
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    return { text: collapseRepeats(result.text.trim()) };
  } finally {
    await unlink(wavPath).catch(() => {});
  }
}
