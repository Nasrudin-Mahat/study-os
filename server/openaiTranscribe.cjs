const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const ffmpegPath = require('ffmpeg-static');
const OpenAI = require('openai');
const { collapseRepeats } = require('./textCleanup.cjs');

// The OpenAI API key lives only in memory in this process — pushed here by
// main.cjs after decrypting it from safeStorage, same pattern as the
// Anthropic key in studyPack.cjs. Never written to SQLite or a .env file.
let apiKey = '';
function setApiKey(key) { apiKey = key || ''; }
function hasApiKey() { return !!apiKey; }

const MODEL = 'gpt-4o-transcribe';
// gpt-4o-transcribe hard-caps each request at 1500s (25 min) of audio and
// 25MB per file. Chunking well under both limits — 18 min of 16kHz mono AAC
// comes out well under 25MB, with margin.
const CHUNK_SECONDS = 1080;

function splitIntoChunks(inputPath) {
  const outDir = path.join(os.tmpdir(), `study-os-chunks-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(outDir, { recursive: true });
  const pattern = path.join(outDir, 'chunk-%03d.m4a');
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, [
      '-y', '-i', inputPath,
      '-ar', '16000', '-ac', '1', '-c:a', 'aac',
      '-f', 'segment', '-segment_time', String(CHUNK_SECONDS), '-reset_timestamps', '1',
      pattern,
    ], {
      // Same Windows console-process-group issue documented in whisper.mjs.
      detached: process.platform === 'win32',
    });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve(outDir);
      else reject(new Error(`ffmpeg (chunking) exited with code ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/**
 * Transcribes an audio file on disk via OpenAI's cloud API, chunking as
 * needed for anything over the model's 25-minute-per-request limit. Returns
 * { text }. Throws on failure — caller records the error state.
 */
async function transcribeFileCloud(inputPath) {
  if (!hasApiKey()) {
    const err = new Error('No OpenAI API key configured — add one in Settings.');
    err.code = 'no_api_key';
    throw err;
  }
  const client = new OpenAI({ apiKey });
  const chunkDir = await splitIntoChunks(inputPath);
  try {
    const files = (await fsp.readdir(chunkDir)).filter((f) => f.startsWith('chunk-')).sort();
    if (files.length === 0) throw new Error('audio chunking produced no output files');

    const parts = [];
    for (const file of files) {
      const chunkPath = path.join(chunkDir, file);
      const response = await client.audio.transcriptions.create({
        file: fs.createReadStream(chunkPath),
        model: MODEL,
        language: 'no', // BCP-47 tag for Norwegian
      });
      // Cloud transcription isn't immune to the same stuck-repetition-loop
      // failure mode as local Whisper (seen firsthand: ~300 repeats of a
      // single short sentence over a quiet stretch at the start of a real
      // lecture) — same cleanup applied per chunk before joining.
      parts.push(collapseRepeats(response.text.trim()));
    }
    return { text: parts.join(' ').trim() };
  } finally {
    await fsp.rm(chunkDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { setApiKey, hasApiKey, transcribeFileCloud };
