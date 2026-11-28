import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Pressable, StyleSheet, Share, Modal, ScrollView, KeyboardAvoidingView, Platform } from 'react-native';
import { NOTICE, mealDraft, movementDraft, observedTrend, scenarioContext, clinicianSummary, alertReview, localReply } from './assistant/logic';
import { LocalizedText as Text, LocalizedTextInput as TextInput, translate, useLocale } from '../i18n';

const types = { walking: 'مشي', aerobic: 'تمرين هوائي', resistance: 'مقاومة', other: 'حركة أخرى' };
const intensities = { light: 'خفيف', moderate: 'متوسط', intense: 'شديد' };
const stamp = n => new Date(n).toLocaleString('ar-SA');
const DEFAULT_AGENT_BASE = String(process.env.EXPO_PUBLIC_AGENT_BASE_URL || (Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/$/, '');
const id = () => `assistant-${Date.now()}-${Math.random().toString(36).slice(2)}`;
function Button({ label, onPress, disabled, selected }) { return <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled, selected: !!selected }} disabled={disabled} onPress={onPress} style={[s.button, selected && s.selected, disabled && { opacity: .45 }]}><Text style={s.buttonText}>{label}</Text></Pressable>; }
function Input({ label, value, onChangeText, numeric, secret, multiline }) { return <View style={{ marginVertical: 5 }}><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} style={[s.input, multiline&&{minHeight:76,textAlignVertical:'top'}]} value={value} onChangeText={onChangeText} keyboardType={numeric ? 'decimal-pad' : 'default'} secureTextEntry={secret} multiline={multiline} placeholderTextColor="#94a3b8" /></View>; }

