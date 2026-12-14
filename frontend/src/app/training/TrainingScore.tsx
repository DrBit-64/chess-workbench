import { useLayoutEffect, useRef } from 'react';

import { GameReviewEnginePanel } from '../gameNotebook/GameReviewEnginePanel';
import { moveEvaluationDescription } from '../moveNotation';
import { pairMainline } from '../scoreTreeLayout';
import type { Run } from './api';
import '../gameNotebook/gameReviewNotation.css';

import { reviewScore, type useTrainingReview } from './useTrainingReview';

export function TrainingScore({
  run,
  review,
  index,
  pendingSan,
  visible,
  busy,
  choose,
}: {
  run: Run;
  review: ReturnType<typeof useTrainingReview>;
  index: number;
  pendingSan?: string;
  visible: boolean;
  busy: boolean;
  choose: (i: number) => void;
}) {
  const boardList = useRef<HTMLDivElement>(null);
  const { source, result } = run;
  const steps = pendingSan
    ? [...run.steps, { san: pendingSan, error: '' }]
    : run.steps;
  const startScore = reviewScore(run, review.scores, 0);
  const rows = pairMainline(
    steps.map((_, i) => i + 1),
    source.fen,
  );
  useLayoutEffect(() => {
    const list = boardList.current;
    const active = list?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!list || !active) return;
    // Scroll only the notation, leaving the board and engine controls in place.
    function reveal() {
      if (!list?.clientHeight || !active) return;
      const rect = list.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.top < rect.top) list.scrollTop += item.top - rect.top;
      else if (item.bottom > rect.bottom)
        list.scrollTop += item.bottom - rect.bottom;
    }
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(active);
    return () => observer.disconnect();
  }, [index, visible, result]);

  function cell(
    ply: number | undefined,
    number: number,
    side: 'white' | 'black',
  ) {
    if (!ply) return <span className="nb-notation-empty" aria-hidden="true" />;
    const step = steps[ply - 1];
    const value = reviewScore(run, review.scores, ply);
    const mistake =
      (result || run.options.feedback === 'instant') && step.error;
    return (
      <button
        className="nb-notation-move tr-row"
        data-side={side}
        data-mistake={mistake || undefined}
        aria-current={index === ply ? 'step' : undefined}
        aria-label={number + (side === 'white' ? '. ' : '... ') + step.san}
        aria-description={
          [moveEvaluationDescription(value), mistake]
            .filter(Boolean)
            .join('，') || undefined
        }
        disabled={busy}
        onClick={() => choose(ply)}
      >
        <span className="nb-notation-san">{step.san}</span>
        {value && <span className="tr-eval">{value}</span>}
      </button>
    );
  }
  return (
    <section
      className="tr-score tr-box"
      data-open={visible}
      aria-label="本次棋谱"
    >
      {result ? <GameReviewEnginePanel analysis={review} /> : <h2>本次棋谱</h2>}
      <div className="tr-notation nb-notation" ref={boardList}>
        <button
          className="nb-notation-start tr-start"
          aria-label="起始局面"
          aria-current={!index ? 'step' : undefined}
          disabled={busy}
          onClick={() => choose(0)}
        >
          起始局面
          {startScore && <span className="tr-eval">{startScore}</span>}
        </button>
        {rows.map((row) => (
          <div className="nb-notation-row" key={row.number}>
            <span className="nb-notation-number" aria-hidden="true">
              {row.number}.
            </span>
            {cell(row.white, row.number, 'white')}
            {cell(row.black, row.number, 'black')}
          </div>
        ))}
        {!steps.length && <p className="tr-muted">走棋后在此回看。</p>}
        {result &&
          run.discarded.map((line, j) => (
            <details key={j}>
              <summary>回退前的棋步 {j + 1}</summary>
              <p>{line.map((x) => x.san).join(' ')}</p>
            </details>
          ))}
        {index !== steps.length && (
          <button className="nb-btn" onClick={() => choose(steps.length)}>
            回到最新局面
          </button>
        )}
      </div>
    </section>
  );
}
