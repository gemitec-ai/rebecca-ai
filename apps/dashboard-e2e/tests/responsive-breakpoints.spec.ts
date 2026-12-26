import { test, expect } from '@playwright/test';
import { loginWithEmulatorAndSeedDB } from './auth-helper';

test.describe('Responsive Breakpoints Verification (1024px boundary)', () => {

  test('FHD Monitor (1920x1080) - should display full PC layout with left sidebar and topbar', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/dashboard');
    await expect(page.locator('.topbar')).toBeVisible({ timeout: 15000 });

    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toBeVisible();

    // Verify PC sidebar properties: width is 280px, logo is visible
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox?.width).toBeCloseTo(280, -1);

    const logo = sidebar.locator('.logo');
    await expect(logo).toBeVisible();

    await page.screenshot({ path: 'screenshots/responsive_01_fhd_1920x1080.png', fullPage: false });
  });

  test('FHD with DevTools Open (1366x900) - should remain PC layout with left sidebar', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/dashboard');
    await expect(page.locator('.topbar')).toBeVisible({ timeout: 15000 });

    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toBeVisible();

    // Verify PC sidebar: width is 280px, logo is visible
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox?.width).toBeCloseTo(280, -1);

    const logo = sidebar.locator('.logo');
    await expect(logo).toBeVisible();

    await page.screenshot({ path: 'screenshots/responsive_02_fhd_devtools_1366x900.png', fullPage: false });
  });

  test('FHD with Wide DevTools Open (1100x800) - should remain PC layout (>1024px)', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/dashboard');
    await expect(page.locator('.topbar')).toBeVisible({ timeout: 15000 });

    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toBeVisible();

    // Verify PC sidebar remains active above 1024px
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox?.width).toBeCloseTo(280, -1);

    const logo = sidebar.locator('.logo');
    await expect(logo).toBeVisible();

    await page.screenshot({ path: 'screenshots/responsive_03_fhd_wide_devtools_1100x800.png', fullPage: false });
  });

  test('Tablet / iPad Portrait (834x1194) - should switch to bottom navigation bar (<=1024px)', async ({ page }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/dashboard');
    await expect(page.locator('.topbar')).toBeVisible({ timeout: 15000 });

    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toBeVisible();

    // In mobile mode (<=1024px), sidebar width spans 100% of the viewport (834px)
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox?.width).toBeCloseTo(834, -1);

    // Sidebar logo is hidden in mobile bottom navigation
    const logo = sidebar.locator('.logo');
    await expect(logo).toBeHidden();

    await page.screenshot({ path: 'screenshots/responsive_04_tablet_834x1194.png', fullPage: false });
  });

  test('Smartphone Viewport (390x844) - should switch to mobile bottom navigation bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/dashboard');
    await expect(page.locator('.topbar')).toBeVisible({ timeout: 15000 });

    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toBeVisible();

    // Mobile width spans 390px
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox?.width).toBeCloseTo(390, -1);

    const logo = sidebar.locator('.logo');
    await expect(logo).toBeHidden();

    await page.screenshot({ path: 'screenshots/responsive_05_mobile_390x844.png', fullPage: false });
  });
});

test.describe('Fixed Top Header & Overlay Stacking Regression (#610)', () => {
  const routesToVerify = ['/dashboard', '/posts', '/supporters'];

  for (const vp of [
    { name: 'Desktop (1366x900)', width: 1366, height: 900 },
    { name: 'Mobile (390x844)', width: 390, height: 844 },
  ]) {
    test(`${vp.name} - keeps header.topbar pinned at y=0 while scrolling and resets scrollTop on navigation`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');

      const header = page.locator('header.topbar');
      const scrollViewport = page.locator('main.main-scroll-viewport');

      for (const route of routesToVerify) {
        await page.goto(route);
        await expect(header).toBeVisible({ timeout: 15000 });
        await expect(scrollViewport).toBeVisible();

        const beforeBox = await header.boundingBox();
        expect(beforeBox?.y).toBeCloseTo(0, 0);

        // Ensure deterministic scrollability even on short seeded views.
        await scrollViewport.evaluate((el) => {
          let spacer = el.querySelector('[data-e2e-scroll-spacer]');
          if (!spacer) {
            spacer = document.createElement('div');
            spacer.setAttribute('data-e2e-scroll-spacer', 'true');
            (spacer as HTMLElement).style.height = '1800px';
            el.appendChild(spacer);
          }
          el.scrollTop = 600;
        });

        await expect.poll(() => scrollViewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

        const afterBox = await header.boundingBox();
        expect(afterBox?.y).toBeCloseTo(0, 0);

        // Confirm navigation resets scrollTop to 0 via Angular Router handler.
        const targetIcon = route === '/posts' ? 'dashboard' : 'article';
        await page.locator('.sidebar .nav-item', { hasText: targetIcon }).click();
        await expect(header).toBeVisible();
        await expect.poll(() => scrollViewport.evaluate((el) => el.scrollTop)).toBe(0);
        await scrollViewport.evaluate((el) => el.querySelector('[data-e2e-scroll-spacer]')?.remove());
      }
    });
  }

  test('renders user dropdown above main content and AI Copilot drawer above top header', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/dashboard');
    await expect(page.locator('header.topbar')).toBeVisible({ timeout: 15000 });

    // User dropdown menu renders unclipped above main-scroll-viewport.
    await page.locator('header.topbar img.avatar').click();
    const userMenu = page.locator('.user-dropdown-menu');
    await expect(userMenu).toBeVisible();
    const menuBox = await userMenu.boundingBox();
    expect(menuBox).not.toBeNull();
    if (menuBox) {
      await expect
        .poll(() =>
          page.evaluate(
            ({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.user-dropdown-menu')),
            { x: menuBox.x + menuBox.width / 2, y: menuBox.y + menuBox.height / 2 },
          ),
        )
        .toBe(true);
    }

    // AI Copilot drawer (z-index: 1060) renders above app-top-nav (z-index: 150).
    await page.locator('#header-rebecca-btn').click();
    const aiDrawer = page.locator('.drawer.ai-drawer.open');
    await expect(aiDrawer).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.querySelector('.drawer.ai-drawer.open');
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          if (rect.right > window.innerWidth + 1) return false;
          return Boolean(document.elementFromPoint(rect.right - 24, 24)?.closest('.drawer.ai-drawer'));
        }),
      )
      .toBe(true);
  });
});
