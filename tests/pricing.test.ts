import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatUsd, matchingRow, priceLine, quote, shortPrice, type PriceRow } from '../src/wiro/pricing';
import { billedParams, composeRunParams, parsePriceRows, parsePricing, parseToolDetail, type ModelSchema, type ParamDef } from '../src/wiro/schema';
import { FILE_STAND_IN, inputStandIn } from '../src/wiro/slots';
import catalogData from '../src/models.json';

const nanoBanana: PriceRow[] = [
	{ inputs: { resolution: '1K' }, price: 0.0336, priceMethod: 'per-run' },
	{ inputs: { resolution: '2K' }, price: 0.0504, priceMethod: 'per-run' },
	{ inputs: { resolution: '4K' }, price: 0.113, priceMethod: 'per-run' },
];

test('formatUsd follows wiro.ai', () => {
	assert.equal(formatUsd(0), '$0');
	assert.equal(formatUsd(0.0336), '$0.034');
	assert.equal(formatUsd(0.2), '$0.20');
	assert.equal(formatUsd(1.5), '$1.50');
	assert.equal(formatUsd(0.00008), '$0.00008');
});

test('the first row whose inputs all match is billed', () => {
	assert.equal(matchingRow(nanoBanana, { resolution: '2K' })?.price, 0.0504);
	assert.equal(matchingRow(nanoBanana, { resolution: '8K' }), undefined);
	assert.deepEqual(quote({ rows: nanoBanana }, { resolution: '1K' }), {
		amount: 0.0336,
		approximate: false,
		label: '$0.034',
		note: '$0.034 per run.',
	});
});

test('QUANTITY rows bill the highest count at or below what is sent', () => {
	const rows: PriceRow[] = [
		{ inputs: { inputImage: 'QUANTITY:0' }, price: 0.03, priceMethod: 'per-run' },
		{ inputs: { inputImage: 'QUANTITY:1' }, price: 0.045, priceMethod: 'per-run' },
	];
	assert.equal(matchingRow(rows, {})?.price, 0.03);
	assert.equal(matchingRow(rows, { inputImage: ['a', 'b'] })?.price, 0.045);
});

test('per character, per input second and per output video second prices', () => {
	assert.equal(quote({ rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] }, {}, { promptChars: 222 }).label, '$0.018');
	assert.equal(quote({ rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] }, {}).label, '$0.00008 / character');
	assert.equal(quote({ rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] }, {}).note, '$0.00008 per prompt character.');
	assert.equal(quote({ rows: [{ price: 0.0001, priceMethod: 'per-input-audio-second' }] }, {}, { mediaSeconds: 60 }).label, 'about $0.006');
	assert.equal(quote({ rows: [{ price: 0.0001, priceMethod: 'per-input-audio-second' }] }, {}, { mediaSeconds: 60 }).note, 'About $0.006 for 60 seconds of input audio.');
	assert.equal(quote({ rows: [{ price: 0.05, priceMethod: 'per-output-video-second' }] }, { duration: '5' }).label, '$0.25');
	assert.equal(quote({ rows: [{ price: 0.05, priceMethod: 'per-output-video-second' }] }, {}).note, '$0.05 per second of output video.');
});

test('a price per second of input video counts each input at most maxSeconds', () => {
	const vsr: PriceRow[] = [
		{ inputs: { resolution: '720p' }, price: 0.015, priceMethod: 'per-input-video-second', maxSeconds: 60 },
		{ inputs: { resolution: '1080p' }, price: 0.025, priceMethod: 'per-input-video-second', maxSeconds: 60 },
	];
	assert.deepEqual(quote({ rows: vsr }, { resolution: '1080p' }), {
		approximate: true,
		label: '$0.025 / video second',
		note: '$0.025 per second of input video. Each input counts at most 60 seconds.',
	});
	assert.equal(quote({ rows: vsr }, { resolution: '720p' }, { mediaSeconds: 20 }).note, 'About $0.30 for 20 seconds of input video.');
	const long = quote({ rows: vsr }, { resolution: '720p' }, { mediaSeconds: 90 });
	assert.equal(long.label, 'about $0.90');
	assert.equal(long.note, 'About $0.90 for 60 seconds of input video. Only the first 60 seconds of each input are processed and billed.');
	assert.equal(shortPrice({ rows: vsr }), 'from $0.015 / video second');
	assert.deepEqual(parsePriceRows('[{"inputs":{},"price":0.015,"priceMethod":"per-input-video-second","maxSeconds":60}]'), [
		{ inputs: {}, price: 0.015, priceMethod: 'per-input-video-second', maxSeconds: 60 },
	]);
});

