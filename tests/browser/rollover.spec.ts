import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import type { BrowserHost } from './host';

const origin = 'http://127.0.0.1:49835';
const pluginOrigin = 'http://127.0.0.1:49836';
const index = '/host';
const hostPage = `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>Rollover browser test host</title>
	<style>
		body { margin: 0; font: 15px system-ui; background: #ecebf0; color: #262530; }
		button { margin: 16px; font: inherit; }
		iframe[name="review"] { display: block; margin: 3vh auto; width: min(520px, calc(100vw - 36px));
			height: min(680px, calc(100dvh - 86px)); border: 0; border-radius: 14px; background: #fff; }
		@media (prefers-color-scheme: dark) {
			body, iframe[name="review"] { background: #1b1821; color: #f5f0f7; }
		}
	</style>
</head>
<body>
	<button id="open-preview" disabled>Preview rollover</button>
	<script id="host-script" data-plugin-origin="${pluginOrigin}" defer src="/host.js"></script>
</body>
</html>`;
const files = {
	'/index.html': 'text/html',
	'/index.js': 'application/javascript',
	'/review.js': 'application/javascript',
	'/manifest.json': 'application/json',
	'/App.css': 'text/css',
} as const;

let assets: Record<string, { body: Buffer; contentType: string }>;

test.beforeAll(async () => {
	const hostBundle = await build({
		entryPoints: [resolve('tests/browser/host.ts')],
		bundle: true,
		platform: 'browser',
		format: 'iife',
		write: false,
	});
	assets = {
		[index]: { body: Buffer.from(hostPage), contentType: 'text/html' },
		'/host.js': {
			body: Buffer.from(hostBundle.outputFiles[0].contents),
			contentType: 'application/javascript',
		},
	};
	for (const [path, contentType] of Object.entries(files)) {
		let body: Buffer;
		try {
			body = await readFile(resolve('dist', path.slice(1)));
		} catch {
			throw new Error(`Build the plugin before browser tests. Missing dist${path}.`);
		}
		assets[path] = { body, contentType };
	}
});

async function start(page: Page) {
	const uncaught: string[] = [];
	page.on('pageerror', (error) => uncaught.push(error.message));
	await page.route(
		(url) => url.origin === origin || url.origin === pluginOrigin,
		async (route) => {
			const asset = assets[new URL(route.request().url()).pathname];
			await route.fulfill(
				asset
					? { ...asset, headers: { 'Access-Control-Allow-Origin': '*' } }
					: { status: 404, body: 'Missing test asset' }
			);
		}
	);
	await page.goto(`${origin}${index}`);
	// The optional commands appear after initial settings and sync are complete.
	await expect
		.poll(() => page.evaluate(() => window.rolloverTestHost?.commands()))
		.toContain('rollover-upcoming');
	return {
		panel: page.frameLocator('iframe[name="review"]'),
		async checkHost() {
			expect(await page.evaluate(() => window.rolloverTestHost.errors())).toEqual([]);
			expect(uncaught).toEqual([]);
		},
	};
}

function state(page: Page): Promise<ReturnType<BrowserHost['state']>> {
	return page.evaluate(() => window.rolloverTestHost.state());
}

async function screenshot(page: Page, name: string) {
	const dir = process.env.ROLLOVER_BROWSER_SCREENSHOTS_DIR;
	if (!dir) return;
	await mkdir(dir, { recursive: true });
	await page.mouse.move(0, 0);
	await page
		.frameLocator('iframe[name="review"]')
		.getByRole('region', { name: /preview rollover|upcoming/i })
		.screenshot({ path: resolve(dir, name), animations: 'disabled' });
}

