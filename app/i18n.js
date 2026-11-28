import React, { createContext, useContext } from 'react';
import { Text as NativeText, TextInput as NativeTextInput } from 'react-native';
import extractedTranslations from './translations-en.json';

const LocaleContext = createContext({ language: 'ar', toggleLanguage: () => {} });
let currentLanguage = 'ar';

const translations = {
  'اختر الواجهة للدخول': 'Choose a view',
  'اختر بطاقة لفتح واجهة العرض مباشرةً، بدون كلمة مرور.': 'Choose a card to open the demo directly. No password is needed.',
  'متابعة ذكية للسكر مع المريض والعائلة والطبيب والطوارئ، وموقع حقيقي باستخدام GPS.': 'Smart glucose monitoring for patients, families, doctors, and emergency teams, with GPS location.',
  'حساب المريض': 'Patient account', 'العائلة': 'Family', 'الطبيب': 'Doctor',
  'واجهة الطبيب': 'Doctor view', 'واجهة طبيب اللجنة': 'Committee doctor view',
  'واجهة الطوارئ': 'Emergency view', 'فريق الطوارئ': 'Emergency team',
  'د. عضو اللجنة ١': 'Committee doctor 1', 'د. عضو اللجنة ٢': 'Committee doctor 2',
  'المساعد الذكي': 'AI assistant', 'وكيل الذكاء الاصطناعي': 'AI agent',
  'SMART DIABETES CARE': 'SMART DIABETES CARE', 'خروج': 'Log out', 'تسجيل الخروج': 'Log out',
  'الرئيسية': 'Home', 'المساعد': 'Assistant', 'الوجبات': 'Meals', 'النشاط': 'Activity',
  'الحركة': 'Activity', 'الاتجاه': 'Trend', 'التنبيهات': 'Alerts', 'الملخص': 'Summary',
  'واجهة': 'View', 'اختر المريض': 'Select patient',
  'قراءة السكر': 'Glucose reading', 'الحالة الحالية': 'Current status', 'الخطر': 'Risk',
  'الموقع': 'Location', 'حقيقي': 'Live', 'بانتظار': 'Waiting', 'لم يحدث بعد': 'Not updated yet',
  'الاتجاه المرصود من آخر 30 دقيقة، وليس توقعًا مستقبليًا.': 'Observed direction over the last 30 minutes, not a future forecast.',
  'التوقع الطبي: غير مفعّل. تسجيل الأكل والحركة يجهّز البيانات لمرحلة التحقق من نموذج التوقع.': 'Clinical forecasting is not enabled. Food and activity logs are collected for future model validation.',
  'مساعد المشروع • ': 'Project assistant • ', 'محلي': 'Local', 'نموذج لغوي': 'Language model',
  'مساعدك الذكي': 'Your AI assistant', 'وجباتي والكربوهيدرات': 'Meals and carbohydrates',
  'نشاطي وحركتي': 'Activity and movement', 'الاتجاه وسياق اليوم': 'Trend and today’s context',
  'مركز التنبيهات': 'Alert center', 'ملخص مراجعة الطبيب': 'Doctor review summary',
  'وجباتي': 'My meals', 'التنبيهات': 'Alerts', 'ملخص الطبيب': 'Doctor summary',
  'مساعدك داخل التطبيق': 'Your in-app assistant', 'وكيل الذكاء الاصطناعي': 'AI agent',
  'مركز التنبيهات والمتابعة': 'Alerts and follow-up',
  'الفترة، الأحداث، جودة البيانات والأدلة': 'Time period, events, data quality, and evidence',
  'الوجبات والنشاط والسجل في مكان واحد': 'Meals, activity, and records in one place',
  'اسأل المساعد عن ملخص العرض والتنبيهات': 'Ask about the demo summary and alerts',
  'حالة الإقرار والتصعيد داخل النظام': 'Acknowledgment and escalation status in the app',
  'متصل': 'Connected', 'غير متصل': 'Offline', 'جارٍ الاتصال': 'Connecting',
  'جارٍ التحقق': 'Checking', 'متصل بالخدمة الحالية': 'Connected to the current service',
  'غير متصل؛ الحفظ السحابي غير مؤكد': 'Offline; cloud saving is unconfirmed',
  'جارٍ استعادة السجل المحلي…': 'Restoring local records…',
  'قيم الحساس والحسابات القديمة تجريبية. أرقام الجرعات والتوقعات محاكاة بمعادلات ثابتة، وليست مخرجات الوكيل أو توصية علاجية.': 'Sensor values and legacy calculations are for demonstration. Dose and forecast numbers are fixed-formula simulations, not AI-agent output or treatment advice.',
  'اختبار تنبيه تجريبي': 'Test demo alert', 'وصلني التنبيه': 'I received the alert',
  'تمت إضافة الوجبة إلى السجل المحلي؛ حالة المزامنة ظاهرة أدناه.': 'Meal added to the local log. Sync status is shown below.',
  'تم تسجيل النشاط المنفذ الآن.': 'Activity logged.',
  'سجّل ما أكلته بالفعل. أدخل القيم من ملصق غذائي أو مرجع محدد، ثم راجع المسودة.': 'Log what you actually ate. Enter values from a nutrition label or a named source, then review the draft.',
  'اسم الوجبة': 'Meal name', 'وزن الحصة بالغرام': 'Serving weight (g)',
  'الكربوهيدرات لكل 100 غرام': 'Carbohydrates per 100 g',
  'مصدر القيمة: الملصق أو اسم المرجع': 'Source: nutrition label or reference',
  'حساب ومراجعة الوجبة': 'Calculate and review meal', 'حفظ النشاط المنفذ الآن': 'Save completed activity',
  'مدة النشاط بالدقائق': 'Activity duration (minutes)',
  'تسجيل يدوي للنشاط المنفذ؛ لا توجد قراءة تلقائية للخطوات أو الساعة حتى الآن.': 'Log activity manually. Automatic step or watch readings are not available yet.',
  'الاتجاه المرصود': 'Observed trend', 'لا توجد وجبة أو حركة مسجلة خلال ساعتين': 'No meal or activity logged in the last two hours',
  'سُجل تصعيد داخل التطبيق': 'Escalation recorded in the app',
  'بانتظار إقرار المستخدم': 'Waiting for user acknowledgment',
  'لا يوجد تنبيه حرج مفتوح في السجل': 'No open critical alert in the log',
  'المهلة التجريبية المتبقية: ': 'Demo countdown remaining: ',
  'تنبيه المستخدم ← انتظار الإقرار ← تسجيل التصعيد في واجهة المتابعة. الإقرار يعني استلام التنبيه، ولا يثبت زوال الحالة.': 'Alert the user → wait for acknowledgment → record escalation in the follow-up view. Acknowledgment confirms receipt, not resolution.',
  'التصعيد الحالي أثناء فتح التطبيق. تشغيله بعد إغلاقه يحتاج خدمة خلفية دائمة وقناة إشعارات.': 'Escalation currently runs while the app is open. Background escalation requires a persistent service and notification channel.',
  'كيف أقدر أساعدك اليوم؟': 'How can I help today?',
  'راجع وجبتك، افهم التنبيه، أو اطلب ملخصًا من سجل التطبيق.': 'Review a meal, understand an alert, or ask for a summary of the app log.',
  'الرد عبر النموذج عند الإرسال': 'Replies use the AI model when sent',
  'وضع محلي بقواعد؛ تفعيل الوكيل الذكي من إعدادات المساعد': 'Rule-based local mode. Enable the AI agent in assistant settings.',
  'اكتب سؤالك للمساعد': 'Ask the assistant', 'إرسال للوكيل الذكي': 'Send to AI agent',
  'إرسال للمساعد المحلي': 'Send to local assistant', 'جارٍ الرد…': 'Responding…',
  'إعدادات المساعد': 'Assistant settings', 'مراجعة الوجبة قبل الحفظ': 'Review meal before saving',
  'غ كربوهيدرات': 'g carbohydrates', 'المصدر: ': 'Source: ',
  'سيُحفظ وقت الوجبة عند تأكيدك. لا يُصدر الحفظ أمر ضخ.': 'The meal time is saved when you confirm. Saving does not issue a pump command.',
  'تأكيد: أكلت الوجبة الآن وحفظها': 'Confirm: I ate this meal and save it',
  'رجوع لتعديل الوجبة': 'Back to edit meal', 'اختر وضع التشغيل. بيانات الاتصال تبقى في جلسة التطبيق الحالية.': 'Choose a mode. Connection details stay in this app session.',
  'مساعد محلي': 'Local assistant', 'وكيل ذكي عبر الخادم': 'AI agent via server',
  'رابط خادم المساعد /chat': 'Assistant server URL /chat',
  'رمز جلسة خادم العرض — ليس مفتاح النموذج': 'Demo server token — not the model API key',
  'الإرسال يشارك سؤالك وملخص العرض مع خادمك ومزود النموذج. مفتاح النموذج يوضع على الخادم فقط، ولا تدخل معلومات مرضى حقيقية في نسخة العرض.': 'Your question and demo summary are sent to your server and model provider. Keep the model API key on the server. Do not enter real patient information in this demo.',
  'تُرسل رسالتك وملخص العرض وآخر 12 قراءة وأحداث الأكل والنشاط المسجلة خلال 24 ساعة إلى خادمك ومزود النموذج. لا تُرسل الأسماء أو المعرّفات أو الموقع أو سجلات الجرعات. مفتاح النموذج يوضع على الخادم فقط؛ لا تدخل بيانات مرضى حقيقية.': 'Your message, demo summary, latest 12 readings, and meal/activity events logged in the last 24 hours are sent to your server and model provider. Names, IDs, location, and dose logs are excluded. Keep the model API key on the server and do not enter real patient data.',
  'اختبار اتصال الخادم': 'Test server connection', 'جارٍ الفحص…': 'Checking…',
  'حفظ إعدادات الجلسة': 'Save session settings', 'المزامنة: ': 'Sync: ',
  'قواعد محلية': 'Local rules', 'نموذج جوجل': 'Google model',
  'نموذج لغوي عبر الخادم': 'Server-hosted language model',
  'أدخل اسم الوجبة ومصدر القيمة الغذائية.': 'Enter the meal name and nutrition source.',
  'راجع الوزن والكربوهيدرات لكل 100 غرام؛ القيم الفارغة أو السالبة غير مقبولة.': 'Check the serving weight and carbohydrates per 100 g. Empty or negative values are not accepted.',
  'اختر نوع النشاط وشدته ومدة من 1 إلى 600 دقيقة.': 'Choose an activity type, intensity, and duration from 1 to 600 minutes.',
  'حدث غير صالح.': 'Invalid event.',
  'الوجبة': 'Meal', 'مشي': 'Walking', 'تمرين هوائي': 'Aerobic exercise', 'مقاومة': 'Strength training', 'حركة أخرى': 'Other activity',
  'خفيف': 'Light', 'متوسط': 'Moderate', 'شديد': 'Intense',
  'أدخل رابط HTTPS.': 'Enter an HTTPS URL.', 'أدخل رابط /chat ورمز جلسة الخادم.': 'Enter the /chat URL and server token.',
  'رمز جلسة الخادم غير صحيح.': 'The server token is incorrect.',
  'الخادم لم يقبل الاتصال. راجع الرابط وإعدادات المتصفح.': 'The server did not accept the connection. Check the URL and browser settings.',
  'تم الاتصال بالخادم. إعداد النموذج موجود؛ أول سؤال يختبر اتصال المزود.': 'Connected to the server. A model is configured; the first question will test the provider connection.',
  'تم الاتصال بالخادم، لكن مفتاح النموذج أو اسم النموذج لم يُضبط بعد.': 'Connected to the server, but the model key or model name is not configured.',
  'انتهت مهلة الاتصال. حاول مجددًا إذا كان الخادم يبدأ التشغيل.': 'Connection timed out. Try again if the server is starting.',
  'استخدم رابط HTTPS للخادم.': 'Use an HTTPS server URL.',
  'أدخل رمز جلسة خادم العرض، وليس مفتاح النموذج.': 'Enter the demo server token, not the model API key.',
  'تعذر الاتصال بالمساعد': 'Could not connect to the assistant', 'جرّب الوضع المحلي.': 'Try local mode.',
  'استجابة الخادم غير صالحة.': 'The server response is invalid.',
  'انتهت مهلة الرد؛ التسجيل والتنبيهات المحلية ما زالت تعمل.': 'The response timed out. Local logging and alerts are still available.',
  'تعذرت المشاركة.': 'Sharing failed.',
  'لا توجد قراءة كافية للرسم.': 'Not enough readings to draw a chart.',
  'قراءات حديثة غير كافية': 'Not enough recent readings',
  'يلزم قياسان يفصل بينهما 5 دقائق على الأقل': 'Two readings at least 5 minutes apart are needed',
  'صاعد في السجل التجريبي': 'Rising in the demo log', 'هابط في السجل التجريبي': 'Falling in the demo log', 'ثابت في السجل التجريبي': 'Stable in the demo log',
  'نموذج هندسي: البيانات والتوقعات تجريبية، وليست قياسات أو قرارات طبية.': 'Engineering prototype: data and forecasts are for demonstration only, not medical readings or decisions.',
  'المتوسط التجريبي: ': 'Demo average: ', 'القراءات المتاحة: ': 'Available readings: ',
  'لا توجد بيانات': 'No data', 'غير متاح': 'Unavailable', 'غير متاحة': 'Unavailable',
  'أيام': 'days', 'آخر قراءة: ': 'Last reading: ',
  'قراءة': 'reading', 'قراءات': 'readings', 'نشاط مسجل': 'logged activity',
  'وجبة مسجلة': 'logged meal', 'وجبة ونشاط: اتجاه غير محسوم': 'Meal and activity logged: direction is uncertain',
  'سيناريو وجبة مسجلة': 'Logged meal scenario', 'سيناريو نشاط مسجل': 'Logged activity scenario',
  'خلال ساعتين: ': 'In the last two hours: ', ' غ كارب مسجل · ': ' g carbs logged · ', ' دقيقة نشاط': ' minutes of activity',
  'الكربوهيدرات: ': 'Carbohydrates: ', 'العمر ': 'Age ', 'آخر نشاط: ': 'Latest activity: ',
  'لا توجد جرعات': 'No doses logged', 'لا توجد تقارير حديثة': 'No recent reports', 'لا يوجد نشاط حديث': 'No recent activity',
  'المضخة جاهزة': 'Pump ready', 'المضخة تعمل الآن': 'Pump is running', 'اكتمل ضخ آخر جرعة': 'Last dose completed', 'المضخة متوقفة مؤقتًا': 'Pump paused',
  'داخل النطاق': 'In range', 'انخفاضات': 'Low readings', 'ارتفاعات': 'High readings',
  'متوسط السكر': 'Average glucose', 'متوسط اليوم': 'Daily average', 'آخر جرعة': 'Last dose', 'آخر تنبيه': 'Latest alert',
  'القراءة منخفضة': 'Glucose is low', 'القراءة مرتفعة': 'Glucose is high', 'مستقر': 'Stable',
  'واجهة المريض': 'Patient view', 'واجهة العائلة': 'Family view', 'مساعد الذكاء الاصطناعي': 'AI assistant',
  'محمد': 'Mohammed', 'ليان': 'Layan', 'فيصل': 'Faisal',
  'منخفض': 'Low', 'مرتفع': 'High', 'حرج': 'Critical', 'مثالي': 'Ideal', 'مقبول': 'Acceptable',
  'صاعد': 'Rising', 'هابط': 'Falling', 'صاعد في السجل التجريبي': 'Rising in the demo log',
  'هابط في السجل التجريبي': 'Falling in the demo log', 'مستقر في السجل التجريبي': 'Stable in the demo log',
  'بدون رياضة': 'No exercise', 'خفيفة': 'Light', 'متوسطة': 'Moderate', 'عالية': 'High',
  'لا توجد رياضة مخططة': 'No planned exercise', 'لا توجد خطة رياضة قريبة مدخلة في هذا التحليل.': 'No upcoming exercise plan was entered for this analysis.',
  'توقع السكر خلال 30/60/120 دقيقة': 'Glucose trend estimate for 30/60/120 minutes',
  'تحليل الخطر والاتجاه': 'Risk and trend analysis', 'اقتراحات وتذكيرات للمريض': 'Patient suggestions and reminders',
  'تقدير الكارب عند سؤال المريض': 'Estimate meal carbohydrates when asked',
  'مقترح جرعة للقرار البشري فقط': 'Dose simulation for human review only',
  'تحليل مختصر للطبيب بدون تحكم بالضخ': 'Brief doctor review with no pump control',
  'تحديث القراءة': 'Update reading', 'حساب جرعة الوجبة': 'Meal dose calculation',
  'تحديث الموقع الحقيقي': 'Update live location', 'تسجيل الماء والرياضة': 'Log water and exercise',
  'محاكاة المضخة': 'Pump simulation', 'تحديث السكر تلقائيًا': 'Update glucose automatically',
  'طلب استغاثة': 'Request emergency help', 'اختيار أي مريض': 'Select a patient',
  'متابعة التنبيهات': 'Monitor alerts', 'الاتصال بالمريض': 'Call patient',
  'إرسال رسالة': 'Send a message', 'متابعة الموقع والاستجابة': 'Track location and response',
  'تصعيد عدم الاستجابة': 'Escalate if there is no response', 'مراجعة القراءات': 'Review readings',
  'كتابة تقرير طبي': 'Write a medical report', 'كتابة توصية للمريض': 'Write a patient recommendation',
  'تصدير التقرير': 'Export report', 'تحديث موقع الطوارئ الحقيقي': 'Update emergency location',
  'إرسال فريق': 'Dispatch a team', 'فتح الموقع في خرائط الجهاز': 'Open location in device maps',
  'إغلاق الحالة': 'Close case', 'عرض مميزات النظام ونطاق العمل الحالي': 'View system features and current scope',
  'NEXT-GENERATION CARE SYSTEM': 'NEXT-GENERATION CARE SYSTEM',
  'توقع الاتجاه والتنبيه التجريبي': 'Demo trend estimate and alert',
  'يستخدم هذا العرض آخر القراءات مع الوجبات والنشاط المسجل خلال اليوم. النتائج معادلة محاكاة ثابتة وليست توقعًا سريريًا.': 'This demo uses recent readings with meals and activity logged today. Results come from a fixed simulation formula, not a clinical forecasting model.',
  'محاكاة 15 دقيقة': '15-minute simulation', 'محاكاة 30 دقيقة': '30-minute simulation', 'محاكاة ساعة': '1-hour simulation',
  'تجريبي': 'Demo', 'تنبيه توقع: ': 'Forecast alert: ', 'محتمل وفق محاكاة العرض.': 'possible according to the demo simulation.',
  'مؤشر النموذج: ': 'Model indicator: ', '؛ الاتجاه المتوقع ': '; estimated direction: ', 'غير واضح': 'Unclear',
  'السجل المستخدم: ': 'Records used: ', ' وجبات / ': ' meals / ', ' غ كارب · ': ' g carbs · ',
  ' أنشطة / ': ' activities / ', ' دقيقة.': ' minutes.',
  'هذا تنبيه داخل النموذج الأولي على الجهاز، وقد يظهر عند تغير فئة التوقع. تحقّق من القياسات الفعلية ولا تغيّر العلاج بناءً عليه.': 'This is an on-device prototype alert and may appear when the estimate category changes. Check actual readings and do not change treatment based on it.',
  'هذا تنبيه داخل النموذج الأولي على الجهاز، وقد يظهر عند تغير فئة التوقع أثناء فتح واجهة المريض. تحقّق من القياسات الفعلية ولا تغيّر العلاج بناءً عليه.': 'This is an on-device prototype alert. It may appear when the estimate category changes while the patient view is open. Check actual readings and do not change treatment based on it.',
  'تنبيه توقع تجريبي': 'Demo forecast alert',
  'قد يشير نموذج العرض إلى اتجاه منخفض. تحقّق من قراءة فعلية واتبع خطة الرعاية التي أقرها فريقك.': 'The demo model may indicate a downward trend. Check an actual reading and follow your care team’s plan.',
  'قد يشير نموذج العرض إلى اتجاه مرتفع. تحقّق من قراءة فعلية واتبع خطة الرعاية التي أقرها فريقك.': 'The demo model may indicate an upward trend. Check an actual reading and follow your care team’s plan.',
  'تقدير كربوهيدرات الوجبة بالذكاء الاصطناعي': 'AI meal carbohydrate estimate',
  'أدخل اسم الطبق ووزن الحصة والمكونات. يعطي المساعد نطاقًا تقريبيًا ويمكنه مراجعة قراءات وسجلات الأكل والنشاط التجريبية الأخيرة.': 'Enter the dish, serving weight, and ingredients. The assistant gives an approximate range and can review recent demo readings, meals, and activity logs.',
  'اسم الوجبة أو الطبق': 'Meal or dish', 'المكونات وكمياتها': 'Ingredients and amounts',
  'قدّرها بالذكاء الاصطناعي': 'Estimate with AI',
  'تقدير تجريبي فقط. راجع الملصق الغذائي أو الوصفة، ولا تستخدمه لاتخاذ قرار علاجي أو تحديد جرعة.': 'Prototype estimate only. Check the nutrition label or recipe. Do not use it to make treatment or dose decisions.',
  'أدخل اسم الوجبة ووزن الحصة والمكونات.': 'Enter the meal name, serving weight, and ingredients.',
  'فعّل الوكيل الذكي عبر الخادم من إعدادات المساعد لتقدير الوجبة.': 'Enable the server AI in Assistant Settings to estimate a meal.',
  'كيف أحسب كربوهيدرات وجبتي؟': 'How do I calculate my meal carbohydrates?',
  'كيف تتوقع اتجاه السكر من سجلي؟': 'What glucose direction does my log suggest?',
  'اشرح آخر تنبيه': 'Explain the latest alert', 'لخص السجل للطبيب': 'Summarize the log for the doctor',
  'فتح ': 'Open ',
};

