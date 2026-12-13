import { useState } from 'react';
import { NotebookDialog } from '../gameNotebook/NotebookDialog';
import { type Resources, type Settings, send, message } from './api';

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
              Stockfish · {data.stockfish ? '已安装' : '未安装'}
              <br />
              Syzygy · {data.tables} 个胜和负表
              <br />
              Maia-3 · {data.models.join('、') || '未安装'}
            </p>
            <p className="tr-muted">
              在仓库根目录运行 <code>make install-stockfish</code> 和{' '}
              <code>make install-endgames</code>。安装完成后重新打开设置检查。
            </p>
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
