import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import { requestJson } from '../../logic/api/client';
import { PositionThumbnail } from '../gameNotebook/PositionThumbnail';
import { NotebookDialog } from '../gameNotebook/NotebookDialog';
import { useCatalogReturn } from '../gameNotebook/catalogNavigation';
import { ImportPuzzles } from './ImportPuzzles';
import { Preferences } from './Preferences';
import {
  type Catalog,
  prepare,
  type Resources,
  type Item,
  send,
  colors,
  side,
  kinds,
  goals,
  date,
  origin,
  message,
} from './api';

const sections = {
  today: '今日复习',
  mine: '我的练习',
  found: '实战发现',
  public: '公共题库',
};
const empty = {
  today: '当前没有到期卡片。可从棋书、实战或已有练习加入复习。',
  mine: '从棋书、收藏或实战中选择局面，也可以直接输入 FEN。',
  found: '尚无匹配的实战失误。选择本人账号或执色后扫描已有棋谱。',
  public: '没有符合条件的谜题。可从本地 Lichess CSV 导入。',
};
type Dialog = 'fen' | 'import' | 'scan' | 'settings';
function FenDialog({ close }: { close: () => void }) {
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const [busy, setBusy] = useState(false);
  return (
    <NotebookDialog title="从 FEN 建题" onClose={close}>
      <form
        className="training tr-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (request.current) return;
          const controller = new AbortController();
          request.current = controller;
          setBusy(true);
          const data = new FormData(e.currentTarget);
          try {
            const item = await send<Item>(
              '/items',
              {
                kind: 'fen',
                ...Object.fromEntries(data),
              },
              'POST',
              AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
            );
            if (!controller.signal.aborted)
              void navigate('/practice?item=' + item.id);
          } catch (e) {
            if (!controller.signal.aborted) setError(message(e));
          } finally {
            request.current = undefined;
            setBusy(false);
          }
        }}
      >
        <label>
          完整 FEN
          <textarea
            required
            rows={3}
            maxLength={160}
            name="fen"
            placeholder="包含行棋方和回合数的六字段 FEN"
          />
        </label>
        <label>
          题目名称
          <input name="title" maxLength={160} placeholder="自选局面" />
        </label>
        <label>
          标签
          <input name="tags" maxLength={240} placeholder="例如 兵残局 对王" />
        </label>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className="nb-btn primary">
          保存并设置练习
        </button>
      </form>
    </NotebookDialog>
  );
}

