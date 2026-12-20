import { readFile } from 'node:fs/promises';
import sdk from '@remnote/plugin-sdk/dist/lib.js';

// The SDK CLI finds the package with git rev-parse. Use its published
// parser directly so source archives and nested checkouts work as well.
const manifest = JSON.parse(await readFile('public/manifest.json', 'utf8'));
const result = sdk.parseManifest(manifest);
if (!result.success) {
	for (const { field, message } of result.errors) console.error(field, message);
	throw new Error('The RemNote manifest is invalid.');
}
const readme = await readFile('README.md', 'utf8');
if (!readme.split('<!-- ignore-after -->')[0].trim()) throw new Error('Missing plugin README.');
for (const file of ['public/logo.svg', 'public/logo.png', 'public/index.html', 'LICENSE']) {
	if (!(await readFile(file)).length) throw new Error('Empty asset ' + file);
}
for (const [, path] of readme.matchAll(/\]\((docs\/[^)]+|CHANGELOG\.md|LICENSE)\)/g)) {
	if (!(await readFile(path)).length) throw new Error('Empty README target ' + path);
}
console.log('RemNote SDK manifest, README links and package assets verified.');
