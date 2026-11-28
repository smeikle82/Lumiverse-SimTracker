import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// Self-contained strict custom-preset fixture modeled on the user export's
// structural conventions. No private user preset or chat data ships here.
const example={
  worldData:{current_date:'',current_time:'',scene:{participants:{physical:[],remote:[]}}},
  characters:[{name:'NPC',arousal:null,attire:[],relationship:{affection:{value:null,factors:[]}}}],
};
const nightfall={
  id:'test-strict-preset',templateName:'Strict custom preset fixture',htmlTemplate:'',
  sysPrompt:'## Required complete JSON shape (values are placeholders)\n'+JSON.stringify(example,null,2)+'\nThe example NPC is a placeholder.',
  customFields:[
    {key:'arousal',type:'number',description:'0-100 or null when unknown'},
    {key:'relationship.affection.value',type:'number',description:'0-100 or null unknown'},
    {key:'attire',type:'array',itemSchema:[
      {key:'category',type:'string'},{key:'description',type:'string'},
      {key:'state',type:'string'},{key:'location',type:'string'},
    ]},
    {key:'worldData.current_time',type:'string'},
  ],
};
const base=structuredClone(example);
base.characters[0].name='Emily Silvers';
base.characters[0].arousal=null;
base.characters[0].relationship.affection.value=null;
base.worldData.current_time='09:00';
const makeState=(time)=>{const copy=structuredClone(base);copy.worldData.current_time=time;return copy;};
const tag=(state)=>`<tracker type="sim">\n${JSON.stringify(state)}\n</tracker>`;
const originalText='The story continues.\n\n'+tag(makeState('09:00'));
const config={
  templateId: nightfall.id,
  userPresets:[nightfall],
  trackerFormat:'json',
  useSecondaryLLM:true,
  secondaryLLMModel:'test/model',
  secondaryLLMMessageCount:5,
  secondaryLLMConnectionId:'mock-connection',
  retainTrackerCount:3,
  typeSafeEnabled:false,
};
const runtime={frontend:null,events:{},messages:[],responses:[],writes:[],results:[], modelResult:null, modelError:null, config:{...config}};
const permissions=['interceptor','chat_mutation','generation','generation_parameters'];
globalThis.spindle={
  frontendCapabilities:{declare(){}},
  log:{info(){},warn(){},error(){}},
  permissions:{async getGranted(){return permissions},onChanged(){},onDenied(){}},
  on(name,fn){runtime.events[name]=fn},
  onFrontendMessage(fn){runtime.frontend=fn},
  sendToFrontend(event){runtime.results.push(event)},
  registerMacro(){}, updateMacroValue(){},
  registerInterceptor(fn){runtime.interceptor=fn},
  host:{capabilities:{}},
  userStorage:{
    async getJson(_path,_opt){return runtime.config},
    async setJson(_path,cfg){runtime.config=cfg},
  },
  enclave:{async get(){return ''},async delete(){},async put(){}},
  storage:{async exists(){return false}},
  chat:{
    async getMessages(){return runtime.messages.map(m=>({...m}))},
    async updateMessage(_chatId,id,patch){
      runtime.writes.push({id,content:patch.content});
      const found=runtime.messages.find(m=>m.id===id);
      if(found)found.content=patch.content;
    },
  },
  generate:{async raw(){
    if(runtime.modelError)throw runtime.modelError;
    return {content:runtime.modelResult};
  }},
};
await import(pathToFileURL(resolve('dist/backend.js')).href);
assert.equal(typeof runtime.frontend,'function');
await runtime.frontend({type:'get_config'},'test-user');
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
async function runRegeneration(response,expectedEvent='secondary_generation_error',opts={}){
  const chatId='test-'+(++runRegeneration.counter);
  runtime.results.length=0;runtime.writes.length=0;
  runtime.modelResult=response;
  runtime.modelError=opts.modelError||null;
  runtime.messages=[{id:'m1',index_in_chat:0,role:'assistant',content:originalText}];
  await runtime.frontend({type:'regenerate_secondary_tracker',chatId,messageId:'m1'},'test-user');
  for(let tries=0;tries<300;tries++){
    if(runtime.results.some(event=>event.type===expectedEvent))break;
    await sleep(5);
  }
  const event=runtime.results.find(event=>event.type===expectedEvent);
  assert.ok(event,`Expected event ${expectedEvent}; received ${JSON.stringify(runtime.results.slice(-3))}`);
  return {event,chatId,content:runtime.messages[0].content,writes:runtime.writes.slice()};
}
runRegeneration.counter=0;
{
  const r=await runRegeneration('{invalid JSON');
  assert.equal(r.content,originalText);assert.equal(r.writes.length,0);
}
{
  const r=await runRegeneration(JSON.stringify({worldData:{},characters:'not-an-array'}));
  assert.match(r.event.message,/schema validation/i);
  assert.match(r.event.message,/characters must be an array/i);
  assert.equal(r.content,originalText);assert.equal(r.writes.length,0);
}
{
  const missing=makeState('09:05');delete missing.worldData.scene;
  const r=await runRegeneration(JSON.stringify(missing));
  assert.match(r.event.message,/scene is missing/);
  assert.equal(r.content,originalText);assert.equal(r.writes.length,0);
}
{
  const incorrect=makeState('09:06');incorrect.characters[0].attire=[{category:'Shirt',description:45,state:'Worn',location:''}];
  const r=await runRegeneration(JSON.stringify(incorrect));
  assert.match(r.event.message,/attire\[0\].description must be string/);
  assert.equal(r.content,originalText);assert.equal(r.writes.length,0);
}
{
  const r=await runRegeneration(null,'secondary_generation_error',{modelError:new Error('mock provider timeout')});
  assert.match(r.event.message,/mock provider timeout/);
  assert.equal(r.content,originalText);assert.equal(r.writes.length,0);
}
{
  const updated=makeState('09:10');
  const r=await runRegeneration(JSON.stringify(updated),'secondary_generation_complete');
  assert.equal(r.writes.length,1);
  assert.equal(r.content.match(/<tracker type="sim">/g)?.length,1,'exactly one tracker block');
  assert.ok(r.content.startsWith('The story continues.'));
  assert.ok(!r.content.includes('"current_time":"09:00"'));
  assert.ok(r.content.includes('09:10'));
  assert.ok(r.content.includes('"arousal": null') || r.content.includes('"arousal":null'));
}
// Compatibility: no explicit schema metadata in bundled Bento, so only
// the stable tracker envelope is enforced (custom fields stay optional).
{
  runtime.config={...runtime.config, templateId:'bento-style-tracker'};
  await runtime.frontend({type:'set_config',config:{templateId:'bento-style-tracker'}},'test-user');
  const r=await runRegeneration(JSON.stringify({worldData:{},characters:[{name:'A'}]}),'secondary_generation_complete');
  assert.equal(r.writes.length,1);
}
// A second configurable preset with a different explicitly required field
// proves the validator reads the ACTIVE preset instead of Nightfall's keys.
{
  const custom={id:'custom-validation',templateName:'Schema Test',htmlTemplate:'',sysPrompt:'',customFields:[
    {key:'status',type:'string',required:true},
    {key:'inventory',type:'array',itemSchema:'string',required:true},
  ]};
  runtime.config={...runtime.config, userPresets:[nightfall,custom],templateId:'custom-validation'};
  await runtime.frontend({type:'set_config',config:{templateId:'custom-validation',userPresets:[nightfall,custom]}},'test-user');
  let r=await runRegeneration(JSON.stringify({worldData:{},characters:[{name:'A',status:7,inventory:[]}]}));
  assert.match(r.event.message,/status must be string/);assert.equal(r.writes.length,0);
  r=await runRegeneration(JSON.stringify({worldData:{},characters:[{name:'A',status:'Good',inventory:[1]}]}));
  assert.match(r.event.message,/inventory\[0\] must be string/);assert.equal(r.writes.length,0);
  r=await runRegeneration(JSON.stringify({worldData:{},characters:[{name:'A',status:'Good',inventory:['item']}]}),'secondary_generation_complete');
  assert.equal(r.writes.length,1);
}
console.log('All SimTracker regeneration and active-preset validation tests passed.');
