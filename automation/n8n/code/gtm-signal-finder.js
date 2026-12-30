// gtm_signal_finder_v1: free news feeds to X3 signals (ADR 0015). No Claude, no paid key.
// Logic and feed list: packages/core/src/gtmSignalFinder.ts.
const SETTINGS = { maxNew: 15, maxAgeDays: 30 };
const core = require('@prodtus/core');
return [{ json: await core.runGtmSignalFinder(core.depsFrom($env), { ...SETTINGS, executionId: $execution.id }) }];