test('an old price-method id is billed by run time', () => {
	for (const old of ['cpr', 'cps', 'cpo', 'cpt', 'cp-pixel', 'cp-promptlength', 'cp-audiosecondslength', 'cp-outputVideoLength', 'cp-realtimeturn', 'cp-readoutput', 'cp', 'cp-request', 'cp-image', 'cp-frame', 'cp-byte']) {
		assert.equal(quote({ rows: [{ price: 0.5, priceMethod: old }] }, {}).label, 'by run time', old);
		assert.equal(shortPrice({ rows: [{ price: 0.5, priceMethod: old }] }), 'by run time', old);
	}
	assert.equal(quote({ rows: [{ price: 0, priceMethod: 'per-realtime-turn' }] }, {}).label, 'per conversation turn');
});

test('the bundled models carry only the price methods Wiro bills by', () => {
	const known = new Set(['per-run', 'per-run-second', 'per-output-file', 'per-total-token', 'per-output-megapixel', 'per-input-character', 'per-input-audio-second', 'per-input-video-second', 'per-output-video-second', 'per-realtime-turn', 'reported-price']);
	const methods = Object.values(catalogData.models).flatMap((model) => model.pricing.rows.map((row) => row.priceMethod));
	assert.ok(methods.length > 0);
	assert.deepEqual(methods.filter((method) => !known.has(method)), []);
});

test('outputs, discounts, run time and set-when-it-ends', () => {
	assert.equal(quote({ rows: [{ price: 0.03, priceMethod: 'per-output-file' }] }, { samples: 2 }).label, '$0.06');
	assert.equal(quote({ rows: nanoBanana, discountPercent: 50 }, { resolution: '1K' }).label, '$0.017');
	assert.equal(quote({ rows: [], estimatedUsd: 0.0132 }, {}).label, 'about $0.013');
	assert.equal(quote({ rows: [] }, {}).label, 'by run time');
	assert.equal(quote({ rows: [{ price: 0, priceMethod: 'reported-price' }] }, {}).label, 'set when it ends');
	assert.equal(quote({ rows: [{ price: 0, priceMethod: 'per-run' }] }, {}).label, 'Free');
});

test('a price per output file counts the files a run makes', () => {
	const rows: PriceRow[] = [{ inputs: {}, price: 0.059, priceMethod: 'per-output-file' }];
	const three = { inputImage: ['a.png', 'b.png', 'c.png'] };
	// One file for each size.
	assert.equal(quote({ rows }, { ...three, targetSizes: '1024x1024;1920x1080;1080x1920' }).amount?.toFixed(3), '0.177');
	assert.equal(quote({ rows }, { targetSizes: '1200x628, 1080x1080,' }).amount?.toFixed(3), '0.118');
	assert.equal(quote({ rows }, { targetSizes: ['1200x628'] }).amount, 0.059);
	// One file for each input file on a model without a prompt, and one from all of them with a prompt.
	const converter = parseToolDetail('wiro/image-converter', {
		tool: [{ dynamicprice: rows, parameters: [{ items: [{ id: 'inputImage', type: 'combinefileinput', required: true }] }] }],
	});
	assert.equal(quote(converter?.pricing, three).amount?.toFixed(3), '0.177');
	assert.equal(quote(converter?.pricing, {}).amount, 0.059);
	assert.equal(quote({ rows }, three).amount, 0.059);
	// Kandinsky ImageSR 2.0 takes 8 images at 8K, and Wan 2.7 Image makes at most 4 separate images.
	const ten = { inputImage: Array.from({ length: 10 }, (_, index) => `${index}.png`) };
	assert.equal(quote(converter?.pricing, { ...ten, maxSize: '8K' }).amount?.toFixed(3), '0.472');
	assert.equal(quote(converter?.pricing, { ...ten, maxSize: '4K' }).amount?.toFixed(3), '0.590');
	assert.equal(quote({ rows }, { samples: 6, enableSequential: 'false' }).amount?.toFixed(3), '0.236');
	assert.equal(quote({ rows }, { samples: 6, enableSequential: 'true' }).amount?.toFixed(3), '0.354');
});

