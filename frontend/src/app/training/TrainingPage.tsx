import { useEffect, useRef, useState } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { WorkbenchBoard } from '../../components/WorkbenchBoard';
import {
  type Detail,
  type Options,
  type Resources,
  type Item,
  type History,
  prepare,
  defaults,
  send,
  origin,
  colors,
  side,
  goals,
  opponents,
  ratings,
  date,
  message,
  verdict,
  kinds,
} from './api';
import { Match } from './Match';
import { Library } from './Library';
import { MaiaInstall } from './Preferences';
import '../gameNotebook/notebookCatalog.css';
import './training.css';

export default function TrainingPage() {
  const [params] = useSearchParams();
  const key = params.get('run');
  if (key) return <Match key={key} id={key} />;
  if (params.has('item') || params.has('from'))
    return <LoadItem key={params.toString()} params={params} />;
  return <Library />;
}

export function Attempts({ rows }: { rows: History[] }) {
  return (
    <div className="tr-attempts">
      {rows.map((r) => (
        <Link key={r.id} to={'/practice?run=' + r.id}>
          <span>
            {date(r.updated_at)} · {r.moves} 手
          </span>
          <strong>
            {r.result || '继续练习'} {r.rating ? ratings[r.rating - 1] : ''}
          </strong>
        </Link>
      ))}
    </div>
  );
}

