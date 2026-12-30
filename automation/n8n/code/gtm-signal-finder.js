// gtm_signal_finder_v1: free news feeds to X3 signals (ADR 0015). No Claude, no paid key.
// Logic and feed list: packages/core/src/gtmSignalFinder.ts, bundled by scripts/build-workflows.mjs.
const SETTINGS = { maxNew: 15, maxAgeDays: 30 };
const core = require('@prodtus/core');
/*__BUNDLE__*/
return [{ json: await lib.runGtmSignalFinder(core.depsFrom($env), { ...SETTINGS, executionId: $execution.id }) }];
