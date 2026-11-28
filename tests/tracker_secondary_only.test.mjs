import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const preset={id:'second-only-test',templateName:'Secondary-only fixture',htmlTemplate:'',
  sysPrompt:'Output a raw JSON object with worldData and characters.',customFields:[]};
const setup={ templateId:preset.id,userPresets:[preset],trackerFormat:'json',
  useSecondaryLLM:true,secondaryLLMModel:'mock/model',secondaryLLMConnectionId:'mock-connection',
  secondaryLLMMessageCount:5,retainTrackerCount:2,typeSafeEnabled:false };
const state=(n)=>({worldData:{current_time:n},characters:[]});
const tag=(n)=>`<tracker type="sim">\n${JSON.stringify(state(n))}\n</tracker>`;
const prettyTag=(n)=>`<tracker type="sim">\n${JSON.stringify(state(n),null,2)}\n</tracker>`;
const runtime={conf:setup,events:{},uiEvents:[],chat:[],updates:[],calls:[],macros:new Map(),response:JSON.stringify(state('12:30'))};
const perms=['generation','generation_parameters','chat_mutation','interceptor'];
globalThis.spindle={
  frontendCapabilities:{declare(){}},log:{info(){},warn(){},error(){}},
  permissions:{async getGranted(){return perms;},onChanged(){},onDenied(){}},
  on(name,fn){runtime.events[name]=fn;},onFrontendMessage(fn){runtime.frontend=fn;},
  sendToFrontend(value){runtime.uiEvents.push(value);},
  registerMacro(){},updateMacroValue(name,value){runtime.macros.set(name,value);},registerInterceptor(){},
  host:{capabilities:{}},storage:{async exists(){return false}},
  userStorage:{async getJson(){return runtime.conf;},async setJson(_name,value){runtime.conf=value;}},
  enclave:{async get(){return ''},async delete(){},async put(){}},
  chat:{
    async getMessages(){return runtime.chat.map(m=>({...m}));},
    async updateMessage(chatId,id,patch){
      runtime.updates.push({chatId,id,content:patch.content});
      const target=runtime.chat.find(m=>m.id===id);if(target)target.content=patch.content;
    },
  },
  generate:{async raw(call){runtime.calls.push(call);return {content:runtime.response};}},
};
await import(pathToFileURL(resolve('dist/backend.js')).href);
await runtime.frontend({type:'get_config'},'test-user');
assert.match(runtime.macros.get('sim_tracker'),/SECONDARY-ONLY MODE/);
assert.doesNotMatch(runtime.macros.get('sim_tracker'),/Output a raw JSON object/);
assert.equal(runtime.macros.get('sim_format'),'');
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
async function check(label,initial,secondaryResponse,expectedContent,expectedCallCount=1){
  runtime.chat=[{id:`${label}-user`,role:'user',index_in_chat:0,content:'Hi'},
    {id:`${label}-assistant`,role:'assistant',index_in_chat:1,content:initial}];
  runtime.uiEvents=[];runtime.updates=[];runtime.calls=[];runtime.response=secondaryResponse;
  runtime.events.GENERATION_ENDED({chatId:`${label}-chat`,messageId:`${label}-assistant`},'test-user');
  for(let n=0;n<300;n++){
    if(runtime.uiEvents.some(e=>['secondary_generation_complete','secondary_generation_error'].includes(e.type))) break;
    await sleep(5);
  }
  assert.ok(runtime.uiEvents.some(e=>['secondary_generation_complete','secondary_generation_error'].includes(e.type)),label+' must finish');
  assert.equal(runtime.calls.length,expectedCallCount,label+' should auto-call secondary');
  assert.equal(runtime.chat[1].content,expectedContent,label+' final content');
}
await check('normal','Misha replies.',JSON.stringify(state('12:30')),'Misha replies.\n\n'+prettyTag('12:30'));
await check('ignores-primary',`Misha replies.\n\n${tag('12:05')}`,JSON.stringify(state('12:30')),'Misha replies.\n\n'+prettyTag('12:30'));
assert.ok(runtime.updates.some(w=>w.content==='Misha replies.'),'primary tracker must be stripped BEFORE secondary commit');
assert.equal((runtime.chat[1].content.match(/<tracker type="sim">/g)||[]).length,1);
await check('invalid-secondary',`Misha replies.\n\n${tag('12:05')}`,'not valid tracker','Misha replies.');
assert.ok(runtime.uiEvents.some(e=>e.type==='secondary_generation_error'));
// Turning off the secondary setting restores main-LLM tracking and suppresses
// automatic secondary generation.
await runtime.frontend({type:'set_config',config:{useSecondaryLLM:false}},'test-user');
assert.match(runtime.macros.get('sim_tracker'),/Output a raw JSON object/);
assert.match(runtime.macros.get('sim_tracker'),/IMPORTANT OUTPUT FORMAT/);
assert.notEqual(runtime.macros.get('sim_format'),'');
runtime.chat=[{id:'off-assistant',role:'assistant',index_in_chat:0,content:tag('13:00')}];
runtime.calls=[];runtime.uiEvents=[];
runtime.events.GENERATION_ENDED({chatId:'off-chat',messageId:'off-assistant'},'test-user');
await sleep(40);
assert.equal(runtime.calls.length,0);
assert.ok(runtime.chat[0].content.includes(tag('13:00')));
console.log('Secondary-only tests passed: automatic, primary ignored, invalid secondary, disabled fallback.');