function LoadItem({ params }: { params: URLSearchParams }) {
  const [data, setData] = useState<[Detail, Resources]>();
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      const id =
        params.get('item') ??
        (
          await send<Item>('/items', {
            kind: params.get('from'),
            ref: params.get('ref'),
            fen: params.get('fen') ?? '',
            before: params.has('before'),
          })
        ).id;
      const payload = await Promise.all([
        send<Detail>('/items/' + id),
        send<Resources>('/resources'),
      ]);
      if (active) setData(payload);
    }
    void load().catch((e) => {
      if (active) setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [params, nonce]);
  if (data)
    return <Setup detail={data[0]} resources={data[1]} params={params} />;
  return (
    <section className="nb-catalog">
      <Link to="/practice">返回练习</Link>
      <p role="status">{error || '正在读取局面…'}</p>
      {error && (
        <button
          className="nb-btn"
          onClick={() => {
            setError('');
            setNonce((n) => n + 1);
          }}
        >
          重试
        </button>
      )}
    </section>
  );
}
function Setup({
  detail,
  resources,
  params,
}: {
  detail: Detail;
  resources: Resources;
  params: URLSearchParams;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { source: s, id } = detail.item;
  const [opt, set] = useState<Options>(
    () =>
      detail.cards.find((c) => c.id === params.get('card'))?.options ?? {
        ...defaults(detail),
        ...(params.has('free') ? { mode: 'play' as const } : {}),
      },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState('');
  const token = useRef<string>();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    window.scrollTo(0, 0);
    return () => {
      active.current = false;
    };
  }, []);
  const enrolling = params.has('enroll');
  const scripted = opt.mode === 'line';
  const options: Options = scripted
    ? { ...opt, goal: 'free', side: side(s.fen) }
    : opt;
  const enrolled = detail.cards.find(
    (c) =>
      c.options.side === options.side &&
      c.options.goal === options.goal &&
      c.options.mode === options.mode,
  );
  const val = detail.verdict.value;
  const mine = val === null ? null : val * (options.side === 'w' ? 1 : -1);
  const pieces = s.fen.split(' ')[0].replace(/[1-8/]/g, '').length;
  const missingModel =
    opt.opponent !== 'stockfish' && !resources.models.includes(opt.model);
  const outsideTable = opt.opponent === 'resist' && val === null;
  function change(patch: Partial<Options>) {
    token.current = undefined;
    setAdded('');
    setError('');
    set({ ...opt, ...patch });
  }
  async function begin(enroll: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      try {
        localStorage.setItem('practice.options.v1', JSON.stringify(opt));
      } catch {
        /* optional preference */
      }
      token.current ??= crypto.randomUUID?.();
      const r = await prepare({
        action: enroll ? 'enroll' : 'start',
        options,
        item_id: id,
        attempt_id: token.current,
      });
      if (!active.current) return;
      if (r.attempt_id)
        void navigate('/practice?run=' + r.attempt_id, {
          replace: true,
          state: location.state,
        });
      else setAdded('已加入今日复习');
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const form = (
    <div className="tr-box tr-stack">
      <div className="tr-stack tr-setup-scroll">
        <div>
          <h2>{enrolling ? '加入复习 · 确认练习设置' : '练习设置'}</h2>
          <p className="tr-muted">
            {colors[side(s.fen)]}先走 ·{' '}
            {detail.verdict.value === null
              ? '可自由续弈'
              : verdict(detail.verdict)}
            {!scripted && options.side !== side(s.fen) ? ' · 电脑先走' : ''}
          </p>
        </div>
        {s.lines.length > 0 && (
          <div className="tr-switch">
            {(['line', 'play'] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={mode === opt.mode}
                onClick={() => change({ mode })}
              >
                {mode === 'line' ? '按谱作答' : '自由续弈'}
              </button>
            ))}
          </div>
        )}
        {scripted ? (
          <p>{s.prompt || '按题目收录的变化作答。'}</p>
        ) : (
          <>
            <div className="tr-fields">
              <label>
                我执
                <select
                  value={opt.side}
                  onChange={(e) =>
                    change({
                      side: e.target.value as Options['side'],
                      goal: mine === 0 ? 'draw' : mine === -1 ? 'win' : 'free',
                    })
                  }
                >
                  <option value="w">白方</option>
                  <option value="b">黑方</option>
                </select>
              </label>
              <label>
                目标
                <select
                  value={opt.goal}
                  onChange={(e) =>
                    change({ goal: e.target.value as Options['goal'] })
                  }
                >
                  {Object.entries(goals).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {mine === -1 && (
              <p className="tr-muted">此方理论必败，可换边或自由续弈。</p>
            )}
            <label>
              对手
              <select
                value={opt.opponent}
                onChange={(e) =>
                  change({ opponent: e.target.value as Options['opponent'] })
                }
              >
                {Object.entries(opponents).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {opt.opponent !== 'stockfish' && (
              <label>
                {opt.opponent === 'maia' ? '对手棋力' : '模拟我的棋力'}
                <input
                  type="number"
                  min="400"
                  max="3000"
                  step="50"
                  value={opt.elo || ''}
                  onChange={(e) => change({ elo: Number(e.target.value) })}
                />
              </label>
            )}
            <label>
              失误反馈
              <select
                value={opt.feedback}
                onChange={(e) =>
                  change({ feedback: e.target.value as Options['feedback'] })
                }
              >
                <option value="instant">立即提示</option>
                <option value="later">结束后复盘</option>
              </select>
            </label>
            <details>
              <summary>引擎设置</summary>
              <div className="tr-fields">
                <label>
                  预算（毫秒）
                  <input
                    type="number"
                    min="300"
                    max="10000"
                    value={opt.budget || ''}
                    onChange={(e) => change({ budget: Number(e.target.value) })}
                  />
                </label>
                {opt.opponent !== 'stockfish' && (
                  <label>
                    Maia-3 模型
                    <select
                      value={opt.model}
                      onChange={(e) =>
                        change({ model: e.target.value as Options['model'] })
                      }
                    >
                      {['5m', '23m', '79m'].map((m) => (
                        <option key={m} value={'maia3-' + m}>
                          {m.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </details>
            {outsideTable && (
              <p className="tr-muted">
                {pieces > 7
                  ? `当前有 ${pieces} 子，超出七子表库范围。`
                  : '当前局面没有可靠的表库结果。'}
                {resources.stockfish
                  ? '此时由 Stockfish 应招，暂不模拟你的棋力。'
                  : '此时需要 Stockfish 才能应招。'}
              </p>
            )}
            {missingModel && (
              <div>
                {!outsideTable && (
                  <p className="tr-muted">
                    {opt.opponent === 'resist'
                      ? '仅按表库应招，无法模拟你的棋力。'
                      : resources.stockfish
                        ? '无法模拟对手棋力，将改用 Stockfish。'
                        : '无法模拟对手棋力，仅在表库有可用着法时才能应招。'}
                  </p>
                )}
                <MaiaInstall model={opt.model} data={resources} />
              </div>
            )}
            {!resources.stockfish && (
              <p>
                未检测到 Stockfish。
                <Link to="/practice?settings=1">查看安装方法</Link>
              </p>
            )}
          </>
        )}
        {enrolled && <p>下次复习 · {date(enrolled.due)}</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="tr-actions">
        <button
          className={
            enrolling && !added && !enrolled ? 'nb-btn' : 'nb-btn primary'
          }
          disabled={busy}
          onClick={() => void begin(false)}
        >
          开始练习
        </button>
        <button
          className={
            enrolling && !added && !enrolled ? 'nb-btn primary' : 'nb-btn'
          }
          disabled={busy || !!added || !!enrolled}
          onClick={() => void begin(true)}
        >
          {added || (enrolled ? '已加入复习' : '加入复习')}
        </button>
      </div>
    </div>
  );
  return (
    <main className="training tr-setup">
      <div className="tr-setup-head">
        {location.state?.practiceList ? (
          <button onClick={() => void navigate(-1)}>返回列表</button>
        ) : (
          <Link to="/practice">练习</Link>
        )}
        <span> / {kinds[s.kind]}</span>
        {detail.available ? (
          <Link className="tr-return" to={origin(s)}>
            返回来源
          </Link>
        ) : (
          <span>原出处不可用，使用快照</span>
        )}
      </div>
      <div className="tr-preview">
        <WorkbenchBoard
          id="practice-preview"
          fitReaderPane
          position={s.fen}
          boardOrientation={options.side === 'w' ? 'white' : 'black'}
          arePiecesDraggable={false}
        />
      </div>
      {form}
      <aside className="tr-box tr-stack">
        <h2>{s.title}</h2>
        {s.tags && <p className="tr-muted">{s.tags}</p>}
        <details>
          <summary>历次练习 · {detail.history.length}</summary>
          <Attempts rows={detail.history} />
        </details>
        {s.kind === 'bookmark' && detail.available && (
          <Link to={origin(s)}>编辑题干与答案</Link>
        )}
      </aside>
    </main>
  );
}
