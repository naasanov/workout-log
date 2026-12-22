import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const SHOTS = '/tmp/peak-showcase-shots/charts';
mkdirSync(SHOTS, { recursive: true });

const CARDS = ['calories', 'macros', 'calories-weight', 'weight', 'lifts'] as const;
const DENSITIES = ['few', 'some', 'years', 'states'] as const;

async function open(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/next/mockups/charts');
  await expect(page.getByTestId('charts-title')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`chart mockups (${scheme})`, () => {
    test.beforeEach(async ({ page }) => {
      await open(page, scheme);
    });

    test('every card shows all densities, the skeleton and the empty state', async ({ page }, info) => {
      // A tall viewport lets each block be captured whole.
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 4400 });
      await page.waitForTimeout(300);
      for (const card of CARDS) {
        await expect(page.getByTestId(`chart-card-${card}`)).toBeVisible();
        for (const density of DENSITIES) {
          const block = page.getByTestId(`density-${card}-${density}`);
          await block.scrollIntoViewIfNeeded();
          await expect(block).toBeVisible();
          // Let skeleton pulses and chart measuring settle before the shot.
          await page.waitForTimeout(150);
          await block.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-${card}-${density}.png` });
        }
        await expect(page.getByTestId(`${card === 'calories-weight' ? 'cw' : card}-skeleton`).first()).toBeAttached();
      }
      // Each variant draws an SVG for every density (3 points, about 10, years).
      for (const id of ['calories-over', 'calories-band', 'macros-stacked', 'cw-dual', 'cw-norm', 'cw-stacked', 'weight-dots-plot', 'weight-trend-plot', 'lift-weight-plot', 'lift-e1rm-plot', 'lift-both-plot']) {
        for (const d of ['few', 'some', 'years']) {
          const key = id.endsWith('-plot') ? id.replace('-plot', `-${d}-plot`) : `${id}-${d}`;
          await expect(page.getByTestId(key).locator('svg').first(), key).toBeAttached();
        }
      }
      for (const id of ['macros-bars', 'macros-rings', 'macros-share']) {
        for (const d of ['few', 'some', 'years']) await expect(page.getByTestId(`${id}-${d}`)).toBeAttached();
      }
      await expect(page.getByTestId('calories-empty-chart-empty')).toBeAttached();
      await expect(page.getByTestId('macros-empty-chart-empty')).toBeAttached();
      await expect(page.getByTestId('cw-empty-chart-empty')).toBeAttached();
      await expect(page.getByTestId('weight-empty-chart-empty')).toBeAttached();
      await expect(page.getByTestId('lift-empty-chart-empty')).toBeAttached();
      await expect(page.getByTestId('weight-reached-reached')).toBeAttached();
    });

    test('no horizontal overflow and no clipped chart text at 320px wide', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.waitForTimeout(300);
      const result = await page.evaluate(() => {
        const vw = window.innerWidth;
        const offenders: string[] = [];
        document.querySelectorAll('[data-testid^="chart-card-"] *').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > vw + 0.5) offenders.push(`${el.tagName}.${(el as HTMLElement).dataset.testid ?? ''} right=${Math.round(r.right)}`);
        });
        const clipped: string[] = [];
        document.querySelectorAll('svg').forEach((svg, i) => {
          const box = svg.getBoundingClientRect();
          svg.querySelectorAll('text').forEach((t) => {
            const r = t.getBoundingClientRect();
            if (r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1)) clipped.push(`svg#${i} "${t.textContent}" ${Math.round(r.left - box.left)}..${Math.round(r.right - box.left)} of ${Math.round(box.width)}`);
          });
        });
        return { overflow: document.documentElement.scrollWidth - vw, offenders: offenders.slice(0, 8), clipped: clipped.slice(0, 8) };
      });
      expect(result.overflow).toBeLessThanOrEqual(0);
      expect(result.offenders).toEqual([]);
      expect(result.clipped).toEqual([]);
    });

    test('long-range axes put the year on the first tick and every January', async ({ page }) => {
      const labels = async (id: string) => {
        const plot = page.getByTestId(id);
        await plot.scrollIntoViewIfNeeded();
        return plot.locator('svg text').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
      };
      const MONTH = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)( '\d\d)?$/;
      for (const id of ['calories-over-years', 'calories-band-years', 'macros-stacked-years', 'cw-dual-years', 'cw-norm-years', 'cw-stacked-years', 'weight-dots-years-plot', 'weight-trend-years-plot', 'lift-weight-years-plot']) {
        const axis = (await labels(id)).filter((t) => MONTH.test(t));
        expect(axis.length, id).toBeGreaterThan(1);
        expect(axis[0], `${id} first tick`).toMatch(/ '\d\d$/);
        for (const t of axis) if (t.startsWith('Jan')) expect(t, `${id} January`).toMatch(/ '\d\d$/);
      }
    });

    test('lift dates match between axis, caption and details', async ({ page }) => {
      const axis = await page.getByTestId('lift-weight-few-plot').locator('svg text').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
      expect(axis).toContain('Dec 6');
      expect(axis).toContain('Dec 19');
      expect(axis).not.toContain('Dec 7');
      await expect(page.getByTestId('lift-weight-few-caption')).toContainText('Dec 6 to Dec 19');
    });

    test('goal reached sits with the weight examples, not under loading and empty', async ({ page }) => {
      await expect(page.getByTestId('density-weight-examples').getByTestId('weight-reached')).toBeAttached();
      await expect(page.getByTestId('density-weight-states').getByTestId('weight-reached')).toHaveCount(0);
    });

    test('calories lines break at unlogged days', async ({ page }) => {
      const plot = page.getByTestId('cw-norm-some');
      await plot.scrollIntoViewIfNeeded();
      // The 14-day sample has 4 unlogged days, so there are several solid runs and dotted bridges.
      expect(await plot.locator('svg path[stroke-dasharray="2 4"]').count()).toBeGreaterThan(0);
    });

    test('hover or tap shows the value at a point', async ({ page }, info) => {
      for (const id of ['calories-over-some', 'weight-dots-some-plot', 'lift-weight-some-plot', 'cw-dual-some', 'macros-stacked-some']) {
        const hit = page.getByTestId(`${id}-hit`);
        await hit.scrollIntoViewIfNeeded();
        const box = (await hit.boundingBox())!;
        if (info.project.name === 'phone') await hit.tap({ position: { x: box.width * 0.6, y: box.height / 2 } });
        else await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
        const tip = page.getByTestId(id).getByTestId('chart-tooltip');
        await expect(tip, id).toBeVisible();
        if (id === 'weight-dots-some-plot') {
          await page.waitForTimeout(100);
          await page.getByTestId('weight-dots-some').screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-tooltip-weight.png` });
        }
        if (info.project.name !== 'phone') {
          await page.mouse.move(box.x - 20, box.y - 20);
          await expect(tip).toHaveCount(0);
        }
      }
    });

    test('range selector changes the visible range', async ({ page }) => {
      const count = async (id: string) => Number((await page.getByTestId(`${id}-caption`).innerText()).match(/^(\d+)/)![1]);
      await page.getByTestId('weight-dots-years').scrollIntoViewIfNeeded();
      const all = await count('weight-dots-years');
      await page.getByTestId('weight-dots-years-range-1Y').click();
      const year = await count('weight-dots-years');
      await page.getByTestId('weight-dots-years-range-3M').click();
      const quarter = await count('weight-dots-years');
      await page.getByTestId('weight-dots-years-range-1W').click();
      const week = await count('weight-dots-years');
      expect(all).toBeGreaterThan(year);
      expect(year).toBeGreaterThan(quarter);
      expect(quarter).toBeGreaterThan(week);
      await expect(page.getByTestId('weight-dots-years-range-1W')).toHaveAttribute('aria-checked', 'true');
      // A range with under 2 weigh-ins explains itself and offers a way out.
      await page.getByTestId('weight-dots-some-range-1W').click();
      const some = await count('weight-dots-some');
      expect(some).toBeLessThan(10);
      await page.getByTestId('lift-weight-years-range-3M').click();
      await expect(page.getByTestId('lift-weight-years-caption')).not.toContainText('250 sessions');
    });

    test('weight unit toggle converts values', async ({ page }) => {
      await page.getByTestId('unit-kg').click();
      const hit = page.getByTestId('weight-dots-some-plot-hit');
      await hit.scrollIntoViewIfNeeded();
      const box = (await hit.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
      await expect(page.getByTestId('weight-dots-some-plot').getByTestId('chart-tooltip')).toContainText('kg');
    });
  });
}
