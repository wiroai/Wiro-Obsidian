// The price shown before a run, worked out the way Wiro bills it. Adapted from
// the pricing module of the Wiro AI browser extensions (Wiro-Extension-Core).
//
// - The row: Wiro bills with the first row whose values all match the run's
//   settings. When any row counts files (QUANTITY:n), it bills with the valid
//   row that has the highest total count at or below what the run sends.
// - The charge per method: per-run is the price, per-output-file the price per
//   output file a run makes (each input image adds the row's priceInput to it),
//   per-input-character per prompt character,
//   per-input-audio-second and per-input-video-second per second of input audio
//   or video (each input at most the row's maxSeconds), per-output-video-second
//   per second of output video, per-output-megapixel per 1024 x 1024 block, and
//   a run that matches no row, or a row whose method Wiro does not bill by, is
//   billed for its run time.

import type { ModelPricing } from './schema';

/** One row of a model's price list, as Wiro stores it (dynamicprice). */
export interface PriceRow {
	price: number;
	priceMethod: string;
	inputs?: Record<string, unknown>;
	note?: string;
	priceExtra?: number;
	/** On a price per output file: what each input image adds to every output file. */
	priceInput?: number;
	/** On a price per second of input audio or video: the most seconds each input counts. */
	maxSeconds?: number;
}

export interface PriceQuote {
	/** The price for these settings after any discount, when it is known up front. */
	amount?: number;
	/** True when the amount is an estimate or a starting price. */
	approximate: boolean;
	/** Short text: "$0.034", "about $0.02", "from $0.10", "$0.00008 / character". */
	label: string;
	/** One sentence about how the run is billed. */
	note?: string;
}

export interface QuoteContext {
	/** Characters of the prompt, for per-character prices. */
	promptChars?: number;
	/** Seconds of the input audio or video, when known. */
	mediaSeconds?: number;
}

const RUN_TIME = 'Billed by run time.';

export function formatUsd(amount: number): string {
	if (amount === 0) return '$0';
	if (amount >= 1) return `$${amount.toFixed(2)}`;
	if (amount >= 0.01) return `$${trimZeros(amount.toFixed(3))}`;
	return `$${trimZeros(amount.toPrecision(3))}`;
}

function trimZeros(value: string): string {
	if (!value.includes('.')) return value;
	const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
	// Keep cents readable: 0.2 becomes 0.20.
	return /\.\d$/.test(trimmed) ? `${trimmed}0` : trimmed;
}

function quantityOf(value: unknown): number | null {
	const match = /^QUANTITY:(\d+)$/.exec(asText(value));
	return match ? Number(match[1]) : null;
}

/** How many items a setting sends: list entries, or 1 for any other value. */
function countOf(value: unknown): number {
	if (value === undefined || value === null || value === '') return 0;
	if (Array.isArray(value)) return value.filter((item) => item !== undefined && item !== null && item !== '').length;
	return 1;
}

function asText(value: unknown): string {
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return JSON.stringify(value) ?? '';
}

function sameValue(expected: unknown, actual: unknown): boolean {
	if (actual === undefined || actual === null) return false;
	if (typeof expected === 'number') return Number(actual) === expected;
	return asText(actual) === asText(expected);
}

const hasQuantity = (row: PriceRow): boolean => Object.values(row.inputs ?? {}).some((value) => quantityOf(value) !== null);

/** The row Wiro bills these settings with, or undefined when none applies. */
export function matchingRow(rows: PriceRow[], params: Record<string, unknown>): PriceRow | undefined {
	if (!rows.some(hasQuantity)) {
		return rows.find((row) => Object.entries(row.inputs ?? {}).every(([key, expected]) => sameValue(expected, params[key])));
	}
	let best: PriceRow | undefined;
	let bestScore = -1;
	for (const row of rows) {
		let score = 0;
		let valid = true;
		for (const [key, expected] of Object.entries(row.inputs ?? {})) {
			const quantity = quantityOf(expected);
			if (quantity === null ? !sameValue(expected, params[key]) : quantity > countOf(params[key])) {
				valid = false;
				break;
			}
			score += quantity ?? 0;
		}
		if (valid && score > bestScore) {
			best = row;
			bestScore = score;
		}
	}
	return best;
}

