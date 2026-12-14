import { useState } from 'react';
import { NotebookDialog } from '../gameNotebook/NotebookDialog';
import {
  type Options,
  type Resources,
  type Settings,
  send,
  message,
} from './api';

const modelSizes = {
  'maia3-5m': '5m',
  'maia3-23m': '23m',
  'maia3-79m': '79m',
};

export function MaiaInstall({
  model,
  data,
}: {
  model: Options['model'];
  data: Resources;
}) {
  const size = modelSizes[model] ?? '5m';
  const missing = [
    data.maia_weights?.includes(model) === false && '权重',
    data.maia_python_available === false && 'Python 环境',
  ].filter(Boolean);
  return (
    <details>
      <summary>
        Maia-3 {size.toUpperCase()} 缺少
        {missing.join('和') || '权重或运行环境'} · 安装方法
      </summary>
      <p>请在 WSL 项目根目录运行以下命令，安装后刷新页面。</p>
      <code>
        {size === '5m'
          ? 'make install-endgames'
          : `uv run --project backend --locked python scripts/install_endgames.py --model ${size} --pieces 0`}
      </code>
      <p className="tr-muted">
        默认检查 <code>data/engines/maia3/</code> 下的 <code>{model}.pt</code>{' '}
        和 <code>venv/bin/python</code>。
      </p>
    </details>
  );
}

export function Preferences({
  data,
  scanning,
  close,
  refresh,
}: {
  data: Resources;
  scanning: boolean;
  close: () => void;
  refresh: () => void;
}) {
  const [form, setForm] = useState(data.settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const p = form.profile;
  function update(patch: Partial<typeof p>) {
    setForm({ ...form, profile: { ...p, ...patch } });
  }
  async function save(start: boolean) {
    setBusy(true);
    setError('');
    try {
      const saved = await send<Settings>('/settings', form, 'PUT');
      setForm(saved);
      if (start) await send('/scans', saved.profile);
      refresh();
      close();
    } catch (e) {
      setError(message(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <NotebookDialog
      title={scanning ? '扫描本人对局' : '训练设置'}
      onClose={close}
      busy={busy}
    >
      <div className="training tr-stack">
        {scanning ? (
          <>
            <p>
              仅查看原始实战主线。设置将保留，后续自动扫描只处理匹配本人账号的新对局。
            </p>
            <div className="tr-fields">
              <label>
                本人账号
                <input
                  placeholder="棋谱中的用户名"
                  value={p.username}
                  onChange={(e) => update({ username: e.target.value })}
                />
              </label>
              <label>
                本人执色
                <select
                  value={p.side}
                  onChange={(e) =>
                    update({ side: e.target.value as typeof p.side })
                  }
                >
                  <option value="auto">按账号判断</option>
                  <option value="w">白方</option>
                  <option value="b">黑方</option>
                </select>
              </label>
              <label>
                来源平台
                <select
                  value={p.platform}
                  onChange={(e) => update({ platform: e.target.value })}
                >
                  <option value="">全部</option>
                  <option value="lichess">Lichess</option>
                  <option value="chess.com">Chess.com</option>
                </select>
              </label>
              <label>
                时限
                <input
                  value={p.clock}
                  placeholder="如 300+3"
                  onChange={(e) => update({ clock: e.target.value.trim() })}
                />
              </label>
              <label>
                起始日期
                <input
                  type="date"
                  value={p.start ?? ''}
                  onChange={(e) => update({ start: e.target.value || null })}
                />
              </label>
              <label>
                结束日期
                <input
                  type="date"
                  value={p.end ?? ''}
                  onChange={(e) => update({ end: e.target.value || null })}
                />
              </label>
            </div>
            <label>
              <input
                type="checkbox"
                checked={p.estimate}
                onChange={(e) => update({ estimate: e.target.checked })}
              />{' '}
              缺表时用 Stockfish 估计（最多 12 子，耗时较长）
            </label>
            {!p.username.trim() && p.side !== 'auto' && (
              <p>
                将对筛选范围内的所有对局使用指定执色。未填写账号不会触发自动扫描。
              </p>
            )}
          </>
        ) : (
          <>
            <h3>本机资源</h3>
            <p>
              Stockfish · {data.stockfish ? '已检测到' : '未检测到'}
              <br />
              Syzygy · {data.tables} 个胜和负表
              <br />
              Maia-3 权重 ·{' '}
              {(data.maia_weights ?? data.models)
                .map((m) => m.slice('maia3-'.length).toUpperCase())
                .join('、') || '未检测到'}
              <br />
              Maia-3 Python 环境 ·{' '}
              {data.maia_python_available === undefined
                ? '状态未知'
                : data.maia_python_available
                  ? '已检测到'
                  : '未检测到'}
            </p>
            <details>
              <summary>安装命令与默认目录</summary>
              <p>在 WSL 项目根目录运行对应命令，安装后刷新页面。</p>
              <p>
                <code>make install-stockfish</code> · 标准引擎
                <br />
                <code>make install-endgames</code> · Maia-3 5M 和三至五子表库
              </p>
              <p className="tr-muted">
                引擎和模型位于 <code>data/engines/</code>，表库位于{' '}
                <code>data/tablebases/syzygy/</code>。
              </p>
            </details>
          </>
        )}
        <label>
          <input
            type="checkbox"
            checked={form.incremental}
            onChange={(e) =>
              setForm({ ...form, incremental: e.target.checked })
            }
          />{' '}
          导入或同步后自动扫描本人新对局
        </label>
        <label>
          <input
            type="checkbox"
            checked={form.online}
            onChange={(e) => setForm({ ...form, online: e.target.checked })}
          />{' '}
          六、七子本地缺表时允许联网查询
        </label>
        <p className="tr-muted">
          开启后，对弈与扫描会将所需局面的 FEN 发往 Lichess
          表库，不发送账号、评注或整盘棋。
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="tr-actions">
          {scanning && (
            <button
              className="nb-btn primary"
              disabled={busy || (!p.username.trim() && p.side === 'auto')}
              onClick={() => void save(true)}
            >
              保存并扫描
            </button>
          )}
          <button
            className={'nb-btn' + (scanning ? '' : ' primary')}
            disabled={busy}
            onClick={() => void save(false)}
          >
            保存设置
          </button>
        </div>
      </div>
    </NotebookDialog>
  );
}
