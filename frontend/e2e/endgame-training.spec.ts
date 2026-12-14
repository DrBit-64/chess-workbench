import { randomUUID } from 'node:crypto';
import {
  expect as assertion,
  test,
  type Page,
  type APIRequestContext,
} from '@playwright/test';

const expect = assertion.configure({ timeout: 20000 });
const fen = '8/3k4/5K2/4P3/8/8/8/8 w - - 0 1';
const before = '8/3k4/4PK2/8/8/8/8/8 b - - 0 1';
const token = () => randomUUID().slice(0, 8);
const row = (id: string) =>
  `${id},${before},d7d8 f6f7 d8c8 e6e7,1512,42,98,12,endgame pawnEndgame,https://lichess.org/abc`;
const square = (p: Page, s: string) =>
  p.locator(`.tr-board [data-square="${s}"]`).first();
const button = (p: Page, name: string) =>
  p.getByRole('button', { name, exact: true });
const board = (p: Page) => p.locator('.tr-board .workbench-board-surface');
const position = (p: Page, s: string, piece: string) =>
  square(p, s).locator(`[data-piece="${piece}"]`);
const setup = async (p: Page) => {
  await button(p, '开始练习').click();
  await expect(board(p)).toBeVisible();
};
async function createPuzzle(request: APIRequestContext) {
  const id = token();
  const result = await request.post('/api/training/import', {
    data: { rows: [row(id)] },
  });
  expect((await result.json()).added).toEqual(1);
  const data = await (
    await request.get('/api/training/items?tab=public&q=' + id)
  ).json();
  return '/practice?item=' + data.items[0].id;
}
async function move(p: Page, from: string, to: string) {
  await square(p, from).click();
  await square(p, to).click();
}
async function drag(p: Page, from: string, to: string) {
  const start = (await square(p, from).boundingBox())!;
  const end = (await square(p, to).boundingBox())!;
  const touch = await p.context().newCDPSession(p);
  const at = (t: number) => ({
    x: start.x + start.width / 2 + (end.x - start.x) * t,
    y: start.y + start.height / 2 + (end.y - start.y) * t,
    id: 1,
  });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [at(0)],
  });
  for (let j = 1; j <= 8; j++) {
    await p.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [at(j / 8)],
    });
  }
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await touch.detach();
}
async function checkBoard(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    )
    .toBe(0);
  await expect(board(page)).toBeInViewport({ ratio: 0.99 });
  const bounds = (await board(page).boundingBox())!;
  expect(Math.abs(bounds.height - bounds.width)).toBeLessThan(1.1);
  for (const name of ['a8', 'h8', 'a1', 'h1']) {
    const s = square(page, name);
    await expect(s).toBeInViewport({ ratio: 0.98 });
    expect(
      await s.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
    ).toBe(true);
    await s.tap();
  }
}
const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const log: string[] = [];
  errors.set(page, log);
  page.on('pageerror', (e) => log.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 500) log.push(r.status() + ' ' + r.url());
  });
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