test('keyboard preview protects originals and retries a partial run without duplication', async ({
	page,
}) => {
	const { panel, checkHost } = await start(page);
	const open = page.getByRole('button', { name: 'Preview rollover' });
	await open.focus();
	await page.keyboard.press('Enter');
	const heading = panel.getByRole('heading', { name: 'Preview rollover' });
	await expect(heading).toBeFocused();
	await expect(panel.getByRole('heading', { name: '3 tasks ready to roll over' })).toBeVisible();
	await expect(panel.getByRole('region', { name: 'Source Yesterday' })).toContainText('Move');
	await expect(panel.getByRole('region', { name: 'Source Wetland survey' })).toContainText(
		'Reserve the water sampling kit'
	);
	expect((await state(page)).todayExists).toBe(false);
	await screenshot(page, 'rollover-preview-light.png');

	await panel.getByRole('button', { name: 'Diagnostics' }).press('Enter');
	await expect(panel.getByRole('heading', { name: 'Diagnostics' })).toBeFocused();
	await panel.getByRole('button', { name: 'Copy support report' }).press('Enter');
	const report = panel.getByRole('textbox', { name: 'Select and copy this report.' });
	await expect(report).toHaveValue(/Eligible tasks: 3/);
	expect(await report.inputValue()).not.toMatch(/Wetland survey|Reserve the water sampling kit/);
	await panel.getByRole('button', { name: 'Preview', exact: true }).press('Enter');

	await panel.getByText(/skipped$/).press('Enter');
	await expect(panel.getByText('Excluded by Do Not Rollover')).toBeVisible();
	await panel.getByRole('button', { name: 'Open source Wetland survey' }).focus();
	// Closing removes the entire cross-origin frame during keydown. Finish
	// the keyup on the host page, where keyboard focus is restored.
	await page.keyboard.press('Enter');
	await expect(page.locator('iframe[name="review"]')).toHaveCount(0);
	expect((await state(page)).open).toBe('Wetland survey');

	await open.press('Enter');
	await page.evaluate(() => window.rolloverTestHost.failPortalWrite());
	await panel.getByRole('button', { name: 'Roll over 3 tasks' }).press('Enter');
	await expect(panel.getByRole('alert')).toContainText('Partially completed');
	await expect(panel.getByRole('button', { name: 'Roll over 1 task' })).toBeVisible();
	await panel.getByRole('alert').getByRole('button', { name: 'Refresh preview' }).press('Enter');
	const retry = panel.getByRole('button', { name: 'Roll over 1 task' });
	await expect(retry).toBeEnabled();
	await retry.press('Enter');
	await expect(panel.getByRole('status').filter({ hasText: 'Linked 1 task' })).toBeVisible();
	expect(await state(page)).toMatchObject({
		rolloverSections: 1,
		linkedToday: ['Reserve the water sampling kit', 'Confirm the site visit with Maya'],
		originalChildren: [
			'Field logistics',
			'Confirm the site visit with Maya',
			'Review last year’s invoices',
		],
	});
	await heading.focus();
	await page.keyboard.down('Escape');
	await expect(page.locator('iframe[name="review"]')).toHaveCount(0);
	await page.keyboard.up('Escape');
	await expect(open).toBeFocused();
	await checkHost();
});

test('shows progress during a slow write and accepts only one confirmation', async ({ page }) => {
	const { panel, checkHost } = await start(page);
	await page.evaluate(() => window.rolloverTestHost.pausePortalWrite());
	await page.getByRole('button', { name: 'Preview rollover' }).click();
	await panel.getByRole('button', { name: 'Roll over 3 tasks' }).click();
	await expect(panel.getByRole('button', { name: /Task [12] of 3/ })).toBeDisabled();
	await expect(panel.getByRole('button', { name: 'Refresh preview' })).toBeDisabled();
	await page.evaluate(() => window.rolloverTestHost.continuePortalWrite());
	await expect(panel.getByText('Linked 2 tasks and moved 1.')).toBeVisible();
	expect((await state(page)).linkedToday).toHaveLength(2);
	await panel.getByRole('button', { name: 'Open Today’s Note' }).click();
	await expect(page.locator('iframe[name="review"]')).toHaveCount(0);
	expect((await state(page)).open).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	await checkHost();
});

