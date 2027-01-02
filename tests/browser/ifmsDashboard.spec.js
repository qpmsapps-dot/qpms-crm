import { test, expect } from '@playwright/test';
import { seed, fixture } from './fixtures/retailExecutiveFixture.js';

const title = 'Reliance Retail Operations Dashboard';
test('executive report is complete, bounded, filtered and keeps the shell intact', async ({ page }, info) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const requests = await seed(page);
  await page.goto('/reliance-retail');
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '18');
  const sidebar = await page.locator('aside:has(nav)').innerHTML();
  await expect(page.locator('.rc-kpis a')).toHaveCount(6);
  await expect(page.locator('.er-kpi-training')).not.toContainText('%');
  const calls = requests.filter(r => r.path.endsWith('/dashboard')).length;
  await expect(page.locator('.er-kpi-attendance strong')).toHaveText(['82%', '80%']);
  await expect(page.locator('.er-kpi-cleaning strong')).toHaveText('48');
  await expect(page.locator('.er-kpi-cm strong')).toHaveText(['100%', '50%']);
  await expect(page.locator('.er-kpi-thermography strong')).toHaveText('12');
  for (const [region, hk] of [['TN',72], ['KN',76], ['KL',80], ['AP-1',84], ['AP-2',88], ['TG',92]]) {
    await page.getByLabel('Global reporting state').selectOption(region);
    await expect(page.locator('.er-kpi-attendance strong')).toHaveText([hk + '%', '80%']);
    await expect(page.locator('.er-kpi-training strong')).toHaveText('3');
    await expect(page.locator('.er-kpi-cleaning strong')).toHaveText('8');
    await expect(page.locator('.er-kpi-thermography strong')).toHaveText('2');
    await expect(page.locator('.rc-total td')).toHaveText(['2', hk + '%', '80%', '12', '8', '3', '2', '1', '100%', '50%', '3', '2', '2']);
  }
  await page.getByLabel('Global reporting state').selectOption('TN');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '3');
  expect(requests.filter(r => r.path.endsWith('/dashboard')).length).toBe(calls);
  await expect(page.getByLabel('Reporting zone')).toHaveCount(0);
  await page.getByLabel('Reporting store').selectOption('s0-0');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', 'N/A');
  await page.getByLabel('Reporting store').selectOption('');
  await expect(page.locator('.rc-kpi')).toHaveCount(5);
  await expect(page.locator('.retail-compact > section')).toHaveCount(3);
  await expect(page.getByRole('tab')).toHaveCount(5);
  expect(calls).toBe(1);
  expect(requests.filter(r => r.path === '/api/training/sessions')).toHaveLength(0);
  expect(await page.locator('aside:has(nav)').innerHTML()).toBe(sidebar);
  await page.screenshot({ path: info.outputPath('executive-desktop-full.png'), fullPage: true });
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('executive-desktop-top.png') });
  const hrefs = await page.locator('.rc-kpis a').evaluateAll(nodes => nodes.map(n => n.getAttribute('href')));
  expect(hrefs).toEqual(['/reliance-retail/attendance', '/reliance-retail/deep-cleaning', '/reliance-retail/training', '/reliance-retail/cmpm', '/reliance-retail/cmpm', '/reliance-retail/thermography']);
  for (const [i, id] of ['attendance','cleaning','training','cm','pm','thermography'].entries()) {
    await (id === 'cm' ? page.getByRole('link', { name: 'View CM', exact: true }) : page.locator('.er-kpi-' + id + ' a')).click();
    await expect(page).toHaveURL(new RegExp(hrefs[i] + '$'));
    await page.goBack();
    await expect(page.getByLabel('Global reporting state')).toHaveValue('TN');
  }
});
test('responsive layout and reduced motion work without viewport overflow', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seed(page); await page.goto('/reliance-retail');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '18');
  for (const [width, height] of [[1440, 1000], [1127, 701], [768, 1024], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 2);
    await expect(page.locator('.retail-executive')).toHaveAttribute('data-motion', 'reduced');
    await expect(page.locator('.rc-kpi').first()).toBeVisible();
    await page.screenshot({ path: info.outputPath(`executive-${width}.png`), fullPage: true });
  }
});
test('partial coverage, empty reports and failure never manufacture percentages', async ({ page }) => {
  await seed(page, { partial: true }); await page.goto('/reliance-retail');
  await expect(page.locator('.er-kpi-attendance strong').first()).toHaveAttribute('aria-label', 'N/A');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '18');
  await expect(page.locator('.retail-executive')).not.toContainText(/NaN|Infinity|96\.2%/);
});
test('source failure remains explicit and disables export', async ({ page }) => {
  await seed(page, { failure: true }); await page.goto('/reliance-retail');
  await expect(page.getByRole('alert')).toContainText('Synthetic source unavailable');
  await expect(page.getByRole('button', { name: 'Export report', exact: true })).toBeDisabled();
  await expect(page.locator('.er-kpi-cleaning strong')).toHaveAttribute('aria-label', 'N/A');
});
test('empty sources show confirmed zero counts but no invented rates', async ({ page }) => {
  await seed(page, { empty: true }); await page.goto('/reliance-retail');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '0');
  await expect(page.locator('.er-kpi-attendance strong').first()).toHaveAttribute('aria-label', 'N/A');
  await expect(page.locator('.er-kpi-cleaning strong')).toHaveAttribute('aria-label', '0');
});
test('daily Attendance selector preserves source gaps without new requests', async ({ page }) => {
  const requests = await seed(page); await page.goto('/reliance-retail');
  await expect(page.locator('.er-line-chart')).toHaveAttribute('aria-label', /2026-11-03: N\/A/);
  const reads = requests.filter(r => r.path.endsWith('/attendance/summary')).length;
  await page.getByLabel('Attendance class').selectOption('hk');
  await expect(page.locator('.er-line-chart')).toHaveAttribute('aria-label', /2026-11-01: 70%/);
  expect(requests.filter(r => r.path.endsWith('/attendance/summary')).length).toBe(reads);
});
test('rapid period changes cannot restore a stale report', async ({ page }) => {
  await seed(page);
  await page.route('**/module-reports/dashboard*', async route => {
    if (new URL(route.request().url()).searchParams.get('from') === '2026-10-01') await new Promise(resolve => setTimeout(resolve, 300));
    await route.fallback();
  });
  await page.goto('/reliance-retail');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '18');
  await page.getByLabel('Reporting month').fill('2026-10');
  await page.getByLabel('Reporting month').fill('2026-09');
  await expect(page.getByLabel('Reporting to')).toHaveValue('2026-09-30');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '12');
  await page.waitForTimeout(400);
  await expect(page.locator('.er-scope-note')).toContainText('2026-09-01 to 2026-09-30');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '12');
});
test('removed activity panel does not request private training evidence', async ({ page }) => {
  const requests = await seed(page, { denyPhoto: true });
  await page.goto('/reliance-retail');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '18');
  await page.getByRole('tab', { name: 'Training', exact: true }).click();
  await expect(page.getByRole('tabpanel')).toBeVisible();
  await expect(page.getByRole('button', { name: 'View evidence for session' })).toHaveCount(0);
  expect(requests.filter(r => r.path === '/api/training/sessions' || r.path.includes('/view-url'))).toHaveLength(0);
});
test('export retains source separation', async ({ page }) => {
  await seed(page,{attendanceCutoff:'2026-11-08'}); await page.goto('/reliance-retail');
  await expect(page.locator('.er-kpi-training strong')).toHaveAttribute('aria-label', '18');
  await expect(page.locator('.er-kpi-attendance')).toContainText('Attendance updated through: 2026-11-08');
  const promise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export report', exact: true }).click();
  const download = await promise; expect(download.suggestedFilename()).toBe('Retail_Executive_Operations.xlsx');
  const { default: ExcelJS } = await import('exceljs'); const book = new ExcelJS.Workbook(); await book.xlsx.readFile(await download.path());
  expect(book.getWorksheet('State summary').getRow(1).getCell(5).value).toBe('Source');
  expect(book.getWorksheet('Historical Excel separate')).toBeTruthy();
  const rows = book.getWorksheet('State summary').getSheetValues().slice(2);
  expect(new Set(rows.map(r => r[2])).size).toBe(6);
  for (const row of rows) {
    expect(row.slice(3,6)).toEqual(['2026-11-01', row[1]==='Attendance'?'2026-11-08':'2026-11-09', 'Operational']);
    if(row[1]==='Attendance'&&row[6]==='Credits / applicable mandays')expect(row[8]).toContain('Selected reporting date: 2026-11-09');
    expect(row[7]).not.toBe('N/A'); // complete synthetic sources supply actual numbers
  }
  for (const [name, metric, expected] of [['Training','HK sessions',2], ['Training','MEPC sessions',1], ['Deep Cleaning','Completed',8], ['Thermography','Client approved',2]]) {
    const matching = rows.filter(r => r[1] === name && r[6] === metric);
    expect(matching).toHaveLength(6);
    expect(matching.map(r => r[7])).toEqual(Array(6).fill(expected));
  }
});
test('signed-out and other-business users cannot access the dashboard', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ json: {} })); await page.goto('/reliance-retail');
  await expect(page).toHaveURL(/\/login$/); await expect(page.locator('.retail-executive')).toHaveCount(0);
});
test('other business scope is rejected before dashboard API reads', async ({ page }) => {
  const requests = await seed(page, { role: 'Technical MIS', business: 'Other' }); await page.goto('/reliance-retail');
  await expect(page.locator('.retail-executive')).toHaveCount(0);
  expect(requests.some(r => r.path.endsWith('/module-reports/dashboard'))).toBe(false);
});

