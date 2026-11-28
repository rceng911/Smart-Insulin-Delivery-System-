import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { runAgent, validateRequest } from './agent.mjs';
import { runGeminiAgent } from './gemini-agent.mjs';

// Smart Care: same-origin web app + AI agent + laboratory ESP32 telemetry.
// An AI key is a server-side Render environment variable, NEVER in the client bundle.
const provider = process.env.AI_PROVIDER === 'gemini' ? 'gemini' : 'openai';
const configured = () => provider === 'gemini'
  ? !!process.env.GEMINI_API_KEY
  : !!(process.env.OPENAI_API_KEY && (process.env.OPENAI_MODEL || 'gpt-4.1-mini'));
const staticDir = resolve(fileURLToPath(new URL('../app/dist/', import.meta.url)));
const allowedOrigin = String(process.env.ALLOWED_ORIGIN || '').replace(/\/$/, '');
const deviceKey = String(process.env.DEVICE_INGEST_KEY || '');
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const rateWindow = new Map();
let globalMinute = Date.now(), globalCount = 0;
let telemetry = null;
const TELEMETRY_MAX_AGE_MS = 20000;
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2','.ico':'image/x-icon','.webp':'image/webp','.ttf':'font/ttf'};

function sameOriginAllowed(req) {
  if (!req.headers.origin) return true; // Expo Go and non-browser clients often omit Origin.
  try {
    const origin = new URL(req.headers.origin).origin;
    const hostName = req.headers.host;
    const own = (req.socket.encrypted ? 'https://' : 'http://') + hostName;
    const forwarded = (req.headers['x-forwarded-proto'] === 'https' ? 'https://' : 'http://') + hostName;
    return origin === own || origin === forwarded || (allowedOrigin && origin === allowedOrigin);
  } catch { return false; }
}
function secureEquals(a,b) {
  if (!a || !b) return false;
  const aa=Buffer.from(a), bb=Buffer.from(b);
  return aa.length===bb.length && timingSafeEqual(aa,bb);
}
function send(res, status, body) {
  res.statusCode=status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.end(JSON.stringify(body));
}
async function readJSON(req,maxBytes=32000) {
  let content='';
  for await (const chunk of req) {
    content += chunk.toString();
    if (Buffer.byteLength(content)>maxBytes) { const err=new Error('too-large');err.status=413;throw err; }
  }
  try {return JSON.parse(content);} catch {const err=new Error('invalid-json');err.status=400;throw err;}
}
function rateAllowed(req) {
  const now=Date.now();
  if (now-globalMinute>60000) {globalMinute=now;globalCount=0;}
  if (++globalCount>20) return false;
  // A bounded public demo endpoint; protect billing with an API usage limit too.
  const key=req.socket.remoteAddress || 'unknown';
  const b=rateWindow.get(key);
  const next= !b || now-b.since>60000 ? {since:now,n:1} : {since:b.since,n:b.n+1};
  rateWindow.set(key,next);
  if (rateWindow.size>1000) rateWindow.clear();
  return next.n<=10;
}
function validTelemetry(data) {
  return data && typeof data==='object' && !Array.isArray(data)
    && Number.isInteger(data.raw_adc) && data.raw_adc>=0 && data.raw_adc<=4095
    && (data.stable_adc===null || (Number.isInteger(data.stable_adc)&&data.stable_adc>=0&&data.stable_adc<=4095))
    && typeof data.stable==='boolean'
    && Number.isInteger(data.solution_slot) && data.solution_slot>=0 && data.solution_slot<=3
    && typeof data.pump_active==='boolean';
}
async function serveFile(req,res,pathname) {
  let path;
  try {path=decodeURIComponent(pathname);} catch{return send(res,400,{error:'invalid-path'});}
  if (path.includes('\0')) return send(res,400,{error:'invalid-path'});
  const root=resolve(staticDir);
  const filePath=resolve(root,'.'+path);
  if (filePath!==root && !filePath.startsWith(root+sep)) return send(res,404,{error:'not-found'});
  try {
    const fsStat=await stat(filePath);
    if (fsStat.isFile()) {
      const bytes=await readFile(filePath);
      res.statusCode=200;
      res.setHeader('Content-Type',mime[extname(filePath)]||'application/octet-stream');
      res.setHeader('Cache-Control',extname(filePath)==='.html'?'no-cache':'public, max-age=120');
      return res.end(req.method==='HEAD'?undefined:bytes);
    }
  } catch {}
  // Expo Router / React Native Web single-page fallback, if built.
  try {
    const html=await readFile(resolve(root,'index.html'));
    res.statusCode=200;
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Cache-Control','no-cache');
    return res.end(req.method==='HEAD'?undefined:html);
  } catch {return send(res,503,{error:'web-build-missing'});}
}

