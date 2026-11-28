import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const runtime = { interceptor: null, events: {}, messages: [], updates: [] };
globalThis.spindle = {
  frontendCapabilities: { declare() {} },
  log: { info() {}, warn() {}, error() {} },
  permissions: {
    async getGranted() { return ['interceptor', 'chat_mutation']; },
    onChanged() {}, onDenied() {},
  },
  on(name, handler) { runtime.events[name] = handler; },
  onFrontendMessage() {}, registerMacro() {}, updateMacroValue() {},
  registerInterceptor(fn) { runtime.interceptor = fn; },
  chat: {
    async getMessages() { return runtime.messages; },
    async updateMessage(chatId, id, patch) {
      runtime.updates.push({ chatId, id, patch });
      const msg = runtime.messages.find(m => m.id === id);
      if (msg) msg.content = patch.content;
    },
  },
  host: { capabilities: {} },
};

await import(pathToFileURL(resolve('dist/backend.js')).href);
assert.equal(typeof runtime.interceptor, 'function');

const systemPrompt = [
  'IMPORTANT OUTPUT FORMAT:',
  'Emit a single XML block using this exact wrapper:',
  '<tracker type="sim">',
  '{...tracker JSON or YAML...}',
  '</tracker>',
].join('\n');
const tag = n => `<tracker type="sim">\n${JSON.stringify({worldData:{current_time:`0${n}:00`},characters:[]})}\n</tracker>`;

const supplied = [
  {role:'system',content:systemPrompt},
  {role:'assistant',content:'The story continues.\n\n'+tag(1)},
  {role:'user',content:'Continue'},
];
const processed = await runtime.interceptor(supplied, {});
assert.equal(processed[0].content, systemPrompt, 'system prompt must be preserved');
assert.equal(processed.find(x=>x.role==='assistant').content, 'The story continues.');
assert.ok(processed.some(x=>x.role==='system' && x.content.includes('Reference snapshot (most recent):') && x.content.includes('01:00')), 'prior state reaches LLM as system context');
assert.equal(supplied[1].content.includes('<tracker'), true, 'canonical history unchanged');
assert.ok(!processed.some(x=>x.role==='assistant' && x.content.includes('Previous tracker state:')));

const leaked = [
  {role:'system',content:systemPrompt},
  {role:'assistant',content:'A line of narration.\n\nPrevious tracker state:\n- worldData:\n  - current_time: 05:00'},
  {role:'user',content:'Continue'},
];
const cleanedPrompt = await runtime.interceptor(leaked, {});
assert.equal(cleanedPrompt.find(x=>x.role==='assistant').content, 'A line of narration.');
assert.ok(cleanedPrompt.some(x=>x.role==='system' && x.content.includes('05:00')));

runtime.messages = [
  {id:'m1',index_in_chat:0,role:'assistant',content:'Earlier scene.\n\n'+tag(1)},
  {id:'m2',index_in_chat:1,role:'assistant',content:'Later scene.\n\n'+tag(2)},
];
const sideChannel = await runtime.interceptor([
  {role:'system',content:systemPrompt},
  {role:'assistant',content:'Earlier scene.'},
  {role:'assistant',content:'Later scene.'},
  {role:'user',content:'Continue'},
], {chatId:'test-chat-1'});
assert.ok(sideChannel.some(x=>x.role==='system' && x.content.includes('01:00') && x.content.includes('02:00')));
assert.ok(sideChannel.filter(x=>x.role==='assistant').every(x=>!x.content.includes('Previous tracker state:')));

const generated={
  id:'generated', index_in_chat:2, role:'assistant',
  content:'Narrative text\n\nPrevious tracker state:\n- worldData:\n  - current_time: 02:00\n\n'+tag(2),
};
runtime.messages=[generated];
runtime.events.GENERATION_ENDED({chatId:'generation-chat',messageId:'generated'});
for(let tries=0;tries<25 && runtime.updates.length===0;tries++) {
  await new Promise(r=>setTimeout(r,5));
}
assert.equal(runtime.updates.length,1);
assert.ok(generated.content.includes('<tracker type="sim">'));
assert.ok(generated.content.startsWith('Narrative text'));
assert.ok(!generated.content.includes('Previous tracker state:'));

console.log('All SimTracker continuity-context tests passed.');
