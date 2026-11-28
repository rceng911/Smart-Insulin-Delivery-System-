import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, validateRequest } from './agent.mjs';
const body={message:'لخص السجل',context:{mode:'demo',summary:'بيانات اختبار',trend:'غير متاح',scenario:'عرض',alert:'لا يوجد'}};
test('request rejects real-data mode and strips extra private fields',()=>{
  assert.throws(()=>validateRequest({...body,context:{...body.context,mode:'live'}}));
  assert.equal(validateRequest({...body,context:{...body.context,location:'private'}}).context.location,undefined);
});
test('provider missing credentials does not attempt a network call',async()=>{
  await assert.rejects(()=>runAgent(body,{fetchImpl:()=>{throw new Error('must-not-call');}}),/not-configured/);
});
test('agent calls the read-only tool then returns the provider response',async()=>{
  const calls=[];
  const fetchImpl=async(url,init)=>{calls.push(JSON.parse(init.body));return {ok:true,json:async()=>({output:calls.length===1?[{type:'function_call',name:'get_demo_context',call_id:'c1',arguments:'{}'}]:[{type:'message',content:[{type:'output_text',text:'ملخص تجريبي'}]}]})};};
  const reply=await runAgent(body,{apiKey:'test',model:'test',fetchImpl});
  assert.equal(reply.reply,'ملخص تجريبي');assert.equal(calls[0].store,false);
  assert.equal(calls[1].input.at(-1).type,'function_call_output');
  assert.deepEqual(calls[0].tools.map(t=>t.name),['get_demo_context']);
});
test('unknown tools and provider errors fail closed',async()=>{
  await assert.rejects(()=>runAgent(body,{apiKey:'test',model:'test',fetchImpl:async()=>({ok:true,json:async()=>({output:[{type:'function_call',name:'pump',call_id:'x',arguments:'{}'}]})})}),/unknown-tool/);
  await assert.rejects(()=>runAgent(body,{apiKey:'test',model:'test',fetchImpl:async()=>({ok:false})}),/provider-error/);
});
