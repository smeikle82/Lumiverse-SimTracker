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


// Exercise the actual distributed in-chat control in isolation, without a browser.
const controlStart = js.indexOf("  let manualTrackerAction = null;");
const controlEnd = js.indexOf("  const removePanelStyle = ctx.dom.addStyle(PANEL_CSS);", controlStart);
assert.ok(controlStart >= 0 && controlEnd > controlStart);
const controlSource = js.slice(controlStart, controlEnd);
const chatRequests = [], removed = [];
let currentMount;
const mockCtx = {
  dom: {
    findMessageElement: id => id,
    inject(id) {
      const span = {textContent: ''};
      const button = {disabled: false, querySelector: () => span, setAttribute(){},
        addEventListener(_event, fn){this.click = fn;}};
      currentMount = {id, span, button, querySelector: () => button};
      return currentMount;
    },
    uninject(mount) {removed.push(mount);}
  },
  sendToBackend: value => chatRequests.push(value)
};
const control = vm.runInNewContext(`
  let currentChatId = 'chat', configReady = true;
  let config = {showManualTrackerButton: true, useSecondaryLLM: true};
  let grantedPermissions = ['generation','chat_mutation','generation_parameters'];
  let latestTrackerRequestsInFlight = new Map();
  const setLLMStatus = () => {};
  ${controlSource}
  ({
    select(id, tracked = false) {latestAssistantId=id;latestAssistantTracked=tracked;refreshManualButton();},
    settle() {manualTrackerAction=null;latestAssistantTracked=true;refreshManualButton();},
    busy(value) {if(value)narrativeBusy.add(currentChatId);else narrativeBusy.delete(currentChatId);refreshManualButton();},
    show(value) {config.showManualTrackerButton=value;refreshManualButton();},
    switchChat() {currentChatId='other';detachManualButton();latestAssistantId=null;},
  })
`, {ctx: mockCtx});
control.select('m3');
assert.equal(currentMount.span.textContent,'Generate Tracker');
currentMount.button.click();
assert.equal(chatRequests[0].expectedLatestMessageId,'m3');
assert.equal(currentMount.button.disabled,true);
assert.equal(currentMount.span.textContent,'Generating Tracker…');
currentMount.button.click();
assert.equal(chatRequests.length,1);
control.settle();
assert.equal(currentMount.span.textContent,'Regenerate Tracker');
control.busy(true);
assert.equal(currentMount.button.disabled,true);
control.busy(false);
assert.equal(currentMount.button.disabled,false);
control.select('m4');
assert.equal(removed[0].id,'m3');
assert.equal(currentMount.id,'m4');
control.show(false);
assert.equal(removed.at(-1).id,'m4');
control.show(true);
assert.equal(currentMount.id,'m4');
control.switchChat();
assert.equal(removed.at(-1).id,'m4');
console.log('In-chat tracker button lifecycle regression test passed.');

// CSS integration must target the two host-owned injection wrappers on the
// same virtual row, not the message bubble or unrelated extensions.
const pairedLayout = '[data-message-id][data-virtual-index]:has(> [data-spindle-inj-id] > .lar-anchor):has(> [data-spindle-inj-id] > .sst-chat-action)';
assert.ok(js.includes(pairedLayout + ' {'));
assert.ok(js.includes('display: flex; flex-flow: row wrap; justify-content: flex-end;'));
assert.ok(js.includes(pairedLayout + ' > :not([data-spindle-inj-id]:has(> .lar-anchor, > .sst-chat-action))'));
assert.ok(js.includes('flex: 0 0 100%; min-width: 0;'));
console.log('Paired chat-action layout wiring passed.');