test.describe('dark, narrow touch layout', () => {
	test.use({ hasTouch: true, colorScheme: 'dark', viewport: { width: 390, height: 844 } });

	test('repairs a missing destination and recovers from a read error and changed preview', async ({
		page,
	}) => {
		const { panel, checkHost } = await start(page);
		await page.evaluate(() => window.rolloverTestHost.setMissingDestination());
		await page.getByRole('button', { name: 'Preview rollover' }).tap();
		await expect(panel.getByRole('heading', { name: 'Rollover paused' })).toBeVisible();
		await expect(panel.locator('body')).toHaveClass(/\bdark\b/);
		await expect(panel.getByRole('button', { name: /Roll over \d/ })).toHaveCount(0);
		const { scroll, client } = await panel.locator('html').evaluate((documentElement) => ({
			scroll: documentElement.scrollWidth,
			client: documentElement.clientWidth,
		}));
		expect(scroll).toBe(client);
		await screenshot(page, 'rollover-repair-dark-mobile.png');
		await panel.getByRole('button', { name: 'Reset to Today' }).tap();
		await expect(panel.getByText('Today’s Note')).toBeVisible();
		await expect(panel.getByRole('button', { name: 'Roll over 3 tasks' })).toBeVisible();
		expect((await state(page)).todayExists).toBe(false);

		await page.evaluate(() => window.rolloverTestHost.failRefresh());
		await panel.getByRole('button', { name: 'Refresh preview' }).tap();
		await expect(panel.getByRole('alert')).toContainText('Couldn’t complete the action');
		await panel.getByRole('button', { name: 'Try again' }).tap();
		await expect(panel.getByRole('alert')).toHaveCount(0);
		const apply = panel.getByRole('button', { name: 'Roll over 3 tasks' });
		await expect(apply).toBeEnabled();
		await page.evaluate(() => window.rolloverTestHost.complete('contact'));
		await apply.tap();
		await expect(panel.getByRole('alert')).toContainText('Review the refreshed preview');
		await expect(panel.getByRole('button', { name: 'Roll over 2 tasks' })).toBeEnabled();
		expect((await state(page)).todayExists).toBe(false);
		await checkHost();
	});
});

test('Labs save reminders and insert a live Upcoming view through the widget', async ({ page }) => {
	const { panel, checkHost } = await start(page);
	await page.evaluate(() => window.rolloverTestHost.invoke('rollover-reminder'));
	await expect(panel.getByRole('heading', { name: 'Remind me on…' })).toBeVisible();
	await expect(panel.getByRole('button', { name: 'Save reminder' })).toBeDisabled();
	await panel.getByRole('button', { name: 'Tomorrow' }).click();
	await panel.getByRole('button', { name: 'Save reminder' }).click();
	await expect(page.locator('iframe[name="review"]')).toHaveCount(0);
	expect((await state(page)).toasts).toContainEqual(expect.stringMatching(/^Reminder saved/));

	await page.evaluate(() => window.rolloverTestHost.invoke('rollover-upcoming'));
	await expect(
		panel.getByRole('heading', { name: '2 tasks in the next seven days' })
	).toBeVisible();
	await expect(
		panel.getByText(/Insert into Fieldwork agenda\. Checkboxes stay linked/)
	).toBeVisible();
	await screenshot(page, 'rollover-upcoming-light.png');
	await panel.getByRole('button', { name: 'Insert upcoming view' }).click();
	await expect(page.locator('iframe[name="review"]')).toHaveCount(0);
	expect(await state(page)).toMatchObject({
		todayExists: false,
		linkedAgenda: ['Reserve the water sampling kit', 'Collect samples from the south transect'],
	});
	await checkHost();
});

test('leaving the reminder chooser opens a fresh preview without saving a date', async ({
	page,
}) => {
	const { panel, checkHost } = await start(page);
	await page.evaluate(() => window.rolloverTestHost.invoke('rollover-reminder'));
	await panel.getByRole('button', { name: 'Tomorrow' }).click();
	await panel.getByRole('button', { name: 'Preview', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'Roll over 3 tasks' })).toBeEnabled();
	expect((await state(page)).toasts).toEqual([]);
	expect((await state(page)).todayExists).toBe(false);
	await checkHost();
});
