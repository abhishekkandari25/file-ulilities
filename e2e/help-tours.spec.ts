import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './launch';

// The Help page and the tours, on a profile as a new user has it: tours on,
// none shown yet.

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const tour = () => page.getByRole('dialog');
const tourButton = () => page.locator('header').getByRole('button', { name: 'Tour' });

async function saved(): Promise<{ autoTours: boolean; toursSeen: string[] }> {
  try {
    return JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'));
  } catch {
    return { autoTours: true, toursSeen: [] };
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-help-'));
  ({ app, page, profile } = await launchApp(dir, {}, { tours: true }));
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('the first tool opened shows its full tour, step by step', async () => {
  await expect(tour()).toBeVisible();
  await expect(tour().getByRole('heading')).toHaveText('Compress & convert images');
  await expect(tour()).toContainText('Step 1 of 7');
  await expect(page.getByTestId('tour-highlight')).toBeVisible();
  // The card has the focus, and the window behind it cannot be reached.
  await expect(tour().getByRole('button', { name: 'Next' })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('tour-1-intro.png') });

  const titles = [
    'What there is to choose',
    'Where the copies go',
    'Add your files',
    'The list',
    'Start',
    'See this again',
  ];
  for (const [index, title] of titles.entries()) {
    await tour().getByRole('button', { name: 'Next' }).click();
    await expect(tour().getByRole('heading')).toHaveText(title);
    await expect(tour()).toContainText(`Step ${index + 2} of 7`);
    await expect(page.getByTestId('tour-highlight')).toBeVisible();
  }
  await page.screenshot({ path: test.info().outputPath('tour-7-last.png') });

  // Back and the arrow keys move through it as well.
  await tour().getByRole('button', { name: 'Back' }).click();
  await expect(tour().getByRole('heading')).toHaveText('Start');
  await page.keyboard.press('ArrowRight');
  await expect(tour().getByRole('heading')).toHaveText('See this again');
  await tour().getByRole('button', { name: 'Done' }).click();
  await expect(tour()).toBeHidden();
  await expect(tourButton()).toBeFocused();

  await expect.poll(async () => (await saved()).toursSeen).toEqual(['images']);
});

test('a tool opened later gets only what is different, once', async () => {
  await nav('Unlock').click();
  await expect(tour().getByRole('heading')).toHaveText('Unlock');
  await expect(tour()).toContainText('Step 1 of 2');
  await tour().getByRole('button', { name: 'Next' }).click();
  await expect(tour()).toContainText('The rest works as in the other tools');
  await page.keyboard.press('Escape');
  await expect(tour()).toBeHidden();

  // Seen: coming back to either tool shows nothing by itself.
  await nav('Images').click();
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
  await nav('Unlock').click();
  await expect(page.getByText('Drop locked files or folders here')).toBeVisible();
  await expect(tour()).toBeHidden();

  // A tab is a tool of its own.
  await nav('Images').click();
  await page.getByRole('tab', { name: 'Combine into PDF' }).click();
  await expect(tour().getByRole('heading')).toHaveText('Combine images into a PDF');
  await page.keyboard.press('Escape');
});

test('the Tour button shows the full tour again, whenever it is pressed', async () => {
  await nav('Unlock').click();
  await expect(tour()).toBeHidden();
  await tourButton().click();
  await expect(tour().getByRole('heading')).toHaveText('Unlock');
  await expect(tour()).toContainText('Step 1 of 7');
  await tour().getByRole('button', { name: 'Close the tour' }).click();
  await expect(tour()).toBeHidden();
  await tourButton().click();
  await expect(tour()).toContainText('Step 1 of 7');
  await page.keyboard.press('Escape');
});

test('tours can be stopped from starting by themselves, on a tour itself', async () => {
  await nav('Protect').click();
  await expect(tour().getByRole('heading')).toHaveText('Protect');
  await tour().getByRole('button', { name: 'Do not show them by themselves' }).click();
  await expect(tour()).toBeHidden();
  await expect.poll(async () => (await saved()).autoTours).toBe(false);

  await nav('Watermark').click();
  await expect(page.getByText('Drop PDFs, pictures or folders here')).toBeVisible();
  await expect(tour()).toBeHidden();
  // The button still shows it.
  await tourButton().click();
  await expect(tour().getByRole('heading')).toHaveText('Watermark');
  await page.keyboard.press('Escape');
});

test('Help lists every tool, finds one by what it is for, and opens it', async () => {
  await nav('Help').click();
  await expect(page.getByRole('heading', { name: 'Help', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The 20 tools' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'How every tool works' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('help.png') });

  const search = page.getByRole('searchbox', { name: 'Search the tools' });
  await search.fill('zzzz');
  await expect(page.getByText('No tool matches “zzzz”.')).toBeVisible();
  await search.fill('bates');
  await expect(page.getByRole('heading', { name: '1 of 20 tools match' })).toBeVisible();
  const card = page.getByTestId('help-pdf-number');
  await expect(card).toContainText('PDF → Page numbers');

  // Its tour: the right page, the right tab, and the tour of that tool.
  await card.getByRole('button', { name: /^Show the tour/ }).click();
  await expect(page.getByRole('tab', { name: 'Page numbers' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(tour().getByRole('heading')).toHaveText('Page numbers, headers and footers');
  await expect(tour()).toContainText('Step 1 of 7');
  await page.keyboard.press('Escape');

  // Open, with no tour (they are turned off).
  await nav('Help').click();
  await search.fill('unpack');
  await page.getByRole('button', { name: 'Clear the search' }).click();
  await expect(page.getByRole('heading', { name: 'The 20 tools' })).toBeVisible();
  await page.getByTestId('help-archive-extract').getByRole('button', { name: /^Open/ }).click();
  await expect(page.getByRole('tab', { name: 'Extract' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Drop archives or folders here')).toBeVisible();
  await expect(tour()).toBeHidden();
});

test('Help turns tours back on and brings them all back', async () => {
  await nav('Help').click();
  const auto = page.getByRole('checkbox', { name: /first time I open it/ });
  await expect(auto).not.toBeChecked();
  await expect(page.getByTestId('tours-seen')).toContainText('of 20');
  await auto.check();
  await page.getByRole('button', { name: 'Show every tour again' }).click();
  await expect(page.getByTestId('tours-seen')).toHaveText('No tour has been shown yet.');
  await expect.poll(saved).toMatchObject({ autoTours: true, toursSeen: [] });

  // As on the first day: the full tour of the first tool opened.
  await nav('Images').click();
  await expect(tour().getByRole('heading')).toHaveText('Compress & convert images');
  await expect(tour()).toContainText('Step 1 of 7');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await saved()).toursSeen).toEqual(['images']);
});

test('what has been shown is remembered the next time the app starts', async () => {
  await app.close();
  ({ app, page, profile } = await launchApp(dir, {}, { tours: true }));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
  await expect(tour()).toBeHidden();
  await nav('Audio').click();
  await expect(tour().getByRole('heading')).toHaveText('Audio');
  await expect(tour()).toContainText('Step 1 of 2');
});