const cleanExtractedTranslations = Object.fromEntries(Object.entries(extractedTranslations).filter(([source, target]) =>
  source.length <= 180 && !/[\r\n{}<>`]/.test(source) && !/(=>|function\s|const\s|return\s|Math\.|===|;)/.test(source) &&
  source !== target && typeof target === 'string' && target.length <= 240 && !/(=>|function\s|const\s|return\s|Math\.|====|;)/.test(target)
));
const replacements = [...Object.entries(translations), ...Object.entries(cleanExtractedTranslations)]
  .filter(([ar]) => ar.length >= 4)
  .sort((a, b) => b[0].length - a[0].length);

export function translate(value, language = 'ar') {
  if (language !== 'en' || typeof value !== 'string') return value;
  if (!/[\u0600-\u06ff]/.test(value)) return value;
  if (translations[value]) return translations[value];
  if (cleanExtractedTranslations[value]) return cleanExtractedTranslations[value];
  let result = value;
  for (const [arabic, english] of replacements) result = result.split(arabic).join(english);
  return result;
}

export function LocaleProvider({ value, children }) {
  currentLanguage = value.language;
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function translateCurrent(value) { return translate(value, currentLanguage); }

export function useLocale() { return useContext(LocaleContext); }

export function LanguageToggle({ style }) {
  const { language, toggleLanguage } = useLocale();
  return <NativeText accessibilityRole="button" accessibilityLabel={language === 'ar' ? 'Switch to English' : 'التبديل إلى العربية'} onPress={toggleLanguage} style={style}>{language === 'ar' ? 'English' : 'العربية'}</NativeText>;
}

export function LocalizedText({ children, style, ...props }) {
  const { language } = useLocale();
  const content = React.Children.map(children, child => typeof child === 'string' ? translate(child, language) : child);
  return <NativeText {...props} style={[style, language === 'en' && { textAlign: 'left' }]} writingDirection={language === 'en' ? 'ltr' : 'rtl'}>{content}</NativeText>;
}

export function LocalizedTextInput({ placeholder, accessibilityLabel, style, ...props }) {
  const { language } = useLocale();
  return <NativeTextInput {...props} placeholder={translate(placeholder, language)} accessibilityLabel={translate(accessibilityLabel, language)} style={[style, language === 'en' && { textAlign: 'left' }]} writingDirection={language === 'en' ? 'ltr' : 'rtl'} />;
}
