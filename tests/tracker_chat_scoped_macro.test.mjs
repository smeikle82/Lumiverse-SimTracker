import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const testPreset = {id:'macro-test', templateName:'Macro fixture', htmlTemplate:'', sysPrompt:'Return JSON with worldData and characters.', customFields:[]};
const config = {templateId:testPreset.id, userPresets:[testPreset], trackerFormat:'json',
  useSecondaryLLM:true, secondaryLLMModel:'mock', secondaryLLMConnectionId:'mock',
  retainTrackerCount:2, secondaryLLMMessageCount:5, typeSafeEnabled:false};
const data = name => ({worldData:{current_time:'13:00'}, characters:[{name}]});
const tag = name => `<tracker type="sim">\n${JSON.stringify(data(name))}\n</tracker>`;
const chats = {
  A:[{id:'a-user',role:'user',index_in_chat:0,content:'a'},
     {id:'a-msg',role:'assistant',index_in_chat:1,content:`A speaks\n\n${tag('Alice')}`}],
  B:[{id:'b-user',role:'user',index_in_chat:0,content:'b'},
     {id:'b-msg',role:'assistant',index_in_chat:1,content:`B speaks\n\n${tag('Bob')}`}],
  C:[{id:'c-user',role:'user',index_in_chat:0,content:'c'}],
  D:[{id:'d-user',role:'user',index_in_chat:0,content:'d'},
     {id:'d-msg',role:'assistant',index_in_chat:1,content:`D speaks\n\n${tag('Daisy')}`}],
};
let releaseSlow; let holdSlow = false;
let releaseLLM; let holdLLM = false;
const runtime = {events:{}, macros:new Map(), responses:[], calls:[]};
const perms = ['generation','generation_parameters','chat_mutation','interceptor'];
globalThis.spindle = {
  frontendCapabilities:{declare(){}},
  log:{info(){},warn(){},error(){ }},
  permissions:{async getGranted(){return perms;},onChanged(){},onDenied(){}},
  on(event,cb){
    // Model the extension-visible lifecycle events used by SimTracker.
    assert.ok(['MESSAGE_SENT','MESSAGE_EDITED','MESSAGE_SWIPED','SWIPE_EDITED',
      'MESSAGE_DELETED','GENERATION_STARTED','GENERATION_ENDED','CHAT_SWITCHED'].includes(event),
      'Unexpected or non-public Spindle event: '+event);
    runtime.events[event]=cb;
  }, onFrontendMessage(cb){runtime.frontend=cb;},
  registerMacro(){}, updateMacroValue(key,value){runtime.macros.set(key,value);}, registerInterceptor(){},
  sendToFrontend(msg){runtime.responses.push(msg);},
  host:{capabilities:{}},
  storage:{async exists(){return false;}},
  userStorage:{async getJson(){return config;},async setJson(){}},
  enclave:{async get(){return ''}, async put(){},async delete(){}},
  chat:{
    async getMessages(chatId){
      if(chatId==='D' && holdSlow) await new Promise(resolve=>{releaseSlow=resolve});
      return (chats[chatId]??[]).map(m=>({...m}));
    },
    async updateMessage(chatId,id,patch){
      const m=(chats[chatId]??[]).find(m=>m.id===id);
      if(m) m.content=patch.content;
    },
  },
  generate:{async raw(call){
    runtime.calls.push(call);
    if(holdLLM) await new Promise(resolve=>{releaseLLM=resolve});
    return {content:JSON.stringify(data('UpdatedAlice'))};
  }},
};
await import(pathToFileURL(resolve('dist/backend.js')).href);
await runtime.frontend({type:'get_config'},'macro-user');
const macro = ()=>runtime.macros.get('last_sim_stats');
const waitUntil=async(predicate,label)=>{
  for(let i=0;i<200;i++){if(predicate())return;await sleep(5)}
  assert.fail(`Timed out: ${label}`);
};
const switchTo = (id)=>runtime.events.CHAT_SWITCHED({chatId:id},'macro-user');