test('CM/PM dashboard shows weighted imported client task counts with partial coverage and scope',async({page})=>{
 await seed(page);
 const refs=[
  {reporting_state:'TN',kind:'CM',reported_on:'2026-12-31',reported_percentage:99.59,completed_tasks:1468,pending_tasks:6,total_tasks:1474,source_label:'Synthetic import'},
  {reporting_state:'KL',kind:'CM',reported_on:'2026-12-16',reported_percentage:90.48,completed_tasks:1084,pending_tasks:114,total_tasks:1198,source_label:'Synthetic import'},
  {reporting_state:'TN',kind:'PM',reported_on:'2026-12-30',reported_percentage:99.04,completed_tasks:2579,pending_tasks:25,total_tasks:2604,source_label:'Synthetic import'},
  {reporting_state:'KL',kind:'PM',reported_on:'2026-12-31',reported_percentage:98.73,completed_tasks:1945,pending_tasks:25,total_tasks:1970,source_label:'Synthetic import'},
 ];
 await page.route('**/api/reliance-retail/module-reports/dashboard*',route=>{
  const url=new URL(route.request().url()),from=url.searchParams.get('from'),to=url.searchParams.get('to');
  return route.fulfill({json:{report:{...fixture(from,to),reported_maintenance:refs.filter(r=>r.reported_on>=from&&r.reported_on<=to)}}});
 });
 await page.goto('/reliance-retail');
 await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
 await page.getByLabel('Reporting month').fill('2026-12');
 const card=page.locator('.er-kpi-cm');
 await expect(card.locator('strong')).toHaveText(['95.51%','98.91%']);
 await expect(card).toContainText('2,552');
 await expect(card).toContainText('4,524');
 await expect(card).toContainText('CM: 2/6 regions');
 await expect(card).toContainText('PM: 2/6 regions');
 await expect(page.locator('.rc-total')).toContainText('95.51% †');
 await expect(page.locator('.rc-total')).toContainText('98.91% †');
 await page.getByLabel('Global reporting state').selectOption('TN');
 await expect(card.locator('strong')).toHaveText(['99.59%','99.04%']);
 await expect(card).toContainText('CM: 1/1 regions');
 await page.getByLabel('Reporting store').selectOption('s0-0');
 await expect(card.getByLabel('Imported CM/PM coverage')).toHaveCount(0);
 await page.getByLabel('Reporting store').selectOption('');
 await page.getByLabel('Global reporting state').selectOption('KN');
 await expect(card.locator('strong')).toHaveText(['100%','50%']);
 await expect(card.getByLabel('Imported CM/PM coverage')).toHaveCount(0);
});