test('a discount comes off the short price too, and at 100% a run is free', () => {
	assert.equal(shortPrice({ rows: nanoBanana, discountPercent: 50 }), 'from $0.017');
	assert.equal(shortPrice({ rows: [], estimatedUsd: 0.0132, discountPercent: 50 }), 'about $0.0066');
	const reported: PriceRow[] = [{ price: 0, priceMethod: 'reported-price', note: '$0.14 per 1M tokens.' }];
	assert.equal(priceLine(quote({ rows: reported, discountPercent: 50 }, {})), 'set when it ends. $0.14 per 1M tokens. A 50% discount comes off.');
	assert.equal(priceLine(quote({ rows: reported }, {})), 'set when it ends. $0.14 per 1M tokens.');
	const live: PriceRow[] = [{ price: 0, priceMethod: 'per-realtime-turn', note: '$0.12 per minute.' }];
	assert.equal(priceLine(quote({ rows: live, discountPercent: 50 }, {})), 'per conversation turn. $0.12 per minute. A 50% discount comes off.');
	for (const pricing of [{ rows: reported }, { rows: nanoBanana }, { rows: [], estimatedUsd: 0.0023 }]) {
		assert.equal(shortPrice({ ...pricing, discountPercent: 100 }), 'Free');
		assert.equal(quote({ ...pricing, discountPercent: 100 }, { resolution: '1K' }).label, 'Free');
	}
});

const imageFee = (price: number): PriceRow[] => [{ inputs: {}, price, priceMethod: 'per-output-file', priceInput: 0.01 }];

test('each input image adds its price to every output file', () => {
	const sixteen = Array.from({ length: 16 }, (_, index) => `${index}.png`);
	const examples: [number, Record<string, unknown>, number][] = [
		[0.006, { samples: '1' }, 0.006],
		[0.006, { inputImage: ['a.png'], samples: '1' }, 0.016],
		[0.006, { inputImage: ['a.png', 'b.png'], samples: 3 }, 0.078],
		[0.025, { inputImage: ['a.png'], inputImageMask: ['m.png'], inputImageMarkup: ['k.png'], samples: '2' }, 0.07],
		[0.025, { inputImage: ['a.png'], inputImageUrl: 'https://x.test/1.png,https://x.test/2.png', samples: '1' }, 0.055],
		[0.025, { inputImage: ['', ' ', 'a.png'], samples: '1' }, 0.035],
		[0.025, { inputImage: 'https://x.test/1.png', samples: '2' }, 0.07],
		[0.025, { inputImage: ['a.png', 'a.png'], samples: '1' }, 0.045],
		[0.05, { inputImage: ['a.png'], n: '4' }, 0.24],
		[0.211, { inputImage: sixteen, samples: '10' }, 3.71],
		[0.006, { inputImage: 'boat, final.png' }, 0.016],
	];
	for (const [price, params, charge] of examples) {
		assert.equal(quote({ rows: imageFee(price) }, params).amount?.toFixed(6), charge.toFixed(6), JSON.stringify(params));
	}
	const plain: PriceRow[] = [{ inputs: {}, price: 0.03, priceMethod: 'per-output-file' }];
	assert.deepEqual(quote({ rows: plain }, { inputImage: ['a.png', 'b.png'], samples: '2' }), {
		amount: 0.06,
		approximate: false,
		label: '$0.06',
		note: '$0.03 per output file, $0.06 for 2 output files.',
	});
});

