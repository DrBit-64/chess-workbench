import { requestJson } from '../../logic/api/client';
import type { operations } from '../../types/api.generated';

type Output<K extends keyof operations> = operations[K] extends {
  responses: { 200: { content: { 'application/json': infer T } } };
}
  ? T
  : never;
type Input<K extends keyof operations> = operations[K] extends {
  requestBody: { content: { 'application/json': infer T } };
}
  ? T
  : never;
// Response serializers include defaults and nulls. Generated schemas mark defaults optional.
type Full<T> = T extends object ? { [K in keyof T]-?: Full<T[K]> } : T;
export type Attempt = Full<Output<'getTrainingAttempt'>>;
export type Run = Attempt['state'];
export type Source = Run['source'];
export type Options = Run['options'];
export type Command = Input<'advanceTraining'>;
export type Detail = Full<Output<'getTrainingItem'>>;
export type Catalog = Full<Output<'listTrainingItems'>>;
export type Resources = Full<Output<'getTrainingResources'>>;
export type Settings = Resources['settings'];
export type History = Detail['history'][number];
export type Item = Detail['item'];
export type Imported = Output<'importTrainingRows'>;
export const root = '/api/training';
export function send<T>(
  url: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
  signal?: AbortSignal,
) {
  return requestJson<T>(root + url, {
    method,
    signal: signal ?? AbortSignal.timeout(60000),
    body: body ? JSON.stringify(body) : undefined,
  });
}
export function prepare(body: Input<'prepareTraining'>) {
  return send<Output<'prepareTraining'>>('/prepare', body);
}
export const opponents = {
  resist: '顽强防守',
  stockfish: '标准引擎',
  maia: '拟人对手',
};
export const goals = { win: '取胜', draw: '至少守和', free: '自由续弈' };
export const kinds = {
  game: '实战',
  book: '棋书',
  bookmark: '收藏',
  fen: '自选',
  engine: '引擎',
  public: '公共题库',
};
export const ratings = ['重来', '困难', '良好', '简单'];
export const colors = { w: '白方', b: '黑方' };
export function date(value: string) {
  return new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
export function origin(s: Source) {
  if (s.course)
    return (
      '/learn/' +
      s.course +
      '?' +
      new URLSearchParams({
        ...(s.module ? { module: s.module } : {}),
        occurrence: s.occurrence!,
      })
    );
  if (s.bookmark) return '/games/positions/' + s.bookmark + '/practice';
  if (s.game) return '/games/' + s.game + '?node=' + (s.original ?? s.node);
  if (s.kind === 'engine') return analysis(s.fen);
  return '/practice?tab=' + (s.kind === 'public' ? 'public' : 'mine');
}
export function analysis(fen: string) {
  return '/analysis?fen=' + encodeURIComponent(fen);
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : '连接中断，请重试';
}
export function verdict(v: Run['initial']) {
  return (
    (v.value === null
      ? '结果未知'
      : v.value === 0
        ? '和棋'
        : v.value > 0
          ? '白胜'
          : '黑胜') + (v.estimated ? '（估计）' : '')
  );
}
export function side(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}
export function defaults(detail: Detail): Options {
  const s = detail.item.source;
  const mine = side(s.fen);
  const val = detail.verdict.value;
  let stored: Partial<Options> = {};
  try {
    stored =
      JSON.parse(localStorage.getItem('practice.options.v1') ?? '{}') ?? {};
  } catch {
    /* optional preference */
  }
  return {
    side: mine,
    mode: s.lines.length ? 'line' : 'play',
    goal: val === 0 ? 'draw' : val === (mine === 'w' ? 1 : -1) ? 'win' : 'free',
    opponent: stored.opponent ?? 'resist',
    budget: stored.budget ?? 1800,
    elo: stored.elo ?? 1500,
    model: stored.model ?? 'maia3-5m',
    feedback: stored.feedback ?? 'instant',
  };
}
