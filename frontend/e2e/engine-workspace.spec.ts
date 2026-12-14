import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function clickBoardMove(page: Page, from: string, to: string) {
  const response = page.waitForResponse(
    (item) =>
      /\/api\/engine\/games\/[0-9a-f-]+\/moves$/.test(item.url()) &&
      item.request().method() === 'POST',
  );
  await page.locator(`[data-square="${from}"]`).click();
  await page.locator(`[data-square="${to}"]`).click();
  expect((await response).status()).toBe(200);
}

test('engine workspace analyzes, queues, plays, reviews, and saves a draft', async ({
  page,
}) => {
  await page.goto('/analysis');
  await expect(page.getByRole('heading', { name: '引擎工作台' })).toBeVisible();
  await expect(page.getByText('FakeFish 1.2')).toBeVisible();

  const analysisResponse = page.waitForResponse(
    (item) =>
      item.url().endsWith('/api/engine/analyses') &&
      item.request().method() === 'POST',
  );
  await page.getByRole('button', { name: /^分\s*析$/ }).click();
  expect((await analysisResponse).status()).toBe(200);
  await expect(page.locator('.pv-row')).toHaveCount(4);
  await expect(page.locator('.pv-row').first()).toContainText('+0.34');
  await expect(page.locator('.pv-row').first()).toContainText('e4 e5 Nf3');

  await page.getByRole('button', { name: /设\s*置/ }).click();
  await expect(page.getByText('线路：4')).toBeVisible();
  await expect(page.getByText('线程：1')).toBeVisible();
  await expect(page.getByText('内存：128 MB')).toBeVisible();
  await expect(page.getByText('Ponder 关闭')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '后台深度分析' }).click();
  await expect(page.getByText('succeeded', { exact: true })).toBeVisible({
    timeout: 10_000,
  });

  await page.getByText('指定局面对弈', { exact: true }).click();
  await page.getByRole('button', { name: '从当前局面开始' }).click();
  await expect(page.getByText('强度 5/8')).toBeVisible();
  // The game endpoint sends both plies together. Keep it pending while we
  // check that our pawn has landed and Black is still on the starting rank.
  const reply = Promise.withResolvers<void>();
  await page.route(
    '**/api/engine/games/*/moves',
    async (route) => {
      await reply.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const played = clickBoardMove(page, 'e2', 'e4');
  try {
    await expect(
      page.locator('[data-square="e4"] [data-piece="wP"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-square="e7"] [data-piece="bP"]'),
    ).toBeVisible();
    await expect(page.locator('.game-move-list span')).toHaveText(['1. e4']);
    await expect(page.getByText('对手思考中…')).toBeVisible();
    await expect(page.getByRole('button', { name: '新对局' })).toBeDisabled();
  } finally {
    reply.resolve();
    await played;
  }
  await expect(page.getByText('1. e4')).toBeVisible();
  await expect(page.getByText('2. e5')).toBeVisible();

  await page.getByRole('button', { name: '复盘我的决策' }).click();
  await expect(page.getByText(/第 1 ply/)).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: '保存为课程草稿' }).click();
  await expect(page).toHaveURL(/\/learn\/[0-9a-f-]+$/);
  await expect(page.getByText('Human review required')).toBeVisible();

  const courseAnalysisResponse = page.waitForResponse(
    (item) =>
      item.url().endsWith('/api/engine/analyses') &&
      item.request().method() === 'POST',
  );
  const courseEngine = page
    .locator('.course-reading-pane')
    .getByRole('region', { name: '课程实时引擎' });
  await courseEngine.getByRole('switch', { name: '课程实时引擎分析' }).click();
  expect((await courseAnalysisResponse).status()).toBe(200);
  const courseLines = courseEngine.locator('summary');
  await expect(courseLines).toHaveCount(4);
  await expect(courseLines.first()).toContainText('+0.34');
  await courseEngine.getByRole('button', { name: '课程引擎设置' }).click();
  await expect(page.getByText('分析线路：4')).toBeVisible();
  await expect(page.getByText('推荐箭头：3')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('dialog', { name: '课程棋盘引擎设置' }),
  ).toBeHidden();

  const courseAccessibility = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    courseAccessibility.violations.filter((item) =>
      ['serious', 'critical'].includes(item.impact ?? ''),
    ),
  ).toEqual([]);
  await page.setViewportSize({ width: 1024, height: 768 });
  const courseSwitch = courseEngine.getByRole('switch', {
    name: '课程实时引擎分析',
  });
  await courseSwitch.click();
  await expect(courseSwitch).toHaveAttribute('aria-checked', 'false');
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }

  await page.goto('/analysis');
  await page.getByLabel('分析局面 FEN').fill('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1');
  await page.getByRole('button', { name: '载入 FEN' }).click();
  await page.getByText('指定局面对弈', { exact: true }).click();
  await page.getByRole('button', { name: '从当前局面开始' }).click();
  await expect(page.getByText('finished', { exact: true })).toBeVisible();

  const accessibility = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    accessibility.violations.filter((item) =>
      ['serious', 'critical'].includes(item.impact ?? ''),
    ),
  ).toEqual([]);

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test('the course notation stays in place while the next position is analyzed', async ({
  page,
  request,
}) => {
  const imported = await request.post('/api/pgn/imports', {
    data: {
      pgn: '[Event "Analysis layout"]\n[Result "*"]\n\n1. a3 a6 *',
      destination: { kind: 'new_course', title: 'Engine layout' },
    },
  });
  expect(imported.ok(), await imported.text()).toBeTruthy();
  const { import_receipt } = await imported.json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/learn/' + import_receipt.course_id);
  const courseEngine = page.getByRole('region', { name: '课程实时引擎' });
  await courseEngine.getByRole('switch').click();
  const courseLines = courseEngine.locator('summary');
  await expect(courseLines).toHaveCount(4);

  // Hold the next analysis so a fast response cannot hide a one-frame layout shift.
  const notation = page.locator('.course-reading-scroll');
  const notationTop = () =>
    notation.evaluate((el) => el.getBoundingClientRect().top);
  const previousTop = await notationTop();
  const nextAnalysis = Promise.withResolvers<void>();
  await page.route(
    '**/api/engine/analyses',
    async (route) => {
      await nextAnalysis.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await page.getByRole('button', { name: 'a6 a7a6', exact: true }).click();
    await expect(courseEngine.getByText('正在计算当前局面…')).toBeVisible();
    await expect(courseLines).toHaveCount(0);
    expect(Math.abs((await notationTop()) - previousTop)).toBeLessThan(1);
  } finally {
    nextAnalysis.resolve();
  }
  await expect(courseLines).toHaveCount(4);
  await expect(courseLines.first()).toContainText('2. ');
  expect(Math.abs((await notationTop()) - previousTop)).toBeLessThan(1);
});