test('store-matched PM explicitly marked and switch restores verified totals',async({page})=>{
 await seed(page);
 const refs=[{reporting_state:'TN',kind:'PM',reported_on:'2026-12-31',reported_percentage:99.04,completed_tasks:2579,pending_tasks:25,total_tasks:2604,source_label:'Synthetic import'}];
 const matched=[['TN',1774,19],['KN',4877,152],['KL',1700,24],['AP-1',1248,29],['AP-2',2739,77],['TG',1776,0]].map(([reporting_state,completed_tasks,pending_tasks])=>({reporting_state,kind:'PM',reported_on:'2026-12-31',completed_tasks,pending_tasks,total_tasks:completed_tasks+pending_tasks,reported_percentage:Math.round(completed_tasks*10000/(completed_tasks+pending_tasks))/100,source_label:'Store-code matched PM · vendor unverified · not for billing'}));
 await page.route('**/api/reliance-retail/module-reports/dashboard*',route=>{
  const url=new URL(route.request().url()),from=url.searchParams.get('from'),to=url.searchParams.get('to');
  return route.fulfill({json:{report:{...fixture(from,to),reported_maintenance:refs.filter(r=>r.reported_on>=from&&r.reported_on<=to),store_matched_maintenance:matched.filter(r=>r.reported_on>=from&&r.reported_on<=to)}}});
 });
 await page.goto('/reliance-retail');
 await page.getByLabel('Reporting month').fill('2026-12');
 const card=page.locator('.er-kpi-cm');
 await expect(card).toContainText('97.91%');
 await expect(card).toContainText('14,114');
 await expect(card).toContainText('Not for billing');
 await expect(card).toContainText('PM: 6/6 regions');
 await card.getByLabel('PM reporting basis').selectOption('verified');
 await expect(card).toContainText('99.04%');
 await expect(card).not.toContainText('97.91%');
 await card.getByLabel('PM reporting basis').selectOption('matched');
 await page.getByLabel('Global reporting state').selectOption('TN');
 await expect(card).toContainText('98.94%');
 await page.getByLabel('Reporting store').selectOption('s0-0');
 await expect(card.getByLabel('PM reporting basis')).toHaveCount(0);
});
