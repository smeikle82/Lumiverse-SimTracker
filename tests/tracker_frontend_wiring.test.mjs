import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Catch a dist-only regression: the TS setup() declares manualTrackerAction,
// but the actual browser bundle previously referenced it without declaring it.
const js = readFileSync('dist/frontend.js','utf8');
const setupHead = js.match(/function setup\(ctx\) \{([\s\S]*?)  const removePanelStyle = ctx\.dom\.addStyle\(PANEL_CSS\);/);
assert.ok(setupHead, 'frontend setup() initialization section not found');
const actionDeclaration = setupHead[1].match(/\blet manualTrackerAction\s*=\s*null\s*;/);
assert.ok(actionDeclaration, 'manualTrackerAction must be declared in the distributed setup() scope');

const start = js.indexOf('const llmRegenerateBtn = byId("sst-lumi-llm-regenerate")');
const end = js.indexOf('ctx.permissions.getGranted().then(', start);
assert.ok(start >= 0 && end > start, 'both compiled button handlers must exist');
const handlers = js.slice(start, end);
assert.match(handlers,/generate_latest_reply_tracker/);
assert.match(handlers,/regenerate_secondary_tracker/);
assert.match(js, /kind === "latest-reply" \? "Generating tracker for latest AI reply\.\.\."/);
assert.match(js, /Latest AI reply tracker generated successfully/);

const buttons = new Map();
const requests = [];
const statuses = [];
const sandbox = {
  byId(id) { return {addEventListener(event,callback) {
    assert.equal(event,'click');buttons.set(id,callback);
  }};},
  setLLMStatus(message,state) { statuses.push({message,state}); },
  ctx: {sendToBackend(value) {requests.push(value);}},
};
vm.runInNewContext(`
let currentChatId = 'active-chat';
let latestTrackerMessageId = 'older-tracked-reply';
${actionDeclaration[0]}
${handlers}
`, sandbox);
assert.ok(buttons.has('sst-lumi-llm-latest-reply'));
assert.ok(buttons.has('sst-lumi-llm-regenerate'));

assert.doesNotThrow(()=>buttons.get('sst-lumi-llm-latest-reply')());
assert.equal(requests.length,1);
assert.equal(requests[0].type, 'generate_latest_reply_tracker');
assert.equal(requests[0].chatId, 'active-chat');
assert.equal(Object.hasOwn(requests[0],'messageId'),false,'latest reply must be resolved by backend');
assert.match(statuses[0].message,/latest AI reply/);

assert.doesNotThrow(()=>buttons.get('sst-lumi-llm-regenerate')());
assert.equal(requests.length,2);
assert.equal(requests[1].type, 'regenerate_secondary_tracker');
assert.equal(requests[1].messageId, 'older-tracked-reply');
console.log('Compiled frontend button wiring test passed.');
