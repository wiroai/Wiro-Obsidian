import { bundledSchema } from './catalog';
import { sameCredentials, type Credentials } from './wiro/auth';
import type { WiroClient } from './wiro/client';
import { errorMessage } from './wiro/errors';
import type { ModelSchema } from './wiro/schema';

/** How long a run waits for the live parameters before it uses the bundled ones. */
const RUN_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Model parameters from Tool/Detail, loaded once per session. Settings show
 * the bundled copy for listed models until the live one is read; runs use the
 * live copy when they can. The live copy holds the account's own discount, so
 * it is dropped when the key or the secret changes.
 */
export class SchemaCache {
	private live = new Map<string, ModelSchema>();
	private pending = new Map<string, Promise<ModelSchema>>();
	private errors = new Map<string, string>();
	/** The credentials the maps above were filled with. */
	private readWith: Credentials | null = null;

	constructor(
		private readonly credentials: () => Credentials | null,
		private readonly client: (credentials: Credentials | null) => WiroClient,
	) {}

	/** Starts empty for another key. New maps, so an answer still on its way lands in the old ones. */
	private checkAccount(): void {
		const credentials = this.credentials();
		if (sameCredentials(credentials, this.readWith)) return;
		this.readWith = credentials;
		this.live = new Map();
		this.pending = new Map();
		this.errors = new Map();
	}

	/** What is known now: the live parameters, else the bundled ones. */
	peek(slug: string): ModelSchema | null {
		this.checkAccount();
		return this.live.get(slug) ?? bundledSchema(slug);
	}

	/**
	 * Whether a run of the model may cost less than its list price: it has a
	 * discount, or the live copy, which would say so, is not known.
	 */
	mayHaveDiscount(slug: string): boolean {
		this.checkAccount();
		const schema = this.live.get(slug);
		return !schema || Boolean(schema.pricing?.discountPercent);
	}

	/** The error of the last failed load, if any. */
	error(slug: string): string | undefined {
		this.checkAccount();
		return this.errors.get(slug);
	}

	isLoading(slug: string): boolean {
		this.checkAccount();
		return this.pending.has(slug);
	}

	/** Loads the live parameters; concurrent calls share one request. */
	load(slug: string): Promise<ModelSchema> {
		this.checkAccount();
		const { live, pending, errors } = this;
		const cached = live.get(slug);
		if (cached) return Promise.resolve(cached);
		let request = pending.get(slug);
		if (!request) {
			errors.delete(slug);
			request = this.client(this.readWith)
				.toolDetail(slug)
				.then((schema) => {
					live.set(slug, schema);
					return schema;
				})
				.catch((error: unknown) => {
					errors.set(slug, errorMessage(error));
					throw error;
				})
				.finally(() => pending.delete(slug));
			pending.set(slug, request);
		}
		return request;
	}

	/**
	 * The parameters a run should use: the live ones, or the bundled ones when
	 * Tool/Detail is slow or fails. Null when neither is known.
	 */
	async forRun(slug: string): Promise<ModelSchema | null> {
		let timer = 0;
		const timeout = new Promise<null>((resolve) => {
			timer = window.setTimeout(() => resolve(null), RUN_LOOKUP_TIMEOUT_MS);
		});
		try {
			const schema = await Promise.race([this.load(slug).catch(() => null), timeout]);
			return schema ?? bundledSchema(slug);
		} finally {
			window.clearTimeout(timer);
		}
	}
}
