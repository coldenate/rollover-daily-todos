import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const chromium =
	process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
	(existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);

export default defineConfig({
	testDir: './tests/browser',
	fullyParallel: true,
	use: {
		browserName: 'chromium',
		viewport: { width: 980, height: 780 },
		launchOptions: { executablePath: chromium },
		trace: 'retain-on-failure',
	},
});
