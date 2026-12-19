import { useEffect, useState } from 'react';
import type { Flashcard } from '../lib/api';
import Icon from './Icon';

export default function Flashcards({ cards }: { cards: Flashcard[] }) {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);

  useEffect(() => { setIndex(0); setFlipped(false); }, [cards]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // These are window-level shortcuts, so bail out when the user is really
      // typing or operating a control — otherwise Space/Enter would flip the
      // card instead of activating the focused button or entering a space.
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(target.tagName))) return;

      if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') prev();
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setFlipped((f) => !f); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, cards.length]);

  if (cards.length === 0) return <p className="empty">No flashcards in this study pack.</p>;
  const card = cards[index];

  function next() { setFlipped(false); setIndex((i) => (i + 1) % cards.length); }
  function prev() { setFlipped(false); setIndex((i) => (i - 1 + cards.length) % cards.length); }

  return (
    <div className="flashcards">
      <div className="flashcard" onClick={() => setFlipped((f) => !f)} role="button" tabIndex={0}>
        <div className="flashcard-label">{flipped ? 'Answer' : 'Question'}</div>
        <div className="flashcard-text">{flipped ? card.back : card.front}</div>
        <div className="flashcard-hint">Click, Space, or Enter to flip</div>
      </div>
      <div className="flashcard-controls">
        <button className="btn secondary" onClick={prev}><Icon name="chevron-left" size={16} /> Prev</button>
        <span className="mono">{index + 1} / {cards.length}</span>
        <button className="btn secondary" onClick={next}>Next <Icon name="chevron-right" size={16} /></button>
      </div>
    </div>
  );
}
