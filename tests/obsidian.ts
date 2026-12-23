// A stand-in for the parts of Obsidian the tests touch: elements that keep
// their text, modals that remember they were opened, and one note in a vault.

export class El {
	text = '';
	disabled = false;
	children: El[] = [];

	createEl(_tag: string, options: { text?: string } = {}): El {
		const child = new El();
		child.text = options.text ?? '';
		this.children.push(child);
		return child;
	}
	createDiv(options?: { text?: string }): El {
		return this.createEl('div', options);
	}
	createSpan(options?: { text?: string }): El {
		return this.createEl('span', options);
	}
	empty(): void {
		this.text = '';
		this.children = [];
	}
	setText(text: string): void {
		this.text = text;
	}
	addClass(): void {}
	addEventListener(): void {}
	focus(): void {}
	select(): void {}
	/** All the text in the element, as a person reads it. */
	read(): string {
		return [this.text, ...this.children.map((child) => child.read())].filter(Boolean).join('\n');
	}
}

(globalThis as { createFragment?: unknown }).createFragment = (fill: (fragment: unknown) => void) => {
	const fragment = Object.assign(new El(), { appendText: () => undefined });
	fill(fragment);
	return fragment;
};

/** What the tests look at, emptied by `reset`. */
export const seen = { notices: [] as Notice[], modals: [] as Modal[], views: [] as ItemView[], secrets: new Map<string, string>(), note: '' };

export interface Request {
	url: string;
	headers?: Record<string, string>;
	body?: string;
}

let respond: (request: Request) => unknown = () => ({ result: true });

/** Starts a test over, with `answer` as Wiro AI. */
export function reset(answer: (request: Request) => unknown): void {
	Object.assign(seen, { notices: [], modals: [], views: [], secrets: new Map(), note: '' });
	respond = answer;
}

export async function requestUrl(request: Request): Promise<{ status: number; text: string; arrayBuffer: ArrayBuffer }> {
	return { status: 200, text: JSON.stringify(await respond(request)), arrayBuffer: new ArrayBuffer(1) };
}

export class Notice {
	messageEl = new El();
	constructor(text: string) {
		this.messageEl.text = text;
		seen.notices.push(this);
	}
	hide(): void {}
}

export class Modal {
	contentEl = new El();
	inputEl = { dispatchEvent: () => true };
	scope = { register: () => undefined };
	emptyStateText = '';
	constructor(readonly app: unknown) {}
	open(): void {
		seen.modals.push(this);
		this.onOpen();
	}
	onOpen(): void {}
	close(): void {}
	setTitle(): void {}
	setPlaceholder(): void {}
}
export class SuggestModal extends Modal {}
export class FuzzySuggestModal extends Modal {}

class Control {
	buttonEl: El;
	inputEl: El;
	private value = '';
	constructor(parent: El) {
		this.buttonEl = this.inputEl = parent.createDiv();
	}
	setCta(): this {
		return this;
	}
	setIcon(): this {
		return this;
	}
	setTooltip(): this {
		return this;
	}
	setPlaceholder(): this {
		return this;
	}
	onClick(): this {
		return this;
	}
	onChange(): this {
		return this;
	}
	addOption(): this {
		return this;
	}
	setButtonText(text: string): this {
		this.buttonEl.setText(text);
		return this;
	}
	setValue(value: string): this {
		this.value = value;
		return this;
	}
	getValue(): string {
		return this.value;
	}
}
export class ButtonComponent extends Control {}
export class DropdownComponent extends Control {}
export class TextAreaComponent extends Control {}
export class TextComponent extends Control {}
export class ToggleComponent extends Control {}

export class Plugin {
	saved: unknown;
	constructor(readonly app: unknown) {}
	saveData(data: unknown): Promise<void> {
		this.saved = data;
		return Promise.resolve();
	}
}

export class PluginSettingTab {
	/** How often the tab was drawn again. */
	updates = 0;
	constructor(readonly app: unknown) {}
	update(): void {
		this.updates += 1;
	}
}

export class ItemView {
	contentEl = new El();
	app: unknown;
	/** Handlers of the panel itself, by event. */
	events: Record<string, () => void> = {};
	constructor(leaf: { app: unknown }) {
		this.app = leaf.app;
		seen.views.push(this);
	}
	registerDomEvent(_el: El, type: string, handler: () => void): void {
		this.events[type] = handler;
	}
}

export class Component {}
export class MarkdownView {}
export class MarkdownRenderer {}
export class TFolder {}
export class TFile {
	name = 'Note.md';
	constructor(public path = 'Note.md') {}
}
export const Platform = { isDesktopApp: false };
export const normalizePath = (path: string): string => path;
export const debounce = (run: () => void) => run;

/** The app with one note, whose text is `seen.note`. */
export const app = {
	secretStorage: { getSecret: (id: string) => seen.secrets.get(id) ?? null },
	workspace: { getLeavesOfType: () => seen.views.map((view) => ({ view })) },
	vault: {
		process: (_file: TFile, change: (text: string) => string) => {
			seen.note = change(seen.note);
			return Promise.resolve(seen.note);
		},
		createBinary: (path: string) => Promise.resolve(new TFile(path)),
		getFileByPath: () => null,
	},
	fileManager: {
		getAvailablePathForAttachment: (name: string) => Promise.resolve(name),
		generateMarkdownLink: (file: TFile) => `[[${file.path}]]`,
	},
};

/** An editor on that note, with the cursor on its empty first line. */
export const editor = (selection: string) => ({
	getSelection: () => selection,
	getCursor: () => ({ line: 0, ch: 0 }),
	getValue: () => seen.note,
	lineCount: () => 1,
	getLine: () => '',
	replaceRange: (text: string) => {
		seen.note = text;
	},
});
