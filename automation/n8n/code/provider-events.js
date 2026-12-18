// provider_event_ingestion_v1: delivery, bounce, complaint and unsubscribe events from the email provider.
// Checks the shared token, stores each event once, moves messages forward and adds suppressions.
// Answers 200 only after storing, so the provider re-delivers on any failure. Logic in @prodtus/core.
const core = require('@prodtus/core');
const item = $('Provider events (webhook)').first().json;
return [{ json: await core.runProviderEvents($env, { headers: item.headers, body: item.body }) }];
