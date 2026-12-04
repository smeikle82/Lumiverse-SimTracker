import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// Backend integration test with the Spindle host mocked. Confirms the newest
// assistant reply is selected even when an older message carries a tracker.
const tracker = (clock) => ({
  worldData: {current_date: '2026-10-31', current_time: clock},
  characters: [{name: 'Test NPC'}],
});
const tag = (time) => `<tracker type="sim">\n${JSON.stringify(tracker(time))}\n</tracker>`;
const originalOlder = `Older story.\n\n${tag('09:00')}`;
const originalLatest = 'Newest story with no tracker.';
const testConfig = {
  templateId:'basic-test',
  userPresets:[{id:'basic-test',templateName:'Basic preset',sysPrompt:'Output JSON',customFields:[],htmlTemplate:''}],
  trackerFormat:'json',useSecondaryLLM:true,secondaryLLMModel:'test/model',
  secondaryLLMConnectionId:'mock-connection',secondaryLLMMessageCount:5,
  retainTrackerCount:3,typeSafeEnabled:false,
};
const runtime={handler:null,modelResult:'',modelError:null,config:testConfig,messages:[],writes:[],events:[]};
const permissions=['interceptor','chat_mutation','generation','generation_parameters'];
globalThis.spindle={
  frontendCapabilities:{declare(){}}, log:{info(){},warn(){},error(){}},
  permissions:{async getGranted(){return permissions},onChanged(){},onDenied(){}},
  on(){},onFrontendMessage(fn){runtime.handler=fn},
  sendToFrontend(msg){runtime.events.push(msg)},
  registerMacro(){},updateMacroValue(){},registerInterceptor(){},
  host:{capabilities:{}},
  userStorage:{async getJson(){return runtime.config},async setJson(_p,value){runtime.config=value}},
  enclave:{async get(){return ''},async delete(){},async put(){}},
  storage:{async exists(){return false}},
  chat:{
    async getMessages(){return runtime.messages.map(m=>({...m}))},
    async updateMessage(_chat,id,patch){
      runtime.writes.push({id,content:patch.content});
      const msg=runtime.messages.find(m=>m.id===id);
      if(msg)msg.content=patch.content;
    },
  },
  generate:{async raw(){
    if(runtime.modelError)throw runtime.modelError;
    return {content:runtime.modelResult};
  }},
};
await import(pathToFileURL(resolve('dist/backend.js')).href);
assert.equal(typeof runtime.handler,'function');
await runtime.handler({type:'get_config'},'test-user');
const pause=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
let scenarioId=0;
async function exercise({action='generate_latest_reply_tracker',latest=originalLatest,response=JSON.stringify(tracker('09:10')),error=null,hint='m1',onlyUser=false,trailingUser=false,expectedLatestMessageId=undefined}) {
  scenarioId++;
  const chatId=`latest-target-test-${scenarioId}`;
  runtime.events=[];runtime.writes=[];runtime.modelResult=response;runtime.modelError=error;
  runtime.messages=onlyUser
    ? [{id:'u1',role:'user',index_in_chat:0,content:'Hello'}]
    : [
        {id:'m1',role:'assistant',index_in_chat:0,content:originalOlder},
        {id:'u2',role:'user',index_in_chat:1,content:'Continue'},
        {id:'m3',role:'assistant',index_in_chat:2,content:latest},
      ];
  if (trailingUser) runtime.messages.push({id:'u4',role:'user',index_in_chat:3,content:'No generation yet'});
  await runtime.handler({type:'get_latest_tracker',chatId,requestId:1,refresh:true},'test-user');
  const snapshot=runtime.events.find(e=>e.type==='tracker_history_latest');
  assert.equal(snapshot?.latestAssistantId,onlyUser?null:'m3');
  assert.equal(snapshot?.latestAssistantTracked,!onlyUser&&latest.includes('<tracker type="sim">'));
  await runtime.handler({type:action,chatId,messageId:hint,expectedLatestMessageId},'test-user');
  for(let i=0;i<200;i++) {
    if(runtime.events.some(e=>['secondary_generation_complete','secondary_generation_error','secondary_generation_skipped'].includes(e.type)))break;
    await pause(5);
  }
  const terminal=runtime.events.find(e=>['secondary_generation_complete','secondary_generation_error','secondary_generation_skipped'].includes(e.type));
  assert.ok(terminal,`No terminal event for ${action}`);
  return {terminal,messages:runtime.messages.map(m=>({...m})),writes:[...runtime.writes]};
}
{
  const r=await exercise({});
  assert.equal(r.terminal.type,'secondary_generation_complete');
  assert.equal(r.terminal.messageId,'m3','latest action must ignore stale ID hint');
  assert.deepEqual(r.writes.map(w=>w.id),['m3']);
  assert.equal(r.messages[0].content,originalOlder);
  assert.equal((r.messages[2].content.match(/<tracker type="sim">/g)||[]).length,1);
  assert.ok(r.messages[2].content.startsWith(originalLatest));
}
{
  const latest=`Latest tracked story.\n\n${tag('09:05')}`;
  const r=await exercise({latest});
  assert.equal(r.terminal.type,'secondary_generation_complete');
  assert.deepEqual(r.writes.map(w=>w.id),['m3']);
  assert.equal((r.messages[2].content.match(/<tracker type="sim">/g)||[]).length,1);
  assert.match(r.messages[2].content,/09:10/);
  assert.doesNotMatch(r.messages[2].content,/09:05/);
  assert.equal(r.messages[0].content,originalOlder);
}
{
  const r=await exercise({response:'not valid json'});
  assert.equal(r.terminal.type,'secondary_generation_error');
  assert.equal(r.writes.length,0);
  assert.equal(r.messages[0].content,originalOlder);
  assert.equal(r.messages[2].content,originalLatest);
}
{
  const latest=`Latest tracked story.\n\n${tag('09:05')}`;
  const r=await exercise({latest,error:new Error('test provider outage')});
  assert.equal(r.terminal.type,'secondary_generation_error');
  assert.equal(r.writes.length,0);
  assert.equal(r.messages[2].content,latest,'failed replacement must keep latest tracker');
}
{
  const r=await exercise({action:'regenerate_secondary_tracker'});
  assert.equal(r.terminal.type,'secondary_generation_complete');
  assert.deepEqual(r.writes.map(w=>w.id),['m1'],'old button must target last tracked reply');
  assert.equal(r.messages[2].content,originalLatest);
}
{
  const r=await exercise({onlyUser:true});
  assert.equal(r.terminal.type,'secondary_generation_error');
  assert.equal(r.writes.length,0);
}
{
  const r=await exercise({trailingUser:true,expectedLatestMessageId:'m3'});
  assert.equal(r.terminal.type,'secondary_generation_complete');
  assert.deepEqual(r.writes.map(w=>w.id),['m3']);
  assert.equal(r.messages[3].content,'No generation yet');
}
{
  const r=await exercise({expectedLatestMessageId:'m1'});
  assert.equal(r.terminal.type,'secondary_generation_error');
  assert.equal(r.writes.length,0,'stale in-chat button must not modify a different reply');
}
// Ensure the checked-in JS bundle exposes BOTH buttons and wires the latest
// action without accidentally passing latestTrackerMessageId to the backend.
const frontend = readFileSync('dist/frontend.js','utf8');
assert.match(frontend,/id="sst-lumi-llm-regenerate"/);
assert.match(frontend,/id="sst-lumi-llm-latest-reply"/);
assert.match(frontend,/type: "generate_latest_reply_tracker"/);
assert.match(frontend,/registerDrawerTab\(\{/);
assert.match(frontend,/shortName: "Tracker"/);
assert.match(frontend,/configDrawer\?\.root \|\| ctx\.ui\.mount\("settings_extensions"\)/);
assert.match(frontend,/id="sst-lumi-manual-button"/);
assert.match(frontend,/expectedLatestMessageId: id/);
const newAction=frontend.match(/const llmLatestReplyBtn = byId[\s\S]*?(?=ctx\.permissions\.getGranted\(\)\.then)/)?.[0];
assert.ok(newAction,'new button handler not found in bundle');
assert.doesNotMatch(newAction,/messageId:\s*latestTrackerMessageId/);
console.log('All latest-reply tracker button regression tests passed.');
