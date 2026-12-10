import { expect, test, type Locator } from '@playwright/test';
import bodyCatalog from '../../../contract/body-regions.json';

// Regular demo cards use only the complete target catalog; legacy fixtures live in transition tests.
const demoParts = (): Record<string, number> =>
  Object.fromEntries(bodyCatalog.regions.map(({ id }) => [id, 0]));

async function checkOrientation(map: Locator, front: boolean): Promise<void> {
  const figure = map.locator('figure');
  await expect(
    figure.getByText(front ? 'Vorderansicht' : 'Rückansicht', { exact: true }),
  ).toHaveCount(1);
  await expect(map.getByText('Seitenangaben aus Sicht der Person', { exact: true })).toHaveCount(1);
  const labels = figure.locator('.region-sides span');
  await expect(labels).toHaveText(front ? ['Rechts', 'Links'] : ['Links', 'Rechts']);
  const image = (await figure.locator('svg').boundingBox())!;
  const start = (await labels.nth(0).boundingBox())!;
  const end = (await labels.nth(1).boundingBox())!;
  // Labels sit above the SVG, on opposite sides, without covering any click surface.
  expect(start.y + start.height).toBeLessThanOrEqual(image.y);
  expect(end.y + end.height).toBeLessThanOrEqual(image.y);
  expect(start.x + start.width).toBeLessThan(image.x + image.width / 2);
  expect(end.x).toBeGreaterThan(image.x + image.width / 2);
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test(`PLS shapes, sides and persistence at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const parts = demoParts();
    const writes: any[] = [];
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/validate-token') return route.fulfill({ json: { role: 'user' } });
      if (path === '/api/body-parts') {
        if (route.request().method() === 'PUT') {
          const body = route.request().postDataJSON();
          writes.push(body);
          parts[body.bodyPartId] = body.isClicked ? 1 : 0;
        }
        return route.fulfill({
          json: { idpatient: 7, bodyParts: Object.fromEntries(Object.entries(parts).reverse()) },
        });
      }
      return route.fulfill({ json: { status: 'healthy' } });
    });
    await page.goto('/login');
    await page.evaluate(() => {
      localStorage.setItem(
        'ambulanzsystem.auth.v1',
        JSON.stringify({
          admin: null,
          responder: {
            token: 'body-map-test',
            tokenType: 'user',
            savedAt: new Date().toISOString(),
          },
        }),
      );
      localStorage.setItem(
        'ambulanzsystem.responder.v1',
        JSON.stringify({ scene: null, patient: { id: 7, operationSceneId: 1 } }),
      );
    });
    await page.goto('/body/front');
    const svg = page.locator('app-body-region-map svg');
    await expect(svg.locator('g')).toHaveCount(30);
    await checkOrientation(page.locator('app-body-region-map'), true);
    await expect(page.getByLabel('Altdaten der Körperkarte')).toHaveCount(0);
    expect(Object.keys(parts)).toHaveLength(59);
    const left = svg.locator('[data-region="hand_links_vorne"]');
    const right = svg.locator('[data-region="hand_rechts_vorne"]');
    expect((await left.boundingBox())!.x).toBeGreaterThan((await right.boundingBox())!.x);
    await left.click();
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toEqual({
      idpatient: 7,
      bodyPartId: 'hand_links_vorne',
      isClicked: true,
      clientUpdatedAt: expect.any(String),
    });
    await right.focus();
    await page.keyboard.press('Space');
    await expect.poll(() => writes.length).toBe(2);
    await page.reload();
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    await expect(right).toHaveAttribute('aria-pressed', 'true');
    await page
      .locator('app-body-region-map figure')
      .screenshot({ path: testInfo.outputPath(`front-${viewport.width}.png`) });
    await page.getByRole('link', { name: 'Ansicht wechseln' }).click();
    await expect(svg.locator('g')).toHaveCount(29);
    await checkOrientation(page.locator('app-body-region-map'), false);
    const backLeft = svg.locator('[data-region="hand_links_hinten"]');
    const backRight = svg.locator('[data-region="hand_rechts_hinten"]');
    expect((await backLeft.boundingBox())!.x).toBeLessThan((await backRight.boundingBox())!.x);
    await page
      .locator('app-body-region-map figure')
      .screenshot({ path: testInfo.outputPath(`back-${viewport.width}.png`) });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.evaluate(() => document.documentElement.classList.add('theme-dark'));
    await expect(svg).toHaveCSS('background-color', 'rgb(16, 42, 67)');
    await expect(svg.locator('[data-region="brustwirbel"]')).toHaveCSS(
      'fill',
      'rgb(100, 120, 139)',
    );
    await page
      .locator('app-body-region-map figure')
      .screenshot({ path: testInfo.outputPath(`back-dark-${viewport.width}.png`) });
  });
}

for (const width of [390, 1280]) {
  test(`admin uses both PLS views and sends sparse canonical updates at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const patient = {
      editReference: 'test-reference',
      operationSceneId: 1,
      humanReadableId: '59',
      name: 'Kartenprüfung',
      protocolStatus: 'draft',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const parts = demoParts();
    const details = () => ({
      patient,
      bodyParts: parts,
      protocol: {
        status: 'draft',
        formState: {},
        updatedAt: '2026-01-01T00:00:00Z',
        finalizedAt: null,
      },
      qrCodeBound: false,
      auditEntries: [],
    });
    let written: any;
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/validate-token') return route.fulfill({ json: { role: 'admin' } });
      if (path === '/api/admin/patients')
        return route.fulfill({ json: { total: 1, items: [patient] } });
      if (path.endsWith('/details')) return route.fulfill({ json: details() });
      if (path.endsWith('/body-parts')) {
        written = route.request().postDataJSON();
        Object.assign(parts, written.bodyParts);
        return route.fulfill({ json: details() });
      }
      return route.fulfill({ json: { total: 0, items: [], status: 'healthy' } });
    });
    await page.goto('/login');
    await page.evaluate(() =>
      localStorage.setItem(
        'ambulanzsystem.auth.v1',
        JSON.stringify({
          responder: null,
          admin: { token: 'admin-map-test', tokenType: 'admin', savedAt: new Date().toISOString() },
        }),
      ),
    );
    await page.goto('/admin');
    const search = page.getByLabel('Patientenkennung oder Name');
    await search.fill('59');
    await page
      .locator('form')
      .filter({ has: search })
      .getByRole('button', { name: 'Suchen' })
      .click();
    await page.getByRole('button', { name: 'Details / korrigieren' }).click();
    await page.getByRole('button', { name: 'Weitere Patientendaten bearbeiten' }).click();
    const maps = page.locator('app-body-region-map');
    await expect(maps.first().locator('svg g')).toHaveCount(30);
    await expect(maps.last().locator('svg g')).toHaveCount(29);
    await checkOrientation(maps.first(), true);
    await checkOrientation(maps.last(), false);
    await maps.first().locator('[data-region="hand_links_vorne"]').click();
    const form = page
      .locator('form')
      .filter({ has: page.getByRole('heading', { name: 'Körperkarte', exact: true }) });
    await form.getByLabel('Begründung', { exact: true }).fill('Markierung korrigiert');
    await form.getByRole('button', { name: 'Körperkarte speichern' }).click();
    await expect
      .poll(() => written)
      .toEqual({
        bodyParts: { hand_links_vorne: 1 },
        correctionReason: 'Markierung korrigiert',
      });
    await expect(maps.first().getByLabel('Altdaten der Körperkarte')).toHaveCount(0);
    expect(Object.keys(parts)).toHaveLength(59);
    await page.reload();
    await search.fill('59');
    await page
      .locator('form')
      .filter({ has: search })
      .getByRole('button', { name: 'Suchen' })
      .click();
    await page.getByRole('button', { name: 'Details / korrigieren' }).click();
    await page.getByRole('button', { name: 'Weitere Patientendaten bearbeiten' }).click();
    await expect(maps.first().locator('[data-region="hand_links_vorne"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await maps
      .first()
      .locator('figure')
      .screenshot({ path: testInfo.outputPath('admin-front.png') });
    await maps
      .last()
      .locator('figure')
      .screenshot({ path: testInfo.outputPath('admin-back.png') });
  });
}