function Sheet({ visible, title, onClose, children }) {
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}><KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined} style={s.backdrop}><View style={s.sheet}><View style={s.sheetHeader}><Text style={s.title}>{title}</Text><Button label="إغلاق النافذة" onPress={onClose}/></View><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom:24}}>{children}</ScrollView></View></KeyboardAvoidingView></Modal>;
}
export default function AssistantPanel({ patient, role, section, onNavigate, onSaveEvent, onAcknowledge, onDemoAlert, syncState }) {
  const { language } = useLocale();
  const [now, setNow] = useState(Date.now());
  const [localTab, setTab] = useState(role === 'doctor' ? 'review' : role === 'patient' || role === 'ai' ? 'chat' : 'alerts');
  const tab = section || localTab;
  const navigate = key => { setError(''); setNotice(''); if(onNavigate) onNavigate(key); else setTab(key); };
  const [food, setFood] = useState({ name: '', grams: '', carbsPer100g: '', source: '' });
  const [movement, setMovement] = useState({ type: 'walking', minutes: '', intensity: 'light' });
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [days, setDays] = useState(7);
  const [details, setDetails] = useState(false);
  const [question, setQuestion] = useState('');
  const [mealEstimate, setMealEstimate] = useState({ name: '', grams: '', ingredients: '' });
  const [messages, setMessages] = useState([]);
  const [endpoint, setEndpoint] = useState(`${DEFAULT_AGENT_BASE}/chat`);
  const [remote, setRemote] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectionMessage, setConnectionMessage] = useState('جارٍ فحص جاهزية المساعد…');
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(null);
  const connectionRef = useRef(null);
  const mountedRef = useRef(true);
  const savedDraft = useRef(null);
  const busyRef = useRef(false);
  useEffect(() => { mountedRef.current=true; const timer = setInterval(() => setNow(Date.now()), 1000); if (DEFAULT_AGENT_BASE) checkConnection(); else setConnectionMessage('حدد EXPO_PUBLIC_AGENT_BASE_URL عند تشغيل Expo Go.'); return () => { mountedRef.current=false; clearInterval(timer); requestRef.current?.abort(); connectionRef.current?.abort(); }; }, []);
  const summary = useMemo(() => clinicianSummary(patient, days, now), [patient, days, now]);
  const trend = observedTrend(patient.history, now);
  const context = scenarioContext(patient.assistantEvents, now);
  const escalation = alertReview(patient, now);
  function editFood(key, value) { setFood(prev => ({ ...prev, [key]: value })); setDraft(null); setNotice(''); setError(''); }
  function prepare() { try { setDraft({ ...mealDraft(food), id: id() }); setError(''); setNotice(''); } catch(e) { setDraft(null); setError(e.message); } }
  function saveMeal() {
    if (!draft || savedDraft.current === draft.id) return;
    savedDraft.current = draft.id;
    try { onSaveEvent({ ...draft, timestamp: Date.now(), confirmed: true }); } catch(e) { savedDraft.current=null; setError(e.message); return; }
    setDraft(null); setFood({ name:'',grams:'',carbsPer100g:'',source:'' }); setNotice('تمت إضافة الوجبة إلى السجل المحلي؛ حالة المزامنة ظاهرة أدناه.');
  }
  function saveMovement() {
    try { const event = { ...movementDraft(movement), id: id(), confirmed: true }; onSaveEvent(event); setMovement(prev=>({...prev,minutes:''})); setError(''); setNotice('تم تسجيل النشاط المنفذ الآن.'); } catch(e) { setError(e.message); }
  }
  async function checkConnection() {
    setCheckingConnection(true); setConnectionMessage('جارٍ فحص الاتصال…');
    const controller=new AbortController(); connectionRef.current=controller;
    const timeout=setTimeout(()=>controller.abort(),40000);
    try {
      const url=new URL(endpoint.trim());
      if (url.protocol!=='https:' && !(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname))) throw new Error('استخدم رابط HTTPS.');
      if (!url.pathname.endsWith('/chat')) throw new Error('رابط خدمة المساعد غير مضبوط.');
      url.pathname=url.pathname.replace(/\/chat$/,'/status');
      const res=await fetch(url.toString(),{signal:controller.signal});
      if(res.status===401) throw new Error('الخادم يتطلب تسجيل دخول.');
      if(!res.ok) throw new Error('الخادم لم يقبل الاتصال. راجع الرابط وإعدادات المتصفح.');
      const data=await res.json();
      setConnectionMessage(data.configured ? `اتصلنا بخادم ${data.provider || 'AI'}، والمفتاح مضبوط. جرّب إرسال سؤال.` : 'الخادم يعمل، لكن مفتاح OPENAI_API_KEY أو اسم النموذج غير مضبوط في Render.');
    } catch(e) {setConnectionMessage(e.name==='AbortError'?'انتهت مهلة الاتصال. حاول مجددًا إذا كان الخادم يبدأ التشغيل.':e.message);}
    finally {clearTimeout(timeout);setCheckingConnection(false);}
  }
  async function ask(messageOverride) {
    const q = String(messageOverride ?? question).trim(); if (!q || busyRef.current) return;
    busyRef.current=true;
    setBusy(true); setError('');
    let timer;
    try {
      let answer; let actions=[]; let actualProvider='محلي';
      if (!remote) answer = localReply(q, patient, now, language);
      else {
        const url = new URL(endpoint.trim());
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) throw new Error('استخدم رابط HTTPS للخادم.');
        if (!DEFAULT_AGENT_BASE) throw new Error('عنوان خدمة المساعد غير مضبوط. حدد EXPO_PUBLIC_AGENT_BASE_URL لنسخة الجوال.');
        const controller = new AbortController(); requestRef.current = controller;
        timer = setTimeout(()=>controller.abort(),45000);
        // Share only a bounded demo timeline: no patient names, IDs, locations, or dose records.
        const readings = (patient.history || []).filter(r => Number.isFinite(r?.value) && Number.isFinite(r?.timestamp) && r.timestamp <= now).sort((a,b) => a.timestamp-b.timestamp).slice(-12).map(r => ({ minutesAgo: Math.max(0,Math.round((now-r.timestamp)/60000)), glucose: r.value }));
        const events = (patient.assistantEvents || []).filter(e => Number.isFinite(e?.timestamp) && e.timestamp <= now && e.timestamp >= now-24*60*60*1000).sort((a,b) => a.timestamp-b.timestamp).slice(-12).map(e => e.kind === 'meal' ? ({ type:'meal', minutesAgo:Math.max(0,Math.round((now-e.timestamp)/60000)), food:String(e.name||'').slice(0,100), grams:Number.isFinite(e.grams)?e.grams:null, carbs:Number.isFinite(e.carbs)?e.carbs:null }) : e.kind === 'movement' ? ({ type:'activity', minutesAgo:Math.max(0,Math.round((now-e.timestamp)/60000)), activity:String(e.type||'activity').slice(0,40), minutes:Number.isFinite(e.minutes)?e.minutes:null }) : null).filter(Boolean);
        const response = await fetch(url.toString(), { method:'POST', signal:controller.signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify({message:q,context:{mode:'demo',language,summary:summary.text,trend:trend.label,scenario:context.label,alert:escalation.label,records:{readings,events},analysis:{count:summary.count,average:summary.average,mealCount:summary.mealCount,movementCount:summary.movementCount,gaps:summary.gaps,stale:summary.stale,delta:trend.delta}}}) });
        if (!response.ok) {
          let detail = '';
          try { detail = (await response.json()).error || ''; } catch (_) {}
          if (response.status === 401) throw new Error('لا تملك صلاحية الاتصال بهذا الخادم.');
          if (response.status === 503) throw new Error('أضف OPENAI_API_KEY في Environment داخل Render وتأكد من تفعيل الحساب والفوترة.');
          if (response.status === 429) throw new Error('تم تجاوز حد طلبات العرض. انتظر دقيقة وأعد المحاولة.');
          if (detail === 'provider-quota') throw new Error('مزود الذكاء الاصطناعي رفض الطلب بسبب الحصة أو الفوترة.');
          if (detail === 'provider-auth') throw new Error('مزود الذكاء الاصطناعي رفض مفتاح API. تأكد من المفتاح داخل Render.');
          throw new Error(`تعذر رد الوكيل (${response.status}). افتح اختبار الاتصال من الإعدادات.`);
        }
        const data = await response.json();
        if (typeof data.reply !== 'string') throw new Error('استجابة الخادم غير صالحة.');
        answer = data.reply;
        actions=Array.isArray(data.actions)?data.actions.filter(a=>a.kind==='meal').slice(0,1):[];
        actualProvider=data.provider==='gemini'?'نموذج جوجل':'نموذج لغوي عبر الخادم';
      }
      if(!mountedRef.current) return;
      setMessages(prev=>[...prev,{id:id(),question:q,answer,actions,provider:remote?actualProvider:'مساعد محلي بقواعد'}].slice(-8)); setQuestion('');
    } catch(e) { setError(e.name === 'AbortError' ? 'انتهت مهلة الرد؛ التسجيل والتنبيهات المحلية ما زالت تعمل.' : e.message); }
    finally { clearTimeout(timer); requestRef.current=null; busyRef.current=false; setBusy(false); }
  }
  function requestMealEstimate() {
    const name = mealEstimate.name.trim();
    const grams = String(mealEstimate.grams).trim();
    const ingredients = mealEstimate.ingredients.trim();
    if (!name || !grams || !ingredients) {
      setError(language === 'en' ? 'Enter the meal name, serving weight, and ingredients.' : 'أدخل اسم الوجبة ووزن الحصة والمكونات.');
      return;
    }
    if (!remote) {
      setError(language === 'en' ? 'Enable the server AI in Assistant settings to estimate a meal.' : 'فعّل الوكيل الذكي عبر الخادم من إعدادات المساعد لتقدير الوجبة.');
      return;
    }
    const prompt = language === 'en'
      ? `Estimate the carbohydrates in this meal for a prototype demo. Meal: ${name}. Serving weight: ${grams} g. Ingredients: ${ingredients}. Give an approximate range, explain assumptions briefly, and say which details could change the estimate. Do not give treatment or insulin advice.`
      : `قدّر كمية الكربوهيدرات في هذه الوجبة لأغراض عرض النموذج الأولي. الوجبة: ${name}. وزن الحصة: ${grams} غرام. المكونات: ${ingredients}. أعطني نطاقًا تقريبيًا، واشرح الافتراضات باختصار وما التفاصيل التي قد تغيّر التقدير. لا تقدم نصيحة علاجية أو جرعات إنسولين.`;
    setError('');
    ask(prompt);
  }
  return <View style={s.card}>
    <Text style={s.eyebrow}>مساعد المشروع • {remote?'نموذج لغوي':'محلي'}</Text>
    <Text style={s.heading}>{{chat:'✦ مساعدك الذكي',meal:'وجباتي والكربوهيدرات',movement:'نشاطي وحركتي',trend:'الاتجاه وسياق اليوم',alerts:'مركز التنبيهات',review:'ملخص مراجعة الطبيب'}[tab]}</Text>
    <Text style={s.note}>{NOTICE}</Text>
    {!section && <View style={s.row}>
      {(role==='patient' ? [['meal','الوجبات'],['movement','الحركة'],['trend','الاتجاه'],['alerts','التنبيهات'],['chat','المساعد']] : role==='doctor' ? [['review','ملخص الطبيب'],['trend','الاتجاه'],['alerts','التنبيهات'],['chat','المساعد']] : [['alerts','التنبيهات'],['trend','الاتجاه']]).map(([key,label])=><Button key={key} label={label} selected={tab===key} onPress={()=>{setTab(key);setError('');setNotice('');}} />)}
    </View>}
    {tab==='meal' && <View>
      <Text style={s.text}>سجّل ما أكلته بالفعل. أدخل القيم من ملصق غذائي أو مرجع محدد، ثم راجع المسودة.</Text>
      <Input label="اسم الوجبة" value={food.name} onChangeText={v=>editFood('name',v)} />
      <Input label="وزن الحصة بالغرام" numeric value={food.grams} onChangeText={v=>editFood('grams',v)} />
      <Input label="الكربوهيدرات لكل 100 غرام" numeric value={food.carbsPer100g} onChangeText={v=>editFood('carbsPer100g',v)} />
      <Input label="مصدر القيمة: الملصق أو اسم المرجع" value={food.source} onChangeText={v=>editFood('source',v)} />
      <Button label="حساب ومراجعة الوجبة" onPress={prepare} />
      {(patient.assistantEvents||[]).filter(e=>e.kind==='meal').slice(0,4).map(e=><Text key={e.id} style={s.text}>{e.name} — {e.carbs} غ كارب — {stamp(e.timestamp)}</Text>)}
    </View>}
    {tab==='movement' && <View><Text style={s.text}>تسجيل يدوي للنشاط المنفذ؛ لا توجد قراءة تلقائية للخطوات أو الساعة حتى الآن.</Text><View style={s.row}>{Object.entries(types).map(([key,label])=><Button key={key} label={label} selected={movement.type===key} onPress={()=>setMovement({...movement,type:key})} />)}</View><View style={s.row}>{Object.entries(intensities).map(([key,label])=><Button key={key} label={label} selected={movement.intensity===key} onPress={()=>setMovement({...movement,intensity:key})} />)}</View><Input label="مدة النشاط بالدقائق" numeric value={movement.minutes} onChangeText={minutes=>setMovement({...movement,minutes})}/><Button label="حفظ النشاط المنفذ الآن" onPress={saveMovement}/></View>}
    {tab==='trend' && <View><Text style={s.metric}>{trend.label}</Text><Text style={s.text}>الاتجاه المرصود من آخر 30 دقيقة، وليس توقعًا مستقبليًا.</Text><View style={s.box}><Text style={s.title}>{context.label}</Text><Text style={s.text}>خلال ساعتين: {Math.round(context.carbs*10)/10} غ كارب مسجل · {context.minutes} دقيقة نشاط</Text><Text style={s.note}>{context.message}</Text></View><Text style={s.text}>التوقع الطبي: غير مفعّل. تسجيل الأكل والحركة يجهّز البيانات لمرحلة التحقق من نموذج التوقع.</Text></View>}
    {tab==='alerts' && <View><Text style={s.metric}>{escalation.label}</Text>{escalation.remaining!==null && <Text style={s.text}>المهلة التجريبية المتبقية: {escalation.remaining} ثانية</Text>}<Text style={s.note}>{escalation.delivery}</Text><Text style={s.text}>تنبيه المستخدم ← انتظار الإقرار ← تسجيل التصعيد في واجهة المتابعة. الإقرار يعني استلام التنبيه، ولا يثبت زوال الحالة.</Text><Text style={s.note}>التصعيد الحالي أثناء فتح التطبيق. تشغيله بعد إغلاقه يحتاج خدمة خلفية دائمة وقناة إشعارات.</Text>{role==='patient'&&<View style={s.row}><Button label="وصلني التنبيه" disabled={escalation.stage==='quiet'} onPress={onAcknowledge}/><Button label="اختبار تنبيه تجريبي" onPress={onDemoAlert}/></View>}</View>}
    {tab==='review' && <View><View style={s.row}>{[1,7,14].map(d=><Button key={d} label={`${d} أيام`} selected={days===d} onPress={()=>setDays(d)}/>)}</View>{summary.lines.slice(1).map((line,i)=><Text key={i} style={s.text}>{line}</Text>)}<View style={s.row}><Button label={details?'إخفاء الأدلة':'عرض سجل الأدلة'} onPress={()=>setDetails(!details)}/><Button label="مشاركة ملخص المراجعة" onPress={()=>Share.share({title:'ملخص تجريبي للمراجعة',message:summary.text}).catch(()=>setError('تعذرت المشاركة.'))}/></View>{details&&summary.evidence.slice(0,30).map((e,i)=><Text key={`${e.id}-${i}`} style={s.evidence}>{stamp(e.timestamp)} · {e.kind} · {e.detail} · {e.id}</Text>)}{details&&<Text style={s.note}>عرض أحدث 30 دليلًا من {summary.evidence.length}. الملخص يحسب جميع بيانات الفترة المتاحة.</Text>}</View>}
    {tab==='chat' && <View>
      <View style={s.box}><Text style={s.title}>كيف أقدر أساعدك اليوم؟</Text><Text style={s.text}>راجع وجبتك، افهم التنبيه، أو اطلب ملخصًا من سجل التطبيق.</Text><Text style={s.note}>{remote ? 'AI Agent يتصل تلقائيًا بـRender عند فتح المساعد' : 'مساعد محلي يعمل بقواعد دون إنترنت'}</Text></View>
      {role==='patient' && <View style={s.box}>
        <Text style={s.title}>{language==='en'?'AI meal carbohydrate estimate':'تقدير كربوهيدرات الوجبة بالذكاء الاصطناعي'}</Text>
        <Text style={s.note}>{language==='en'?'Enter the dish, serving weight, and ingredients. The assistant will estimate a range and can consider recent demo readings, meals, and activity.':'أدخل اسم الطبق ووزن الحصة والمكونات. يعطي المساعد نطاقًا تقريبيًا ويمكنه مراجعة قراءات وسجلات الأكل والنشاط التجريبية الأخيرة.'}</Text>
        <Input label={language==='en'?'Meal or dish':'اسم الوجبة أو الطبق'} value={mealEstimate.name} onChangeText={name=>setMealEstimate(prev=>({...prev,name}))}/>
        <Input label={language==='en'?'Serving weight in grams':'وزن الحصة بالغرام'} numeric value={mealEstimate.grams} onChangeText={grams=>setMealEstimate(prev=>({...prev,grams}))}/>
        <Input label={language==='en'?'Ingredients and proportions':'المكونات وكمياتها'} value={mealEstimate.ingredients} onChangeText={ingredients=>setMealEstimate(prev=>({...prev,ingredients}))} multiline/>
        <Button label={language==='en'?'Estimate with AI':'قدّرها بالذكاء الاصطناعي'} onPress={requestMealEstimate} disabled={busy}/>
        <Text style={s.note}>{language==='en'?'Prototype estimate only. Check the food label or recipe; do not use it to make treatment or dose decisions.':'تقدير تجريبي فقط. راجع الملصق الغذائي أو الوصفة، ولا تستخدمه لاتخاذ قرار علاجي أو تحديد جرعة.'}</Text>
      </View>}
      <View style={s.row}>{['كيف أحسب كربوهيدرات وجبتي؟','كيف تتوقع اتجاه السكر من سجلي؟','اشرح آخر تنبيه','لخص السجل للطبيب'].map(q=><Button key={q} label={q} onPress={()=>setQuestion(q)} disabled={busy}/>)}</View>
      {messages.map(m=><View key={m.id}><View style={s.questionBubble}><Text style={s.title}>{m.question}</Text></View><View style={s.box}><Text style={s.note}>{m.provider}</Text><Text selectable style={s.text}>{m.answer}</Text>{role==='patient'&&(m.actions||[]).map((action,i)=><Button key={i} label="مراجعة الوجبة المقترحة" onPress={()=>{try{const value=mealDraft(action);setFood({name:value.name,grams:String(value.grams),carbsPer100g:String(value.carbsPer100g),source:value.source});setDraft({...value,id:id()});navigate('meal');}catch(e){setError(e.message);}}}/>)}<View style={s.row}>{role==='patient'&&<Button label="فتح تسجيل الوجبة" onPress={()=>navigate('meal')}/>}<Button label={role==='doctor'?'عرض الملخص والأدلة':role==='ai'?'العودة للمساعد':'عرض التنبيهات'} onPress={()=>navigate(role==='doctor'?'review':role==='ai'?'chat':'alerts')}/></View></View></View>)}
      <Input label="اكتب سؤالك للمساعد" value={question} onChangeText={setQuestion}/>
      <Button label={busy?'جارٍ الرد…':remote?'إرسال للوكيل الذكي':'إرسال للمساعد المحلي'} disabled={busy||!question.trim()} onPress={ask}/>
      <Button label="إعدادات المساعد" onPress={()=>setSettingsOpen(true)} disabled={busy}/>
    </View>}
    <Sheet visible={!!draft} title="مراجعة الوجبة قبل الحفظ" onClose={()=>setDraft(null)}>{draft&&<View><Text style={s.metric}>{draft.carbs} غ كربوهيدرات</Text><Text style={s.text}>{draft.name} • {draft.grams} غ</Text><Text style={s.note}>المصدر: {draft.source}</Text><Text style={s.text}>سيُحفظ وقت الوجبة عند تأكيدك. لا يُصدر الحفظ أمر ضخ.</Text><Button label="تأكيد: أكلت الوجبة الآن وحفظها" onPress={saveMeal}/><Button label="رجوع لتعديل الوجبة" onPress={()=>setDraft(null)}/></View>}</Sheet>
    <Sheet visible={settingsOpen} title="إعدادات المساعد" onClose={()=>setSettingsOpen(false)}>
      <Text style={s.text}>المساعد الذكي يتصل تلقائيًا بخدمة Render. فعّل OPENAI_API_KEY في Environment مرة واحدة؛ لا حاجة لإدخال أي رمز داخل التطبيق.</Text><View style={s.row}><Button label="مساعد محلي" selected={!remote} onPress={()=>setRemote(false)}/><Button label="وكيل ذكي عبر الخادم" selected={remote} onPress={()=>setRemote(true)}/></View>
      {remote&&<View><Text style={s.note}>الخادم: {DEFAULT_AGENT_BASE || 'غير مضبوط لنسخة الجوال'}</Text><Text style={s.note}>تُرسل رسالتك وسجلات العرض المحدودة إلى خادم Render ومزود النموذج. لا تُرسل بيانات مرضى حقيقية. مفتاح النموذج محفوظ في الخادم فقط.</Text></View>}
      {remote&&<><Button label={checkingConnection?'جارٍ الفحص…':'اختبار اتصال الخادم'} onPress={checkConnection} disabled={checkingConnection}/><Text style={s.note}>{connectionMessage}</Text></>}
      <Button label="إغلاق الإعدادات" onPress={()=>setSettingsOpen(false)}/>
    </Sheet>
    {!!error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}{!!notice&&<Text style={s.success}>{notice}</Text>}
    <Text style={s.note}>المزامنة: {syncState==='online'?'متصل بالخدمة الحالية':syncState==='offline'?'غير متصل؛ الحفظ السحابي غير مؤكد':'جارٍ التحقق'} · {remote?'اتصال النموذج حسب الطلب':'قواعد محلية'}</Text>
  </View>;
}
const s=StyleSheet.create({backdrop:{flex:1,backgroundColor:"rgba(2,6,23,.75)",justifyContent:"flex-end"},sheet:{backgroundColor:"#102035",borderTopLeftRadius:28,borderTopRightRadius:28,padding:20,paddingBottom:28,maxHeight:"88%",borderWidth:1,borderColor:"#294963",width:"100%",maxWidth:700,alignSelf:"center"},sheetHeader:{flexDirection:"row-reverse",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:10},questionBubble:{backgroundColor:"#12405b",padding:15,borderRadius:18,marginTop:15,marginLeft:25},card:{backgroundColor:'#101f32',borderColor:'#2dd4bf',borderWidth:1,borderRadius:24,padding:20,marginVertical:12},eyebrow:{color:'#5eead4',fontSize:11,letterSpacing:1.5,textAlign:'right'},heading:{color:'#f8fafc',fontSize:24,fontWeight:'800',textAlign:'right',marginVertical:10},title:{color:'#e2e8f0',fontSize:16,fontWeight:'700',textAlign:'right'},label:{color:'#cbd5e1',textAlign:'right',marginBottom:5},text:{color:'#e2e8f0',fontSize:15,lineHeight:25,textAlign:'right',marginVertical:5},note:{color:'#a7b7ca',fontSize:12,lineHeight:21,textAlign:'right',marginVertical:6},row:{flexDirection:'row-reverse',flexWrap:'wrap',gap:8,marginVertical:9},input:{backgroundColor:'#091424',color:'#f8fafc',padding:13,borderWidth:1,borderColor:'#405269',borderRadius:12,textAlign:'right'},button:{backgroundColor:'#263b53',paddingVertical:12,paddingHorizontal:14,borderRadius:12,marginVertical:3},selected:{backgroundColor:'#0f766e'},buttonText:{color:'#f8fafc',fontWeight:'700',textAlign:'center'},box:{backgroundColor:'#172c43',padding:14,borderRadius:14,marginVertical:10},metric:{color:'#5eead4',fontSize:21,fontWeight:'800',textAlign:'right',marginVertical:12},error:{color:'#fda4af',textAlign:'right',marginVertical:10},success:{color:'#86efac',textAlign:'right',marginVertical:10},evidence:{color:'#cbd5e1',fontSize:12,lineHeight:22,textAlign:'right',marginVertical:5}});