test('the price line says what the input images add', () => {
	const line = (params: Record<string, unknown>, discountPercent?: number): string => priceLine(quote({ rows: imageFee(0.006), discountPercent }, params));
	assert.equal(line({}), '$0.006 per output file. Each input image adds $0.01 to every output file.');
	assert.equal(line({ inputImage: ['a.png'] }), '$0.016 per output file. This includes $0.01 for 1 input image, which adds $0.01 to every output file.');
	const two = { inputImage: ['a.png', 'b.png'], samples: 3 };
	assert.equal(line(two), '$0.078. $0.026 per output file, $0.078 for 3 output files. This includes $0.06 for 2 input images. Each adds $0.01 to every output file.');
	assert.equal(line(two, 50), '$0.039. $0.013 per output file, $0.039 for 3 output files. This includes $0.03 for 2 input images. Each adds $0.005 to every output file.');
});

test('the price counts the chosen files before they are uploaded', () => {
	const file = (id: string, type: string): ParamDef => ({ id, type, label: id, required: false, advanced: false, defaultValue: '' });
	const schema: ModelSchema = {
		slug: 'mock/edit',
		params: [file('inputImage', 'combinefileinput'), file('inputImageMask', 'fileinput'), file('inputImageMultiple', 'multifileinput')],
		pricing: { rows: imageFee(0.006) },
	};
	const label = (files: Record<string, string[]>): string => quote(schema.pricing, composeRunParams(schema, { text: null, files })).label;
	assert.equal(label(inputStandIn(schema, 'image')), '$0.016', 'the embedded image of Edit image');
	assert.equal(label(inputStandIn(schema, undefined)), '$0.006', 'a feature that takes no file');
	assert.equal(label({ inputImageMultiple: [FILE_STAND_IN, FILE_STAND_IN], inputImageMask: [FILE_STAND_IN] }), '$0.026', 'the files of a form');
});

test('an option left out is priced at its default, as the Run API fills it in', () => {
	// kandinskylab/kandinsky-imagesr-2-0 prices each output by maxSize, an optional select with 4K as its default.
	const schema: ModelSchema = {
		slug: 'kandinskylab/kandinsky-imagesr-2-0',
		params: [
			{ id: 'inputImage', type: 'combinefileinput', label: 'Input Image', required: true, advanced: false, defaultValue: '' },
			{
				id: 'maxSize',
				type: 'select',
				label: 'Maximum Size',
				required: false,
				advanced: false,
				defaultValue: '4K',
				options: [
					{ value: '2K', label: '2K (2048 px)' },
					{ value: '4K', label: '4K (4096 px)' },
					{ value: '8K', label: '8K (8192 px)' },
				],
			},
		],
		pricing: {
			rows: [
				{ inputs: { maxSize: '2K' }, price: 0.01, priceMethod: 'per-output-file' },
				{ inputs: { maxSize: '4K' }, price: 0.02, priceMethod: 'per-output-file' },
				{ inputs: { maxSize: '8K' }, price: 0.1, priceMethod: 'per-output-file' },
			],
		},
	};
	const sent = composeRunParams(schema, { text: null, files: { inputImage: ['https://example.com/a.png'] } });
	assert.equal(sent.maxSize, undefined, 'the request itself still leaves the option to the Run API');
	assert.equal(quote(schema.pricing, sent).label, 'by run time');
	assert.equal(quote(schema.pricing, billedParams(schema, sent)).label, '$0.02');
	const picked = composeRunParams(schema, { text: null, options: { maxSize: '8K' } });
	assert.equal(quote(schema.pricing, billedParams(schema, picked)).label, '$0.10');
	assert.deepEqual(billedParams(null, { a: 1 }), { a: 1 });
});

