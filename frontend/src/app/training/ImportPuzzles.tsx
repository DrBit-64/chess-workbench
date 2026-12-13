import { useEffect, useRef, useState } from 'react';
import { NotebookDialog } from '../gameNotebook/NotebookDialog';
import { send, type Imported, message } from './api';

/** Lichess CSV rows have no multiline fields. Keep at most one small batch in memory. */
async function readPuzzles(
  file: File,
  theme: string,
  minimum: number,
  maximum: number,
  limit: number,
  onProgress: (r: Imported) => void,
  signal: AbortSignal,
) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  const count = { added: 0, skipped: 0, errors: 0 };
  let rows: string[] = [];
  let carry = '';
  async function flush() {
    if (!rows.length) return;
    signal.throwIfAborted();
    const result = await send<Imported>(
      '/import',
      { rows, theme, minimum, maximum, limit: limit - count.added },
      'POST',
      AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    );
    for (const k of ['added', 'skipped', 'errors'] as const)
      count[k] += result[k];
    rows = [];
    onProgress({ ...count });
  }
  try {
    while (count.added < limit) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      const lines = (carry + (value ?? '')).split(/\r?\n/);
      carry = done ? '' : (lines.pop() ?? '');
      if (carry.length > 65536)
        throw Error('请先解压文件，再选择 Lichess CSV。');
      for (const row of lines) {
        if (!row || row.startsWith('PuzzleId,')) continue;
        const fields = row.split(',');
        if (fields.length < 9 || !/^\d+$/.test(fields[3])) {
          count.errors++;
          continue;
        }
        if (
          Number(fields[3]) < minimum ||
          Number(fields[3]) > maximum ||
          (theme && !fields[7].split(' ').includes(theme))
        ) {
          count.skipped++;
          continue;
        }
        rows.push(row);
        if (rows.length >= Math.min(128, limit - count.added)) await flush();
        if (count.added >= limit) break;
      }
      if (done) break;
    }
    await flush();
    onProgress({ ...count });
  } finally {
    await reader.cancel();
  }
}

export function ImportPuzzles({
  close,
  refresh,
}: {
  close: () => void;
  refresh: () => void;
}) {
  const [count, setCount] = useState<Imported>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const control = useRef<AbortController>();
  useEffect(() => () => control.current?.abort(), []);
  return (
    <NotebookDialog title="导入 Lichess 谜题" onClose={close} busy={busy}>
      <form
        className="training tr-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          control.current = new AbortController();
          setBusy(true);
          setError('');
          setCount(undefined);
          try {
            await readPuzzles(
              data.get('file') as File,
              String(data.get('theme')).trim(),
              Number(data.get('min')),
              Number(data.get('max')),
              Number(data.get('limit')),
              setCount,
              control.current.signal,
            );
          } catch (e) {
            setError(
              control.current.signal.aborted
                ? '已停止，已导入的题目会保留。'
                : message(e),
            );
          } finally {
            setBusy(false);
            refresh();
          }
        }}
      >
        <p>
          选择已解压的 CSV。逐批导入符合条件的新题，重复题自动跳过。
          <a
            href="https://database.lichess.org/#puzzles"
            target="_blank"
            rel="noreferrer"
          >
            题库来源
          </a>
        </p>
        <label>
          本地 CSV
          <input name="file" type="file" required accept=".csv,text/csv" />
        </label>
        <div className="tr-fields">
          <label>
            主题标签
            <input name="theme" defaultValue="endgame" placeholder="留空不限" />
          </label>
          <label>
            最多新增
            <input
              name="limit"
              type="number"
              defaultValue={100}
              min={1}
              max={10000}
              required
            />
          </label>
          <label>
            最低等级
            <input name="min" type="number" defaultValue={0} min={0} required />
          </label>
          <label>
            最高等级
            <input
              name="max"
              type="number"
              defaultValue={5000}
              min={0}
              required
            />
          </label>
        </div>
        {count && (
          <p role="status">
            新增 {count.added} · 跳过 {count.skipped} · 错误 {count.errors}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="tr-actions">
          <button className="nb-btn primary" disabled={busy}>
            {busy ? '正在导入…' : '确认导入'}
          </button>
          {busy && (
            <button
              type="button"
              className="nb-btn"
              onClick={() => control.current?.abort()}
            >
              停止
            </button>
          )}
        </div>
      </form>
    </NotebookDialog>
  );
}