test('top navigation, streamed CSV, opponent first move, authored line, review and free play', async ({
  page,
}) => {
  const id = token();
  await page.goto('/');
  await page.getByRole('link', { name: '练习', exact: true }).click();
  await page.getByText('公共题库', { exact: true }).click();
  await button(page, '导入 CSV').click();
  await page.getByLabel('本地 CSV').setInputFiles({
    name: 'endgame.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([row(id), row(id), 'broken'].join('\n')),
  });
  await button(page, '确认导入').click();
  await expect(page.getByText('新增 1 · 跳过 1 · 错误 1')).toBeVisible();
  await button(page, '关闭弹窗').click();
  await page.getByLabel('主题或题号').fill(id);
  await button(page, '筛选').click();
  await page
    .locator('article')
    .filter({ hasText: id })
    .getByText('按谱作答')
    .click();
  await setup(page);
  await expect(position(page, 'd8', 'bK')).toBeVisible();
  await expect(page.getByText(/Kf7/)).toHaveCount(0);
  await move(page, 'e6', 'e7');
  await expect(
    page.getByText('不在答案中', { exact: true }).first(),
  ).toBeVisible();
  await button(page, '重试').click();
  await expect(position(page, 'e6', 'wP')).toBeVisible();
  await move(page, 'f6', 'f7');
  await expect(position(page, 'c8', 'bK')).toBeVisible();
  await move(page, 'e6', 'e7');
  await expect(page.getByText('按谱完成', { exact: true })).toBeVisible();
  await button(page, '良好').dblclick();
  await expect(page.getByText(/已评为良好/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/已评为良好/)).toBeVisible();
  await page.getByText('转入自由续弈').click();
  await expect(button(page, '自由续弈')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('shows a legal move before adjudication, rolls back a failed move and replies only once', async ({
  page,
  request,
}) => {
  await page.goto(await createPuzzle(request));
  await setup(page);
  const moves = page.locator('.tr-row');
  const actions: string[] = [];
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  await page.route('**/api/training/attempts/*', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      const index = actions.push(req.postDataJSON().action) - 1;
      if (gates[index]) await gates[index].promise;
      if (index === 0) return route.abort('failed');
    }
    await route.continue();
  });

  for (const [index, gate] of gates.entries()) {
    try {
      await move(page, 'f6', 'f7');
      await expect.poll(() => actions.length).toBe(index + 1);
      await expect(position(page, 'f7', 'wK')).toBeVisible();
      await expect(position(page, 'f6', 'wK')).toHaveCount(0);
      await expect(moves).toHaveText(['Kf7']);
      await move(page, 'e6', 'e7');
      await move(page, 'd8', 'c8');
      await expect(position(page, 'e6', 'wP')).toBeVisible();
      await expect(position(page, 'd8', 'bK')).toBeVisible();
      expect(actions).toHaveLength(index + 1);
    } finally {
      gate.resolve();
    }
    if (index === 0) {
      await expect(button(page, '重新载入')).toBeVisible();
      await expect(position(page, 'f6', 'wK')).toBeVisible();
      await expect(moves).toHaveCount(0);
      await button(page, '重新载入').click();
      await expect(button(page, '重新载入')).toHaveCount(0);
    }
  }
  await expect(position(page, 'c8', 'bK')).toBeVisible();
  await expect(moves).toHaveText(['Kf7', 'Kc8']);
  expect(actions).toEqual(['move', 'move', 'reply']);
});

test('two contexts recover an interrupted line and an old page cannot grade twice', async ({
  page,
  browser,
  request,
}) => {
  const url = await createPuzzle(request);
  await page.goto(url);
  await setup(page);
  await button(page, '提示').click();
  await expect(page.getByText(/谱中着法/)).toBeVisible();
  const second = await browser.newPage();
  try {
    await second.goto(page.url());
    await expect(second.getByText(/谱中着法/)).toBeVisible();
    await second.context().setOffline(true);
    await button(second, '结束练习').click();
    await expect(button(second, '重新载入')).toBeVisible();
    await second.context().setOffline(false);
    await button(second, '重新载入').click();
    await expect(button(second, '重新载入')).toHaveCount(0);
    await button(second, '结束练习').click();
    await button(second, '困难').click();
    const rated = second.getByText(/已评为困难/);
    await expect(rated).toBeVisible();
    await button(page, '结束练习').click();
    await expect(button(page, '重新载入')).toBeVisible();
    await button(page, '重新载入').click();
    await expect(page.getByText(/已评为困难/)).toHaveText(
      (await rated.innerText()).trim(),
    );
    await expect(button(page, '简单')).toHaveCount(0);
  } finally {
    await second.close();
  }
});

test.describe('touch training', () => {
  test.use({
    viewport: { width: 336, height: 741 },
    hasTouch: true,
    isMobile: true,
  });
  test('top navigation and FEN, orientation changes, real pointer targets, cancel then underpromote', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('link', { name: '练习', exact: true }).tap();
    await button(page, '从 FEN 建题').tap();
    await page.getByLabel('完整 FEN').fill('8/8/8/8/8/4k3/p7/4K3 b - - 0 1');
    await page.getByLabel('题目名称').fill('练习升变' + token());
    await button(page, '保存并设置练习').tap();
    await page.getByLabel('失误反馈').selectOption('later');
    await setup(page);
    await checkBoard(page);
    await page.setViewportSize({ width: 304, height: 741 });
    await checkBoard(page);
    await button(page, '翻转棋盘').tap();
    await square(page, 'a2').tap();
    await square(page, 'a1').tap();
    await button(page, '关闭弹窗').tap();
    await expect(position(page, 'a2', 'bP')).toBeVisible();
    const original = page.url();
    for (const height of [336, 228]) {
      await page.setViewportSize({ width: 741, height });
      await checkBoard(page);
      await button(page, '全屏阅读').tap();
      await expect(button(page, '退出全屏')).toBeInViewport();
      await checkBoard(page);
      await button(page, '退出全屏').tap();
      await expect(position(page, 'a2', 'bP')).toBeVisible();
      expect(page.url()).toBe(original);
    }
    await drag(page, 'a2', 'a1');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '马', exact: true })
      .tap();
    await expect(position(page, 'a1', 'bN')).toBeVisible();
    await expect(page.getByText(/子力不足/)).toBeVisible();
    await page.setViewportSize({ width: 336, height: 741 });
    await button(page, '棋谱').tap();
    const firstRow = page.locator('.tr-notation .nb-notation-row').first();
    await expect(
      firstRow.locator('.nb-notation-empty + [data-side=black]'),
    ).toContainText('a1=N');
    await expect(firstRow.locator('[data-side=white]')).toHaveCount(0);
    await button(page, '任务').tap();
    await button(page, '简单').tap();
    await expect(page.getByText(/已评为简单/)).toBeVisible();
  });
  test('blocked clicks and drags, undo during reply, new session at identical FEN', async ({
    page,
    request,
  }) => {
    const url = await createPuzzle(request);
    await page.goto(url);
    await setup(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let replies = 0;
    await page.route('**/api/training/attempts/*', async (route) => {
      if (
        route.request().method() === 'POST' &&
        route.request().postDataJSON().action === 'reply'
      ) {
        replies++;
        await gate;
      }
      await route.continue().catch(() => {});
    });
    await move(page, 'f6', 'f7');
    await expect.poll(() => replies).toBe(1);
    await move(page, 'd8', 'c8');
    await drag(page, 'd8', 'c8');
    await expect(position(page, 'd8', 'bK')).toBeVisible();
    await button(page, '悔棋').tap();
    await expect(position(page, 'f6', 'wK')).toBeVisible();
    await move(page, 'f6', 'f7');
    await expect.poll(() => replies).toBe(2);
    const first = page.url();
    await page.getByText('重新设置并开练').tap();
    await setup(page);
    expect(page.url()).not.toBe(first);
    release();
    await expect(position(page, 'f6', 'wK')).toBeVisible();
    await expect(position(page, 'd8', 'bK')).toBeVisible();
    await button(page, '棋谱').tap();
    await expect(page.locator('.tr-row')).toHaveCount(0);
  });
});