test('a number or a switch left out is priced at its default too', () => {
	const model = (item: Record<string, unknown>, inputs: Record<string, unknown>[]): ModelSchema => {
		const items = [{ id: 'prompt', type: 'textarea', label: 'Prompt', required: true, defaultvalue: 'A red boat' }, item];
		const dynamicprice = inputs.map((row, index) => ({ inputs: row, price: 0.02 * (index + 1), priceMethod: 'per-run' }));
		const schema = parseToolDetail('mock/image', { tool: [{ parameters: [{ items }], dynamicprice }] });
		assert.ok(schema);
		return schema;
	};
	const label = (schema: ModelSchema, options: Record<string, string>, values: Record<string, unknown> = {}): string =>
		quote(schema.pricing, billedParams(schema, composeRunParams(schema, { text: 'a boat', options, values }))).label;

	// black-forest-labs/flux-1-dev and many other image models price a run by samples, an optional number that starts at 1.
	const samples = model({ id: 'samples', type: 'number', label: 'Samples', required: false, defaultvalue: '1' }, [{ samples: '1' }, { samples: '2' }]);
	assert.equal(label(samples, {}), '$0.02', 'a quick command, which does not send samples');
	assert.equal(label(samples, {}, { samples: '' }), '$0.02', 'a form whose field was emptied');
	assert.equal(label(samples, {}, { samples: 2 }), '$0.04');

	const thinking = model({ id: 'enableThinking', type: 'checkbox', label: 'Thinking', required: false, defaultvalue: 'true' }, [{ enableThinking: 'true' }, { enableThinking: 'false' }]);
	assert.equal(label(thinking, {}), '$0.02');
	assert.equal(label(thinking, {}, { enableThinking: false }), '$0.04');

	// The defaults of texts and files are samples, and a link to an input is never filled in.
	const link = model({ id: 'inputLink', type: 'number', label: 'Link', required: false, defaultvalue: '1' }, [{ inputLink: '1' }]);
	assert.deepEqual(billedParams(link, { a: 1 }), { a: 1 });
});

test('priceLine reads as one sentence', () => {
	assert.equal(priceLine(quote({ rows: nanoBanana }, { resolution: '1K' })), '$0.034 per run.');
	assert.equal(priceLine(quote({ rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] }, {}, { promptChars: 222 })), '$0.018 for 222 prompt characters.');
	assert.equal(priceLine(quote({ rows: [], estimatedUsd: 0.0132 }, {})), 'about $0.013. Billed by run time; this is the average of past runs.');
	assert.equal(priceLine({ approximate: true, label: 'Free' }), 'Free');
});

test('shortPrice for catalog rows', () => {
	assert.equal(shortPrice({ rows: nanoBanana }), 'from $0.034');
	assert.equal(shortPrice({ rows: [{ price: 0.04, priceMethod: 'per-output-file' }] }), '$0.04 / output');
	assert.equal(shortPrice({ rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] }), '$0.00008 / character');
	assert.equal(shortPrice({ rows: [], estimatedUsd: 0.11 }), 'about $0.11');
	assert.equal(shortPrice({ rows: [{ price: 0, priceMethod: 'reported-price' }] }), 'set when it ends');
});

test('dynamicprice is read from a JSON string or an array', () => {
	const fromString = parsePriceRows('[{"inputs":{"duration":"5"},"price":0.05,"priceMethod":"per-run"}]');
	assert.deepEqual(fromString, [{ inputs: { duration: '5' }, price: 0.05, priceMethod: 'per-run' }]);
	assert.deepEqual(parsePriceRows('not json'), []);
	assert.deepEqual(parsePricing({ dynamicprice: [], approximatelycost: '0.1088' }), { rows: [], estimatedUsd: 0.1088 });
});