// A's state must hydrate after navigation; switching to B must never show A.
switchTo('A');
assert.doesNotMatch(macro(),/Alice|Bob/,'new chat is cleared immediately');
await waitUntil(()=>macro().includes('Alice'),'hydrate A');
switchTo('B');
assert.doesNotMatch(macro(),/Alice|Bob/,'uncached B must be empty while loading');
await waitUntil(()=>macro().includes('Bob'),'hydrate B');
assert.doesNotMatch(macro(),/Alice/);
switchTo('C');
assert.doesNotMatch(macro(),/Bob|Alice/,'empty chat clears old macro immediately');
await sleep(25);
assert.doesNotMatch(macro(),/Bob|Alice/,'empty chat remains empty after history lookup');

// A late history read must never make the macro jump to an inactive chat.
holdSlow=true;
switchTo('D');
await waitUntil(()=>typeof releaseSlow==='function','slow D history started');
switchTo('A');
assert.match(macro(),/Alice/,'cached A state should be immediately restored');
releaseSlow(); holdSlow=false;
await sleep(35);
assert.match(macro(),/Alice/,'slow D completion must not contaminate A');
assert.doesNotMatch(macro(),/Daisy/);

// A background generation for A that completes while B is active must not
// replace B's image-generation macro. The chat-A tracker is still saved.
chats.A.push({id:'a-new',role:'assistant',index_in_chat:2,content:'A new reply'});
holdLLM=true;
runtime.events.GENERATION_ENDED({chatId:'A',messageId:'a-new'},'macro-user');
await waitUntil(()=>typeof releaseLLM==='function','secondary A call started');
switchTo('B');
assert.match(macro(),/Bob/,'cached B should load immediately');
releaseLLM(); holdLLM=false;
await waitUntil(()=>runtime.responses.some(x=>x.type==='secondary_generation_complete'&&x.chatId==='A'),'secondary A complete');
assert.match(macro(),/Bob/,'background A result must not overwrite B macro');
assert.doesNotMatch(macro(),/UpdatedAlice/);
switchTo('A');
await waitUntil(()=>macro().includes('UpdatedAlice'),'A updated tracker available after switch back');
assert.doesNotMatch(macro(),/Bob/);

// Edits, swipe removal, and deletes refresh the active macro to latest valid
// prior history rather than retaining a removed tracker.
chats.A.find(m=>m.id==='a-new').content=`Changed\n\n${tag('EditedAlice')}`;
runtime.events.MESSAGE_EDITED({chatId:'A',messageId:'a-new',content:chats.A.find(m=>m.id==='a-new').content,index_in_chat:2},'macro-user');
await waitUntil(()=>macro().includes('EditedAlice'),'edit sync');
chats.A.find(m=>m.id==='a-new').content='No tracker on this swipe';
runtime.events.MESSAGE_SWIPED({chatId:'A',action:'navigated',message:{id:'a-new',index_in_chat:2,content:'No tracker on this swipe'}},'macro-user');
await waitUntil(()=>macro().includes('Alice')&&!macro().includes('EditedAlice'),'swipe back to prior tracker');
chats.A.splice(chats.A.findIndex(m=>m.id==='a-msg'),1);
runtime.events.MESSAGE_DELETED({chatId:'A',messageId:'a-msg'},'macro-user');
await waitUntil(()=>!macro().includes('Alice'),'delete clears last tracker');

// Events from an inactive chat cannot claim the current macro.
switchTo('B');
assert.match(macro(),/Bob/);
runtime.events.MESSAGE_EDITED({chatId:'A',messageId:'a-msg',content:tag('WrongChat'),index_in_chat:1},'macro-user');
await sleep(30);
assert.match(macro(),/Bob/);
assert.doesNotMatch(macro(),/WrongChat/);
// A persisted message is sufficient to discover a new tracker without any
// notification from the frontend tag interceptor.
switchTo('C');
await sleep(25);
const sent = {id:'c-assistant',role:'assistant',index_in_chat:1,content:tag('CanonicalCarol')};
chats.C.push(sent);
runtime.events.MESSAGE_SENT({chatId:'C',message:sent},'macro-user');
await waitUntil(()=>macro().includes('CanonicalCarol'),'canonical message sync');
assert.equal(Object.hasOwn(runtime.events,'MESSAGE_TAG_INTERCEPTED'),false);
console.log('Chat-scoped macro tests passed: public event subscriptions, message sent, switch, empty, slow hydrate, delayed secondary, edit, swipe, delete, background event.');
