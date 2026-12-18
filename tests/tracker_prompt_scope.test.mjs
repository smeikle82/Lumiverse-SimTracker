import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// Verify *distributed* backend prompt wiring, not merely source-text matches.
// Synthetic fixture avoids bundling any user's private Nightfall/chat content.
const nightfall = {
  id: 'nightfall-test', templateName: 'Nightfall-shaped fixture', htmlTemplate:'',
  sysPrompt: '# Nightfall\n## Output\nOutput only valid JSON. Do not include the player as a character.\n## NPC State\n`arousal` is required for all NPCs.\n## Required complete JSON shape\n{"worldData":{"scene":{"context":""}},"characters":[]}',
  customFields: [{key:'name',type:'string'},{key:'arousal',type:'number'},{key:'physical_conditions',type:'array',itemSchema:'string'}],
};
const config = {
  templateId: nightfall.id, userPresets:[nightfall], trackerFormat:'json',
  useSecondaryLLM:false, secondaryLLMModel:'test/model', secondaryLLMConnectionId:'mock',
  secondaryLLMMessageCount:5, retainTrackerCount:0, typeSafeEnabled:false,
};
const rt = {config, macros:new Map(), frontend:null, events:[], messages:[], calls:[]};
globalThis.spindle = {
  frontendCapabilities:{declare(){}}, log:{info(){},warn(){},error(){}},
  permissions:{async getGranted(){return ['interceptor','chat_mutation','generation','generation_parameters']},onChanged(){},onDenied(){}},
  on(){}, onFrontendMessage(handler){rt.frontend=handler;},
  sendToFrontend(e){rt.events.push(e);},
  registerMacro(){},updateMacroValue(name,value){rt.macros.set(name,value);},registerInterceptor(){},
  host:{capabilities:{}},
  userStorage:{async getJson(){return rt.config;},async setJson(_path,data){rt.config=data;}},
  enclave:{async get(){return ''},async delete(){},async put(){}},
  storage:{async exists(){return false}},
  chat:{async getMessages(){return rt.messages.map(x=>({...x}));},async updateMessage(_chat,id,patch){const msg=rt.messages.find(x=>x.id===id);if(msg)msg.content=patch.content;}},
  generate:{async raw(req){rt.calls.push(req);return {content:JSON.stringify({worldData:{scene:{context:'Test'}},characters:[]})};}},
};
await import(pathToFileURL(resolve('dist/backend.js')).href);
await rt.frontend({type:'get_config'},'test-user');
const macro = () => rt.macros.get('sim_tracker');
assert.ok(macro().includes('{...valid JSON tracker object...}'), 'JSON wrapper must be explicit');
assert.ok(!macro().includes('tracker JSON or YAML'), 'old format conflict must be gone');
assert.ok(!macro().includes('FIELD APPLICABILITY'), 'Nightfall must not get anatomy instructions');
assert.match(macro(),/reply-length limit applies to narrative text only/);
assert.match(macro(),/Historical tracker snapshots are continuity references/);
// Once secondary is enabled, the primary macro becomes narrative-only.
await rt.frontend({type:'set_config',config:{useSecondaryLLM:true}},'test-user');
assert.match(macro(),/SIMTRACKER SECONDARY-ONLY MODE/);
assert.doesNotMatch(macro(),/Output only valid JSON|FIELD APPLICABILITY|Required complete JSON shape/);
assert.equal(rt.macros.get('sim_format'),'');

let idx=0;
async function generateAndReadPrompt(){
  const chatId=`scope-test-${++idx}`;
  rt.calls=[];rt.events=[];
  rt.messages=[{id:'m',role:'assistant',index_in_chat:0,content:'A new RP message.'}];
  await rt.frontend({type:'generate_latest_reply_tracker',chatId},'test-user');
  for(let i=0;i<200 && !rt.events.some(e=>['secondary_generation_complete','secondary_generation_error'].includes(e.type));i++) {
    await new Promise(r=>setTimeout(r,5));
  }
  assert.equal(rt.calls.length,1,'expected one secondary call');
  assert.ok(rt.events.some(e=>e.type==='secondary_generation_complete'), 'mock valid output should append');
  assert.deepEqual(rt.calls[0].messages.map(m=>m.role), ['system','user']);
  assert.match(rt.calls[0].messages[1].content,/A new RP message\./);
  assert.doesNotMatch(rt.calls[0].messages[0].content,/A new RP message\./);
  return rt.calls[0].messages[0].content;
}
let secondary = await generateAndReadPrompt();
assert.ok(!secondary.includes('FIELD APPLICABILITY'),'Nightfall secondary prompt must not receive anatomy rules');
assert.match(secondary,/Historical tracker states are continuity references/);
assert.match(secondary,/raw JSON data/);

// The bundled anatomy-aware Pulse Thread preset still gets the rule in both paths.
await rt.frontend({type:'set_config',config:{templateId:'pulse-thread-tracker'}},'test-user');
assert.match(macro(),/SECONDARY-ONLY MODE/);
assert.doesNotMatch(macro(),/FIELD APPLICABILITY/);
secondary=await generateAndReadPrompt();
assert.match(secondary,/FIELD APPLICABILITY/);

// A custom unrelated preset that merely discusses arousal cannot trigger it.
const generic={...nightfall,id:'other-general',templateName:'Arousal-aware but not anatomy-gated'};
await rt.frontend({type:'set_config',config:{templateId:generic.id,userPresets:[nightfall,generic]}},'test-user');
assert.ok(!macro().includes('FIELD APPLICABILITY'));
secondary=await generateAndReadPrompt();
assert.ok(!secondary.includes('FIELD APPLICABILITY'));

// An author may explicitly opt in for a custom preset with anatomy-specific semantics.
const optIn={...generic,id:'opt-in',extSettings:{anatomyApplicability:true}};
await rt.frontend({type:'set_config',config:{templateId:optIn.id,userPresets:[nightfall,generic,optIn]}},'test-user');
assert.match(macro(),/SECONDARY-ONLY MODE/);
assert.doesNotMatch(macro(),/FIELD APPLICABILITY/);
secondary=await generateAndReadPrompt();
assert.match(secondary,/FIELD APPLICABILITY/);
await rt.frontend({type:'set_config',config:{useSecondaryLLM:false}},'test-user');
assert.match(macro(),/FIELD APPLICABILITY/, 'disabling secondary must restore anatomy-aware main prompt');
console.log('Prompt-scope tests passed: Nightfall, Pulse Thread, generic, explicit opt-in; main and secondary.');
