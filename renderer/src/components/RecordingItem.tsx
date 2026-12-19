import { useEffect, useRef, useState } from 'react';
import { api, type Recording, type StudyPack } from '../lib/api';
import { parseStudyPack } from '../lib/studyPack';
import Icon from './Icon';

function fmtDuration(sec: number | null): string {
  if (!sec) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function RecordingItem({
  recording,
  courseName,
  onChanged,
  onDeleted,
}: {
  recording: Recording;
  courseName?: string;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [rec, setRec] = useState(recording);
  const [transcript, setTranscript] = useState(recording.transcript || '');
  const [savingTranscript, setSavingTranscript] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => setRec(recording), [recording]);
  useEffect(() => setTranscript(recording.transcript || ''), [recording.transcript]);

  // `onChanged` is recreated on every parent render, so depending on it here
  // tore down and rebuilt the polling interval constantly. Hold it in a ref
  // so the effect depends only on what actually determines whether to poll.
  const onChangedRef = useRef(onChanged);
  useEffect(() => { onChangedRef.current = onChanged; }, [onChanged]);

  const isBusy = rec.processing_state === 'processing' || rec.pack_state === 'generating';
  useEffect(() => {
    if (!isBusy) return;
    const id = rec.id;
    pollRef.current = setInterval(async () => {
      const fresh = await api.recording(id).catch(() => null);
      if (fresh && fresh.processing_state !== 'processing' && fresh.pack_state !== 'generating') {
        setRec(fresh);
        onChangedRef.current();
        if (pollRef.current) clearInterval(pollRef.current);
      }
    }, 3000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [isBusy, rec.id]);

  async function transcribe() {
    setActionError(null);
    setRec({ ...rec, processing_state: 'processing', pack_state: 'none' });
    try {
      await api.transcribeRecording(rec.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to start transcription.');
      const fresh = await api.recording(rec.id).catch(() => null);
      if (fresh) setRec(fresh);
    }
  }

  async function saveTranscript() {
    setSavingTranscript(true);
    try {
      const updated = await api.updateRecording(rec.id, { transcript });
      setRec(updated);
      onChanged();
    } finally {
      setSavingTranscript(false);
    }
  }

  async function generatePack() {
    setActionError(null);
    setRec({ ...rec, pack_state: 'generating' });
    try {
      await api.generateStudyPack(rec.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to start study-pack generation.');
      const fresh = await api.recording(rec.id).catch(() => null);
      if (fresh) setRec(fresh);
    }
  }

  async function del() {
    await api.deleteRecording(rec.id);
    onDeleted();
  }

  const pack: StudyPack | null = rec.pack_state === 'done' ? parseStudyPack(rec.study_pack) : null;

  return (
    <div className="card recording-item">
      <div className="recording-head">
        <div>
          <div className="recording-title">{rec.title}</div>
          <div className="meta">
            {courseName ? `${courseName} · ` : ''}{fmtDuration(rec.duration_sec)} · {new Date(rec.created_at + 'Z').toLocaleString()}
          </div>
        </div>
        <a href="#" onClick={(e) => { e.preventDefault(); del(); }} style={{ color: 'var(--danger)', fontSize: '0.8rem' }}>delete</a>
      </div>

      <audio controls src={api.audioUrl(rec.id)} style={{ width: '100%', marginTop: 8 }} />
      {actionError && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginTop: 8 }}>{actionError}</p>}

      <div style={{ marginTop: 10 }}>
        {rec.processing_state === 'none' && (
          <button className="btn secondary" onClick={transcribe}>Transcribe</button>
        )}
        {rec.processing_state === 'processing' && (
          <span className="meta"><span className="status-dot" style={{ background: 'var(--warn)' }} />Transcribing… (Settings → Transcription controls whether this runs in the cloud or locally)</span>
        )}
        {rec.processing_state === 'error' && (
          <>
            <span className="meta" style={{ color: 'var(--danger)' }}><span className="status-dot status-bad" />Transcription failed: {rec.processing_error}</span>
            <button className="btn secondary" style={{ marginLeft: 8 }} onClick={transcribe}>Retry</button>
          </>
        )}
        {rec.processing_state === 'done' && (
          <div className="field" style={{ marginTop: 8 }}>
            <label>Transcript (editable)</label>
            <textarea value={transcript} onChange={(e) => setTranscript(e.target.value)} style={{ minHeight: 140 }} />
            <button className="btn secondary" style={{ marginTop: 8, alignSelf: 'flex-start' }} onClick={saveTranscript} disabled={savingTranscript || transcript === rec.transcript}>
              {savingTranscript ? 'Saving…' : 'Save edits'}
            </button>
          </div>
        )}
      </div>

      {rec.processing_state === 'done' && (
        <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          {rec.pack_state === 'none' && (
            <button className="btn secondary" onClick={generatePack}>
              <Icon name="sparkles" size={16} /> Generate study pack (Claude)
            </button>
          )}
          {rec.pack_state === 'generating' && (
            <span className="meta"><span className="status-dot" style={{ background: 'var(--warn)' }} />Generating summary, flashcards &amp; quiz…</span>
          )}
          {rec.pack_state === 'error' && (
            <>
              <span className="meta" style={{ color: 'var(--danger)' }}><span className="status-dot status-bad" />{rec.pack_error}</span>
              <button className="btn secondary" style={{ marginLeft: 8 }} onClick={generatePack}>Retry</button>
            </>
          )}
          {rec.pack_state === 'done' && pack && (
            <div>
              <div className="meta" style={{ marginBottom: 8 }}>
                {pack.keyPoints.length} key points · {pack.flashcards.length} flashcards · {pack.quiz.length} quiz questions
              </div>
              <a className="btn" href={`#/learning-studio?recording=${rec.id}`}>Open in Learning Studio</a>
              <button className="btn secondary" style={{ marginLeft: 8 }} onClick={generatePack}>Regenerate</button>
            </div>
          )}
          {rec.pack_state === 'done' && !pack && (
            // Marked done but unreadable (e.g. saved before the study pack
            // was validated on write). Say so and offer the way out.
            <div>
              <span className="meta" style={{ color: 'var(--danger)' }}>
                <span className="status-dot status-bad" />This study pack couldn't be read.
              </span>
              <button className="btn secondary" style={{ marginLeft: 8 }} onClick={generatePack}>Regenerate</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