function Entry({
  item,
  found,
  remember,
  card,
}: {
  item: Item;
  found: boolean;
  remember: () => void;
  card?: Catalog['cards'][number];
}) {
  const { source: s, finding: f } = item;
  const [marked, mark] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const link = '/practice?item=' + item.id + (card ? '&card=' + card.id : '');
  return (
    <article className="tr-entry">
      <Link
        tabIndex={-1}
        aria-hidden
        to={link}
        onClick={remember}
        state={{ practiceList: true }}
      >
        <PositionThumbnail fen={s.fen} label={s.title} />
      </Link>
      <div>
        <div className="tr-muted">
          {kinds[s.kind]} · {colors[card?.options.side ?? side(s.fen)]}
          {card
            ? ' · ' +
              (card.options.mode === 'line'
                ? '按谱'
                : goals[card.options.goal]) +
              ' · ' +
              date(card.due)
            : ''}
          {s.rating ? ' · ' + s.rating : ''}
        </div>
        <h3>{s.title}</h3>
        {found && f && (
          <div>
            <strong>
              {f.estimated ? '引擎估计' : '表库确认'} ·{' '}
              {f.before === 1 ? '胜' : '和'}转{f.after === 0 ? '和' : '负'}
            </strong>
            <p>
              第 {s.fen.split(' ')[5]} 回合 · {s.san}{' '}
              {f.clock && ' · ' + f.clock} · 结果 {f.result}
            </p>
          </div>
        )}
        {s.tags && <p className="tr-muted">{s.tags}</p>}
        <div className="tr-actions">
          <Link
            className="nb-btn primary"
            to={link}
            onClick={remember}
            state={{ practiceList: true }}
          >
            {found
              ? '从错前练'
              : s.lines.length && !card
                ? '按谱作答'
                : '开始练习'}
          </Link>
          {!card && s.lines.length > 0 && (
            <Link
              className="nb-btn"
              to={link + '&free=1'}
              onClick={remember}
              state={{ practiceList: true }}
            >
              自由续弈
            </Link>
          )}
          {found && (
            <>
              <Link
                to={link + '&enroll=1'}
                state={{ practiceList: true }}
                onClick={remember}
              >
                加入复习
              </Link>
              <Link to={origin(s)}>原谱</Link>
              {f?.estimated && (
                <button
                  className="nb-btn"
                  disabled={confirmed || item.collected}
                  onClick={async () => {
                    try {
                      await prepare({
                        item_id: item.id,
                        action: 'collect',
                        options: { side: f.side },
                      });
                      setConfirmed(true);
                    } catch (e) {
                      setError(message(e));
                    }
                  }}
                >
                  {confirmed || item.collected
                    ? '已收录'
                    : '确认收录到我的练习'}
                </button>
              )}
              <button
                className="nb-btn"
                disabled={!!marked}
                onClick={async () => {
                  try {
                    await requestJson('/api/notebook/bookmarks', {
                      method: 'POST',
                      body: JSON.stringify({
                        node_id: s.node,
                        related_node_id: s.original,
                      }),
                    });
                    mark('已收藏');
                  } catch (e) {
                    setError(message(e));
                  }
                }}
              >
                {marked || '收藏'}
              </button>
            </>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
  );
}

export function Library() {
  const [params, setParams] = useSearchParams();
  const name = params.get('tab') ?? 'today';
  const tab = Object.hasOwn(sections, name)
    ? (name as keyof typeof sections)
    : 'today';
  const [dialog, open] = useState<Dialog | undefined>(
    params.has('settings')
      ? 'settings'
      : params.has('scan')
        ? 'scan'
        : undefined,
  );
  const page = Number(params.get('page')) || 1;
  const { data, error, mutate } = useSWR<Catalog>(
    '/items?' + params.toString(),
    (url) => send(url),
    { revalidateOnMount: true, dedupingInterval: 0 },
  );
  const {
    data: resources,
    error: failed,
    mutate: refresh,
  } = useSWR<Resources>('/resources', (url) => send(url), {
    refreshInterval: (value) =>
      value && ['running', 'queued'].includes(value.scan.status) ? 1200 : 0,
    revalidateOnMount: true,
  });
  const scan = resources?.scan;
  const active = !!scan && ['running', 'queued'].includes(scan.status);
  useEffect(() => {
    if (scan?.status === 'succeeded' && tab === 'found') void mutate();
  }, [scan?.status, tab, mutate]);
  const { remember } = useCatalogReturn(!!data);
  function close() {
    open(undefined);
    if (params.has('scan') || params.has('settings')) {
      params.delete('scan');
      params.delete('settings');
      setParams(params, { replace: true });
    }
  }
  const groups = new Map<string, Item[]>();
  for (const item of data?.items ?? []) {
    const key = tab === 'found' ? (item.source.game ?? item.id) : item.id;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return (
    <main className="training nb-catalog tr-library">
      <nav className="nb-tabs" aria-label="练习分类">
        {Object.entries(sections).map(([k, v]) => (
          <Link
            key={k}
            className={tab === k ? 'active' : ''}
            to={'/practice?tab=' + k}
          >
            {v}
            {k === 'today' && data?.due ? ' · ' + data.due : ''}
          </Link>
        ))}
      </nav>
      <header className="nb-page-head">
        <h1>{sections[tab]}</h1>
        <div className="nb-actions">
          <button className="nb-btn" onClick={() => open('settings')}>
            训练设置
          </button>
          {tab === 'found' ? (
            <button
              className="nb-btn primary"
              disabled={active}
              onClick={() => open('scan')}
            >
              扫描对局
            </button>
          ) : tab === 'public' ? (
            <button className="nb-btn primary" onClick={() => open('import')}>
              导入 CSV
            </button>
          ) : (
            <button className="nb-btn primary" onClick={() => open('fen')}>
              从 FEN 建题
            </button>
          )}
        </div>
      </header>
      {dialog && !resources && !failed && <p role="status">载入设置…</p>}
      {(error || failed) && (
        <div role="alert">
          载入失败。
          <button
            className="nb-btn"
            onClick={() => {
              void mutate();
              void refresh();
            }}
          >
            重试
          </button>
        </div>
      )}
      {tab === 'found' && scan?.status && (
        <div className="tr-box tr-progress" role="status">
          <strong>{active ? '正在扫描' : scan.error || '最近扫描'}</strong> ·
          已扫 {scan.scanned} / {scan.total} 盘 · 本人决策 {scan.positions} ·
          发现 {scan.found} · 身份不符 {scan.unidentified} 盘 · 缺表或无法判定{' '}
          {scan.unknown} 处
          <p className="tr-muted">
            只检查本人在七子内的决策。开启估计后扩大至十二子。估计结果请在原谱中核实。
          </p>
        </div>
      )}
      {tab !== 'today' && (
        <form
          key={params.toString()}
          className="nb-filters"
          onSubmit={(e) => {
            e.preventDefault();
            const next = new URLSearchParams({ tab });
            for (const [k, v] of new FormData(e.currentTarget))
              if (v) next.set(k, String(v));
            setParams(next);
          }}
        >
          <label>
            {tab === 'public' ? '主题或题号' : '名称或标签'}
            <input name="q" defaultValue={params.get('q') ?? ''} />
          </label>
          {tab === 'public' ? (
            <>
              <label>
                最低等级
                <input
                  name="min"
                  type="number"
                  min="0"
                  defaultValue={params.get('min') ?? ''}
                />
              </label>
              <label>
                最高等级
                <input
                  name="max"
                  type="number"
                  min="0"
                  defaultValue={params.get('max') ?? ''}
                />
              </label>
            </>
          ) : (
            <label>
              {tab === 'found' ? '判定依据' : '来源'}
              <select name="kind" defaultValue={params.get('kind') ?? ''}>
                <option value="">全部</option>
                {Object.entries(
                  tab === 'found'
                    ? { exact: '表库确认', estimate: '引擎估计' }
                    : kinds,
                ).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="nb-btn">筛选</button>
          <Link to={'/practice?tab=' + tab}>清除</Link>
        </form>
      )}
      {tab === 'today' && !!data?.ongoing.length && (
        <section className="tr-stack tr-resume">
          <h2>继续上次训练</h2>
          {data.ongoing.map((r) => (
            <Link
              className="tr-resume-row"
              key={r.id}
              to={'/practice?run=' + r.id}
              onClick={remember}
              state={{ practiceList: true }}
            >
              <strong>{r.title}</strong>{' '}
              <span>
                {date(r.updated_at)} · {r.moves} 手 · 继续 →
              </span>
            </Link>
          ))}
          <h2>到期卡片</h2>
        </section>
      )}
      {!data && !error && <p>正在载入练习…</p>}
      {data && !data.total && (
        <div className="tr-box tr-stack">
          <p>{empty[tab]}</p>
          <div className="tr-actions">
            <Link to="/learn">学习棋书</Link>
            <Link to="/games">我的对局</Link>
            <Link to="/games/positions">局面收藏</Link>
            <Link to="/analysis">引擎</Link>
          </div>
        </div>
      )}
      <div className="tr-list">
        {data?.cards.map((c) => (
          <Entry
            key={c.id}
            item={data.items.find((x) => x.id === c.item_id)!}
            found={false}
            card={c}
            remember={remember}
          />
        ))}
        {tab !== 'today' &&
          Array.from(groups, ([id, items]) => (
            <div key={id}>
              <Entry
                item={items[0]}
                found={tab === 'found'}
                remember={remember}
              />
              {items.length > 1 && (
                <details>
                  <summary>本盘其他失误 · {items.length - 1}</summary>
                  {items.slice(1).map((it) => (
                    <Entry key={it.id} item={it} found remember={remember} />
                  ))}
                </details>
              )}
            </div>
          ))}
      </div>
      {data && data.total > 24 && (
        <footer className="tr-actions">
          {[-1, 1].map((d) => (
            <button
              key={d}
              className="nb-btn"
              disabled={d < 0 ? page <= 1 : page * 24 >= data.total}
              onClick={() => {
                params.set('page', String(page + d));
                setParams(params);
                window.scrollTo(0, 0);
              }}
            >
              {d < 0 ? '上一页' : '下一页'}
            </button>
          ))}
          {page} / {Math.ceil(data.total / 24)}
        </footer>
      )}
      {dialog === 'fen' && <FenDialog close={close} />}
      {dialog === 'import' && (
        <ImportPuzzles close={close} refresh={() => void mutate()} />
      )}
      {(dialog === 'settings' || dialog === 'scan') && resources && (
        <Preferences
          data={resources}
          close={close}
          scanning={dialog === 'scan'}
          refresh={() => {
            void refresh();
            void mutate();
          }}
        />
      )}
    </main>
  );
}
