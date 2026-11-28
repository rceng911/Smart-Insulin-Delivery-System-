export const MINUTE = 60000;
export const DAY = 24 * 60 * MINUTE;
export const NOTICE = 'نموذج هندسي: البيانات والتوقعات تجريبية، وليست قياسات أو قرارات طبية.';
const list = v => Array.isArray(v) ? v : [];
const valid = n => typeof n === 'number' && Number.isFinite(n);
export function parseNumber(v) {
  const text = String(v ?? '').trim().replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/٫/g, '.');
  return text ? Number(text) : NaN;
}
export function mealDraft({ name, grams, carbsPer100g, source }, now = Date.now()) {
  grams = parseNumber(grams); carbsPer100g = parseNumber(carbsPer100g);
  if (!name?.trim() || !source?.trim()) throw new Error('أدخل اسم الوجبة ومصدر القيمة الغذائية.');
  if (!valid(grams) || grams <= 0 || grams > 10000 || !valid(carbsPer100g) || carbsPer100g < 0 || carbsPer100g > 100) {
    throw new Error('راجع الوزن والكربوهيدرات لكل 100 غرام؛ القيم الفارغة أو السالبة غير مقبولة.');
  }
  return { kind: 'meal', name: name.trim(), grams, carbsPer100g, source: source.trim(), carbs: Math.round(grams * carbsPer100g) / 100, timestamp: now, mode: 'demo' };
}
export function movementDraft({ type, minutes, intensity }, now = Date.now()) {
  minutes = parseNumber(minutes);
  if (!['walking', 'aerobic', 'resistance', 'other'].includes(type) || !['light', 'moderate', 'intense'].includes(intensity) || !valid(minutes) || minutes < 1 || minutes > 600) {
    throw new Error('اختر نوع النشاط وشدته ومدة من 1 إلى 600 دقيقة.');
  }
  return { kind: 'movement', type, minutes, intensity, timestamp: now, mode: 'demo' };
}
export function appendEvent(events, event) {
  if (!event?.id || !valid(event.timestamp)) throw new Error('حدث غير صالح.');
  if (list(events).some(e => e.id === event.id)) return events;
  return [event, ...list(events)].sort((a, b) => b.timestamp - a.timestamp).slice(0, 1000);
}
export function cleanReadings(history, now = Date.now(), since = now - 7 * DAY) {
  const seen = new Set();
  return list(history).filter(r => {
    if (!valid(r.value) || r.value <= 0 || !valid(r.timestamp) || r.timestamp > now || r.timestamp < since) return false;
    const key = String(r.id || `${r.timestamp}:${r.value}`);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).sort((a, b) => a.timestamp - b.timestamp);
}
export function observedTrend(history, now = Date.now()) {
  const rows = cleanReadings(history, now, now - 30 * MINUTE);
  const latest = rows.at(-1);
  if (!latest || now - latest.timestamp > 10 * MINUTE) return { label: 'بيانات حديثة غير كافية', status: 'unavailable', evidence: [] };
  const first = rows.find(r => latest.timestamp - r.timestamp >= 5 * MINUTE);
  if (!first) return { label: 'يلزم قياسان يفصل بينهما 5 دقائق على الأقل', status: 'unavailable', evidence: [latest.id] };
  const delta = latest.value - first.value;
  return { label: delta > 0 ? 'صاعد في السجل التجريبي' : delta < 0 ? 'هابط في السجل التجريبي' : 'ثابت في السجل التجريبي', status: 'observed', delta, evidence: [first.id, latest.id] };
}
export function scenarioContext(events, now = Date.now()) {
  const recent = list(events).filter(e => valid(e.timestamp) && e.timestamp <= now && e.timestamp >= now - 2 * 60 * MINUTE);
  const meals = recent.filter(e => e.kind === 'meal');
  const movement = recent.filter(e => e.kind === 'movement');
  return {
    label: meals.length && movement.length ? 'وجبة ونشاط: اتجاه غير محسوم' : meals.length ? 'سيناريو وجبة مسجلة' : movement.length ? 'سيناريو نشاط مسجل' : 'لا توجد وجبة أو حركة مسجلة خلال ساعتين',
    forecastStatus: 'not_validated', predictedGlucose: null,
    message: 'لا يمكن استنتاج اتجاه السكر الشخصي من الأكل والحركة وحدهما. الاتجاه المعروض وصف للقراءات الماضية؛ التوقع المستقبلي يحتاج نموذجًا متحققًا منه وCGM حقيقيًا.',
    carbs: meals.reduce((sum, e) => sum + (valid(e.carbs) ? e.carbs : 0), 0),
    minutes: movement.reduce((sum, e) => sum + (valid(e.minutes) ? e.minutes : 0), 0),
    evidence: recent.map(e => e.id),
  };
}
export function alertReview(patient, now = Date.now(), timeoutMs = 30000) {
  const alerts = list(patient.alerts).filter(a => a.severity === 'critical' && !a.resolved && valid(a.timestamp) && a.timestamp <= now).sort((a,b) => b.timestamp-a.timestamp);
  if (!alerts.length) return { stage: 'quiet', label: 'لا يوجد تنبيه حرج مفتوح في السجل', remaining: null, delivery: 'غير مؤكد' };
  const alert = alerts[0];
  const escalated = Number(patient.automation?.noResponseEscalatedAt || 0) >= alert.timestamp;
  return { stage: escalated ? 'escalated' : 'waiting', label: escalated ? 'سُجل تصعيد داخل التطبيق' : 'بانتظار إقرار المستخدم', remaining: Math.max(0, Math.ceil((alert.timestamp + timeoutMs - now) / 1000)), alertId: alert.id, delivery: 'لا يوجد تأكيد وصول لجهة إسعاف خارجية' };
}
export function clinicianSummary(patient, days = 7, now = Date.now()) {
  if (![1, 7, 14].includes(days)) throw new Error('فترة غير مدعومة');
  const start = now - days * DAY;
  const rows = cleanReadings(patient.history, now, start);
  const events = list(patient.assistantEvents).filter(e => valid(e.timestamp) && e.timestamp >= start && e.timestamp <= now);
  const alerts = list(patient.alerts).filter(e => valid(e.timestamp) && e.timestamp >= start && e.timestamp <= now);
  const sum = rows.reduce((n,r) => n+r.value,0);
  const meals = events.filter(e => e.kind === 'meal');
  const movement = events.filter(e => e.kind === 'movement');
  const sources = [...new Set(rows.map(r => r.source === 'esp32' ? 'ESP32/TDS تجريبي' : 'بيانات محاكاة/إدخال غير موثّق'))];
  const gaps = rows.slice(1).filter((r,i) => r.timestamp - rows[i].timestamp > 15 * MINUTE).length;
  const last = rows.at(-1);
  const stale = !last || now-last.timestamp > 10 * MINUTE;
  const average = rows.length ? Math.round(sum/rows.length*10)/10 : null;
  const low = rows.filter(r => r.value < 70).length;
  const high = rows.filter(r => r.value > 180).length;
  const sampleRangePercent = rows.length ? Math.round((rows.length-low-high)/rows.length*100) : null;
  const lines = [NOTICE, `ملخص مراجعة آلي — آخر ${days} أيام`,
    `القراءات المتاحة: ${rows.length} | المتوسط التجريبي: ${average ?? 'غير متاح'}`,
    `أقل من 70: ${low} قراءة | أعلى من 180: ${high} قراءة (حدود عرض تجريبية)`,
    `نسبة العينات بين 70 و180: ${sampleRangePercent == null ? 'غير متاحة' : sampleRangePercent+'%'}؛ ليست نسبة الوقت داخل النطاق.`,
    `الوجبات المسجلة: ${meals.length} | مجموع الكربوهيدرات المسجلة: ${Math.round(meals.reduce((n,e)=>n+(valid(e.carbs)?e.carbs:0),0)*10)/10} غ`,
    `النشاط المسجل: ${movement.length} أحداث / ${movement.reduce((n,e)=>n+(valid(e.minutes)?e.minutes:0),0)} دقيقة`,
    `تنبيهات الفترة: ${alerts.length} | غير مقرّ بها: ${alerts.filter(a=>!a.resolved).length}`,
    `جودة البيانات: ${stale ? 'آخر قراءة قديمة أو مفقودة' : 'توجد قراءة حديثة'}؛ ${gaps} فجوات تتجاوز 15 دقيقة.`,
    `مصدر القراءات: ${sources.join('، ') || 'لا توجد بيانات'}.`,
    'للمراجعة: تحقق من اكتمال التسجيل وتوقيت الوجبات والنشاط؛ التزامن لا يثبت سبب تغير القراءة.',
    'لا يتضمن هذا الملخص تشخيصًا أو تعديل جرعة. عدم تسجيل وجبة أو نشاط لا يعني عدم حدوثهما.'];
  return { days, start, end: now, count: rows.length, average, low, high, sampleRangePercent, gaps, stale, mealCount: meals.length, movementCount: movement.length, lines, text: lines.join('\n'), evidence: [...rows.map(r=>({id:r.id, timestamp:r.timestamp, kind:'reading', detail:String(r.value)})), ...events.map(e=>({id:e.id,timestamp:e.timestamp,kind:e.kind,detail:e.kind==='meal'?`${e.name}: ${e.carbs} غ كارب`: `${e.type}: ${e.minutes} دقيقة`})), ...alerts.map(a=>({id:a.id,timestamp:a.timestamp,kind:'alert',detail:a.title}))].sort((a,b)=>b.timestamp-a.timestamp) };
}
export function localReply(question, patient, now = Date.now(), language = 'ar') {
  const english = language === 'en';
  if (/جرع|انسولين|إنسولين|ضخ|dose|insulin|pump/i.test(question)) return english
    ? 'This local prototype assistant does not calculate treatment doses or operate the pump. It can help review demo readings, meals, activity, and alerts.'
    : 'هذا المساعد لا يحسب جرعات علاجية ولا يشغّل المضخة. أدواته مخصصة لتسجيل الوجبات والنشاط ومراجعة بيانات العرض.';
  if (/طوار|تنبيه|استغاث|alert|emergency/i.test(question)) {
    const a = alertReview(patient, now);
    return english
      ? `${a.stage === 'quiet' ? 'No open critical alert is recorded' : a.stage === 'escalated' ? 'An in-app escalation is recorded' : 'An alert is awaiting acknowledgment'}. ${a.delivery}. This demo does not contact emergency services.`
      : `${a.label}. ${a.delivery}. التصعيد الحالي يعمل أثناء تشغيل التطبيق؛ لا يُثبت وصول بلاغ خارجي.`;
  }
  if (/اتجاه|توقع|حرك|رياض|trend|forecast|activity|exercise/i.test(question)) {
    const observed = observedTrend(patient.history, now);
    const recent = scenarioContext(patient.assistantEvents, now);
    return english
      ? `Observed demo trend: ${observed.label}. In the last two hours, the log has ${Math.round(recent.carbs * 10) / 10} g of meal carbohydrates and ${recent.minutes} minutes of activity. This local mode does not make a validated future glucose forecast; the remote AI can review the recent timeline when enabled.`
      : `${observed.label}. خلال آخر ساعتين سُجل ${Math.round(recent.carbs * 10) / 10} غ كربوهيدرات و${recent.minutes} دقيقة نشاط. هذا الوضع المحلي لا يقدم توقعًا مستقبليًا متحققًا؛ يمكن للوكيل عبر الخادم مراجعة السجل عند تفعيله.`;
  }
  if (/كارب|اكل|أكل|وجب|carb|meal|food/i.test(question)) return english
    ? 'For a meal estimate, enable the server AI and enter the dish, serving weight, and ingredients. Treat its range as a prototype estimate and check the food label or recipe.'
    : 'لتقدير الوجبة، فعّل الوكيل عبر الخادم وأدخل اسم الطبق ووزن الحصة والمكونات. تعامل مع النطاق كتقدير تجريبي وراجعه على الملصق الغذائي أو الوصفة.';
  if (english) {
    const s = clinicianSummary(patient, 7, now);
    return `Demo summary for the last 7 days: ${s.count} readings, ${s.average ?? 'no'} average mg/dL, ${s.mealCount} logged meals, and ${s.movementCount} logged activities. This is not a diagnosis or treatment recommendation.`;
  }
  return clinicianSummary(patient,7,now).text;
}