const native =
  process.env.CHESS_WORKBENCH_E2E_NATIVE_ENGINE === '1' ? test : test.skip;
native(
  'notebook error, delayed review, reply and explicit variation preserve source',
  async ({ page, request }) => {
    const pgn = `[White "E2E${token()}"]\n[Black "Visitor"]\n[SetUp "1"]\n[FEN "${fen}"]\n[Result "1-0"]\n\n1. e6+ Kd8 2. e7+ Kd7 3. Kf7 Kd6 4. e8=Q 1-0`;
    const imported = await (
      await request.post('/api/notebook/imports', {
        data: { pgn, selections: [{ index: 0 }] },
      })
    ).json();
    const id = imported.games[0].id;
    const read = async () =>
      (await (await request.get('/api/notebook/games/' + id)).json()).nodes as {
        id: string;
        san: string;
      }[];
    const before = await read();
    const node = before.find((n) => n.san === 'e7+')!;
    const url = '/games/' + id + '?node=' + node.id;
    await page.goto(url);
    await button(page, '棋步菜单').click();
    await page.getByText('练这步之前', { exact: true }).click();
    await page.getByLabel('失误反馈').selectOption('later');
    await setup(page);
    await move(page, 'e6', 'e7');
    await expect(position(page, 'e8', 'bK')).toBeVisible();
    await page.reload();
    await expect(position(page, 'e8', 'bK')).toBeVisible();
    await expect(page.getByText(/胜转和|首次失误/)).toHaveCount(0);
    await expect(
      page.locator('[data-source="engine"],[role="meter"]'),
    ).toHaveCount(0);
    await button(page, '结束练习').click();
    await expect(page.getByText(/首次失误.*胜转和/)).toBeVisible();
    expect(await read()).toEqual(before);
    await button(page, '保存为变例').click();
    await button(page, '确认保存').click();
    await expect(page.getByText('已保存变例')).toBeVisible();
    expect(await read()).toHaveLength(before.length + 1);
    await page.getByText('返回原谱', { exact: true }).click();
    await expect(
      page.locator(`[data-selected-node="${node.id}"]`),
    ).toBeVisible();
  },
);