export const server = http.createServer(async (req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('X-Frame-Options','DENY');
  if (!sameOriginAllowed(req)) return send(res,403,{error:'origin-not-allowed'});
  if (req.headers.origin && allowedOrigin && req.headers.origin===allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin',allowedOrigin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Headers','Content-Type,X-Device-Key');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
  }
  if (req.method==='OPTIONS') {res.statusCode=204;return res.end();}
  let pathname;
  try {pathname=new URL(req.url,'http://localhost').pathname;}catch{return send(res,400,{error:'bad-url'});}
  if (req.method==='GET' && pathname==='/health') return send(res,200,{status:'ok',mode:'demo'});
  if (req.method==='GET' && pathname==='/status') return send(res,200,{status:'ok',configured:configured(),provider,mode:'demo',automatic:true});
  if (req.method==='GET' && pathname==='/device/status') {
    const online=!!telemetry && Date.now()-telemetry.received_at<TELEMETRY_MAX_AGE_MS;
    return send(res,200,{online,raw_adc:online?telemetry.raw_adc:null,stable_adc:online?telemetry.stable_adc:null,stable:online?telemetry.stable:false,solution_slot:online?telemetry.solution_slot:0,pump_active:online?telemetry.pump_active:false,updated_at:online?telemetry.received_at:null,source:'lab-ADC-not-glucose'});
  }
  if (req.method==='POST' && pathname==='/device/ingest') {
    if (!deviceKey || deviceKey.length<20) return send(res,503,{error:'device-ingest-not-configured'});
    if (!secureEquals(req.headers['x-device-key'],deviceKey)) return send(res,401,{error:'unauthorized'});
    try {
      const data=await readJSON(req,2048);
      if (!validTelemetry(data)) return send(res,400,{error:'invalid-telemetry'});
      telemetry={...data,received_at:Date.now()};
      return send(res,202,{accepted:true,source:'lab-ADC-not-glucose'});
    } catch (e) {return send(res,e.status||400,{error:e.message});}
  }
  if (req.method==='POST' && pathname==='/chat') {
    if (!configured()) return send(res,503,{error:'not-configured'});
    if (!rateAllowed(req)) return send(res,429,{error:'demo-rate-limit'});
    try {
      const body=await readJSON(req);
      try {validateRequest(body);} catch {return send(res,400,{error:'invalid-request'});}
      const result=provider==='gemini'
        ? await runGeminiAgent(body,{apiKey:process.env.GEMINI_API_KEY,model:process.env.GEMINI_MODEL||'gemini-2.5-flash'})
        : await runAgent(body,{apiKey:process.env.OPENAI_API_KEY,model:process.env.OPENAI_MODEL||'gpt-4.1-mini'});
      return send(res,200,result);
    } catch(e) {
      if (e.status) return send(res,e.status,{error:e.message});
      if (e.message==='provider-quota') return send(res,429,{error:'provider-quota'});
      return send(res,502,{error:'assistant-unavailable'});
    }
  }
  if (pathname==='/chat'||pathname==='/device/ingest'||pathname==='/device/status'||pathname==='/status')return send(res,405,{error:'method-not-allowed'});
  if (req.method==='GET'||req.method==='HEAD')return serveFile(req,res,pathname);
  return send(res,404,{error:'not-found'});
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(port,host,()=>console.log('Smart Care web + AI service ready; no patient data logged.'));
}
