import test from 'node:test';
import assert from 'node:assert/strict';
import {runGeminiAgent,validateMeal} from './gemini-agent.mjs';
const body={message:'سجل وجبة',context:{mode:'demo',summary:'عرض',trend:'عرض',scenario:'عرض',alert:'عرض'}};
test('real model adapter reads context and proposes a draft without executing a write',async()=>{
 const sent=[];const parts=[[{functionCall:{name:'get_demo_context',args:{}}}],[{functionCall:{name:'propose_meal',args:{name:'خبز',grams:100,carbsPer100g:20,source:'ملصق'}}}],[{text:'راجع المسودة'}]];
 const result=await runGeminiAgent(body,{apiKey:'test',fetchImpl:async(url,init)=>{sent.push(JSON.parse(init.body));return {ok:true,json:async()=>({candidates:[{content:{role:'model',parts:parts.shift()}}]})};}});
 assert.equal(result.provider,'gemini');assert.equal(result.actions[0].grams,100);assert.equal(sent[0].toolConfig.functionCallingConfig.allowedFunctionNames[0],'get_demo_context');
 assert.equal(sent[2].contents.at(-1).parts[0].functionResponse.response.requiresUserConfirmation,true);
});
test('unknown tools, invalid meal and ungrounded output fail closed',async()=>{
 assert.throws(()=>validateMeal({name:'x',grams:1,carbsPer100g:1000,source:'x'}));
 for(const parts of [[{functionCall:{name:'pump',args:{}}}],[{text:'invented answer'}]])await assert.rejects(runGeminiAgent(body,{apiKey:'test',fetchImpl:async()=>({ok:true,json:async()=>({candidates:[{content:{role:'model',parts}}]})})}));
});
test('analysis tool exposes demo metrics and keeps clinical outputs unavailable',async()=>{
 const responses=[[{functionCall:{name:'get_demo_context',args:{}}}],[{functionCall:{name:'analyze_demo_record',args:{}}}],[{text:'البيانات تجريبية وتحتاج مراجعة'}]];let toolOutput;
 await runGeminiAgent({...body,context:{...body.context,analysis:{count:3,average:110,stale:true,patientName:'private'}}},{apiKey:'test',fetchImpl:async(url,init)=>{const req=JSON.parse(init.body);const last=req.contents.at(-1).parts[0].functionResponse;if(last?.name==='analyze_demo_record')toolOutput=last.response;return {ok:true,json:async()=>({candidates:[{content:{role:'model',parts:responses.shift()}}]})};}});
 assert.equal(toolOutput.metrics.count,3);assert.equal(toolOutput.metrics.patientName,undefined);assert.equal(toolOutput.forecastStatus,'qualitative-demo-tendency-only');assert.equal(toolOutput.doseStatus,'not-provided');
});
