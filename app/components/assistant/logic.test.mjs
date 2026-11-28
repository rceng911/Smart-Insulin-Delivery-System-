import test from 'node:test';
import assert from 'node:assert/strict';
import { mealDraft, movementDraft, appendEvent, observedTrend, clinicianSummary, scenarioContext, alertReview, parseNumber, MINUTE, DAY } from './logic.js';
const now=20*DAY;
test('Arabic numbers, portion math and explicit source',()=>{
  assert.equal(parseNumber('١٥٠'),150);
  assert.equal(mealDraft({name:'مثال',grams:'١٥٠',carbsPer100g:'٢٠',source:'قيمة اختبار'},now).carbs,30);
  for(const grams of ['',-1,Infinity]) assert.throws(()=>mealDraft({name:'x',grams,carbsPer100g:20,source:'test'},now));
  assert.throws(()=>mealDraft({name:'x',grams:100,carbsPer100g:120,source:'test'},now));
  assert.throws(()=>mealDraft({name:'x',grams:100,carbsPer100g:20,source:''},now));
});
test('activity validation and duplicate event writes',()=>{
  assert.throws(()=>movementDraft({type:'walking',minutes:-1,intensity:'light'}));
  const e={...movementDraft({type:'walking',minutes:20,intensity:'light'},now),id:'e1'};
  const events=appendEvent([],e);assert.equal(appendEvent(events,e),events);
});
test('trend rejects stale, future and too-close readings',()=>{
  assert.equal(observedTrend([{id:'1',timestamp:now-40*MINUTE,value:100}],now).status,'unavailable');
  assert.equal(observedTrend([{id:'1',timestamp:now-2*MINUTE,value:100},{id:'2',timestamp:now,value:150}],now).status,'unavailable');
  assert.equal(observedTrend([{id:'1',timestamp:now-10*MINUTE,value:100},{id:'2',timestamp:now+MINUTE,value:150}],now).status,'unavailable');
});
test('trend uses timestamps rather than incoming ordering',()=>{
  const result=observedTrend([{id:'2',timestamp:now,value:150},{id:'1',timestamp:now-10*MINUTE,value:100}],now);
  assert.equal(result.delta,50); assert.deepEqual(result.evidence,['1','2']);
});
test('summary excludes future, invalid and duplicate readings; counts samples not time',()=>{
  const rows=[{id:'a',timestamp:now-MINUTE,value:60},{id:'b',timestamp:now,value:150},{id:'c',timestamp:now-2*MINUTE,value:200}];
  const s=clinicianSummary({history:[...rows,rows[0],{id:'future',timestamp:now+1,value:100},{id:'bad',timestamp:now,value:NaN}]},7,now);
  assert.equal(s.count,3);assert.equal(s.low,1);assert.equal(s.high,1);assert.equal(s.sampleRangePercent,33);assert.equal(s.average,136.7);
  assert.match(s.text,/ليست نسبة الوقت/);
});
test('empty summary does not manufacture a current reading or a good status',()=>{
  const s=clinicianSummary({glucose:123,history:[]},7,now);
  assert.equal(s.count,0);assert.equal(s.average,null);assert.equal(s.sampleRangePercent,null);assert.equal(s.stale,true);
});
test('window boundaries, gaps and event totals',()=>{
  const s=clinicianSummary({history:[{id:'a',timestamp:now-20*MINUTE,value:100},{id:'b',timestamp:now,value:110},{id:'old',timestamp:now-2*DAY,value:200}],assistantEvents:[{id:'m',kind:'meal',timestamp:now,carbs:30},{id:'a',kind:'movement',timestamp:now,minutes:20}]},1,now);
  assert.equal(s.count,2);assert.equal(s.gaps,1);assert.equal(s.mealCount,1);assert.equal(s.movementCount,1);
});
test('context excludes old/future events and never produces a personal forecast',()=>{
  const s=scenarioContext([{id:'m',kind:'meal',timestamp:now,carbs:30},{id:'a',kind:'movement',timestamp:now,minutes:20},{id:'f',kind:'meal',timestamp:now+1,carbs:200}],now);
  assert.equal(s.carbs,30);assert.equal(s.minutes,20);assert.equal(s.predictedGlucose,null);assert.match(s.label,/غير محسوم/);
});
test('acknowledged alerts stop countdown; old escalation does not hide a new alert',()=>{
  const alert={id:'a',timestamp:now-10000,severity:'critical',resolved:false};
  assert.equal(alertReview({alerts:[alert],automation:{noResponseEscalatedAt:now-20000}},now).stage,'waiting');
  assert.equal(alertReview({alerts:[alert]},now).remaining,20);
  assert.equal(alertReview({alerts:[alert],automation:{noResponseEscalatedAt:now}},now).stage,'escalated');
  assert.equal(alertReview({alerts:[{...alert,resolved:true}]},now).stage,'quiet');
});
