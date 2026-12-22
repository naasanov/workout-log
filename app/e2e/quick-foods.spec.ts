import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const SHOTS = '/tmp/peak-showcase-shots/quick-foods';
mkdirSync(SHOTS, { recursive: true });

const DRAWER_STATES = ['before-a', 'before-b', 'typing', 'food', 'myfoods', 'skeleton', 'skeleton-b', 'no-pins', 'no-recent', 'empty'];
const INLINE_STATES = ['compare', 'widget'];

async function open(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/next/mockups/quick-foods');
  await expect(page.getByTestId('qf-switcher')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function select(page: Page, id: string) {
  // While the drawer is open the page switcher is covered; the floating one above the sheet takes over.
  const floating = await page.getByTestId('qf-float-switcher').isVisible();
  await page.getByTestId(floating ? `qf-float-state-${id}` : `qf-state-${id}`).click();
  if (DRAWER_STATES.includes(id)) await expect(page.getByTestId('qf-body')).toBeVisible();
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`quick foods mockup (${scheme})`, () => {
    test.beforeEach(async ({ page }) => open(page, scheme));

    test('every state renders', async ({ page }, info) => {
      const shot = (name: string) => page.waitForTimeout(350).then(() => page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-${name}.png` }));
      for (const id of DRAWER_STATES) {
        await select(page, id);
        await expect(page.getByTestId('qf-body')).toBeVisible();
        await shot(id);
      }
      await select(page, 'before-a');
      await expect(page.getByTestId('qf-pinned')).toBeVisible();
      await expect(page.getByTestId('qf-suggestion')).toBeVisible();
      await expect(page.getByTestId('qf-enter-manually')).toBeVisible();
      await expect(page.getByTestId('qf-ask-peak')).toBeVisible();
      await expect(page.getByTestId('qf-search-photo')).toBeVisible();
      await expect(page.getByTestId('qf-search-barcode')).toBeVisible();
      await expect(page.getByTestId('qf-tray')).toContainText('Tray · 3 items');
      await expect(page.getByTestId('qf-tray-log')).toBeVisible();

      await select(page, 'typing');
      await expect(page.getByTestId('qf-results')).toBeVisible();
      await select(page, 'food');
      await expect(page.getByTestId('qf-food-step')).toBeVisible();
      await select(page, 'myfoods');
      await expect(page.getByTestId('qf-reorder-p1-handle')).toBeVisible();
      await select(page, 'skeleton');
      await expect(page.getByTestId('qf-skeleton')).toBeVisible();
      await select(page, 'no-pins');
      await expect(page.getByTestId('qf-pinned')).toHaveCount(0);
      await select(page, 'no-recent');
      await expect(page.getByTestId('qf-recent-empty')).toBeVisible();

      for (const id of INLINE_STATES) {
        await select(page, id);
        await expect(page.getByTestId(id === 'compare' ? 'qf-compare' : 'qf-widgets')).toBeVisible();
        await shot(id);
      }
      await expect(page.getByTestId('qf-widget-0-chips')).toHaveCount(0);
      await expect(page.getByTestId('qf-widget-3-chips').locator('[role=button]')).toHaveCount(3);
    });

    test('Search and My foods tabs are at least 44px tall', async ({ page }) => {
      await expect(page.getByTestId('qf-tabs-add')).toBeVisible();
      await page.waitForTimeout(500);
      for (const t of ['qf-tabs-add', 'qf-tabs-myfoods']) expect((await page.getByTestId(t).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    });

    test('every state is reachable while the drawer stays open', async ({ page }) => {
      await expect(page.getByTestId('drawer')).toBeVisible();
      const vp = page.viewportSize()!;
      for (const [id, note] of [['before-b', 'Option B'], ['typing', 'Own foods first'], ['myfoods', 'reorder mode'], ['empty', 'A new user']]) {
        await expect(page.getByTestId('qf-float-switcher')).toBeVisible();
        await page.getByTestId(`qf-float-state-${id}`).click();
        await expect(page.getByTestId('qf-note')).toContainText(note);
        await expect(page.getByTestId('qf-body')).toBeVisible();
      }
      const sw = (await page.getByTestId('qf-float-switcher').boundingBox())!;
      const sheet = (await page.getByTestId('drawer').boundingBox())!;
      expect(sw.y).toBeGreaterThanOrEqual(0);
      expect(sw.y + sw.height).toBeLessThanOrEqual(sheet.y + 1);
      expect(sw.x + sw.width).toBeLessThanOrEqual(vp.width);
    });

    test('tray sits inside the dialog at its bottom', async ({ page }) => {
      for (const size of [null, { width: 320, height: 640 }]) {
        if (size) await page.setViewportSize(size);
        for (const id of ['before-a', 'typing']) {
          await select(page, id);
          await page.waitForTimeout(400);
          const d = (await page.getByTestId('drawer').boundingBox())!;
          const t = (await page.getByTestId('qf-tray').boundingBox())!;
          expect(t.y + t.height, id).toBeLessThanOrEqual(d.y + d.height + 0.5);
          expect(d.y + d.height - (t.y + t.height), id).toBeLessThan(40);
          expect(t.y, id).toBeGreaterThanOrEqual(d.y);
        }
      }
    });

    test('home widget frames size to their content and do not overlap', async ({ page }) => {
      for (const w of [null, 390, 320]) {
        if (w) {
          await page.setViewportSize({ width: w, height: 800 });
          await open(page, scheme);
        }
        await select(page, 'widget');
        await expect(page.getByTestId('qf-widgets')).toBeVisible();
        await expect(page.getByTestId('drawer')).toBeHidden();
        const frames = ['qf-widget-three', 'qf-widget-one', 'qf-widget-none', 'qf-widget-loading'];
        const boxes = [];
        for (const f of frames) {
          const panel = (await page.getByTestId(f).boundingBox())!;
          boxes.push(panel);
          const card = page.getByTestId(f).locator('[data-testid^="qf-widget-"]').first();
          const c = (await card.boundingBox())!;
          expect(c.y + c.height, f).toBeLessThanOrEqual(panel.y + panel.height);
        }
        const chips = page.getByTestId('qf-widget-3-chips').locator('[role=button]');
        const last = (await chips.last().boundingBox())!;
        const three = boxes[0];
        expect(last.y + last.height).toBeLessThanOrEqual(three.y + three.height);
        const vp = page.viewportSize()!;
        if (vp.width < 900) for (let i = 0; i < boxes.length - 1; i++) expect(boxes[i].y + boxes[i].height).toBeLessThanOrEqual(boxes[i + 1].y + 1);
      }
    });

    test('tapping a result opens the food step and Add to tray fills the tray', async ({ page }) => {
      await select(page, 'typing');
      await page.getByTestId('qf-result-c2').click();
      await expect(page.getByTestId('qf-food-step')).toBeVisible();
      await page.getByTestId('qf-add-to-tray').click();
      await expect(page.getByTestId('qf-tray')).toContainText('4 items');
    });

    test('drawer closes with the close button and with a dim tap, not by dragging', async ({ page }) => {
      await expect(page.getByTestId('drawer')).toBeVisible();
      await page.waitForTimeout(400);
      const box = (await page.getByTestId('drawer').boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + 28;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 400, { steps: 12 });
      await page.mouse.up();
      await expect(page.getByTestId('drawer')).toBeVisible();
      const after = (await page.getByTestId('drawer').boundingBox())!;
      expect(Math.abs(after.y - box.y)).toBeLessThan(2);

      await page.getByTestId('drawer-close').click();
      await expect(page.getByTestId('drawer')).toBeHidden();
      await page.getByTestId('qf-day-add-lunch').click();
      await expect(page.getByTestId('drawer')).toBeVisible();
      const chrome = (await page.getByTestId('qf-float-switcher').boundingBox())!;
      await page.getByTestId('drawer-dim').click({ position: { x: 4, y: chrome.y + chrome.height + 4 } });
      await expect(page.getByTestId('drawer')).toBeHidden();
    });

    test('drawer is a bottom sheet on phone and a centered dialog on desktop', async ({ page }, info) => {
      await expect(page.getByTestId('drawer')).toBeVisible();
      await page.waitForTimeout(400);
      const box = (await page.getByTestId('drawer').boundingBox())!;
      const vp = page.viewportSize()!;
      if (info.project.name === 'desktop') {
        expect(Math.abs(box.y + box.height / 2 - vp.height / 2)).toBeLessThan(4);
        expect(vp.height - (box.y + box.height)).toBeGreaterThan(20);
      } else {
        expect(Math.abs(box.y + box.height - vp.height)).toBeLessThan(2);
      }
    });

    test('long names stay inside their rows and the Log button stays visible', async ({ page }, info) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await select(page, 'before-a');
      const row = page.getByTestId('qf-pin-p3');
      await row.scrollIntoViewIfNeeded();
      const r = (await row.boundingBox())!;
      const b = (await page.getByTestId('qf-pin-p3-add').boundingBox())!;
      expect(r.height).toBeLessThan(90);
      expect(b.x + b.width).toBeLessThanOrEqual(320);
      expect(b.x).toBeGreaterThanOrEqual(r.x);
      await expect(page.getByTestId('qf-pin-p3-add')).toBeVisible();
      await select(page, 'myfoods');
      const unpin = (await page.getByTestId('qf-reorder-p3-unpin').boundingBox())!;
      expect(unpin.x + unpin.width).toBeLessThanOrEqual(320);
      await select(page, 'widget');
      const chip = (await page.getByTestId('qf-widget-3-chip-p3').boundingBox())!;
      expect(chip.x + chip.width).toBeLessThanOrEqual(320);
      expect(chip.height).toBeLessThan(60);
      await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-320-widget.png` });
    });

    test('no horizontal overflow at 320px in any state', async ({ page }, info) => {
      await page.setViewportSize({ width: 320, height: 640 });
      for (const id of [...DRAWER_STATES, ...INLINE_STATES]) {
        await select(page, id);
        await page.waitForTimeout(300);
        expect(await overflow(page), id).toBeLessThanOrEqual(0);
        if (DRAWER_STATES.includes(id)) {
          const box = (await page.getByTestId('drawer').boundingBox())!;
          expect(box.x, id).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, id).toBeLessThanOrEqual(320);
          const scrollW = await page.getByTestId('qf-body').evaluate((el) => el.scrollWidth - (el as HTMLElement).clientWidth);
          expect(scrollW, id).toBeLessThanOrEqual(0);
        }
        if (['before-a', 'before-b', 'myfoods'].includes(id)) await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-320-${id}.png` });
      }
    });
  });
}
