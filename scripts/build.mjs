import { build, context } from 'esbuild';
import { unzipSync, zipSync } from 'fflate';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, extname, join } from 'node:path';

const development = process.argv.includes('--dev');
const folder = 'dist';
const assets = ['manifest.json', 'index.html', 'logo.svg', 'logo.png', 'README.md', 'LICENSE'];
const assetPath = (name) => (['README.md', 'LICENSE'].includes(name) ? name : join('public', name));
const files = [...assets, 'index.js', 'review.js', 'App.css'];
await mkdir(folder, { recursive: true });
const manifest = JSON.parse(await readFile(assetPath('manifest.json'), 'utf8'));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const { major, minor, patch } = manifest.version;
if (pkg.version !== [major, minor, patch].join('.'))
	throw new Error('Update both plugin versions.');

// GitHub resolves relative links against the checkout. The store renders the
// README outside the repository, so its links need absolute URLs.
async function asset(name) {
	const bytes = await readFile(assetPath(name));
	if (name !== 'README.md') return bytes;
	return bytes
		.toString('utf8')
		.replace(
			/\]\((#[^)]+)\)/g,
			(_, hash) => '](' + manifest.repoUrl + '/blob/main/README.md' + hash + ')'
		)
		.replace(/\]\((docs\/[^)]+|CHANGELOG\.md|LICENSE)\)/g, (_, target) => {
			const base = target.startsWith('docs/images/')
				? manifest.repoUrl.replace('github.com/', 'raw.githubusercontent.com/') + '/main'
				: manifest.repoUrl + '/blob/main';
			return '](' + base + '/' + target + ')';
		});
}

const config = {
	entryPoints: { index: 'src/index.ts', review: 'src/review.tsx' },
	platform: 'browser',
	target: 'es2022',
	outdir: folder,
	bundle: true,
	write: false,
	minify: !development,
	define: { 'process.env.NODE_ENV': JSON.stringify(development ? 'development' : 'production') },
	plugins: [
		{
			name: 'remnote-assets',
			setup(builder) {
				builder.onEnd(async (result) => {
					if (result.errors.length) return;
					for (const output of result.outputFiles) {
						// The published SDK loads App.css for each sandbox widget.
						const name = output.path.endsWith('.css')
							? 'App.css'
							: basename(output.path);
						await writeFile(join(folder, name), output.contents);
					}
					for (const name of assets) {
						await writeFile(join(folder, name), await asset(name));
					}
					if (development) console.log('Rebuilt. Reload the local plugin in RemNote.');
				});
			},
		},
	],
};

if (development) {
	const ctx = await context(config);
	await ctx.rebuild();
	await ctx.watch();
	const types = {
		'.js': 'application/javascript',
		'.css': 'text/css',
		'.json': 'application/json',
		'.html': 'text/html',
		'.png': 'image/png',
		'.svg': 'image/svg+xml',
	};
	const port = Number(process.env.PORT || 4317);
	createServer(async (req, res) => {
		const url = URL.parse(req.url, 'http://localhost');
		if (!url) return res.writeHead(400).end();
		const name = url.pathname.slice(1) || 'index.html';
		if (!files.includes(name)) return res.writeHead(404).end();
		try {
			const data = assets.includes(name)
				? await asset(name)
				: await readFile(join(folder, name));
			res.writeHead(200, {
				'Access-Control-Allow-Origin': '*',
				'Cache-Control': 'no-store',
				'Content-Type': types[extname(name)] ?? 'text/plain',
			});
			res.end(data);
		} catch {
			res.writeHead(500).end();
		}
	}).listen(port, '127.0.0.1', () => console.log('Plugin URL http://localhost:' + port + '/'));
} else {
	await build(config);
	const bundle = {};
	for (const name of files) {
		bundle[name] = new Uint8Array(await readFile(join(folder, name)));
		if (!bundle[name].length) throw new Error('Empty asset ' + name);
	}
	const zip = zipSync(bundle, { level: 9, mtime: new Date(2000, 0, 1) });
	const unpacked = unzipSync(zip);
	for (const name of files) {
		if (!Buffer.from(unpacked[name]).equals(bundle[name]))
			throw new Error('ZIP mismatch ' + name);
	}
	await writeFile('PluginZip.zip', zip);
	console.log(
		'Packaged version ' +
			pkg.version +
			' in PluginZip.zip (' +
			Math.ceil(zip.length / 1024) +
			' KiB).'
	);
}
