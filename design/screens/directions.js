/* Direction ids every screen accepts via ?direction=<id>. Classic script, loaded
 * synchronously before a screen picks its token file. Palette variants of a
 * direction are named <base>-<palette> (colour layer only, see their palette.css).
 * `bun run tokens:check` fails when this list and directions/ disagree. */
globalThis.TALKTALK_DIRECTIONS = Object.freeze(['precise', 'editorial', 'tactile', 'blend', 'blend-graphite-coral', 'blend-ink-indigo', 'blend-stone-emerald', 'blend-navy-amber', 'blend-mono-red', 'blend-slate-lime']);