/** The fields that hold a run's input images. A mask or a markup shows where to edit one, so it is not counted. */
const IMAGE_FIELDS = ['inputImage', 'inputImageUrl', 'inputImageMultiple', 'inputImageUrlMultiple'];

const isBlank = (value: unknown): boolean => value === undefined || value === null || asText(value).trim() === '';

/**
 * How many input files a field holds: the entries of a list, or 1 for any other
 * value. A text of http(s) addresses with commas holds each of them. Blank ones
 * don't count.
 */
function filesIn(value: unknown): number {
	if (Array.isArray(value)) return value.filter((entry) => !isBlank(entry)).length;
	if (isBlank(value)) return 0;
	const parts = asText(value).split(',').filter((part) => !isBlank(part));
	return parts.every((part) => /^\s*https?:\/\//i.test(part)) ? parts.length : 1;
}

const filesOf = (fields: string[], params: Record<string, unknown>): number =>
	fields.reduce((total, field) => total + filesIn(params[field]), 0);

// What two models leave out of a run. Kandinsky ImageSR 2.0 takes this many
// images at each maximum size, and Wan 2.7 Image makes at most 4 images while
// enableSequential is off.
const IMAGES_TAKEN: Record<string, number> = { '2K': 100, '4K': 40, '8K': 8 };
const SEPARATE_IMAGES = 4;

/**
 * How many output files a run makes: its count setting, else one for each size
 * in targetSizes, else one for each file in fileInputs, else one.
 */
function outputCount(params: Record<string, unknown>, fileInputs: string[]): number {
	for (const key of ['samples', 'n', 'numberOfImages', 'numImages', 'numOutputs', 'numberOfOutputs', 'count', 'batchSize', 'numberOfVideos']) {
		const value = Number(params[key]);
		if (!Number.isFinite(value) || value <= 0) continue;
		const separate = !isBlank(params.enableSequential) && asText(params.enableSequential) !== 'true';
		return Math.max(1, Math.min(Math.floor(value), separate ? SEPARATE_IMAGES : value));
	}
	const { targetSizes } = params;
	const sizes: unknown[] = Array.isArray(targetSizes) ? targetSizes : isBlank(targetSizes) ? [] : asText(targetSizes).split(/[;,]/);
	const listed = sizes.filter((size) => !isBlank(size)).length;
	if (listed > 0) return listed;
	const files = filesOf(fileInputs, params);
	return Math.max(1, Math.min(files, IMAGES_TAKEN[asText(params.maxSize)] ?? files));
}

function durationParam(params: Record<string, unknown>): number | undefined {
	for (const key of ['duration', 'durationSeconds', 'length', 'seconds', 'videoLength', 'videoDuration']) {
		const value = Number(params[key]);
		if (Number.isFinite(value) && value > 0) return value;
	}
	return undefined;
}

function seconds(value: number): string {
	return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function runTimeQuote(estimate: number | undefined): PriceQuote {
	return estimate !== undefined && estimate > 0
		? { amount: estimate, approximate: true, label: `about ${formatUsd(estimate)}`, note: 'Billed by run time; this is the average of past runs.' }
		: { approximate: true, label: 'by run time', note: RUN_TIME };
}

/** One line for a dialog: "$0.034 per run.", "about $0.013. Billed by run time; …". */
export function priceLine(price: PriceQuote): string {
	if (!price.note) return price.label;
	return price.note.toLowerCase().startsWith(price.label.toLowerCase()) ? price.note : `${price.label}. ${price.note}`;
}

function rowQuote(
	row: PriceRow,
	params: Record<string, unknown>,
	context: QuoteContext,
	estimate: number | undefined,
	fileInputs: string[],
): PriceQuote {
	const price = Number(row.price) || 0;
	const note = row.note;
	const say = (sentence: string): string => note ?? sentence;

	switch (row.priceMethod) {
		case 'per-run':
			if (price === 0) return { amount: 0, approximate: false, label: 'Free', note: say('Free to run right now.') };
			return { amount: price, approximate: false, label: formatUsd(price), note: say(`${formatUsd(price)} per run.`) };
		case 'per-output-file': {
			const count = outputCount(params, fileInputs);
			const images = filesOf(IMAGE_FIELDS, params);
			const each = price + images * (row.priceInput ?? 0);
			const added = inputImageNote(row.priceInput ?? 0, images, count);
			if (each === 0) return { amount: 0, approximate: false, label: 'Free', note: say('Free to run right now.') + added };
			const amount = each * count;
			return {
				amount,
				approximate: false,
				label: formatUsd(amount),
				note: say(count > 1 ? `${formatUsd(each)} per output file, ${formatUsd(amount)} for ${count} output files.` : `${formatUsd(each)} per output file.`) + added,
			};
		}
		case 'per-input-character': {
			const chars = context.promptChars ?? 0;
			if (chars === 0) return { approximate: true, label: `${formatUsd(price)} / character`, note: say(`${formatUsd(price)} per prompt character.`) };
			const amount = price * chars;
			return { amount, approximate: false, label: formatUsd(amount), note: say(`${formatUsd(amount)} for ${chars.toLocaleString('en-US')} prompt characters.`) };
		}
		case 'per-input-audio-second':
		case 'per-input-video-second':
			return inputLengthQuote(row, context, say);
		case 'per-output-video-second': {
			const length = durationParam(params);
			if (length === undefined) return { approximate: true, label: `${formatUsd(price)} / video second`, note: say(`${formatUsd(price)} per second of output video.`) };
			const amount = price * length;
			return { amount, approximate: false, label: formatUsd(amount), note: say(`${formatUsd(amount)} for ${seconds(length)} seconds of output video.`) };
		}
		case 'per-output-megapixel':
			return { amount: price, approximate: true, label: `from ${formatUsd(price)}`, note: say(`${formatUsd(price)} for an image up to 1024 x 1024 pixels, more for larger ones.`) };
		case 'per-run-second':
			return { approximate: true, label: `${formatUsd(price)} / second`, note: say(`${formatUsd(price)} per second of run time.`) };
		case 'per-total-token':
			return { approximate: true, label: 'by tokens', note: say(`${formatUsd(price)} per input and output token. The total is known when the run ends.`) };
		case 'reported-price':
			return price > 0
				? { amount: price, approximate: true, label: `about ${formatUsd(price)}`, note: say('The price is set when the run ends.') }
				: { approximate: true, label: 'set when it ends', note: say('The price is set when the run ends.') };
		case 'per-realtime-turn':
			return { approximate: true, label: 'per conversation turn', note: say('Billed turn by turn during a live session.') };
		default:
			return runTimeQuote(estimate);
	}
}

/** What the input images of a run add to a price per output file; empty when they cost nothing. */
function inputImageNote(priceInput: number, images: number, count: number): string {
	if (priceInput <= 0) return '';
	const adds = `${formatUsd(priceInput)} to every output file.`;
	if (images === 0) return ` Each input image adds ${adds}`;
	const included = ` This includes ${formatUsd(priceInput * images * count)} for`;
	return images === 1 ? `${included} 1 input image, which adds ${adds}` : `${included} ${images} input images. Each adds ${adds}`;
}

// A price per second of input audio or video. A row's maxSeconds caps each
// input: its runner keeps only that much of a longer one, so Wiro bills only
// that much.
function inputLengthQuote(row: PriceRow, context: QuoteContext, say: (sentence: string) => string): PriceQuote {
	const price = Number(row.price) || 0;
	const media = row.priceMethod === 'per-input-video-second' ? 'video' : 'audio';
	const cap = row.maxSeconds !== undefined && row.maxSeconds > 0 ? row.maxSeconds : undefined;
	const length = context.mediaSeconds;
	if (length === undefined) {
		const most = cap === undefined ? '' : ` Each input counts at most ${seconds(cap)} seconds.`;
		return { approximate: true, label: `${formatUsd(price)} / ${media} second`, note: `${say(`${formatUsd(price)} per second of input ${media}.`)}${most}` };
	}
	const counted = cap === undefined ? length : Math.min(length, cap);
	const amount = price * counted;
	const cut = cap !== undefined && length > cap ? ` Only the first ${seconds(cap)} seconds of each input are processed and billed.` : '';
	return { amount, approximate: true, label: `about ${formatUsd(amount)}`, note: `${say(`About ${formatUsd(amount)} for ${seconds(counted)} seconds of input ${media}.`)}${cut}` };
}

function scaleRow(row: PriceRow, scale: number): PriceRow {
	if (scale === 1) return row;
	const times = (value: number | undefined): number | undefined => (value === undefined ? undefined : value * scale);
	return { ...row, price: row.price * scale, priceExtra: times(row.priceExtra), priceInput: times(row.priceInput) };
}

/** The price of a run with these parameters, after the model's discount. */
export function quote(pricing: ModelPricing | undefined, params: Record<string, unknown>, context: QuoteContext = {}): PriceQuote {
	const rows = pricing?.rows ?? [];
	const discount = pricing?.discountPercent ?? 0;
	// Nothing is charged after a 100% discount, however the model is priced.
	if (discount === 100) return { amount: 0, approximate: false, label: 'Free', note: 'Free to run right now.' };
	const scale = 1 - discount / 100;
	const estimate = pricing?.estimatedUsd !== undefined ? pricing.estimatedUsd * scale : undefined;
	if (rows.length === 0) return runTimeQuote(estimate);
	const fileInputs = pricing?.fileInputs ?? [];
	const row = rows.find((entry) => entry.priceMethod === 'per-realtime-turn') ?? matchingRow(rows, params);
	if (!row) return runTimeQuote(estimate);
	const price = rowQuote(scaleRow(row, scale), params, context, estimate, fileInputs);
	// Without an amount the note names the rates, at list price.
	return discount > 0 && row.note && price.amount === undefined ? { ...price, note: `${price.note} A ${discount}% discount comes off.` } : price;
}

/** A short price for a list row: the lowest price of the model after its discount, and its unit. */
export function shortPrice(pricing: ModelPricing | undefined): string {
	const discount = pricing?.discountPercent ?? 0;
	if (discount === 100) return 'Free';
	const scale = 1 - discount / 100;
	const rows = (pricing?.rows ?? []).map((row) => scaleRow(row, scale));
	const estimate = pricing?.estimatedUsd ? `about ${formatUsd(pricing.estimatedUsd * scale)}` : 'by run time';
	if (rows.length === 0) return estimate;
	const units: Record<string, string> = {
		'per-run': '',
		'per-output-file': ' / output',
		'per-input-character': ' / character',
		'per-input-audio-second': ' / audio second',
		'per-input-video-second': ' / video second',
		'per-output-video-second': ' / video second',
		'per-run-second': ' / second',
		'per-total-token': ' / token',
	};
	const method = rows[0]?.priceMethod ?? '';
	if (method === 'reported-price' || method === 'per-realtime-turn') return 'set when it ends';
	if (method === 'per-output-megapixel') return `from ${formatUsd(Math.min(...rows.map((row) => row.price)))}`;
	const unit = units[method];
	if (unit === undefined) return estimate;
	const prices = rows.filter((row) => row.priceMethod === method).map((row) => row.price);
	const low = Math.min(...prices);
	const high = Math.max(...prices);
	if (high === 0) return 'Free';
	return `${low === high ? '' : 'from '}${formatUsd(low)}${unit}`;
}
