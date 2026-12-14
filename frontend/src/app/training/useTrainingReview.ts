import { useMemo } from 'react';
import { scoreLabel, type EvaluationScore } from '../courseEvaluation';
import { useScoreReviewEngine } from '../gameNotebook/useGameReviewEngine';
import { indexScorePositions } from '../scoreEvaluations';
import type { Run } from './api';

function recordedScore(v: Run['initial']): EvaluationScore | undefined {
  if (v.mate != null || v.score_cp != null)
    return { mate: v.mate, score_cp: v.score_cp, wdl: null };
  // A categorical estimate from an older attempt has no numeric equivalent.
  if (v.estimated || v.value == null) return;
  return {
    mate: null,
    score_cp: null,
    wdl: [Number(v.value > 0), Number(v.value === 0), Number(v.value < 0)],
  };
}

export function useTrainingReview(
  id: string,
  run: Run | undefined,
  cursor?: number,
) {
  // Do not even look up cached evaluations while the exercise is in progress.
  const finished = run?.result ? run : undefined;
  const positions = useMemo(() => {
    const fens = finished
      ? [finished.source.fen, ...finished.steps.map((m) => m.fen)]
      : [];
    return indexScorePositions(
      fens.map((fen, ply) => ({
        id: String(ply),
        fen,
        analyze: true,
        hasContinuation: ply < fens.length - 1,
      })),
    );
  }, [finished]);
  const index = cursor ?? finished?.steps.length ?? 0;
  const position = positions.positions[index];
  const review = useScoreReviewEngine(
    id,
    positions,
    position?.fen,
    position?.id,
    false,
  );
  const current = finished?.steps[index - 1]?.verdict ?? finished?.initial;
  const fallback = current && recordedScore(current);
  return {
    ...review,
    currentLine: review.currentLine ?? fallback,
    scoreSource: review.scoreSource ?? (fallback ? current?.source : undefined),
  };
}

export function reviewScore(
  run: Run,
  scores: ReadonlyMap<string, string>,
  ply: number,
) {
  if (!run.result) return;
  const label = scores.get(String(ply));
  if (label) return label;
  const stored = recordedScore(run.steps[ply - 1]?.verdict ?? run.initial);
  return stored ? scoreLabel(stored) : undefined;
}
