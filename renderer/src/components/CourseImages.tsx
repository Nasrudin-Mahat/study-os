import { useCallback, useEffect, useRef, useState } from 'react';
import { api, parseImageReading, type StudyImage } from '../lib/api';
import Icon from './Icon';

/**
 * Screenshot/image capture for a course.
 *
 * Three ways in, per ACTIVE-LEARNING.md §1 — Ctrl+V, drag-and-drop, and a
 * file picker — because the whole point is removing the "save the screenshot
 * somewhere first" step. Snip, switch to Study OS, paste.
 *
 * Once in, an image isn't just stored: it's read by the vision model into
 * structured text (§2), which then works as ordinary study material — so
 * "Quiz me" on a photographed exercise sheet goes through exactly the same
 * pipeline as a typed note.
 */
function isPdf(img: StudyImage) {
  return (img.mime_type || '').toLowerCase() === 'application/pdf';
}

export default function CourseImages({ courseId }: { courseId: string }) {
  const [images, setImages] = useState<StudyImage[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  // Explanations are generated on demand and cached server-side; this only
  // holds the ones fetched in this session so they render without a reload.
  const [explanations, setExplanations] = useState<Record<number, string>>({});
  const [explaining, setExplaining] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    api.images({ courseId })
      .then((rows) => {
        setImages(rows);
        // Show an explanation that was generated in an earlier session
        // without making the student ask for it again.
        const stored: Record<number, string> = {};
        for (const r of rows) if (r.explanation) stored[r.id] = r.explanation;
        setExplanations((prev) => ({ ...stored, ...prev }));
      })
      .catch(() => setImages([]));
  }, [courseId]);

  async function explain(img: StudyImage) {
    // "Explain again" on something already explained means the student wants
    // a different attempt, not the cached one.
    const regenerate = !!explanations[img.id];
    setExplaining(img.id);
    setError(null);
    try {
      const r = await api.explainImage(img.id, regenerate);
      setExplanations((prev) => ({ ...prev, [img.id]: r.explanation }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not explain that one.');
    } finally {
      setExplaining(null);
    }
  }

  useEffect(load, [load]);

  const addFile = useCallback(async (file: Blob, filename?: string) => {
    setBusy(true);
    setError(null);
    try {
      const img = await api.uploadImage(file, { courseId, filename });
      load();
      // Read it immediately — an unanalysed image is just a picture, and the
      // student would have to click a second time for it to become useful.
      await api.analyzeImage(img.id).catch(() => {});
      // Poll until the reading lands.
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const fresh = await api.images({ courseId }).catch(() => null);
        if (!fresh) continue;
        setImages(fresh);
        const mine = fresh.find((x) => x.id === img.id);
        if (mine && mine.analysis_state !== 'analyzing') break;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add that image.');
    } finally {
      setBusy(false);
    }
  }, [courseId, load]);

  // Paste anywhere on this page, as long as the user isn't typing into a
  // field — otherwise Ctrl+V in the note editor would also upload.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))) return;
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
      if (!item) return;
      const file = item.getAsFile();
      if (!file) return;
      e.preventDefault();
      addFile(file, file.name || 'pasted.png');
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFile]);

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = [...e.dataTransfer.files]
      .find((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (file) addFile(file, file.name);
    else if (e.dataTransfer.files.length) setError('Only images and PDFs can be added.');
  }

  async function remove(img: StudyImage) {
    await api.deleteImage(img.id).catch(() => {});
    if (open === img.id) setOpen(null);
    load();
  }

  async function reread(img: StudyImage) {
    await api.analyzeImage(img.id).catch(() => {});
    load();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const fresh = await api.images({ courseId }).catch(() => null);
      if (!fresh) continue;
      setImages(fresh);
      const mine = fresh.find((x) => x.id === img.id);
      if (mine && mine.analysis_state !== 'analyzing') break;
    }
  }

  return (
    <div style={{ marginTop: 30 }}>
      <div className="section-head" style={{ marginTop: 0, marginBottom: 10 }}>
        <span>Screenshots &amp; files</span>
        <button className="btn secondary" onClick={() => fileInput.current?.click()}>
          <Icon name="plus" size={16} /> Add file
        </button>
      </div>

      <input
        ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf"
        style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) addFile(f, f.name); e.target.value = ''; }}
      />

      <div
        ref={zoneRef}
        className={'image-drop' + (dragging ? ' is-dragging' : '')}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {busy
          ? <><span className="learn-spinner" /> Reading it…</>
          : <>Press <kbd>Ctrl</kbd>+<kbd>V</kbd> to paste a screenshot, or drop an image or PDF here</>}
      </div>

      {error && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginTop: 8 }}>{error}</p>}

      {images && images.length > 0 && (
        <div className="image-grid">
          {images.map((img) => {
            const reading = parseImageReading(img);
            return (
              <div className={'image-card' + (open === img.id ? ' is-open' : '')} key={img.id}>
                <button className="image-thumb" onClick={() => setOpen(open === img.id ? null : img.id)}>
                  {/* A PDF has no thumbnail to show, so it gets a document
                      tile rather than a broken image. */}
                  {isPdf(img) ? (
                    <span className="doc-tile">
                      <Icon name="document-text" size={24} />
                      <span>PDF</span>
                    </span>
                  ) : (
                    <img src={api.imageUrl(img.id)} alt={img.caption || 'Study image'} loading="lazy" />
                  )}
                </button>
                <div className="image-meta">
                  <span className="image-title">{img.caption || 'Untitled'}</span>
                  {img.analysis_state === 'analyzing' && <span className="meta">Reading…</span>}
                  {img.analysis_state === 'error' && (
                    <span className="meta" style={{ color: 'var(--danger)' }}>{img.analysis_error}</span>
                  )}
                  {reading && <span className="meta">{reading.kind}</span>}
                </div>

                {open === img.id && (
                  <div className="image-detail">
                    {reading ? (
                      <>
                        {!reading.hasStudyMaterial && (
                          <p className="meta" style={{ marginBottom: 8 }}>
                            No study material found in this image.
                          </p>
                        )}
                        <div className="image-reading">{reading.content}</div>
                        {reading.concepts.length > 0 && (
                          <div className="image-concepts">
                            {reading.concepts.map((c, i) => <span className="learn-concept" key={i}>{c}</span>)}
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="meta">
                        {img.analysis_state === 'analyzing' ? 'Reading it…' : 'Not read yet.'}
                      </p>
                    )}

                    {/* Every other action here is retrieval, which assumes you
                        understood it once. This is the one for material you
                        haven't got yet. */}
                    {explaining === img.id && <p className="meta">Working through it…</p>}
                    {explanations[img.id] && (
                      <div className="image-explanation">{explanations[img.id]}</div>
                    )}

                    <div className="image-actions">
                      {reading?.hasStudyMaterial && (
                        <>
                          <button
                            className="btn secondary"
                            onClick={() => explain(img)}
                            disabled={explaining !== null}
                          >
                            <Icon name="book" size={16} />
                            {explanations[img.id] ? 'Explain again' : 'Explain this'}
                          </button>
                          <a className="btn secondary" href={`#/learn?mode=recall&kind=image&id=${img.id}`}>
                            <Icon name="layers" size={16} /> Quiz me
                          </a>
                          <a className="btn secondary" href={`#/learn?mode=practice&kind=image&id=${img.id}`}>
                            <Icon name="sparkles" size={16} /> Practice
                          </a>
                          <a className="btn secondary" href={`#/learn?mode=teach-back&kind=image&id=${img.id}`}>
                            Teach it back
                          </a>
                        </>
                      )}
                      {isPdf(img) && (
                        <a className="btn secondary" href={api.imageUrl(img.id)} target="_blank" rel="noopener">
                          <Icon name="link" size={16} /> Open PDF
                        </a>
                      )}
                      <button className="btn secondary" onClick={() => reread(img)}>
                        <Icon name="arrow-sync" size={16} /> Re-read
                      </button>
                      <button className="btn secondary" onClick={() => remove(img)}>
                        <Icon name="dismiss" size={16} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
