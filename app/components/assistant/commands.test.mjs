import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeEvent } from './commands.js';
const actor={role:'patient',patientId:'p1'};
const meal={id:'e1',kind:'meal',confirmed:true,name:'وجبة',grams:150,carbsPer100g:20,carbs:30,source:'ملصق',timestamp:100};
test('writes require ownership and reject privileged commands',()=>{
 assert.throws(()=>authorizeEvent({role:'doctor'},'p1',meal));
 assert.throws(()=>authorizeEvent(actor,'p2',meal));
 assert.throws(()=>authorizeEvent(actor,'p1',{...meal,kind:'pump'}));
 assert.throws(()=>authorizeEvent(actor,'p1',{...meal,confirmed:false}));
});
test('confirmed meal is validated again at the write boundary',()=>{
 assert.equal(authorizeEvent(actor,'p1',meal).carbs,30);
 assert.throws(()=>authorizeEvent(actor,'p1',{...meal,carbs:40}));
 assert.throws(()=>authorizeEvent(actor,'p1',{...meal,grams:NaN}));
});
