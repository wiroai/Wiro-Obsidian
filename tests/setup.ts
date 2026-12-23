import { registerHooks } from 'node:module';

// The plugin calls window.setTimeout and friends, as Obsidian asks plugins to.
// Node has the same timers on globalThis.
(globalThis as { window?: unknown }).window = globalThis;

// The obsidian package has types only; the app brings the code. Tests of the
// dialogs, the settings and the history panel run against a small stand-in.
const standIn = new URL('./obsidian.ts', import.meta.url).href;
registerHooks({
	resolve: (specifier, context, nextResolve) =>
		specifier === 'obsidian' ? { url: standIn, format: 'module', shortCircuit: true } : nextResolve(specifier, context),
});
