import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
test('Automatic AI status and same-origin API respond without frontend token',async()=>{
  const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
  const child=spawn(process.execPath,['server.mjs'],{cwd:import.meta.dirname,env:{...process.env,HOST:'127.0.0.1',PORT:String(port),AI_PROVIDER:'openai',OPENAI_API_KEY:'',DEVICE_INGEST_KEY:'012345678901234567890123456789'},stdio:['ignore','pipe','pipe']});
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('startup-timeout')),5000);child.stdout.once('data',()=>{clearTimeout(timer);resolve();});child.once('error',reject);});
    const base=`http://127.0.0.1:${port}`;
    const status=await fetch(base+'/status'); assert.equal(status.status,200);assert.equal((await status.json()).configured,false);
    const chat=await fetch(base+'/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'test',context:{mode:'demo',summary:'x',trend:'x',scenario:'x',alert:'x'}})});assert.equal(chat.status,503);
    const d=await fetch(base+'/device/status');assert.equal((await d.json()).online,false);
    const body={raw_adc:1700,stable_adc:1690,stable:true,solution_slot:2,pump_active:false};
    assert.equal((await fetch(base+'/device/ingest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).status,401);
    const ingest=await fetch(base+'/device/ingest',{method:'POST',headers:{'Content-Type':'application/json','X-Device-Key':'012345678901234567890123456789'},body:JSON.stringify(body)});assert.equal(ingest.status,202);
    const after=await(await fetch(base+'/device/status')).json();assert.equal(after.online,true);assert.equal(after.raw_adc,1700);assert.equal(after.source,'lab-ADC-not-glucose');
    assert.equal((await fetch(base+'/status',{headers:{Origin:'https://evil.invalid'}})).status,403);
  }finally{child.kill();}
});
