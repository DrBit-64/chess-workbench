import { Chess, type Move, type Square } from 'chess.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { WorkbenchBoard } from '../../components/WorkbenchBoard';
import { ReaderFullscreenButton } from '../../components/ReaderFullscreenButton';
import { CourseEvaluationBar } from '../CourseEvaluationBar';
import { TrainingScore } from './TrainingScore';
import { useTrainingReview, reviewScore } from './useTrainingReview';
import { ApiError } from '../../logic/api/client';
import { lichessSquareStyles } from '../boardInteraction';
import { PromotionDialog } from '../gameNotebook/PromotionDialog';
import { NotebookDialog } from '../gameNotebook/NotebookDialog';
import {
  type Attempt,
  type Catalog,
  type Command,
  type Run,
  type Source,
  type Options,
  send,
  side,
  colors,
  goals,
  opponents,
  origin,
  analysis,
  verdict,
  ratings,
  date,
  message,
  prepare,
} from './api';

const tabs = ['任务', '棋谱', '原文'] as const;
type Tab = (typeof tabs)[number];
function pgn(run: Run) {
  const game = new Chess(run.source.fen);
  for (const step of run.steps) game.move(step.uci);
  return (
    'data:application/x-chess-pgn;charset=utf-8,' +
    encodeURIComponent(game.pgn())
  );
}
function notation(fen: string, san: string) {
  const fields = fen.split(' ');
  return fields[5] + (fields[1] === 'w' ? '. ' : '... ') + san;
}

function SourcePanel({ s }: { s: Source }) {
  const [page, setPage] = useState(0);
  const [failed, setFailed] = useState(false);
  return (
    <div className="tr-stack">
      <h3>{s.title}</h3>
      {s.san && <p>原局着法 · {notation(s.fen, s.san)}</p>}
      <p className="tr-prose">
        {s.note ||
          (!s.lines.length && !s.pages.length
            ? '此处没有评注。可返回来源查看上下文。'
            : '')}
      </p>
      {s.lines.map((line, i) => {
        const game = new Chess(s.fen);
        return <p key={i}>{line.map((m) => game.move(m).san).join(' ')}</p>;
      })}
      {s.link && (
        <a href={s.link} target="_blank" rel="noreferrer">
          查看 Lichess 原局
        </a>
      )}
      {s.pages.length > 0 && (
        <>
          <div className="tr-actions">
            <button
              className="nb-btn"
              disabled={!page}
              onClick={() => {
                setFailed(false);
                setPage(page - 1);
              }}
            >
              上一页
            </button>
            <span>第 {s.pages[page].split('/').at(-1)} 页</span>
            <button
              className="nb-btn"
              disabled={page + 1 >= s.pages.length}
              onClick={() => {
                setFailed(false);
                setPage(page + 1);
              }}
            >
              下一页
            </button>
          </div>
          {failed ? (
            <p>原书页不可用。</p>
          ) : (
            <a href={s.pages[page]} target="_blank" rel="noreferrer">
              <img
                src={s.pages[page]}
                alt="原书扫描页，点击放大"
                onError={() => setFailed(true)}
              />
            </a>
          )}
        </>
      )}
    </div>
  );
}

function Summary({ run, finalScore }: { run: Run; finalScore?: string }) {
  const last = run.steps.at(-1)?.verdict ?? run.initial;
  const won = run.result.endsWith(run.options.side === 'w' ? '1-0' : '0-1');
  const achieved =
    won || (run.options.goal === 'draw' && run.result.endsWith('1/2-1/2'));
  const uncertain = [run.initial, ...run.steps.map((x) => x.verdict)].some(
    (v) => v.estimated || v.value === null,
  );
  return (
    <div className="tr-stack tr-summary">
      <h2>{run.result}</h2>
      {run.options.mode === 'play' && (
        <>
          <p>
            {last.estimated || last.value === null
              ? finalScore
                ? '结束时评分 · ' + finalScore + '（白方视角）'
                : '结束时局面暂无评分'
              : '结束时局面 · ' + verdict(last)}
            <br />
            {uncertain
              ? '部分局面无法精确判定'
              : run.errors.length
                ? '曾丢失理论结果'
                : run.options.goal === 'draw'
                  ? '全程至少保和'
                  : run.options.goal === 'win'
                    ? '全程保胜'
                    : '未丢失理论结果'}
          </p>
          {run.result === '提前结束' ? (
            <p className="tr-muted">未走至终局，本轮不计为已兑现。</p>
          ) : (
            run.options.goal !== 'free' && (
              <p className={achieved ? 'tr-success' : 'tr-mistake'}>
                最终{achieved ? '达成' : '未达成'}目标 ·{' '}
                {goals[run.options.goal]}
              </p>
            )
          )}
        </>
      )}
      {run.errors.map((m, i) => (
        <div className="tr-mistake" key={i}>
          {i ? '失误' : '首次失误'} · {notation(m.fen, m.san)} {m.reason}{' '}
          <Link to={analysis(m.fen)}>分析错前局面</Link>
        </div>
      ))}
      <span className="tr-muted">
        {run.assisted.length
          ? '使用辅助 · ' + run.assisted.join('、')
          : '未使用辅助'}
      </span>
    </div>
  );
}

