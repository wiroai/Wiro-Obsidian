import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { App, Editor, PluginManifest, TFile as ObsidianFile } from 'obsidian';
import { runWorkflow } from '../src/features/workflow';
import { generateImage } from '../src/features/media';
import WiroPlugin from '../src/main';
import { WiroSettingTab } from '../src/settings-tab';
import { HistoryView } from '../src/ui/history-view';
import * as obsidian from './obsidian';

const { seen } = obsidian;
const FLUX = 'black-forest-labs/flux-1-dev';
const MIMO = 'xiaomimimo/mimo-2-5-tts';
const note = new obsidian.TFile() as unknown as ObsidianFile;
const editor = (selection = '') => obsidian.editor(selection) as unknown as Editor;

/** The plugin with a key in the keychain. */
function plugin(key = 'key-a'): WiroPlugin {
	seen.secrets.set('wiro', key);
	const made = new WiroPlugin(obsidian.app as unknown as App, {} as PluginManifest);
	made.settings.apiKeySecretId = 'wiro';
	return made;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function until(done: () => boolean): Promise<void> {
	for (let turn = 0; turn < 400 && !done(); turn += 1) await settle();
	assert.ok(done(), 'it did not happen in time');
}

const routeOf = (request: obsidian.Request) => request.url.replace('https://api.wiro.ai/v1', '');
const keyOf = (request: obsidian.Request) => request.headers?.['x-api-key'];

/** FLUX.1 [dev] as Tool/Detail answers it: $0.02 per image, one image unless `samples` says more. */
const flux = (discount = 0) => ({
	result: true,
	tool: [
		{
			discount,
			dynamicprice: [1, 2, 3, 4].map((samples) => ({ inputs: { samples: String(samples) }, price: 0.02 * samples, priceMethod: 'per-run' })),
			parameters: [
				{
					items: [
						{ id: 'prompt', type: 'textarea', required: true },
						{ id: 'samples', type: 'number', defaultvalue: '1' },
					],
				},
			],
		},
	],
});

/** Answers a run of FLUX.1 [dev] that ends at once, with the discount each key has. */
function fluxRuns(discounts: Record<string, number>, bodies: string[], charges: (string | null)[] = []) {
	return (request: obsidian.Request): unknown => {
		const route = routeOf(request);
		if (route === '/Tool/Detail') return flux(discounts[keyOf(request) ?? ''] ?? 0);
		if (route.startsWith('/Run/')) {
			bodies.push(request.body ?? '');
			return { result: true, taskid: '42', socketaccesstoken: 'tok' };
		}
		if (route !== '/Task/Detail') return {};
		const outputs = [{ name: '0.png', contenttype: 'image/png', url: 'https://cdn1.wiro.ai/0.png' }];
		return { result: true, tasklist: [{ id: '42', status: 'task_postprocess_end', pexit: '0', totalcost: '0.02', chargedcost: charges.shift() ?? null, outputs }] };
	};
}

test('the price in the dialog counts the extra parameters', async () => {
	obsidian.reset(() => flux());
	const host = plugin();
	const open = async (extraParams: string): Promise<string> => {
		host.settings.features.image = { model: FLUX, extraParams };
		generateImage(host, editor('a fox'), note, false);
		await settle();
		return seen.modals.at(-1)?.contentEl.read() ?? '';
	};
	assert.match(await open(''), /Price: \$0\.02 per run\.[\s\S]*Generate · \$0\.02$/);
	assert.match(await open('{"samples": 4}'), /Price: \$0\.08 per run\.[\s\S]*Generate · \$0\.08$/);
	assert.match(await open('{"samples": '), /Price: \$0\.02 per run\./, 'JSON that is not finished counts as none');
});

test('a quick command counts the extra parameters and sends the same run', async () => {
	const bodies: string[] = [];
	obsidian.reset(fluxRuns({}, bodies));
	const host = plugin();
	host.settings.confirmRuns = false;
	host.settings.features.image = { model: FLUX, extraParams: '{"samples": 4}' };
	generateImage(host, editor('a fox'), note, true);
	await until(() => host.settings.history.length > 0);
	assert.match(seen.notices[0]?.messageEl.read() ?? '', / · \$0\.08\n/);
	assert.deepEqual(bodies.map((body) => JSON.parse(body) as unknown), [{ samples: 4, prompt: 'a fox' }]);
});

test("the price and the cost follow the account's own discount", async () => {
	obsidian.reset(fluxRuns({ 'key-a': 50 }, [], [null, '0.01']));
	const host = plugin();
	host.settings.confirmRuns = false;
	host.settings.features.image = { model: FLUX, extraParams: '' };
	generateImage(host, editor('a fox'), note, true);
	await until(() => host.settings.history.length > 0);
	assert.match(seen.notices[0]?.messageEl.read() ?? '', / · \$0\.01\n/, 'the notice takes the live price');
	assert.match(seen.notices.at(-1)?.messageEl.text ?? '', /Cost: \$0\.01\./);
	assert.equal(host.settings.history[0]?.costUsd, 0.01);
});

test('another key gets its own prices', async () => {
	obsidian.reset((request) => flux(keyOf(request) === 'key-a' ? 50 : 0));
	const host = plugin();
	assert.equal((await host.schemas.load(FLUX)).pricing?.discountPercent, 50);
	const late = host.schemas.load(MIMO);
	seen.secrets.set('wiro', 'key-b');
	await late;
	assert.equal(host.schemas.peek(FLUX), null);
	assert.equal(host.schemas.peek(MIMO)?.pricing?.discountPercent, undefined, 'an answer for the old key is not kept');
	assert.equal(host.schemas.mayHaveDiscount(FLUX), true, 'not known before the live copy is read');
	assert.equal((await host.schemas.load(FLUX)).pricing?.discountPercent, undefined);
	assert.equal(host.schemas.mayHaveDiscount(FLUX), false);
});

interface Row {
	name?: string;
	desc?: unknown;
	items?: Row[];
	render?: (setting: { setDesc(text: string): void }) => void;
}

test('the settings show the price of the live model once it is read', async () => {
	obsidian.reset(() => ({ result: true, tool: [{ discount: 100, dynamicprice: [{ inputs: {}, price: 0, priceMethod: 'reported-price' }], parameters: [] }] }));
	const host = plugin();
	host.settings.features.speech.model = MIMO;
	const tab = new WiroSettingTab(host.app, host);
	const priceRow = (): Row | undefined => {
		const find = (rows: Row[], name: string) => rows.find((row) => row.name === name);
		const groups = tab.getSettingDefinitions() as Row[];
		return find(find(groups.flatMap((group) => group.items ?? []), 'Speech')?.items ?? [], 'Price');
	};
	const row = priceRow();
	assert.match(String(row?.desc), /^set when it ends\./);
	let shown = '';
	row?.render?.({ setDesc: (text) => (shown = text) });
	await settle();
	assert.match(shown, /^Free\./);
	assert.match(String(priceRow()?.desc), /^Free\./);

	const updates = () => (tab as unknown as obsidian.PluginSettingTab).updates;
	assert.equal(updates(), 0);
	await tab.setControlValue('apiKeySecretId', 'other');
	assert.equal(updates(), 1, 'another key draws the prices again');
});

test('the history panel drops the runs of the old key', async () => {
	obsidian.reset((request) => ({
		result: true,
		tasklist: [{ id: '1', status: 'task_postprocess_end', pexit: '0', modelslugowner: 'run-of', modelslugproject: keyOf(request), chargedcost: '0.05' }],
	}));
	const host = plugin();
	const view = new HistoryView({ app: host.app } as never, host);
	const panel = view as unknown as obsidian.ItemView;
	await view.onOpen();
	assert.match(panel.contentEl.read(), /run-of\/key-a\ndone · \$0\.05/);

	seen.secrets.set('other', 'key-b');
	host.settings.apiKeySecretId = 'other';
	await host.saveSettings();
	assert.doesNotMatch(panel.contentEl.read(), /key-a/, 'gone before the new ones are read');
	await settle();
	assert.match(panel.contentEl.read(), /run-of\/key-b/);

	seen.secrets.set('other', 'key-c');
	panel.events.pointerenter?.();
	await settle();
	assert.match(panel.contentEl.read(), /run-of\/key-c/, 'a key replaced in the keychain');

	host.settings.apiKeySecretId = '';
	await host.saveSettings();
	assert.match(panel.contentEl.read(), /Add your API key/);
	assert.doesNotMatch(panel.contentEl.read(), /run-of/);
});

test('an answer for the old key does not come back into the history panel', async () => {
	const answers: Record<string, () => void> = {};
	obsidian.reset((request) => {
		const key = keyOf(request) ?? '';
		return new Promise((resolve) => (answers[key] = () => resolve({ result: true, tasklist: [{ id: key, status: 'task_start' }] })));
	});
	const host = plugin();
	const view = new HistoryView({ app: host.app } as never, host);
	void view.onOpen();
	await settle();
	seen.secrets.set('wiro', 'key-b');
	await host.saveSettings();
	await settle();
	answers['key-b']?.();
	await settle();
	answers['key-a']?.();
	await settle();
	const shown = (view as unknown as obsidian.ItemView).contentEl.read();
	assert.match(shown, /Task key-b/);
	assert.doesNotMatch(shown, /Task key-a/);
});

/** Runs a workflow whose reads after the end answer these charges, and returns the last notice. */
async function workflowRun(charges: (string | null)[]): Promise<{ notice: string; reads: number; costUsd?: number }> {
	let reads = 0;
	obsidian.reset((request) => {
		switch (routeOf(request)) {
			case '/Workflow/Detail':
				return { result: true, workflow: [{ slug: 'shop', slugid: 'XyZ98', title: 'Shop' }] };
			case '/Workflow/Run':
				return { result: true, workflowtoken: 'tok' };
			case '/Workflow/RunDetail':
				reads += 1;
				return { result: true, workflowrun: { status: 'completed', totalcost: '0.42', chargedcost: charges.shift() ?? null }, workflowrunnodes: [] };
			default:
				return { result: true, workflow: [] };
		}
	});
	const host = plugin();
	runWorkflow(host, editor(), note);
	const picker = seen.modals[0] as unknown as { onChooseSuggestion(workflow: { fullSlug: string; title: string }): void };
	picker.onChooseSuggestion({ fullSlug: 'shop-XyZ98', title: 'Shop' });
	await until(() => seen.modals.length === 2);
	const form = seen.modals[1] as unknown as { options: { onSubmit(values: unknown): void } };
	form.options.onSubmit({ values: {}, files: {}, urls: {} });
	await until(() => host.settings.history.length > 0);
	return { notice: seen.notices.at(-1)?.messageEl.text ?? '', reads, costUsd: host.settings.history[0]?.costUsd };
}

test('a workflow run waits for its charge', async () => {
	assert.deepEqual(await workflowRun([null, '0.21']), { notice: 'The workflow finished without outputs. Cost: $0.21.', reads: 2, costUsd: 0.21 });
	assert.deepEqual(await workflowRun(['0']), { notice: 'The workflow finished without outputs.', reads: 1, costUsd: 0 });
});

test('a workflow run without a charge in time shows the list price as one', async () => {
	assert.deepEqual(await workflowRun([]), { notice: 'The workflow finished without outputs. List price: $0.42.', reads: 6, costUsd: 0.42 });
});