native(
  'course annotations stay hidden and only explicit save appends a branch',
  async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const marker = '先控制升变格，再走兵。';
    const pgn = `[Event "KPK"]\n[Result "*"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n1. e6+ Kd8 {${marker.repeat(60)}} 2. Kf7 *`;
    const data = await (
      await request.post('/api/pgn/imports', {
        data: {
          pgn,
          destination: { kind: 'new_course', title: 'KPK ' + token() },
        },
      })
    ).json();
    const course = data.import_receipt.course_id;
    const modules = await (
      await request.get('/api/courses/' + course + '/modules')
    ).json();
    const moduleId = modules[0].id;
    const path = '/api/courses/' + course + '/editor/' + moduleId;
    const read = async () =>
      (await (await request.get(path)).json()).occurrences as {
        id: string;
        full_fen: string;
        parent_id: string | null;
      }[];
    const initial = await read();
    const anchor = initial.find((n) => n.full_fen.startsWith('3k4/8/4PK2/'))!;
    const url = `/learn/${course}?module=${moduleId}&occurrence=${anchor.id}`;
    await page.goto(url);
    await expect(button(page, '从这里练')).toBeInViewport();
    await button(page, '从这里练').click();
    await page.getByLabel('失误反馈').selectOption('instant');
    await setup(page);
    await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
    await page.getByText('原文与答案', { exact: true }).click();
    await button(page, '查看原文与答案（记为辅助）').click();
    await expect(page.getByText(marker, { exact: false })).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 768 });
    const pane = page.locator('.tr-task');
    const rect = await board(page).boundingBox();
    await pane.evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await board(page).boundingBox()).toEqual(rect);
    await pane.evaluate((el) => (el.scrollTop = 0));
    await move(page, 'f6', 'f5');
    await expect(position(page, 'f5', 'wK')).toBeVisible();
    await button(page, '结束练习').click();
    await expect(button(page, '保存为变例')).toBeVisible();
    expect(await read()).toEqual(initial);
    await button(page, '保存为变例').click();
    await button(page, '确认保存').click();
    await expect(page.getByText('已保存变例')).toBeVisible();
    const updated = await read();
    expect(updated).toHaveLength(initial.length + 1);
    expect(updated).toEqual(expect.arrayContaining(initial));
    await page.getByText('返回章节', { exact: true }).click();
    await expect(page).toHaveURL(url);
  },
);