export function Match({ id }: { id: string }) {
  const [record, setRecord] = useState<Attempt>();
  const [busy, setBusy] = useState<Command['action']>();
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState<number>();
  const [tab, setTab] = useState<Tab>('任务');
  const [flip, setFlip] = useState(false);
  const [selected, select] = useState<Square>();
  const [promotion, promote] = useState<Move[]>();
  const [pendingMove, setPendingMove] = useState<Move>();
  const [confirm, setConfirm] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [reloading, reload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [next, setNext] = useState('');
  const flight = useRef<AbortController>();
  const tray = useRef<HTMLElement>(null);
  const url = '/attempts/' + id;
  function cancel() {
    flight.current?.abort();
    flight.current = undefined;
  }
  useEffect(() => {
    const controller = new AbortController();
    flight.current = controller;
    void send<Attempt>(
      url,
      undefined,
      'GET',
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    )
      .then((r) => {
        if (!controller.signal.aborted) {
          setRecord(r);
          setError('');
          setConflict(false);
          setCursor(undefined);
          select(undefined);
          promote(undefined);
          setBusy(undefined);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      })
      .finally(() => {
        if (flight.current === controller) flight.current = undefined;
      });
    return cancel;
  }, [url, reloading]);
  const run = record?.state;
  const review = useTrainingReview(id, run, cursor);
  useEffect(() => {
    if (!run?.rating) return;
    const controller = new AbortController();
    void send<Catalog>(
      '/items?tab=today',
      undefined,
      'GET',
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((data) => {
        const c = data.cards[0];
        if (c && !controller.signal.aborted)
          setNext('/practice?item=' + c.item_id + '&card=' + c.id);
      })
      .catch(() => {
        /* The review list is always reachable. */
      });
    return () => controller.abort();
  }, [run?.rating]);
  const last = run?.steps.at(-1);
  const liveFen = last?.fen ?? run?.source.fen;
  const mine = !!liveFen && run?.options.side === side(liveFen);
  const opponent = !!run && !run.result && !run.pending && !mine;
  const waiting = busy === 'reply' || opponent;
  const canPlay =
    mine &&
    !busy &&
    !promotion &&
    !confirm &&
    !run?.pending &&
    !run?.result &&
    cursor === undefined &&
    !error;
  async function act(action: Command['action'], data: Partial<Command> = {}) {
    if (busy === 'reply' && (action === 'undo' || action === 'finish'))
      cancel();
    if (!record || flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    select(undefined);
    setBusy(action);
    setError('');
    try {
      const cmd: Command = {
        expected_version: record.version,
        action,
        ...data,
      };
      const next = await send<Attempt>(
        url,
        cmd,
        'POST',
        AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
      );
      if (
        flight.current !== controller ||
        next.id !== id ||
        next.version < record.version
      )
        return;
      setRecord(next);
      if (!record.state.result) setCursor(undefined);
      if (
        next.state.pending ||
        next.state.result ||
        action === 'hint' ||
        action === 'retry'
      ) {
        setTab('任务');
        if (tray.current) tray.current.scrollTop = 0;
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(message(e));
        setConflict(e instanceof ApiError && e.status === 409);
        if (tray.current) tray.current.scrollTop = 0;
        setTab('任务');
      }
    } finally {
      if (flight.current === controller) {
        flight.current = undefined;
        setPendingMove(undefined);
        setBusy(undefined);
      }
    }
  }
  useEffect(() => {
    if (!opponent || busy || error || cursor !== undefined) return;
    const timer = setTimeout(() => void act('reply'), 180);
    return () => clearTimeout(timer);
  });
  const recovery = (
    <div className="tr-stack">
      <p role="alert">{error}</p>
      <div className="tr-actions">
        <button
          className="nb-btn"
          onClick={() => {
            cancel();
            reload((n) => n + 1);
          }}
        >
          重新载入
        </button>
        {!conflict && opponent && (
          <>
            <button className="nb-btn" onClick={() => void act('standard')}>
              改用标准引擎
            </button>
            <button className="nb-btn" onClick={() => void act('finish')}>
              结束练习
            </button>
          </>
        )}
      </div>
    </div>
  );
  if (!record || !run || !liveFen)
    return (
      <section className="nb-catalog">
        <Link to="/practice">返回练习</Link>
        {error ? recovery : <p>正在恢复练习…</p>}
      </section>
    );
  const { source: s, steps, options: opt } = run;
  const scripted = opt.mode === 'line';
  const i = cursor ?? steps.length;
  const step = steps[i - 1];
  const fen = pendingMove?.after ?? step?.fen ?? s.fen;
  const current = step?.verdict ?? run.initial;
  const showEngine = Boolean(run.result && review.live.enabled);
  const notices = run.result
    ? [...new Set(steps.map((m) => m.notice).filter(Boolean))]
    : [];
  const enabled = !busy && !error && (cursor === undefined || !!run.result);
  const canInterrupt = enabled || busy === 'reply';
  const orientation = (opt.side === 'w') !== flip ? 'white' : 'black';
  function choose(index: number) {
    select(undefined);
    setCursor(index === steps.length ? undefined : index);
  }
  function submitMove(chosen: Move) {
    if (flight.current) return;
    // Preview only. The confirmed attempt still owns the turn, verdict and reply.
    setPendingMove(chosen);
    void act('move', { uci: chosen.lan });
  }
  function move(from: Square, to: Square) {
    if (!canPlay || !liveFen || flight.current) return false;
    const legal = new Chess(liveFen)
      .moves({ square: from, verbose: true })
      .filter((m) => m.to === to);
    if (!legal.length) return false;
    if (legal[0].promotion) {
      select(undefined);
      promote(legal);
    } else submitMove(legal[0]);
    return true;
  }
  function click(square: Square) {
    if (!canPlay || !liveFen || flight.current) return;
    if (selected && move(selected, square)) return;
    const game = new Chess(liveFen);
    select(
      selected !== square && game.get(square)?.color === game.turn()
        ? square
        : undefined,
    );
  }
  async function restart(options: Options) {
    if (!record || flight.current) return;
    const control = new AbortController();
    flight.current = control;
    try {
      const r = await prepare({
        action: 'start',
        item_id: record.item_id,
        options,
      });
      if (!control.signal.aborted)
        void navigate('/practice?run=' + r.attempt_id, {
          replace: true,
          state: location.state,
        });
    } catch (e) {
      if (!control.signal.aborted) setError(message(e));
    } finally {
      if (flight.current === control) flight.current = undefined;
    }
  }
  const toolbar = (
    <nav className="tr-tools" aria-label="练习棋盘操作">
      {location.state?.practiceList ? (
        <button onClick={() => void navigate(-1)}>返回列表</button>
      ) : (
        <Link to="/practice">练习</Link>
      )}
      <button
        aria-label="上一步"
        disabled={!i || !!busy}
        onClick={() => choose(i - 1)}
      >
        ‹
      </button>
      <button
        aria-label="下一步"
        disabled={i === steps.length || !!busy}
        onClick={() => choose(i + 1)}
      >
        ›
      </button>
      <button
        aria-label="翻转棋盘"
        title="翻转棋盘"
        onClick={() => {
          select(undefined);
          setFlip(!flip);
        }}
      >
        翻转
      </button>
      <ReaderFullscreenButton />
    </nav>
  );
  const answer =
    run.revealed || run.result ? (
      <SourcePanel s={s} />
    ) : (
      <button
        className="nb-btn"
        disabled={!enabled || waiting}
        onClick={() => void act('source')}
      >
        查看原文与答案（记为辅助）
      </button>
    );
  const returnLink = record.available ? (
    <Link to={origin(s)}>
      {s.game && !s.bookmark ? '返回原谱' : s.course ? '返回章节' : '返回来源'}
    </Link>
  ) : (
    <span>出处不可用，已保留快照</span>
  );
  const task = (
    <section
      className="tr-task tr-box"
      ref={tray}
      data-open={tab === '任务'}
      aria-label="练习任务"
    >
      <header>
        <strong>
          执{colors[opt.side]} · {scripted ? '按谱作答' : goals[opt.goal]}
        </strong>
        {returnLink}
      </header>
      <div className="tr-stack">
        {error && recovery}
        {cursor !== undefined && (
          <div className="tr-stack">
            <h2>
              正在回看 ·{' '}
              {step
                ? notation(steps[i - 2]?.fen ?? s.fen, step.san)
                : '起始局面'}
            </h2>
            <button
              className="nb-btn primary"
              onClick={() => choose(steps.length)}
            >
              回到最新局面
            </button>
          </div>
        )}
        {run.result ? (
          <>
            <Summary
              run={run}
              finalScore={reviewScore(run, review.scores, steps.length)}
            />
            {!run.rating ? (
              <>
                <strong>本轮自评 · 评分后安排复习</strong>
                <div className="tr-grades">
                  {ratings.map((r, j) => (
                    <button
                      className="nb-btn"
                      disabled={!enabled}
                      key={r}
                      onClick={() => void act('grade', { rating: j + 1 })}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p className="tr-success">
                已评为{ratings[run.rating - 1]} · 下次{' '}
                {run.next_due && date(run.next_due)}
              </p>
            )}
            <div className="tr-actions">
              <Link className="nb-btn primary" to={next || '/practice'}>
                {run.rating ? (next ? '下一题' : '返回今日复习') : '跳过评分'}
              </Link>
              <button
                className="nb-btn"
                disabled={!enabled}
                onClick={() => void restart(opt)}
              >
                再练一次
              </button>
              {scripted && (
                <Link
                  className="nb-btn"
                  to={'/practice?free=1&item=' + record.item_id}
                >
                  转入自由续弈
                </Link>
              )}
            </div>
            <div className="tr-actions">
              <Link to={analysis(fen)}>分析此局面</Link>
              <a href={pgn(run)} download="practice.pgn">
                导出 PGN
              </a>
              {record.source_version &&
                steps.length > 0 &&
                (run.saved ? (
                  <Link
                    to={
                      s.course
                        ? origin({ ...s, occurrence: run.saved })
                        : '/games/' + s.game + '?node=' + run.saved
                    }
                  >
                    已保存变例
                  </Link>
                ) : (
                  <button
                    disabled={!enabled}
                    className="nb-btn"
                    onClick={() => setConfirm(true)}
                  >
                    保存为变例
                  </button>
                ))}
            </div>
            {!scripted &&
              (notices.length > 0 ||
                (step && Object.keys(step.risks).length > 0)) && (
                <details>
                  <summary>对手详情</summary>
                  {notices.map((note) => (
                    <p key={note}>{note}</p>
                  ))}
                  {step && Object.keys(step.risks).length > 0 && (
                    <p className="tr-muted">
                      当前防守候选的诱错概率 ·{' '}
                      {Object.entries(step.risks)
                        .map(([u, p]) => u + ' ' + (100 * p).toFixed(1) + '%')
                        .join('，')}
                    </p>
                  )}
                </details>
              )}
          </>
        ) : (
          <>
            {scripted && s.prompt && <p>{s.prompt}</p>}
            {cursor === undefined && (
              <h2
                role="status"
                className={run.pending ? 'tr-mistake' : undefined}
              >
                {run.pending
                  ? last?.error
                  : waiting
                    ? '对手思考中…'
                    : busy === 'move'
                      ? '正在判定…'
                      : '轮到你走'}
              </h2>
            )}
            {run.pending && (
              <div className="tr-actions">
                <button
                  className="nb-btn primary"
                  disabled={!enabled}
                  onClick={() => void act('retry')}
                >
                  重试
                </button>
                {!scripted && (
                  <button
                    className="nb-btn"
                    disabled={!enabled}
                    onClick={() => void act('continue')}
                  >
                    继续看对手应招
                  </button>
                )}
              </div>
            )}
            {!pendingMove && run.hint && (
              <p className="tr-success">{run.hint}</p>
            )}
            {!scripted && (
              <p className="tr-muted">
                {opponents[opt.opponent]} ·{' '}
                {opt.feedback === 'instant' ? '立即提示' : '结束后复盘'}
                <br />
                {pendingMove ? (
                  <>已走 · {pendingMove.san}</>
                ) : (
                  <>
                    {last && last.by !== '我'
                      ? '实际应招 · ' + last.by + ' · '
                      : ''}
                    裁判 · {current.source}
                    {current.estimated ? ' 估计' : ''}
                  </>
                )}
              </p>
            )}
            <div className="tr-actions">
              <button
                className="nb-btn"
                disabled={!enabled || waiting}
                onClick={() => void act('hint')}
              >
                {run.pending ? '查看可行着法' : '提示'}
              </button>
              <button
                className="nb-btn"
                disabled={!canInterrupt || !steps.some((m) => m.by === '我')}
                onClick={() => void act('undo')}
              >
                悔棋
              </button>
              {!pendingMove && current.claim && mine && !scripted && (
                <button
                  className="nb-btn"
                  disabled={!enabled}
                  onClick={() => void act('claim')}
                >
                  申和
                </button>
              )}
              <button
                className="nb-btn"
                disabled={!canInterrupt}
                hidden={!!error && !conflict && opponent}
                onClick={() => void act('finish')}
              >
                结束练习
              </button>
            </div>
            {!pendingMove && last?.notice && <p>{last.notice}</p>}
            {waiting &&
              !error &&
              !scripted &&
              opt.opponent !== 'stockfish' &&
              !steps.some((m) => m.by !== '我') && (
                <p className="tr-muted">首次加载模型可能需要几秒。</p>
              )}
          </>
        )}
        {!run.result && (
          <Link
            className="tr-muted"
            to={'/practice?item=' + record.item_id}
            state={location.state}
            replace
          >
            重新设置并开练
          </Link>
        )}
        <details
          className="tr-desktop-source"
          onToggle={(e) => setSourceOpen(e.currentTarget.open)}
        >
          <summary>原文与答案</summary>
          {sourceOpen && answer}
        </details>
      </div>
    </section>
  );
  return (
    <main className="training tr-match">
      <div
        className={
          showEngine ? 'tr-board course-board-with-evaluation' : 'tr-board'
        }
      >
        <WorkbenchBoard
          id="training-board"
          fitReaderPane
          position={fen}
          boardOrientation={orientation}
          customArrows={showEngine ? review.live.arrows : undefined}
          evaluationBar={
            showEngine && (
              <CourseEvaluationBar
                line={review.currentLine}
                outcome={review.live.outcome}
                orientation={orientation}
              />
            )
          }
          customSquareStyles={lichessSquareStyles(
            fen,
            selected,
            pendingMove?.lan ?? step?.uci,
          )}
          arePiecesDraggable={canPlay}
          onSquareClick={click}
          onPieceDrop={move}
        />
      </div>
      {toolbar}
      <nav className="tr-switch tr-tabs">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <TrainingScore
        run={run}
        review={review}
        index={pendingMove ? steps.length + 1 : i}
        pendingSan={pendingMove?.san}
        visible={tab === '棋谱'}
        busy={!!busy}
        choose={choose}
      />
      {task}
      {tab === '原文' && (
        <section className="tr-mobile-source tr-box">{answer}</section>
      )}
      {promotion && (
        <PromotionDialog
          onClose={() => promote(undefined)}
          onChoose={(piece) => {
            const chosen = promotion.find((move) => move.promotion === piece);
            promote(undefined);
            if (chosen) submitMove(chosen);
          }}
        />
      )}
      {confirm && (
        <NotebookDialog title="保存为变例" onClose={() => setConfirm(false)}>
          <p>
            从 {s.title} 的第 {s.fen.split(' ')[5]} 回合，{colors[side(s.fen)]}
            走棋前写入。
          </p>
          <p>已有着法沿用原节点，新增着法排在现有变化之后。</p>
          <p>{steps.map((x) => x.san).join(' ')}</p>
          <button
            className="nb-btn primary"
            onClick={() => {
              setConfirm(false);
              void act('save', { source_version: record.source_version });
            }}
          >
            确认保存
          </button>
        </NotebookDialog>
      )}
    </main>
  );
}