native(
  'training pairs the moves, hides evaluations until review and follows the cursor with live recommendations',
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/practice');
    await button(page, '从 FEN 建题').click();
    await page
      .getByLabel('完整 FEN')
      .fill('3k4/1p3pp1/p3pn1p/7P/2P3P1/2B2P2/PP6/1K6 w - - 0 1');
    await page.getByLabel('题目名称').fill('简化为兵残局' + token());
    await button(page, '保存并设置练习').click();
    await expect(page.getByText(/当前有 16 子/)).toBeVisible();
    await page.getByText('引擎设置', { exact: true }).click();
    await page.getByLabel('预算（毫秒）').fill('300');
    await page.getByLabel('失误反馈').selectOption('later');
    await setup(page);
    await board(page).hover();
    expect(await board(page).getAttribute('title')).toBeNull();
    await move(page, 'c3', 'f6');
    const notation = page.locator('.tr-notation');
    const row = notation.locator('.nb-notation-row');
    await expect(row.locator('.tr-row')).toHaveCount(2);
    await expect(row).toHaveCount(1);
    const first = row.locator('[data-side=white]');
    await first.hover();
    await expect(first).toHaveText('Bxf6+');
    await expect(row.locator('[data-side=black]')).toBeVisible();
    await expect(notation.locator('[title]')).toHaveCount(0);
    await expect(notation).not.toContainText(/我|Stockfish/);
    await expect(
      page.locator('.tr-eval, .score-engine, [role=meter]'),
    ).toHaveCount(0);

    await button(page, '结束练习').click();
    const ratings = row.locator('.tr-eval');
    await expect(ratings).toHaveText([/[+−-]?\d+\.\d+/, /[+−-]?\d+\.\d+/]);
    const live = page.getByRole('switch', { name: '复盘实时引擎分析' });
    await expect(live).not.toBeChecked();
    await button(page, '分析整盘棋谱').click();
    await expect(page.getByText(/整盘分析已完成/)).toBeVisible({
      timeout: 60000,
    });
    await expect(notation.locator('.tr-eval')).toHaveCount(3);
    await first.click();
    await live.click();
    const pv = page.locator('.score-pv-moves').first();
    const bar = page.getByRole('meter', { name: '引擎局面评分' });
    const arrows = page.locator('[data-source=engine]');
    await expect(bar).toBeVisible();
    await expect(pv).toHaveText(/^1\.\.\. /);
    await expect(arrows.first()).toBeVisible();
    await button(page, '下一步').click();
    await expect(pv).toHaveText(/^2\. /);
    await button(page, '翻转棋盘').click();
    await expect(bar).toHaveAttribute('data-orientation', 'black');
    await page.setViewportSize({ width: 304, height: 741 });
    await button(page, '棋谱').click();
    for (const viewport of [
      { width: 304, height: 741 },
      { width: 741, height: 228 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(live).toBeInViewport();
      await expect(bar).toBeInViewport();
      await expect(row.locator('[aria-current=step]')).toBeInViewport({
        ratio: 0.95,
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          ),
        )
        .toBe(0);
    }
    await live.click();
    await expect(arrows).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(notation.locator('.tr-eval')).toHaveCount(3);
    await expect(live).not.toBeChecked();
  },
);

native(
  'Stockfish flags a first-move queen loss for Black immediately or only after review',
  async ({ page }) => {
    await page.goto('/practice');
    await button(page, '从 FEN 建题').click();
    await page
      .getByLabel('完整 FEN')
      .fill('3q2k1/ppp2ppp/8/8/8/8/PPP2PPP/2Q3K1 b - - 0 1');
    await page.getByLabel('题目名称').fill('黑方失后' + token());
    await button(page, '保存并设置练习').click();
    await page.getByText('引擎设置', { exact: true }).click();
    await page.getByLabel('预算（毫秒）').fill('300');
    await page.getByLabel('失误反馈').selectOption('instant');
    await setup(page);

    // 1...Qd2?? drops the queen to 2.Qxd2, well outside tablebase range.
    const moves = page.locator('.tr-row');
    const status = page.locator('.tr-task [role=status]');
    await move(page, 'd8', 'd2');
    await expect(status).toHaveText('大失误（Stockfish 估计）');
    await expect(moves).toHaveCount(1);
    await button(page, '重试').click();
    await expect(position(page, 'd8', 'bQ')).toBeVisible();
    await expect(moves).toHaveCount(0);
    await move(page, 'd8', 'd2');
    await button(page, '继续看对手应招').click();
    await expect(position(page, 'd2', 'wQ')).toBeVisible();

    await page.getByText('重新设置并开练').click();
    await page.getByLabel('失误反馈').selectOption('later');
    await setup(page);
    await move(page, 'd8', 'd2');
    await expect(position(page, 'd2', 'wQ')).toBeVisible();
    await expect(status).toHaveText('轮到你走');
    await expect(page.locator('[data-mistake], .tr-eval')).toHaveCount(0);
    await button(page, '结束练习').click();
    await expect(page.locator('.tr-summary .tr-mistake')).toContainText(
      /Qd2.*大失误/,
    );
    await expect(page.locator('.tr-summary')).not.toContainText(
      '曾丢失理论结果',
    );
    await expect(page.locator('[data-mistake]')).toHaveCount(1);
  },
);
