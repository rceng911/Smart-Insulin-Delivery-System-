// Uses the Expo SDK version declared in package.json.
import AssistantPanel from './components/AssistantPanel';
import { CareNavigation, WorkspaceHeader, AssistantLaunchCard } from './components/CareNavigation';
import { appendEvent, clinicianSummary } from './components/assistant/logic';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert as NativeAlert,
  Animated,
  BackHandler,
  Easing,
  ImageBackground,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Vibration,
  View,
  Dimensions,
} from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import MapView, { Marker, Polyline } from './components/CareMap';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authorizeEvent } from './components/assistant/commands';
import { LinearGradient } from 'expo-linear-gradient';
import { LocaleProvider, LocalizedText as Text, LocalizedTextInput as TextInput, LanguageToggle, translate, translateCurrent, useLocale } from './i18n';
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
} from 'react-native-safe-area-context';

const Alert = {
  alert(title, message, buttons, options) {
    const localizedButtons = Array.isArray(buttons)
      ? buttons.map(button => ({ ...button, text: translateCurrent(button.text) }))
      : buttons;
    return NativeAlert.alert(translateCurrent(title), translateCurrent(message), localizedButtons, options);
  },
};

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

const APP_NAME = 'Smart Insulin & Diabetes Monitoring System';
const DAY_MS = 24 * 60 * 60 * 1000;
const GLUCOSE_SIM_INTERVAL_MS = 60 * 1000;
const PUMP_TICK_MS = 1000;
const PUMP_DURATION_SECONDS = 14;
const NO_RESPONSE_ESCALATION_MS = 30 * 1000;
const CRITICAL_ALERT_REPEAT_COUNT = 1;
const CRITICAL_ALERT_REPEAT_WINDOW_MS = 10 * 60 * 1000;
const EMERGENCY_PHONE = '997';

// Firebase Realtime Database REST sync.
// ضع رابط قاعدة بياناتك هنا من Firebase Console > Realtime Database.
// مثال: https://smart-insulin-b3893-default-rtdb.firebaseio.com
const FIREBASE_CONFIG = {
  databaseURL: 'https://smart-insulin-b3893-default-rtdb.firebaseio.com',
};
const ROOM_ID = 'smart-insulin-demo-room';
const CLOUD_SYNC_INTERVAL_MS = 1500;
const ESP32_LIVE_INTERVAL_MS = 1000;
const ESP32_PATIENT_ID = 'p1';
const NETWORK_TIMEOUT_MS = 8000;
// Public URL of the Render assistant/device service. No secret is embedded in the app.
const AGENT_SERVER_URL = String(process.env.EXPO_PUBLIC_AGENT_BASE_URL || (Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/$/, '');

function getDeviceId() {
  return `device-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = NETWORK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

function firebaseRoomUrl() {
  const base = FIREBASE_CONFIG.databaseURL.replace(/\/$/, '');
  return `${base}/rooms/${ROOM_ID}.json`;
}

function withCloudMeta(room, deviceId) {
  return {
    ...room,
    updatedAt: Date.now(),
    updatedBy: deviceId,
    roomId: ROOM_ID,
  };
}

async function loadCloudRoom() {
  const response = await fetchWithTimeout(firebaseRoomUrl());
  if (!response.ok) throw new Error('cloud-load-failed');
  return response.json();
}

async function loadEsp32LiveData() {
  if (!AGENT_SERVER_URL) throw new Error('no-device-server-url');
  const response = await fetchWithTimeout(`${AGENT_SERVER_URL}/device/status`, {}, 12000);
  if (!response.ok) throw new Error('esp32-live-load-failed');
  return response.json();
}

function mergePatientsByUpdatedAt(localPatients = [], cloudPatients = []) {
  const cloudMap = new Map(cloudPatients.map((item) => [item.id, item]));

  return localPatients.map((localPatient) => {
    const normalizedLocal = normalizePatient(
      localPatient,
      localPatient?.updatedAt || Date.now()
    );
    const cloudPatient = cloudMap.get(localPatient.id);

    if (!cloudPatient) return normalizedLocal;

    const normalizedCloud = normalizePatient(
      cloudPatient,
      cloudPatient?.updatedAt || Date.now()
    );

    const winner = (normalizedCloud.updatedAt || 0) > (normalizedLocal.updatedAt || 0)
      ? normalizedCloud
      : normalizedLocal;
    const events = [...normalizedCloud.assistantEvents, ...normalizedLocal.assistantEvents];
    const byId = new Map(events.filter(e => e?.id).map(e => [e.id, e]));
    return { ...winner, assistantEvents: [...byId.values()].sort((a,b) => b.timestamp-a.timestamp).slice(0,1000) };
  });
}

function mergeHardwareByUpdatedAt(localHardware = {}, cloudHardware = {}) {
  const merged = {};
  const ids = new Set([
    ...Object.keys(localHardware || {}),
    ...Object.keys(cloudHardware || {}),
  ]);

  ids.forEach((id) => {
    const localItem = localHardware?.[id];
    const cloudItem = cloudHardware?.[id];

    if (!localItem) {
      merged[id] = cloudItem;
      return;
    }

    if (!cloudItem) {
      merged[id] = localItem;
      return;
    }

    const localTime = Number(localItem.updatedAt || 0);
    const cloudTime = Number(cloudItem.updatedAt || 0);

    merged[id] = cloudTime > localTime ? cloudItem : localItem;
  });

  return merged;
}

function getLatestHardwareUpdatedAt(hardware = {}) {
  const values = Object.values(hardware || {}).map((item) =>
    Number(item?.updatedAt || 0)
  );

  return values.length ? Math.max(...values) : 0;
}

function mergeRoomWithCloud(localRoom, cloudRoom) {
  if (!cloudRoom || !Array.isArray(cloudRoom.patients) || !cloudRoom.mission) {
    return localRoom;
  }

  const localMissionUpdatedAt = localRoom.mission?.updatedAt || 0;
  const cloudMissionUpdatedAt = cloudRoom.mission?.updatedAt || 0;

  return {
    ...localRoom,
    patients: mergePatientsByUpdatedAt(localRoom.patients, cloudRoom.patients),
    hardware: mergeHardwareByUpdatedAt(localRoom.hardware, cloudRoom.hardware),
    mission:
      cloudMissionUpdatedAt > localMissionUpdatedAt
        ? cloudRoom.mission
        : localRoom.mission,
    updatedAt: Math.max(
      Number(localRoom.updatedAt || 0),
      Number(cloudRoom.updatedAt || 0)
    ),
  };
}

function normalizeRoomFromCloud(cloudRoom) {
  const fallbackTimestamp = cloudRoom?.updatedAt || Date.now();

  return {
    ...cloudRoom,
    updatedAt: fallbackTimestamp,
    updatedBy: cloudRoom?.updatedBy || 'cloud',
    roomId: cloudRoom?.roomId || ROOM_ID,
    hardware: cloudRoom?.hardware || {},
    patients: Array.isArray(cloudRoom?.patients)
      ? cloudRoom.patients.map((patient) =>
          normalizePatient(patient, fallbackTimestamp)
        )
      : createSeedPatients(),
    mission: {
      ...(cloudRoom?.mission || initialRoom().mission),
      updatedAt: cloudRoom?.mission?.updatedAt || fallbackTimestamp,
      responders: cloudRoom?.mission?.responders || {
        family: false,
        doctor: false,
        emergency: false,
      },
      timeline: Array.isArray(cloudRoom?.mission?.timeline)
        ? cloudRoom.mission.timeline
        : [],
    },
  };
}

function normalizePatient(patient = {}, fallbackTimestamp = Date.now()) {
  return {
    ...patient,
    id: patient.id || uid('patient'),
    name: patient.name || 'Patient',
    label: patient.label || patient.name || 'مريض',
    age: toNum(patient.age, 0),
    icon: patient.icon || '🧑',
    updatedAt: patient.updatedAt || fallbackTimestamp,
    glucose: limit(Math.round(toNum(patient.glucose, 120)), 40, 400),
    history: Array.isArray(patient.history) ? patient.history : [],
    alerts: Array.isArray(patient.alerts) ? patient.alerts : [],
    reports: Array.isArray(patient.reports) ? patient.reports : [],
    activity: Array.isArray(patient.activity) ? patient.activity : [],
    doseLog: Array.isArray(patient.doseLog) ? patient.doseLog : [],
    assistantEvents: Array.isArray(patient.assistantEvents) ? patient.assistantEvents : [],
    favoriteMeals: Array.isArray(patient.favoriteMeals)
      ? patient.favoriteMeals
      : [],
    goals: {
      waterMl: 2000,
      exerciseMinutes: 30,
      checksPerDay: 4,
      targetLow: 80,
      targetIdealHigh: 120,
      ...(patient.goals || {}),
    },
    waterMlToday: toNum(patient.waterMlToday, 0),
    exerciseMinutesToday: toNum(patient.exerciseMinutesToday, 0),
    plannedExercise: {
      type: 'none',
      intensity: 'medium',
      minutes: 0,
      label: 'لا توجد رياضة مخططة',
      updatedAt: null,
      ...(patient.plannedExercise || {}),
    },
    location: patient.location || null,
    care: {
      lastHypoTreatmentAt: null,
      recheckAt: null,
      lastKetoneCheckAt: null,
      ...(patient.care || {}),
    },
    pump: {
      status: 'idle',
      progress: 0,
      lastDoseUnits: 0,
      startedAt: null,
      completedAt: null,
      simulatedDrops: 0,
      ...(patient.pump || {}),
    },
    automation: {
      autoGlucose: true,
      lastAutoReadingAt: fallbackTimestamp,
      noResponseEscalatedAt: null,
      ...(patient.automation || {}),
    },
    lastPatientResponseAt: patient.lastPatientResponseAt || fallbackTimestamp,
  };
}

async function saveCloudRoom(room) {
  for (let attempt=0; attempt<4; attempt++) {
    const read=await fetchWithTimeout(firebaseRoomUrl(),{headers:{'X-Firebase-ETag':'true'}});
    if(!read.ok) throw new Error('cloud-load-failed');
    const etag=read.headers.get('etag');
    if(!etag) throw new Error('cloud-etag-missing');
    const roomToSave=mergeRoomWithCloud(room,await read.json());
    const response=await fetchWithTimeout(firebaseRoomUrl(),{method:'PUT',headers:{'Content-Type':'application/json','if-match':etag},body:JSON.stringify(roomToSave)});
    if(response.status===412) continue;
    if(!response.ok) throw new Error('cloud-save-failed');
    return response.json();
  }
  throw new Error('cloud-conflict-retry');
}


const USERS = [
  {
    id: 'patient-mohammed',
    username: 'Mohammed',
    role: 'patient',
    patientId: 'p1',
    name: 'محمد',
    label: 'حساب المريض',
  },
  {
    id: 'family',
    username: 'Ahmed',
    role: 'family',
    name: 'العائلة',
    label: 'العائلة',
  },
  {
    id: 'doctor',
    username: 'Abdullah',
    role: 'doctor',
    name: 'الطبيب',
    label: 'واجهة الطبيب',
  },
  {
    id: 'emergency',
    username: 'RC',
    role: 'emergency',
    name: 'فريق الطوارئ',
    label: 'واجهة الطوارئ',
  },
];

const PATIENT_LIBRARY = [
  {
    id: 'p1',
    name: 'Mohammed',
    label: 'محمد',
    age: 24,
    icon: '🧑',
    baseGlucose: 146,
  },
  {
    id: 'p2',
    name: 'Layan',
    label: 'ليان',
    age: 16,
    icon: '👧',
    baseGlucose: 118,
  },
  {
    id: 'p3',
    name: 'Faisal',
    label: 'فيصل',
    age: 39,
    icon: '👨',
    baseGlucose: 182,
  },
];

const ROLE_META = {
  patient: {
    icon: '💉',
    title: 'واجهة المريض',
    color: '#38BDF8',
    permissions: [
      'تحديث القراءة',
      'حساب جرعة الوجبة',
      'تحديث الموقع الحقيقي',
      'تسجيل الماء والرياضة',
      'محاكاة المضخة',
      'تحديث السكر تلقائيًا',
      'طلب استغاثة',
    ],
  },
  family: {
    icon: '👨‍👩‍👧‍👦',
    title: 'واجهة العائلة',
    color: '#F59E0B',
    permissions: [
      'اختيار أي مريض',
      'متابعة التنبيهات',
      'الاتصال بالمريض',
      'إرسال رسالة',
      'متابعة الموقع والاستجابة',
      'تصعيد عدم الاستجابة',
    ],
  },
  doctor: {
    icon: '🩺',
    title: 'واجهة الطبيب',
    color: '#34D399',
    permissions: [
      'اختيار أي مريض',
      'مراجعة القراءات',
      'كتابة تقرير طبي',
      'كتابة توصية للمريض',
      'تصدير التقرير',
    ],
  },
  emergency: {
    icon: '🚑',
    title: 'واجهة الطوارئ',
    color: '#FB7185',
    permissions: [
      'اختيار أي مريض',
      'تحديث موقع الطوارئ الحقيقي',
      'إرسال فريق',
      'فتح الموقع في خرائط الجهاز',
      'إغلاق الحالة',
    ],
  },
  ai: {
    icon: '🤖',
    title: 'مساعد الذكاء الاصطناعي',
    color: '#22D3EE',
    permissions: [
      'توقع السكر خلال 30/60/120 دقيقة',
      'تحليل الخطر والاتجاه',
      'اقتراحات وتذكيرات للمريض',
      'تقدير الكارب عند سؤال المريض',
      'مقترح جرعة للقرار البشري فقط',
      'تحليل مختصر للطبيب بدون تحكم بالضخ',
    ],
  },
  updates: {
    icon: '🆕',
    title: 'مميزات النظام',
    color: '#A78BFA',
    permissions: ['عرض مميزات النظام ونطاق العمل الحالي'],
  },
};

// --- Mobile layout tuning: smaller cards, titles and spacing on phones ---
const SCREEN_WIDTH = Dimensions.get('window').width;
const IS_SMALL = SCREEN_WIDTH < 480;
const MOBILE_SCALE = IS_SMALL ? Math.max(0.78, Math.min(1, SCREEN_WIDTH / 460)) : 1;
const SPACING_KEYS = ['padding','paddingHorizontal','paddingVertical','paddingTop','paddingBottom','paddingLeft','paddingRight','margin','marginHorizontal','marginVertical','marginTop','marginBottom','gap','rowGap','columnGap'];
function responsiveStyles(defs) {
  if (!IS_SMALL) return defs;
  const out = {};
  Object.keys(defs).forEach((name) => {
    const st = { ...defs[name] };
    if (typeof st.fontSize === 'number' && st.fontSize > 15) {
      st.fontSize = Math.round(st.fontSize * (st.fontSize >= 22 ? MOBILE_SCALE * 0.9 : MOBILE_SCALE));
    }
    if (typeof st.lineHeight === 'number' && st.lineHeight > 20) st.lineHeight = Math.round(st.lineHeight * MOBILE_SCALE);
    SPACING_KEYS.forEach((k) => {
      if (typeof st[k] === 'number' && st[k] > 8) st[k] = Math.round(st[k] * 0.75);
    });
    if (typeof st.borderRadius === 'number' && st.borderRadius > 20 && st.borderRadius < 999) st.borderRadius = Math.round(st.borderRadius * 0.8);
    if (st.position !== 'absolute') {
      ['width','minWidth'].forEach((k) => {
        if (typeof st[k] === 'number' && st[k] > SCREEN_WIDTH * 0.42) {
          st[k] = undefined; st.maxWidth = '100%'; st.flexShrink = 1;
        } else if (k === 'minWidth' && typeof st[k] === 'number' && st[k] > 80) {
          st[k] = Math.round(st[k] * 0.8);
        }
      });
    }
    out[name] = st;
  });
  out.chips = { ...(out.chips || {}), flexWrap: 'wrap' };
  return out;
}

const BACKGROUND_THEMES = {
  patient: {
    colors: ['#020617', '#061329', '#082F49', '#0F172A'],
    orb1: ['rgba(56,189,248,0.88)', 'rgba(56,189,248,0.08)'],
    orb2: ['rgba(34,211,238,0.74)', 'rgba(34,211,238,0.05)'],
    orb3: ['rgba(167,139,250,0.58)', 'rgba(167,139,250,0.04)'],
    accent: '#38BDF8',
    glow: 'rgba(56,189,248,0.18)',
    sceneIcon: '💉',
    sceneLabel: 'Patient Live Care',
    photo:
      'https://images.unsplash.com/photo-1579154204601-01588f351e67?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'Smart Patch Pump',
  },
  family: {
    colors: ['#1C1917', '#431407', '#7C2D12', '#111827'],
    orb1: ['rgba(245,158,11,0.90)', 'rgba(245,158,11,0.08)'],
    orb2: ['rgba(251,113,133,0.72)', 'rgba(251,113,133,0.05)'],
    orb3: ['rgba(251,191,36,0.62)', 'rgba(251,191,36,0.04)'],
    accent: '#F59E0B',
    glow: 'rgba(245,158,11,0.18)',
    sceneIcon: '👨‍👩‍👧‍👦',
    sceneLabel: 'Family Response',
    photo:
      'https://images.unsplash.com/photo-1584515933487-779824d29309?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'Family Alert Monitor',
  },
  doctor: {
    colors: ['#02120E', '#052E2B', '#064E3B', '#0B1120'],
    orb1: ['rgba(52,211,153,0.88)', 'rgba(52,211,153,0.08)'],
    orb2: ['rgba(45,212,191,0.72)', 'rgba(45,212,191,0.05)'],
    orb3: ['rgba(56,189,248,0.54)', 'rgba(56,189,248,0.04)'],
    accent: '#34D399',
    glow: 'rgba(52,211,153,0.18)',
    sceneIcon: '🩺',
    sceneLabel: 'Clinical Review',
    photo:
      'https://images.unsplash.com/photo-1582750433449-648ed127bb54?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'Doctor Review Station',
  },
  emergency: {
    colors: ['#1F0A0A', '#450A0A', '#7F1D1D', '#111827'],
    orb1: ['rgba(251,113,133,0.92)', 'rgba(251,113,133,0.08)'],
    orb2: ['rgba(248,113,113,0.78)', 'rgba(248,113,113,0.05)'],
    orb3: ['rgba(251,146,60,0.58)', 'rgba(251,146,60,0.04)'],
    accent: '#FB7185',
    glow: 'rgba(251,113,133,0.22)',
    sceneIcon: '🚑',
    sceneLabel: 'Emergency Mission',
    photo:
      'https://images.unsplash.com/photo-1587745416684-47953f16f02f?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'Emergency Response',
  },
  ai: {
    colors: ['#020617', '#083344', '#164E63', '#0F172A'],
    orb1: ['rgba(34,211,238,0.92)', 'rgba(34,211,238,0.08)'],
    orb2: ['rgba(56,189,248,0.78)', 'rgba(56,189,248,0.05)'],
    orb3: ['rgba(167,139,250,0.62)', 'rgba(167,139,250,0.04)'],
    accent: '#22D3EE',
    glow: 'rgba(34,211,238,0.20)',
    sceneIcon: '🤖',
    sceneLabel: 'AI Decision Support',
    photo:
      'https://images.unsplash.com/photo-1559757148-5c350d0d3c56?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'AI Glucose Assistant',
  },
  updates: {
    colors: ['#0F0A1F', '#312E81', '#4C1D95', '#111827'],
    orb1: ['rgba(167,139,250,0.90)', 'rgba(167,139,250,0.08)'],
    orb2: ['rgba(129,140,248,0.76)', 'rgba(129,140,248,0.05)'],
    orb3: ['rgba(34,211,238,0.56)', 'rgba(34,211,238,0.04)'],
    accent: '#A78BFA',
    glow: 'rgba(167,139,250,0.20)',
    sceneIcon: '🆕',
    sceneLabel: 'System Features',
    photo:
      'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'System Intelligence',
  },
  login: {
    colors: ['#020617', '#111827', '#082F49', '#0F172A'],
    orb1: ['rgba(56,189,248,0.84)', 'rgba(56,189,248,0.08)'],
    orb2: ['rgba(167,139,250,0.68)', 'rgba(167,139,250,0.05)'],
    orb3: ['rgba(34,211,238,0.52)', 'rgba(34,211,238,0.04)'],
    accent: '#38BDF8',
    glow: 'rgba(56,189,248,0.16)',
    sceneIcon: '🧬',
    sceneLabel: 'Smart Diabetes System',
    photo:
      'https://images.unsplash.com/photo-1559757175-0eb30cd8c0636?auto=format&fit=crop&w=1400&q=80',
    photoOpacity: 0.34,
    objectTitle: 'Connected Diabetes Care',
  },
};

const MEALS = [
  { name: 'Kabsa', ar: 'كبسة', carbsPer100g: 24 },
  { name: 'Rice', ar: 'أرز', carbsPer100g: 28 },
  { name: 'Brown Rice', ar: 'أرز بني', carbsPer100g: 23 },
  { name: 'White Rice Cooked', ar: 'أرز أبيض مطبوخ', carbsPer100g: 28 },
  { name: 'Yellow Rice', ar: 'أرز أصفر', carbsPer100g: 27 },
  { name: 'Red Rice', ar: 'أرز أحمر', carbsPer100g: 26 },
  { name: 'Bukhari Rice', ar: 'رز بخاري', carbsPer100g: 27 },
  { name: 'Biryani', ar: 'برياني', carbsPer100g: 26 },
  { name: 'Mandi', ar: 'مندي', carbsPer100g: 25 },
  { name: 'Madghout', ar: 'مضغوط', carbsPer100g: 26 },
  { name: 'Mathlotha', ar: 'مثلوثة', carbsPer100g: 24 },
  { name: 'Qursan', ar: 'قرصان', carbsPer100g: 20 },
  { name: 'Marqooq', ar: 'مرقوق', carbsPer100g: 19 },
  { name: 'Jareesh', ar: 'جريش', carbsPer100g: 20 },
  { name: 'Saleeg', ar: 'سليق', carbsPer100g: 22 },
  { name: 'Harees', ar: 'هريس', carbsPer100g: 18 },
  { name: 'Aseeda', ar: 'عصيدة', carbsPer100g: 32 },
  { name: 'Masoub', ar: 'معصوب', carbsPer100g: 42 },
  { name: 'Mutabbaq', ar: 'مطبق', carbsPer100g: 30 },
  { name: 'Margoog With Meat', ar: 'مرقوق باللحم', carbsPer100g: 18 },
  { name: 'Kofta With Rice', ar: 'كفتة مع رز', carbsPer100g: 22 },
  { name: 'Pasta', ar: 'باستا', carbsPer100g: 31 },
  { name: 'Macaroni', ar: 'مكرونة', carbsPer100g: 30 },
  { name: 'Lasagna', ar: 'لازانيا', carbsPer100g: 21 },
  { name: 'Spaghetti', ar: 'سباغيتي', carbsPer100g: 31 },
  { name: 'Fettuccine Alfredo', ar: 'فيتوتشيني ألفريدو', carbsPer100g: 22 },
  { name: 'Penne Arrabbiata', ar: 'بيني أرابياتا', carbsPer100g: 29 },
  { name: 'Pizza', ar: 'بيتزا', carbsPer100g: 33 },
  { name: 'Cheese Pizza', ar: 'بيتزا جبن', carbsPer100g: 32 },
  { name: 'Pepperoni Pizza', ar: 'بيتزا ببروني', carbsPer100g: 31 },
  { name: 'Chicken Pizza', ar: 'بيتزا دجاج', carbsPer100g: 30 },
  { name: 'Burger', ar: 'برغر', carbsPer100g: 25 },
  { name: 'Beef Burger', ar: 'برغر لحم', carbsPer100g: 24 },
  { name: 'Cheese Burger', ar: 'تشيز برغر', carbsPer100g: 25 },
  { name: 'Double Cheese Burger', ar: 'دبل تشيز برغر', carbsPer100g: 21 },
  { name: 'Chicken Burger', ar: 'برغر دجاج', carbsPer100g: 26 },
  { name: 'Crispy Chicken Burger', ar: 'برغر دجاج كرسبي', carbsPer100g: 28 },
  { name: 'Spicy Chicken Burger', ar: 'سبايسي تشكن برغر', carbsPer100g: 29 },
  { name: 'Mushroom Burger', ar: 'مشروم برغر', carbsPer100g: 23 },
  { name: 'Slider Burger', ar: 'سلايدر برغر', carbsPer100g: 27 },
  { name: 'Restaurant Beef Burger', ar: 'برغر لحم مطاعم', carbsPer100g: 24 },
  {
    name: 'Restaurant Chicken Burger',
    ar: 'برغر دجاج مطاعم',
    carbsPer100g: 27,
  },
  {
    name: 'Restaurant Crispy Burger',
    ar: 'برغر كرسبي مطاعم',
    carbsPer100g: 30,
  },
  { name: 'Restaurant Double Burger', ar: 'دبل برغر مطاعم', carbsPer100g: 22 },
  { name: 'Restaurant Mini Burger', ar: 'ميني برغر مطاعم', carbsPer100g: 28 },
  {
    name: 'Burger Meal With Fries',
    ar: 'وجبة برغر مع بطاطس',
    carbsPer100g: 30,
  },
  { name: 'Chicken Burger Meal', ar: 'وجبة برغر دجاج', carbsPer100g: 31 },
  { name: 'Kids Burger Meal', ar: 'وجبة أطفال برغر', carbsPer100g: 32 },
  { name: 'Shawarma', ar: 'شاورما', carbsPer100g: 26 },
  { name: 'Chicken Shawarma', ar: 'شاورما دجاج', carbsPer100g: 27 },
  { name: 'Beef Shawarma', ar: 'شاورما لحم', carbsPer100g: 25 },
  { name: 'Shawarma Plate', ar: 'صحن شاورما', carbsPer100g: 20 },
  { name: 'Shawarma Arabic', ar: 'شاورما عربي', carbsPer100g: 28 },
  { name: 'Shawarma Meal', ar: 'وجبة شاورما', carbsPer100g: 30 },
  { name: 'Taco', ar: 'تاكو', carbsPer100g: 27 },
  { name: 'Sandwich', ar: 'ساندويتش', carbsPer100g: 32 },
  { name: 'Chicken Sandwich', ar: 'ساندويتش دجاج', carbsPer100g: 30 },
  { name: 'Tuna Sandwich', ar: 'ساندويتش تونة', carbsPer100g: 29 },
  { name: 'Egg Sandwich', ar: 'ساندويتش بيض', carbsPer100g: 28 },
  { name: 'Club Sandwich', ar: 'كلوب ساندويتش', carbsPer100g: 27 },
  { name: 'Sub Sandwich', ar: 'صب ساندويتش', carbsPer100g: 32 },
  { name: 'Chicken Wrap', ar: 'راب دجاج', carbsPer100g: 30 },
  { name: 'Crispy Chicken Wrap', ar: 'راب دجاج كرسبي', carbsPer100g: 32 },
  { name: 'French Fries', ar: 'بطاطس مقلية', carbsPer100g: 41 },
  { name: 'Curly Fries', ar: 'بطاطس كيرلي', carbsPer100g: 44 },
  { name: 'Wedges', ar: 'بطاطس ودجز', carbsPer100g: 35 },
  { name: 'Hash Browns', ar: 'هاش براون', carbsPer100g: 32 },
  { name: 'Loaded Fries', ar: 'بطاطس بالجبن والصوص', carbsPer100g: 34 },
  { name: 'Mashed Potato', ar: 'بطاطس مهروسة', carbsPer100g: 17 },
  { name: 'Baked Potato', ar: 'بطاطس مشوية', carbsPer100g: 21 },
  { name: 'Arabic Bread', ar: 'خبز عربي', carbsPer100g: 55 },
  { name: 'Toast', ar: 'توست', carbsPer100g: 49 },
  { name: 'Samoli Bread', ar: 'خبز صامولي', carbsPer100g: 50 },
  { name: 'Croissant', ar: 'كرواسون', carbsPer100g: 46 },
  { name: 'Pancake', ar: 'بان كيك', carbsPer100g: 28 },
  { name: 'Waffle', ar: 'وافل', carbsPer100g: 33 },
  { name: 'Hummus', ar: 'حمص', carbsPer100g: 14 },
  { name: 'Foul', ar: 'فول', carbsPer100g: 19 },
  { name: 'Falafel', ar: 'فلافل', carbsPer100g: 31 },
  { name: 'Fatteh', ar: 'فتة', carbsPer100g: 24 },
  { name: 'Fattoush', ar: 'فتوش', carbsPer100g: 9 },
  { name: 'Tabbouleh', ar: 'تبولة', carbsPer100g: 12 },
  { name: 'Greek Salad', ar: 'سلطة يونانية', carbsPer100g: 4 },
  { name: 'Caesar Salad', ar: 'سلطة سيزر', carbsPer100g: 8 },
  { name: 'Lentil Soup', ar: 'شوربة عدس', carbsPer100g: 12 },
  { name: 'Chicken Soup', ar: 'شوربة دجاج', carbsPer100g: 5 },
  { name: 'Vegetable Soup', ar: 'شوربة خضار', carbsPer100g: 8 },
  { name: 'Mushroom Soup', ar: 'شوربة فطر', carbsPer100g: 7 },
  { name: 'Cream Soup', ar: 'شوربة كريمة', carbsPer100g: 9 },
  { name: 'Tomato Soup', ar: 'شوربة طماطم', carbsPer100g: 10 },
  { name: 'Chicken Curry', ar: 'إيدام دجاج بالكاري', carbsPer100g: 8 },
  { name: 'Chicken Stew', ar: 'إيدام دجاج', carbsPer100g: 7 },
  { name: 'Meat Stew', ar: 'إيدام لحم', carbsPer100g: 6 },
  { name: 'Vegetable Stew', ar: 'إيدام خضار', carbsPer100g: 10 },
  { name: 'Okra Stew', ar: 'إيدام بامية', carbsPer100g: 8 },
  { name: 'Molokhia', ar: 'ملوخية', carbsPer100g: 6 },
  { name: 'Pea Stew', ar: 'إيدام بازلاء', carbsPer100g: 13 },
  { name: 'Bean Stew', ar: 'إيدام فاصوليا', carbsPer100g: 14 },
  { name: 'Potato Stew', ar: 'إيدام بطاطس', carbsPer100g: 15 },
  { name: 'Eggplant Stew', ar: 'إيدام باذنجان', carbsPer100g: 8 },
  { name: 'Mixed Vegetable Curry', ar: 'إيدام خضار بالكاري', carbsPer100g: 12 },
  { name: 'Chickpea Stew', ar: 'إيدام حمص', carbsPer100g: 18 },
  { name: 'Lentil Stew', ar: 'إيدام عدس', carbsPer100g: 20 },
  { name: 'Spinach Stew', ar: 'إيدام سبانخ', carbsPer100g: 7 },
  { name: 'Fish Stew', ar: 'إيدام سمك', carbsPer100g: 5 },
  { name: 'Shrimp Stew', ar: 'إيدام روبيان', carbsPer100g: 6 },
  { name: 'Chicken Salona', ar: 'صالونة دجاج', carbsPer100g: 9 },
  { name: 'Meat Salona', ar: 'صالونة لحم', carbsPer100g: 8 },
  { name: 'Vegetable Salona', ar: 'صالونة خضار', carbsPer100g: 12 },
  { name: 'Chicken Breast', ar: 'صدر دجاج', carbsPer100g: 0 },
  { name: 'Grilled Chicken', ar: 'دجاج مشوي', carbsPer100g: 0 },
  { name: 'Fried Chicken', ar: 'دجاج مقلي', carbsPer100g: 12 },
  { name: 'Broasted Chicken', ar: 'بروستد دجاج', carbsPer100g: 13 },
  { name: 'Chicken Nuggets', ar: 'ناجتس دجاج', carbsPer100g: 18 },
  { name: 'Chicken Strips', ar: 'ستربس دجاج', carbsPer100g: 20 },
  { name: 'Chicken Popcorn', ar: 'بوب كورن دجاج', carbsPer100g: 22 },
  { name: 'Chicken Wings', ar: 'أجنحة دجاج', carbsPer100g: 8 },
  { name: 'Grilled Meat', ar: 'لحم مشوي', carbsPer100g: 0 },
  { name: 'Kebab', ar: 'كباب', carbsPer100g: 3 },
  { name: 'Shish Tawook', ar: 'شيش طاووق', carbsPer100g: 2 },
  { name: 'Koobideh', ar: 'كباب كوبيده', carbsPer100g: 4 },
  { name: 'Mixed Grill', ar: 'مشكل مشاوي', carbsPer100g: 2 },
  { name: 'Grilled Fish', ar: 'سمك مشوي', carbsPer100g: 0 },
  { name: 'Fried Fish', ar: 'سمك مقلي', carbsPer100g: 10 },
  { name: 'Shrimp', ar: 'روبيان', carbsPer100g: 1 },
  { name: 'Fried Shrimp', ar: 'روبيان مقلي', carbsPer100g: 18 },
  { name: 'Eggs', ar: 'بيض', carbsPer100g: 1 },
  { name: 'Omelette', ar: 'أومليت', carbsPer100g: 2 },
  { name: 'Shakshuka', ar: 'شكشوكة', carbsPer100g: 6 },
  { name: 'Scrambled Eggs', ar: 'بيض مخفوق', carbsPer100g: 2 },
  { name: 'Cheese', ar: 'جبن', carbsPer100g: 2 },
  { name: 'Labneh', ar: 'لبنة', carbsPer100g: 4 },
  { name: 'Greek Yogurt', ar: 'زبادي يوناني', carbsPer100g: 4 },
  { name: 'Yogurt', ar: 'زبادي', carbsPer100g: 5 },
  { name: 'Oats', ar: 'شوفان', carbsPer100g: 66 },
  { name: 'Corn Flakes', ar: 'كورن فليكس', carbsPer100g: 84 },
  { name: 'Granola', ar: 'جرانولا', carbsPer100g: 64 },
  { name: 'Cereal', ar: 'حبوب إفطار', carbsPer100g: 78 },
  { name: 'Rice Krispies', ar: 'رايس كرسبيز', carbsPer100g: 88 },
  { name: 'Protein Bar', ar: 'بار بروتين', carbsPer100g: 35 },
  { name: 'Energy Bar', ar: 'بار طاقة', carbsPer100g: 60 },
  { name: 'Apple', ar: 'تفاح', carbsPer100g: 14 },
  { name: 'Banana', ar: 'موز', carbsPer100g: 23 },
  { name: 'Orange', ar: 'برتقال', carbsPer100g: 12 },
  { name: 'Grapes', ar: 'عنب', carbsPer100g: 18 },
  { name: 'Mango', ar: 'مانجو', carbsPer100g: 15 },
  { name: 'Watermelon', ar: 'بطيخ', carbsPer100g: 8 },
  { name: 'Strawberry', ar: 'فراولة', carbsPer100g: 8 },
  { name: 'Dates', ar: 'تمر', carbsPer100g: 75 },
  { name: 'Milk', ar: 'حليب', carbsPer100g: 5 },
  { name: 'Juice', ar: 'عصير', carbsPer100g: 11 },
  { name: 'Orange Juice', ar: 'عصير برتقال', carbsPer100g: 10 },
  { name: 'Apple Juice', ar: 'عصير تفاح', carbsPer100g: 11 },
  { name: 'Mango Juice', ar: 'عصير مانجو', carbsPer100g: 13 },
  { name: 'Soft Drink', ar: 'مشروب غازي', carbsPer100g: 11 },
  { name: 'Iced Tea', ar: 'شاي مثلج', carbsPer100g: 8 },
  { name: 'Milkshake', ar: 'ميلك شيك', carbsPer100g: 18 },
  { name: 'Latte', ar: 'لاتيه', carbsPer100g: 5 },
  { name: 'Mocha', ar: 'موكا', carbsPer100g: 12 },
  { name: 'Frappuccino', ar: 'فرابتشينو', carbsPer100g: 16 },
  { name: 'Cake', ar: 'كيك', carbsPer100g: 55 },
  { name: 'Donut', ar: 'دونات', carbsPer100g: 50 },
  { name: 'Ice Cream', ar: 'آيس كريم', carbsPer100g: 24 },
  { name: 'Cheesecake', ar: 'تشيز كيك', carbsPer100g: 32 },
  { name: 'Brownie', ar: 'براوني', carbsPer100g: 57 },
  { name: 'Cookies', ar: 'كوكيز', carbsPer100g: 65 },
  { name: 'Muffin', ar: 'مافن', carbsPer100g: 48 },
  { name: 'Cinnamon Roll', ar: 'سينابون', carbsPer100g: 53 },
  { name: 'Chocolate', ar: 'شوكولاتة', carbsPer100g: 60 },
  { name: 'Potato Chips', ar: 'شيبس', carbsPer100g: 53 },
  { name: 'Tortilla Chips', ar: 'شيبس تورتيلا', carbsPer100g: 64 },
  { name: 'Popcorn', ar: 'فشار', carbsPer100g: 78 },
  { name: 'Nuts', ar: 'مكسرات', carbsPer100g: 20 },
  { name: 'Nachos', ar: 'ناتشوز', carbsPer100g: 35 },
  { name: 'Onion Rings', ar: 'حلقات بصل', carbsPer100g: 31 },
  { name: 'Mozzarella Sticks', ar: 'أصابع موزاريلا', carbsPer100g: 25 },
  { name: 'Spring Rolls', ar: 'سبرنغ رول', carbsPer100g: 28 },
  { name: 'Samosa', ar: 'سمبوسة', carbsPer100g: 32 },
  { name: 'Dumplings', ar: 'دامبلنغ', carbsPer100g: 24 },
  { name: 'Sushi', ar: 'سوشي', carbsPer100g: 28 },
  { name: 'Chicken Fried Rice', ar: 'أرز مقلي بالدجاج', carbsPer100g: 25 },
  { name: 'Noodles', ar: 'نودلز', carbsPer100g: 29 },
  { name: 'Ramen', ar: 'رامن', carbsPer100g: 24 },
  { name: 'Dynamite Shrimp', ar: 'داينمايت شرمب', carbsPer100g: 22 },
  { name: 'Quesadilla', ar: 'كاساديا', carbsPer100g: 27 },
  { name: 'Burrito', ar: 'بوريتو', carbsPer100g: 24 },
  { name: 'Fajita', ar: 'فاهيتا', carbsPer100g: 12 },
  { name: 'Tortilla Wrap', ar: 'خبز تورتيلا', carbsPer100g: 49 },
  { name: 'Snickers', ar: 'سنيكرز', carbsPer100g: 61 },
  { name: 'KitKat', ar: 'كت كات', carbsPer100g: 65 },
  { name: 'Galaxy', ar: 'جالكسي', carbsPer100g: 59 },
  { name: 'Twix', ar: 'تويكس', carbsPer100g: 64 },
  { name: 'Mars', ar: 'مارس', carbsPer100g: 70 },
  { name: 'Bounty', ar: 'باونتي', carbsPer100g: 58 },
  { name: 'M&Ms', ar: 'إم آند إمز', carbsPer100g: 72 },

  {
    name: 'Saudi Breakfast Plate',
    ar: 'فطور سعودي',
    carbsPer100g: 28,
    group: 'local',
  },
  { name: 'Tamees', ar: 'تميس', carbsPer100g: 56, group: 'bakery' },
  { name: 'Ful Tamees', ar: 'فول وتميس', carbsPer100g: 36, group: 'local' },
  {
    name: 'Masoob With Cream',
    ar: 'معصوب بالقشطة',
    carbsPer100g: 48,
    group: 'dessert',
  },
  { name: 'Areeka', ar: 'عريكة', carbsPer100g: 45, group: 'local' },
  { name: 'Matazeez', ar: 'مطازيز', carbsPer100g: 22, group: 'local' },
  { name: 'Haneeth', ar: 'حنيذ', carbsPer100g: 18, group: 'local' },
  { name: 'Madfoon Rice', ar: 'رز مدفون', carbsPer100g: 26, group: 'local' },
  {
    name: 'Kabsa With Chicken',
    ar: 'كبسة دجاج',
    carbsPer100g: 24,
    group: 'local',
  },
  { name: 'Kabsa With Meat', ar: 'كبسة لحم', carbsPer100g: 23, group: 'local' },
  { name: 'Mandi Chicken', ar: 'مندي دجاج', carbsPer100g: 25, group: 'local' },
  { name: 'Mandi Meat', ar: 'مندي لحم', carbsPer100g: 24, group: 'local' },
  {
    name: 'Grilled Chicken With Rice',
    ar: 'دجاج مشوي مع رز',
    carbsPer100g: 22,
    group: 'main',
  },
  {
    name: 'Broasted Meal',
    ar: 'وجبة بروستد',
    carbsPer100g: 30,
    group: 'fastfood',
  },
  {
    name: 'Chicken Nuggets Meal',
    ar: 'وجبة ناجتس',
    carbsPer100g: 34,
    group: 'fastfood',
  },
  {
    name: 'Zinger Sandwich',
    ar: 'ساندويتش زنجر',
    carbsPer100g: 29,
    group: 'fastfood',
  },
  {
    name: 'Crispy Chicken Meal',
    ar: 'وجبة دجاج كرسبي',
    carbsPer100g: 32,
    group: 'fastfood',
  },
  {
    name: 'Philly Steak Sandwich',
    ar: 'ساندويتش فيلي ستيك',
    carbsPer100g: 27,
    group: 'fastfood',
  },
  { name: 'Hot Dog', ar: 'هوت دوق', carbsPer100g: 28, group: 'fastfood' },
  {
    name: 'Chicken Caesar Wrap',
    ar: 'راب سيزر دجاج',
    carbsPer100g: 25,
    group: 'fastfood',
  },
  {
    name: 'Manakeesh Cheese',
    ar: 'مناقيش جبن',
    carbsPer100g: 36,
    group: 'bakery',
  },
  {
    name: 'Manakeesh Zaatar',
    ar: 'مناقيش زعتر',
    carbsPer100g: 42,
    group: 'bakery',
  },
  {
    name: 'Cheese Fatayer',
    ar: 'فطيرة جبن',
    carbsPer100g: 35,
    group: 'bakery',
  },
  {
    name: 'Spinach Fatayer',
    ar: 'فطيرة سبانخ',
    carbsPer100g: 33,
    group: 'bakery',
  },
  { name: 'Meat Pie', ar: 'فطيرة لحم', carbsPer100g: 31, group: 'bakery' },
  {
    name: 'Cheese Sambosa',
    ar: 'سمبوسة جبن',
    carbsPer100g: 34,
    group: 'snack',
  },
  { name: 'Meat Sambosa', ar: 'سمبوسة لحم', carbsPer100g: 31, group: 'snack' },
  {
    name: 'Potato Sambosa',
    ar: 'سمبوسة بطاطس',
    carbsPer100g: 38,
    group: 'snack',
  },
  { name: 'Luqaimat', ar: 'لقيمات', carbsPer100g: 52, group: 'dessert' },
  { name: 'Kunafa', ar: 'كنافة', carbsPer100g: 45, group: 'dessert' },
  { name: 'Basbousa', ar: 'بسبوسة', carbsPer100g: 56, group: 'dessert' },
  { name: 'Baklava', ar: 'بقلاوة', carbsPer100g: 61, group: 'dessert' },
  { name: 'Umm Ali', ar: 'أم علي', carbsPer100g: 31, group: 'dessert' },
  {
    name: 'Rice Pudding',
    ar: 'رز بالحليب',
    carbsPer100g: 22,
    group: 'dessert',
  },
  { name: 'Custard', ar: 'كاسترد', carbsPer100g: 21, group: 'dessert' },
  {
    name: 'Crepe Chocolate',
    ar: 'كريب شوكولاتة',
    carbsPer100g: 44,
    group: 'dessert',
  },
  { name: 'French Toast', ar: 'فرنش توست', carbsPer100g: 32, group: 'dessert' },
  { name: 'Churros', ar: 'تشوروز', carbsPer100g: 49, group: 'dessert' },
  { name: 'Acai Bowl', ar: 'أساي بول', carbsPer100g: 26, group: 'snack' },
  { name: 'Fruit Salad', ar: 'سلطة فواكه', carbsPer100g: 15, group: 'fruit' },
  { name: 'Pineapple', ar: 'أناناس', carbsPer100g: 13, group: 'fruit' },
  { name: 'Kiwi', ar: 'كيوي', carbsPer100g: 15, group: 'fruit' },
  { name: 'Pear', ar: 'كمثرى', carbsPer100g: 15, group: 'fruit' },
  { name: 'Peach', ar: 'خوخ', carbsPer100g: 10, group: 'fruit' },
  { name: 'Blueberry', ar: 'توت أزرق', carbsPer100g: 14, group: 'fruit' },
  { name: 'Raspberry', ar: 'توت أحمر', carbsPer100g: 12, group: 'fruit' },
  { name: 'Avocado', ar: 'أفوكادو', carbsPer100g: 9, group: 'fruit' },
  { name: 'Carrot Sticks', ar: 'أعواد جزر', carbsPer100g: 10, group: 'snack' },
  {
    name: 'Cucumber Slices',
    ar: 'شرائح خيار',
    carbsPer100g: 4,
    group: 'snack',
  },
  {
    name: 'Greek Yogurt With Honey',
    ar: 'زبادي يوناني بالعسل',
    carbsPer100g: 14,
    group: 'snack',
  },
  {
    name: 'Yogurt With Granola',
    ar: 'زبادي مع جرانولا',
    carbsPer100g: 24,
    group: 'snack',
  },
  {
    name: 'Peanut Butter Toast',
    ar: 'توست بزبدة الفول السوداني',
    carbsPer100g: 34,
    group: 'snack',
  },
  { name: 'Rice Cakes', ar: 'رايس كيك', carbsPer100g: 82, group: 'snack' },
  { name: 'Crackers', ar: 'كراكرز', carbsPer100g: 67, group: 'snack' },
  { name: 'Pretzels', ar: 'بريتزل', carbsPer100g: 80, group: 'snack' },
  {
    name: 'Trail Mix',
    ar: 'مكسرات وفواكه مجففة',
    carbsPer100g: 44,
    group: 'snack',
  },
  { name: 'Roasted Corn', ar: 'ذرة مشوية', carbsPer100g: 21, group: 'snack' },
  { name: 'Corn Cup', ar: 'كوب ذرة', carbsPer100g: 24, group: 'snack' },
  { name: 'Sweet Potato', ar: 'بطاطا حلوة', carbsPer100g: 20, group: 'main' },
  { name: 'Quinoa Bowl', ar: 'طبق كينوا', carbsPer100g: 21, group: 'healthy' },
  { name: 'Bulgur', ar: 'برغل', carbsPer100g: 19, group: 'healthy' },
  { name: 'Couscous', ar: 'كسكس', carbsPer100g: 23, group: 'main' },
  { name: 'Chicken Bowl', ar: 'بول دجاج', carbsPer100g: 18, group: 'healthy' },
  { name: 'Poke Bowl', ar: 'بوكي بول', carbsPer100g: 21, group: 'healthy' },
  {
    name: 'Chicken Burrito Bowl',
    ar: 'بول بوريتو دجاج',
    carbsPer100g: 24,
    group: 'fastfood',
  },
  {
    name: 'Chicken Taco',
    ar: 'تاكو دجاج',
    carbsPer100g: 27,
    group: 'fastfood',
  },
  { name: 'Beef Taco', ar: 'تاكو لحم', carbsPer100g: 26, group: 'fastfood' },
  {
    name: 'Chicken Quesadilla',
    ar: 'كاساديا دجاج',
    carbsPer100g: 28,
    group: 'fastfood',
  },
  {
    name: 'Sushi California Roll',
    ar: 'سوشي كاليفورنيا رول',
    carbsPer100g: 30,
    group: 'main',
  },
  {
    name: 'Sushi Salmon Roll',
    ar: 'سوشي سلمون رول',
    carbsPer100g: 27,
    group: 'main',
  },
  { name: 'Pad Thai', ar: 'باد تاي', carbsPer100g: 28, group: 'main' },
  {
    name: 'Chicken Noodles',
    ar: 'نودلز دجاج',
    carbsPer100g: 30,
    group: 'main',
  },
  { name: 'Beef Noodles', ar: 'نودلز لحم', carbsPer100g: 29, group: 'main' },
  {
    name: 'Dumpling Soup',
    ar: 'شوربة دامبلنغ',
    carbsPer100g: 16,
    group: 'main',
  },
  {
    name: 'Tom Yum Soup',
    ar: 'شوربة توم يوم',
    carbsPer100g: 5,
    group: 'healthy',
  },
  { name: 'Matcha Latte', ar: 'ماتشا لاتيه', carbsPer100g: 7, group: 'drink' },
  {
    name: 'Spanish Latte',
    ar: 'سبانش لاتيه',
    carbsPer100g: 10,
    group: 'drink',
  },
  {
    name: 'Caramel Macchiato',
    ar: 'كراميل ماكياتو',
    carbsPer100g: 12,
    group: 'drink',
  },
  { name: 'Hot Chocolate', ar: 'هوت شوكليت', carbsPer100g: 14, group: 'drink' },
  { name: 'Americano', ar: 'أمريكانو', carbsPer100g: 0, group: 'drink' },
  { name: 'Black Coffee', ar: 'قهوة سوداء', carbsPer100g: 0, group: 'drink' },
  { name: 'Arabic Coffee', ar: 'قهوة عربية', carbsPer100g: 1, group: 'drink' },
  { name: 'Tea With Sugar', ar: 'شاي بسكر', carbsPer100g: 8, group: 'drink' },
  { name: 'Green Tea', ar: 'شاي أخضر', carbsPer100g: 0, group: 'drink' },
  { name: 'Water', ar: 'ماء', carbsPer100g: 0, group: 'drink' },
  { name: 'Sparkling Water', ar: 'ماء غازي', carbsPer100g: 0, group: 'drink' },
  {
    name: 'Diet Soft Drink',
    ar: 'مشروب غازي دايت',
    carbsPer100g: 0,
    group: 'drink',
  },
  { name: 'Energy Drink', ar: 'مشروب طاقة', carbsPer100g: 11, group: 'drink' },
  { name: 'Sports Drink', ar: 'مشروب رياضي', carbsPer100g: 6, group: 'drink' },
  { name: 'Laban', ar: 'لبن', carbsPer100g: 5, group: 'drink' },
  {
    name: 'Chocolate Milk',
    ar: 'حليب شوكولاتة',
    carbsPer100g: 10,
    group: 'drink',
  },
  {
    name: 'Strawberry Milk',
    ar: 'حليب فراولة',
    carbsPer100g: 11,
    group: 'drink',
  },
  {
    name: 'Protein Shake',
    ar: 'مشروب بروتين',
    carbsPer100g: 5,
    group: 'drink',
  },
  { name: 'Smoothie Berry', ar: 'سموذي توت', carbsPer100g: 14, group: 'drink' },
  {
    name: 'Smoothie Mango',
    ar: 'سموذي مانجو',
    carbsPer100g: 16,
    group: 'drink',
  },
  {
    name: 'Lemon Mint Juice',
    ar: 'عصير ليمون نعناع',
    carbsPer100g: 12,
    group: 'drink',
  },
  {
    name: 'Pomegranate Juice',
    ar: 'عصير رمان',
    carbsPer100g: 14,
    group: 'drink',
  },
  { name: 'Carrot Juice', ar: 'عصير جزر', carbsPer100g: 10, group: 'drink' },
  {
    name: 'Watermelon Juice',
    ar: 'عصير بطيخ',
    carbsPer100g: 8,
    group: 'drink',
  },
  { name: 'Iced Coffee', ar: 'آيس كوفي', carbsPer100g: 8, group: 'drink' },
  { name: 'Cold Brew', ar: 'كولد برو', carbsPer100g: 0, group: 'drink' },
  { name: 'Bubble Tea', ar: 'بابل تي', carbsPer100g: 18, group: 'drink' },
];

const POPULAR_MEAL_NAMES = [
  'Kabsa',
  'Mandi',
  'Shawarma',
  'Burger',
  'Pizza',
  'Pasta',
  'Rice',
  'French Fries',
  'Chicken Breast',
  'Dates',
  'Milk',
  'Orange Juice',
  'Luqaimat',
  'Tamees',
  'Broasted Meal',
  'Spanish Latte',
];

const MEAL_CATEGORIES = [
  { key: 'popular', label: 'الأكثر استخدامًا', icon: '⭐' },
  { key: 'favorites', label: 'المفضلة', icon: '❤️' },
  { key: 'all', label: 'الكل', icon: '✨' },
  { key: 'local', label: 'محلي', icon: '🇸🇦' },
  { key: 'main', label: 'وجبات', icon: '🍽️' },
  { key: 'fastfood', label: 'مطاعم', icon: '🍔' },
  { key: 'bakery', label: 'مخبوزات', icon: '🥖' },
  { key: 'healthy', label: 'صحي', icon: '🥗' },
  { key: 'fruit', label: 'فواكه', icon: '🍎' },
  { key: 'dessert', label: 'حلويات', icon: '🍰' },
  { key: 'snack', label: 'سناكات', icon: '🍿' },
  { key: 'drink', label: 'مشروبات', icon: '🥤' },
];

function getMealCategory(meal) {
  if (meal.group) return meal.group;

  const text = `${meal.name} ${meal.ar}`.toLowerCase();

  if (
    /juice|drink|tea|coffee|latte|mocha|milk|frappuccino|water|smoothie|laban|قهوة|شاي|عصير|مشروب|حليب|ماء|لبن|لاتيه|موكا/.test(
      text
    )
  )
    return 'drink';
  if (
    /cake|donut|ice cream|cheesecake|brownie|cookies|muffin|cinnamon|chocolate|snickers|kitkat|galaxy|twix|mars|bounty|m&ms|كيك|دونات|آيس|تشيز|براوني|كوكيز|مافن|سينابون|شوكولاتة|سنيكرز|كت كات|جالكسي|تويكس|مارس|باونتي/.test(
      text
    )
  )
    return 'dessert';
  if (
    /apple|banana|orange|grapes|mango|watermelon|strawberry|dates|تفاح|موز|برتقال|عنب|مانجو|بطيخ|فراولة|تمر/.test(
      text
    )
  )
    return 'fruit';
  if (
    /chips|popcorn|nuts|nachos|rings|sticks|rolls|samosa|snack|شيبس|فشار|مكسرات|ناتشوز|حلقات|أصابع|سبرنغ|سمبوسة/.test(
      text
    )
  )
    return 'snack';
  if (
    /bread|toast|croissant|pancake|waffle|fatayer|خبز|توست|كرواسون|بان كيك|وافل|فطيرة/.test(
      text
    )
  )
    return 'bakery';
  if (
    /salad|soup|yogurt|oats|quinoa|grilled|egg|cheese|labneh|سلطة|شوربة|زبادي|شوفان|كينوا|مشوي|بيض|جبن|لبنة/.test(
      text
    )
  )
    return 'healthy';
  if (
    /kabsa|mandi|bukhari|saleeg|jareesh|harees|margoog|qursan|masoub|mutabbaq|كبسة|مندي|بخاري|سليق|جريش|هريس|مرقوق|قرصان|معصوب|مطبق/.test(
      text
    )
  )
    return 'local';
  if (
    /burger|pizza|shawarma|fries|sandwich|wrap|taco|burrito|quesadilla|برغر|بيتزا|شاورما|بطاطس|ساندويتش|راب|تاكو|بوريتو|كاساديا/.test(
      text
    )
  )
    return 'fastfood';

  return 'main';
}

function getMealIcon(meal) {
  const category = getMealCategory(meal);
  const icons = {
    popular: '⭐',
    favorites: '❤️',
    local: '🇸🇦',
    main: '🍽️',
    fastfood: '🍔',
    bakery: '🥖',
    healthy: '🥗',
    fruit: '🍎',
    dessert: '🍰',
    snack: '🍿',
    drink: '🥤',
    all: '✨',
  };

  return icons[category] || '🍽️';
}

function getMealCategoryLabel(meal) {
  const category = getMealCategory(meal);
  return MEAL_CATEGORIES.find((item) => item.key === category)?.label || 'وجبة';
}

function getMealQuickPortions(meal) {
  const category = getMealCategory(meal);

  if (category === 'drink') {
    return [
      { label: 'كوب 250ml', grams: 250 },
      { label: 'كبير 400ml', grams: 400 },
      { label: 'علبة 330ml', grams: 330 },
    ];
  }

  if (category === 'snack' || category === 'dessert') {
    return [
      { label: 'صغير 50g', grams: 50 },
      { label: 'متوسط 100g', grams: 100 },
      { label: 'كبير 150g', grams: 150 },
    ];
  }

  if (category === 'fruit') {
    return [
      { label: 'حبة 120g', grams: 120 },
      { label: 'كوب 150g', grams: 150 },
      { label: 'طبق 250g', grams: 250 },
    ];
  }

  return [
    { label: 'صحن 200g', grams: 200 },
    { label: 'وجبة 300g', grams: 300 },
    { label: 'كبير 450g', grams: 450 },
  ];
}

function getFilteredMeals(meals, category, query, favoriteNames = []) {
  const normalizedQuery = String(query || '')
    .trim()
    .toLowerCase();
  const favorites = new Set(favoriteNames);

  return meals
    .filter((meal) => {
      const mealCategory = getMealCategory(meal);
      const isFavorite = favorites.has(meal.name);
      const isPopular = POPULAR_MEAL_NAMES.includes(meal.name);
      const matchesCategory =
        category === 'all' ||
        (category === 'favorites' && isFavorite) ||
        (category === 'popular' && isPopular) ||
        mealCategory === category;

      const matchesSearch =
        !normalizedQuery ||
        `${meal.name} ${meal.ar} ${mealCategory}`
          .toLowerCase()
          .includes(normalizedQuery);

      return matchesCategory && matchesSearch;
    })
    .slice(0, 72);
}

const RANGE_OPTIONS = [
  { key: '7d', label: 'أسبوع', days: 7 },
  { key: '30d', label: 'شهر', days: 30 },
  { key: '90d', label: '3 شهور', days: 90 },
  { key: '180d', label: '6 شهور', days: 180 },
  { key: '365d', label: 'سنة', days: 365 },
];

const TIMELINE_FILTERS = [
  { key: 'all', label: 'الكل' },
  { key: 'reading', label: 'قراءات' },
  { key: 'dose', label: 'جرعات' },
  { key: 'alert', label: 'تنبيهات' },
  { key: 'report', label: 'تقارير' },
  { key: 'emergency', label: 'طوارئ' },
  { key: 'lifestyle', label: 'ماء/رياضة' },
  { key: 'location', label: 'موقع' },
  { key: 'care', label: 'علاج' },
  { key: 'contact', label: 'تواصل' },
];

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.round(Math.random() * 100000)}`;
}

function toNum(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function limit(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function formatDate(timestamp) {
  if (!timestamp) return 'غير متاح';
  return new Date(timestamp).toLocaleString('ar-SA', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function createActivity(kind, text, timestamp = Date.now()) {
  return { id: uid('activity'), kind, text, timestamp };
}

function createAlert(
  title,
  message,
  severity = 'warning',
  timestamp = Date.now()
) {
  return {
    id: uid('alert'),
    title,
    message,
    severity,
    timestamp,
    resolved: false,
  };
}

function getGlucoseStatus(glucose) {
  if (glucose < 70) {
    return {
      label: 'منخفض',
      color: '#EF4444',
      icon: '⚠️',
      message:
        'القراءة منخفضة. يحتاج المريض إلى 15 جم كربوهيدرات سريعة ثم إعادة القياس بعد 15 دقيقة.',
    };
  }

  if (glucose <= 180) {
    return {
      label: 'مستقر',
      color: '#4ADE80',
      icon: '✅',
      message: 'القراءة ضمن النطاق الآمن للمراقبة الحالية.',
    };
  }

  if (glucose <= 250) {
    return {
      label: 'مرتفع',
      color: '#FB923C',
      icon: '🔔',
      message: 'القراءة مرتفعة. يفضل فحص جديد ومراجعة الجرعة والوجبة.',
    };
  }

  return {
    label: 'حرج',
    color: '#FB7185',
    icon: '🚨',
    message: 'القراءة حرجة. ينصح بتصعيد الحالة للطبيب أو الطوارئ.',
  };
}

function getRiskMeta(glucose) {
  if (glucose >= 80 && glucose <= 120)
    return { score: 12, color: '#38BDF8', label: 'مثالي' };
  if ((glucose >= 70 && glucose < 80) || (glucose > 120 && glucose <= 180))
    return { score: 28, color: '#4ADE80', label: 'مقبول' };
  if (glucose > 180 && glucose <= 250)
    return { score: 68, color: '#FB923C', label: 'مرتفع' };
  return { score: 90, color: '#FB7185', label: 'خطر' };
}

function getTrend(history) {
  const recent = history.slice(0, 4);
  if (recent.length < 2)
    return { label: 'غير واضح', icon: '➖', color: '#CBD5E1' };

  const newest = recent[0].value;
  const oldest = recent[recent.length - 1].value;
  const delta = newest - oldest;

  if (delta >= 18) return { label: 'صاعد', icon: '📈', color: '#FB7185' };
  if (delta <= -18) return { label: 'هابط', icon: '📉', color: '#38BDF8' };
  return { label: 'مستقر', icon: '➖', color: '#4ADE80' };
}

function calculateDose(glucose, carbs) {
  const correctionDose = Math.max(0, (toNum(glucose) - 120) / 45);
  const mealDose = Math.max(0, toNum(carbs) / 15);
  let aiAdjustment = 0;

  if (glucose < 70) aiAdjustment = -1;
  else if (glucose > 250 && carbs > 60) aiAdjustment = 0.5;
  else if (glucose > 180 && carbs > 40) aiAdjustment = 0.3;

  const total = Math.max(0, correctionDose + mealDose + aiAdjustment);

  return {
    correctionDose: correctionDose.toFixed(1),
    mealDose: mealDose.toFixed(1),
    aiAdjustment: aiAdjustment.toFixed(1),
    total: total.toFixed(1),
  };
}


const EXERCISE_PLAN_OPTIONS = [
  { key: 'none', label: 'بدون رياضة', icon: '🛋️' },
  { key: 'walking', label: 'مشي', icon: '🚶' },
  { key: 'cardio', label: 'كارديو/جري', icon: '🏃' },
  { key: 'resistance', label: 'مقاومة/حديد', icon: '🏋️' },
  { key: 'hiit', label: 'HIIT عالي الشدة', icon: '⚡' },
];

const EXERCISE_INTENSITY_OPTIONS = [
  { key: 'light', label: 'خفيفة' },
  { key: 'medium', label: 'متوسطة' },
  { key: 'high', label: 'عالية' },
];

function getExercisePlanMeta(type = 'none', intensity = 'medium', rawMinutes = 0) {
  const minutes = limit(Math.round(toNum(rawMinutes, 0)), 0, 240);
  const option =
    EXERCISE_PLAN_OPTIONS.find((item) => item.key === type) ||
    EXERCISE_PLAN_OPTIONS[0];
  const intensityMultiplier =
    intensity === 'high' ? 1.25 : intensity === 'light' ? 0.72 : 1;

  if (type === 'none' || minutes <= 0) {
    return {
      type: 'none',
      label: 'لا توجد رياضة مخططة',
      icon: '🛋️',
      minutes: 0,
      intensity,
      correctionAllowed: true,
      doseMultiplier: 1,
      glucoseImpact15: 0,
      glucoseImpact30: 0,
      glucoseImpact60: 0,
      summary: 'لا يوجد تعديل رياضي على التوقع أو مقترح الجرعة.',
      warning: 'الوضع الحالي محسوب كراحة بدون خطة رياضة قريبة.',
    };
  }

  const base = Math.min(55, minutes * 0.72 * intensityMultiplier);

  if (type === 'walking') {
    return {
      type,
      label: option.label,
      icon: option.icon,
      minutes,
      intensity,
      correctionAllowed: true,
      doseMultiplier: intensity === 'high' ? 0.78 : 0.86,
      glucoseImpact15: -Math.round(base * 0.25),
      glucoseImpact30: -Math.round(base * 0.55),
      glucoseImpact60: -Math.round(base * 0.82),
      summary: 'المشي غالبًا يخفض السكر تدريجيًا، لذلك AI يخفف مقترح الجرعة ويزيد تذكيرات القياس.',
      warning: 'راقب السكر قبل وبعد المشي، خصوصًا إذا فيه إنسولين نشط.',
    };
  }

  if (type === 'cardio') {
    return {
      type,
      label: option.label,
      icon: option.icon,
      minutes,
      intensity,
      correctionAllowed: intensity !== 'high',
      doseMultiplier: intensity === 'high' ? 0.62 : 0.74,
      glucoseImpact15: -Math.round(base * 0.18),
      glucoseImpact30: -Math.round(base * 0.65),
      glucoseImpact60: -Math.round(base),
      summary: 'الكارديو قد يخفض السكر بشكل أوضح من المشي، لذلك AI يقلل مقترح الجرعة ويطلب متابعة قريبة.',
      warning:
        intensity === 'high'
          ? 'مع كارديو عالي الشدة يتم تعطيل التصحيح المباشر مؤقتًا لتجنب جرعة زائدة.'
          : 'راقب علامات الهبوط أثناء الكارديو وبعده.',
    };
  }

  if (type === 'resistance') {
    const rise = Math.min(42, minutes * 0.46 * intensityMultiplier);
    return {
      type,
      label: option.label,
      icon: option.icon,
      minutes,
      intensity,
      correctionAllowed: false,
      doseMultiplier: 0.9,
      glucoseImpact15: Math.round(rise * 0.65),
      glucoseImpact30: Math.round(rise),
      glucoseImpact60: Math.round(rise * 0.35),
      summary: 'تمارين المقاومة قد ترفع السكر مؤقتًا عند بعض المرضى، لذلك AI يعطل جرعة التصحيح وقتها.',
      warning: 'لا تقترح جرعة تصحيحية مباشرة أثناء المقاومة؛ الأفضل إعادة القياس بعد 15-30 دقيقة من التمرين.',
    };
  }

  const rise = Math.min(52, minutes * 0.58 * intensityMultiplier);
  return {
    type: 'hiit',
    label: option.label,
    icon: option.icon,
    minutes,
    intensity,
    correctionAllowed: false,
    doseMultiplier: 0.72,
    glucoseImpact15: Math.round(rise),
    glucoseImpact30: Math.round(rise * 0.72),
    glucoseImpact60: -Math.round(Math.min(34, minutes * 0.32)),
    summary: 'التمارين العالية قد ترفع السكر أولًا ثم ينخفض لاحقًا، لذلك AI لا يعطي تصحيحًا مباشرًا وقتها.',
    warning: 'استخدم قياس 15 و30 دقيقة بدل قرار تصحيح سريع أثناء HIIT.',
  };
}

function adjustDoseForExercise(dose, exerciseMeta, glucose) {
  const mealDose = Math.max(0, toNum(dose.mealDose));
  const correctionDose = Math.max(0, toNum(dose.correctionDose));
  const aiAdjustment = Math.max(0, toNum(dose.aiAdjustment));
  const normalTotal = Math.max(0, toNum(dose.total));

  if (!exerciseMeta || exerciseMeta.type === 'none') {
    return {
      mealDose: mealDose.toFixed(1),
      correctionDose: correctionDose.toFixed(1),
      aiAdjustment: aiAdjustment.toFixed(1),
      total: normalTotal.toFixed(1),
      normalTotal: normalTotal.toFixed(1),
      correctionBlocked: false,
      note: 'لا توجد خطة رياضة قريبة؛ المقترح محسوب كحالة راحة.',
    };
  }

  if (!exerciseMeta.correctionAllowed) {
    const total = Math.max(0, mealDose * exerciseMeta.doseMultiplier);
    return {
      mealDose: mealDose.toFixed(1),
      correctionDose: '0.0',
      aiAdjustment: '0.0',
      total: total.toFixed(1),
      normalTotal: normalTotal.toFixed(1),
      correctionBlocked: true,
      note: `تم تعطيل جرعة التصحيح بسبب ${exerciseMeta.label}. المقترح لا يتجاوز جرعة الوجبة المعدلة للرياضة.`,
    };
  }

  const total = Math.max(
    0,
    (mealDose + correctionDose + aiAdjustment) * exerciseMeta.doseMultiplier
  );
  const reduction = Math.max(0, normalTotal - total);

  return {
    mealDose: mealDose.toFixed(1),
    correctionDose: correctionDose.toFixed(1),
    aiAdjustment: aiAdjustment.toFixed(1),
    total: total.toFixed(1),
    normalTotal: normalTotal.toFixed(1),
    correctionBlocked: false,
    note:
      reduction > 0.1
        ? `تم تخفيف المقترح بسبب ${exerciseMeta.label} بمقدار تقريبي ${reduction.toFixed(1)} وحدة.`
        : `تم أخذ ${exerciseMeta.label} بالحسبان بدون تغيير كبير على الجرعة.`,
  };
}

function getTimeBlockLabel(date = new Date()) {
  const hour = date.getHours();

  if (hour >= 5 && hour < 11) return 'الصباح';
  if (hour >= 11 && hour < 16) return 'بعد الظهر';
  if (hour >= 16 && hour < 21) return 'المساء';
  return 'الليل';
}

function getLatestDose(patient) {
  const doseLog = Array.isArray(patient?.doseLog) ? patient.doseLog : [];
  return doseLog.length ? doseLog[0] : null;
}

function getActiveInsulinEstimate(patient) {
  const latestDose = getLatestDose(patient);

  if (!latestDose) {
    return {
      activeUnits: 0,
      minutesSinceDose: null,
      label: 'لا توجد جرعة حديثة محفوظة',
    };
  }

  const minutesSinceDose = Math.max(
    0,
    Math.round((Date.now() - latestDose.timestamp) / 60000)
  );
  const remainingRatio = limit(1 - minutesSinceDose / 240, 0, 1);
  const activeUnits = Number((toNum(latestDose.units) * remainingRatio).toFixed(1));

  return {
    activeUnits,
    minutesSinceDose,
    label:
      minutesSinceDose <= 240
        ? `${activeUnits} وحدة تقريبًا نشطة من آخر جرعة`
        : 'آخر جرعة خارج نافذة التأثير التقريبية',
  };
}

function getAIPatterns(patient) {
  const history = Array.isArray(patient.history) ? patient.history : [];
  const last7d = filterHistoryByRange(history, 7);
  const last30d = filterHistoryByRange(history, 30);
  const metrics7d = getMetrics(last7d);
  const metrics30d = getMetrics(last30d);
  const nightReadings = last30d.filter((item) => {
    const hour = new Date(item.timestamp).getHours();
    return hour >= 20 || hour < 5;
  });
  const nightHighCount = nightReadings.filter((item) => item.value > 180).length;

  return {
    metrics7d,
    metrics30d,
    nightHighCount,
    hasRepeatedHigh: metrics7d.highCount >= 3 || metrics30d.highCount >= 8,
    hasRepeatedLow: metrics7d.lowCount >= 2 || metrics30d.lowCount >= 4,
    needsMoreChecks: getDailySummary(patient).readingCount < patient.goals.checksPerDay,
  };
}

function estimateCarbsFromText(rawText, defaultGrams = 250) {
  const text = String(rawText || '').trim().toLowerCase();

  if (!text) {
    return {
      found: false,
      mealName: 'غير محدد',
      mealArabic: 'غير محدد',
      grams: 0,
      estimatedCarbs: 0,
      message: 'اكتب اسم الوجبة مثل: كبسة 300g أو Burger 250g.',
    };
  }

  const gramsMatch = text.match(/(\d+(?:\.\d+)?)\s*(g|gram|grams|جرام|غرام|جم|ml|مل)/i);
  const grams = gramsMatch ? toNum(gramsMatch[1], defaultGrams) : defaultGrams;
  const normalizedText = text.replace(/[0-9.]/g, ' ');

  const meal = MEALS.find((item) => {
    const english = item.name.toLowerCase();
    const arabic = item.ar.toLowerCase();
    return normalizedText.includes(english) || normalizedText.includes(arabic);
  });

  if (!meal) {
    return {
      found: false,
      mealName: rawText,
      mealArabic: rawText,
      grams,
      estimatedCarbs: 0,
      message: 'ما حصلت الوجبة في القائمة. استخدم اختيار الوجبات أو أدخل الكارب يدويًا.',
    };
  }

  const estimatedCarbs = Number(((grams * meal.carbsPer100g) / 100).toFixed(1));

  return {
    found: true,
    mealName: meal.name,
    mealArabic: meal.ar,
    grams,
    estimatedCarbs,
    message: `${meal.ar} بكمية ${grams}g ≈ ${estimatedCarbs}g كارب`,
  };
}

function getAIRiskFromPrediction(predicted15, predicted30, predicted60) {
  const highest = Math.max(predicted15, predicted30, predicted60);
  const lowest = Math.min(predicted15, predicted30, predicted60);

  if (lowest < 70) {
    return {
      level: 'Low Risk',
      ar: 'خطر انخفاض',
      color: '#FB7185',
      icon: '⚠️',
      score: 88,
    };
  }

  if (highest >= 250) {
    return {
      level: 'Critical High',
      ar: 'ارتفاع حرج',
      color: '#FB7185',
      icon: '🚨',
      score: 92,
    };
  }

  if (highest > 180) {
    return {
      level: 'High Risk',
      ar: 'قابل للارتفاع',
      color: '#FB923C',
      icon: '🔔',
      score: 70,
    };
  }

  if (highest >= 80 && highest <= 140 && lowest >= 80) {
    return {
      level: 'Stable',
      ar: 'مستقر',
      color: '#4ADE80',
      icon: '✅',
      score: 18,
    };
  }

  return {
    level: 'Watch',
    ar: 'يحتاج متابعة',
    color: '#38BDF8',
    icon: '👁️',
    score: 38,
  };
}


function buildPatientAICoachPlan({ patient, risk, predicted15, predicted30, predicted60, carbs, activityMinutes, patterns, dose, safeDose, exerciseMeta }) {
  const plan = [];
  const currentGlucose = patient.glucose;
  const waterProgress = Math.round(
    (toNum(patient.waterMlToday, 0) / Math.max(patient.goals?.waterMl || 2000, 1)) * 100
  );

  if (currentGlucose < 70 || predicted15 < 70 || predicted30 < 70 || predicted60 < 70) {
    plan.push('اقتراح سناك/علاج انخفاض: يوجد احتمال انخفاض خلال 15-60 دقيقة. اتبع خطة الطبيب لعلاج الانخفاض، ثم أعد القياس بعد 15 دقيقة.');
    plan.push('اقتراح رياضة: لا تبدأ رياضة الآن قبل استقرار القراءة.');
  } else if (predicted15 > 250 || predicted30 > 250 || predicted60 > 250) {
    plan.push('اقتراح متابعة: القراءة المتوقعة عالية جدًا. أعد القياس خلال 15-30 دقيقة وراجع فحص الكيتون إذا استمر الارتفاع حسب إرشادات الطبيب.');
    plan.push('اقتراح نمط حياة: اشرب ماء إذا لم يكن لديك مانع طبي، وتجنب وجبة كارب إضافية حتى تتحسن القراءة.');
  } else if (predicted15 > 180 || predicted30 > 180 || predicted60 > 180) {
    plan.push('اقتراح متابعة: يوجد اتجاه ارتفاع. أعد القياس بعد 15-30 دقيقة وراجع كمية الكارب المدخلة.');
    plan.push('اقتراح رياضة: إذا لا توجد أعراض أو منع طبي، يمكن التفكير في مشي خفيف 10-15 دقيقة بدل رياضة شديدة.');
  } else {
    plan.push('الوضع المتوقع مقبول. استمر على القياس المعتاد ولا تغير الجرعات بدون توجيه طبي.');
  }

  if (carbs > 70) {
    plan.push('اقتراح وجبة: كمية الكارب عالية. قسم الوجبة أو اختر بديل أقل كارب في المرات القادمة إذا كان الارتفاع يتكرر.');
  } else if (carbs > 0 && carbs < 20 && currentGlucose <= 90) {
    plan.push('اقتراح سناك: الكارب قليل مع قراءة قريبة من المنخفض. راقب القراءة وفكر بسناك حسب خطة الطبيب.');
  }

  if (waterProgress < 50 && currentGlucose > 180) {
    plan.push('تذكير ماء: كمية الماء اليوم أقل من نصف الهدف، وهذا مهم خصوصًا مع ارتفاع السكر.');
  }

  if (patterns.needsMoreChecks) {
    plan.push('تذكير قياس: عدد القياسات اليوم أقل من هدفك اليومي.');
  }

  if (exerciseMeta?.type !== 'none') {
    plan.push(`${exerciseMeta.icon} خطة الرياضة: ${exerciseMeta.summary}`);
    if (exerciseMeta.correctionAllowed) {
      plan.push('قرار الجرعة مع الرياضة: AI خفف المقترح مقارنة بحالة الراحة، ولا يرفع الجرعة بسبب التمرين.');
    } else {
      plan.push('قرار الجرعة مع الرياضة: جرعة التصحيح معطلة مؤقتًا بسبب نوع التمرين.');
    }
  }

  plan.push(`مقترح الجرعة المعروض للمراجعة فقط: ${safeDose.total} وحدة بدل ${safeDose.normalTotal} وحدة في حالة الراحة. ${safeDose.note}`);

  return plan.slice(0, 8);
}

function buildDoctorAIRecommendations({ patient, patterns, predicted15, predicted30, predicted60, carbs, dose, safeDose, activeInsulin, exerciseMeta }) {
  const recommendations = [];
  const metrics30 = patterns.metrics30d;

  if (patterns.hasRepeatedHigh) {
    recommendations.push('مراجعة معامل الكربوهيدرات للوجبات؛ يوجد ارتفاع متكرر قد يدل أن جرعة الوجبة التقديرية غير كافية أو أن تقدير الكارب غير دقيق.');
    recommendations.push('مراجعة معامل التصحيح إذا بقيت القراءات مرتفعة بعد التصحيح خلال آخر السجلات.');
  }

  if (patterns.hasRepeatedLow) {
    recommendations.push('مراجعة الجرعات التصحيحية والنشاط البدني؛ تكرار الانخفاض قد يعني أن التصحيح قوي أو أن الرياضة غير محسوبة في القرار.');
  }

  if (patterns.nightHighCount >= 3) {
    recommendations.push('يوجد نمط ارتفاع ليلي؛ راجع وجبة العشاء، السناك الليلي، وتوقيت الجرعة مع المريض.');
  }

  if (carbs >= 70 && predicted60 > 180) {
    recommendations.push('للوجبات عالية الكارب: اقترح تثقيف المريض على وزن الوجبة أو تقسيم الكارب لتقليل الارتفاع بعد الأكل.');
  }

  if (metrics30.inRange < 60 && metrics30.average > 0) {
    recommendations.push(`نسبة الوقت داخل النطاق في آخر 30 يوم منخفضة (${metrics30.inRange}%). يفضل وضع خطة متابعة أسبوعية للمريض.`);
  }

  if (activeInsulin.activeUnits > 0 && predicted60 < 90) {
    recommendations.push('يوجد إنسولين نشط مع توقع انخفاض لاحق؛ راجع توقيت الجرعات والتنبيه للسناك حسب الخطة العلاجية.');
  }

  if (!recommendations.length) {
    recommendations.push('لا يظهر نمط خطير واضح الآن. استمر في مراقبة المتوسط، تكرار الارتفاع/الانخفاض، واستجابة المريض للوجبات.');
  }

  if (exerciseMeta?.type !== 'none') {
    recommendations.push(`خطة رياضة مضافة: ${exerciseMeta.label} لمدة ${exerciseMeta.minutes} دقيقة. ${exerciseMeta.warning}`);
    if (safeDose.correctionBlocked) {
      recommendations.push('اقتراح للطبيب: مراجعة سياسة التصحيح وقت المقاومة/HIIT؛ النظام عطّل التصحيح مؤقتًا لأنه قد لا يعكس الحاجة الفعلية للإنسولين أثناء التمرين.');
    } else {
      recommendations.push('اقتراح للطبيب: مراجعة مقدار تخفيف الجرعة حول الكارديو أو المشي حسب استجابة المريض الفعلية.');
    }
  }

  recommendations.push(`تفصيل الجرعة للمراجعة الطبية: راحة ${safeDose.normalTotal} وحدة، وبعد تعديل AI/الرياضة ${safeDose.total} وحدة. جرعة وجبة ${safeDose.mealDose}، تصحيح ${safeDose.correctionDose}.`);

  return recommendations.slice(0, 9);
}

function getRecentUnresolvedCriticalAlerts(patient) {
  const cutoff = Date.now() - CRITICAL_ALERT_REPEAT_WINDOW_MS;
  return (patient.alerts || [])
    .filter(
      (item) =>
        !item.resolved &&
        item.severity === 'critical' &&
        Number(item.timestamp || 0) >= cutoff && Number(item.timestamp || 0) <= Date.now()
    )
    .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
}

function analyzePatientAI(patient, options = {}) {
  const currentGlucose = limit(
    Math.round(toNum(options.currentGlucose, patient.glucose)),
    40,
    400
  );
  const carbs = Math.max(0, toNum(options.carbs, 0));
  const plannedExerciseType = options.plannedExerciseType || 'none';
  const plannedExerciseIntensity = options.plannedExerciseIntensity || 'medium';
  const plannedExerciseMinutes = Math.max(0, toNum(options.plannedExerciseMinutes, 0));
  const exerciseMeta = getExercisePlanMeta(
    plannedExerciseType,
    plannedExerciseIntensity,
    plannedExerciseMinutes
  );
  const activityMinutes = Math.max(
    0,
    toNum(options.activityMinutes, patient.exerciseMinutesToday || 0)
  );
  const activeInsulin = getActiveInsulinEstimate(patient);
  const latestDose = getLatestDose(patient);
  const lastDoseUnits = Math.max(
    0,
    toNum(options.lastDoseUnits, latestDose?.units || 0)
  );
  const trend = getTrend(patient.history);
  const patterns = getAIPatterns(patient);
  const timeBlock = options.timeBlock || getTimeBlockLabel();

  const trendEffect60 =
    trend.label === 'صاعد' ? 24 : trend.label === 'هابط' ? -22 : 0;
  const carbEffect60 = carbs * 1.7;
  const activeActivityEffect15 = Math.min(18, activityMinutes * 0.18);
  const activeActivityEffect30 = Math.min(34, activityMinutes * 0.34);
  const activeActivityEffect60 = Math.min(58, activityMinutes * 0.72);
  const insulinEffect15 = Math.min(34, lastDoseUnits * 5 + activeInsulin.activeUnits * 2.5);
  const insulinEffect30 = Math.min(58, lastDoseUnits * 9 + activeInsulin.activeUnits * 4.5);
  const insulinEffect60 = Math.min(95, lastDoseUnits * 15 + activeInsulin.activeUnits * 8);
  const nightFactor = timeBlock === 'الليل' && carbs > 45 ? 10 : 0;

  const predicted15 = limit(
    Math.round(
      currentGlucose +
        trendEffect60 * 0.22 +
        carbEffect60 * 0.18 -
        activeActivityEffect15 -
        insulinEffect15 +
        nightFactor * 0.25 +
        exerciseMeta.glucoseImpact15
    ),
    40,
    400
  );
  const predicted30 = limit(
    Math.round(
      currentGlucose +
        trendEffect60 * 0.45 +
        carbEffect60 * 0.38 -
        activeActivityEffect30 -
        insulinEffect30 +
        nightFactor * 0.5 +
        exerciseMeta.glucoseImpact30
    ),
    40,
    400
  );
  const predicted60 = limit(
    Math.round(
      currentGlucose +
        trendEffect60 +
        carbEffect60 -
        activeActivityEffect60 -
        insulinEffect60 +
        nightFactor +
        exerciseMeta.glucoseImpact60
    ),
    40,
    400
  );

  const risk = getAIRiskFromPrediction(predicted15, predicted30, predicted60);
  const dose = calculateDose(currentGlucose, carbs);
  const safeDose = adjustDoseForExercise(dose, exerciseMeta, currentGlucose);
  const safeDoseSuggestion =
    currentGlucose < 70
      ? 'لا يظهر مقترح جرعة عند وجود خطر انخفاض. عالج الانخفاض حسب إرشادات الطبيب.'
      : carbs <= 0
      ? 'أدخل كمية الكربوهيدرات لإظهار مقترح جرعة تقديري.'
      : safeDose.correctionBlocked
      ? `مقترح معدل: ${safeDose.total} وحدة. تم تعطيل التصحيح بسبب ${exerciseMeta.label}.`
      : exerciseMeta.type !== 'none'
      ? `مقترح معدل مع الرياضة: ${safeDose.total} وحدة بدل ${safeDose.normalTotal} وحدة في حالة الراحة.`
      : `مقترح تقديري فقط: ${safeDose.total} وحدة، ولا يتم تنفيذ أي ضخ بدون قرار المريض/الطبيب.`;

  const reminder =
    exerciseMeta.type !== 'none' && !exerciseMeta.correctionAllowed
      ? 'تذكير: أثناء المقاومة/HIIT لا تعتمد على تصحيح سريع. أعد القياس بعد 15 و30 دقيقة.'
      : risk.level === 'Low Risk'
      ? 'تذكير: أعد القياس بعد 15 دقيقة بعد علاج الانخفاض.'
      : risk.level === 'Critical High'
      ? 'تذكير: أعد القياس خلال 15-30 دقيقة وراجع فحص الكيتون أو الطبيب إذا استمر الارتفاع.'
      : patterns.needsMoreChecks
      ? 'تذكير: عدد القياسات اليوم أقل من الهدف اليومي.'
      : 'تذكير: استمر في المتابعة حسب جدولك اليومي.';

  const patientSuggestion =
    risk.level === 'Low Risk'
      ? 'يوجد احتمال انخفاض. لا تعتمد على المقترح وحده، واتبع خطة علاج الانخفاض المعتمدة من الطبيب.'
      : exerciseMeta.type !== 'none'
      ? `خطة الرياضة مفعلة: ${exerciseMeta.warning}`
      : risk.level === 'Critical High'
      ? 'السكر المتوقع مرتفع جدًا. راجع الكارب والجرعة السابقة، وأعد القياس قريبًا.'
      : risk.level === 'High Risk'
      ? 'يوجد اتجاه ارتفاع. قلل التأخير في المتابعة وراجع كمية الكارب المدخلة.'
      : 'الوضع المتوقع مقبول، تابع القياس الطبيعي.';

  const doctorInsight = [
    `آخر 7 أيام: متوسط ${patterns.metrics7d.average || patient.glucose} mg/dL، داخل النطاق ${patterns.metrics7d.inRange || 0}%.`,
    patterns.hasRepeatedHigh
      ? 'يوجد نمط ارتفاع متكرر يحتاج مراجعة وقت الوجبات أو معامل الكارب.'
      : 'لا يظهر نمط ارتفاع متكرر قوي في الفترة الأخيرة.',
    patterns.hasRepeatedLow
      ? 'يوجد تكرار انخفاض، يفضل مراجعة النشاط أو الجرعات السابقة.'
      : 'لا يظهر تكرار انخفاض واضح في الفترة الأخيرة.',
    patterns.nightHighCount >= 3
      ? 'ملاحظة: توجد قراءات ليلية مرتفعة نسبيًا.'
      : 'النمط الليلي لا يظهر ارتفاعًا متكررًا واضحًا.',
    exerciseMeta.type !== 'none'
      ? `المريض خطط لرياضة: ${exerciseMeta.label} ${exerciseMeta.minutes} دقيقة. ${exerciseMeta.warning}`
      : 'لا توجد خطة رياضة قريبة مدخلة في هذا التحليل.',
  ].join(' ');

  const patientActionPlan = buildPatientAICoachPlan({
    patient,
    risk,
    predicted15,
    predicted30,
    predicted60,
    carbs,
    activityMinutes,
    patterns,
    dose,
    safeDose,
    exerciseMeta,
  });
  const doctorRecommendations = buildDoctorAIRecommendations({
    patient,
    patterns,
    predicted15,
    predicted30,
    predicted60,
    carbs,
    dose,
    safeDose,
    activeInsulin,
    exerciseMeta,
  });

  return {
    currentGlucose,
    carbs,
    activityMinutes,
    plannedExerciseType,
    plannedExerciseIntensity,
    plannedExerciseMinutes,
    exerciseMeta,
    timeBlock,
    predictions: {
      after15: predicted15,
      after30: predicted30,
      after60: predicted60,
    },
    trend: {
      label: trend.label,
      icon: trend.icon,
      color: trend.color,
    },
    risk,
    activeInsulin,
    doseSuggestion: safeDoseSuggestion,
    doseBreakdown: dose,
    safeDoseBreakdown: safeDose,
    patientSuggestion,
    reminder,
    patientActionPlan,
    doctorInsight,
    doctorRecommendations,
    disclaimer:
      'هذه النتائج دعم قرار وتوقعات فقط، وليست أمر ضخ أو قرارًا علاجيًا تلقائيًا.',
  };
}


function generateSeedHistory(baseGlucose, days = 90) {
  const now = Date.now();
  const items = [];

  for (let i = days - 1; i >= 0; i -= 1) {
    const timestamp = now - i * DAY_MS;
    const wave = Math.sin(i / 8) * 18 + Math.cos(i / 17) * 10;
    const mealShift = i % 11 === 0 ? 44 : i % 7 === 0 ? -18 : 0;
    const drift = ((i * 13) % 21) - 10;
    const value = limit(
      Math.round(baseGlucose + wave + mealShift + drift),
      58,
      310
    );
    items.push({ id: `reading-${baseGlucose}-${i}`, value, timestamp });
  }

  return items.reverse();
}

function createSeedDoseLog(baseGlucose) {
  const now = Date.now();

  return [
    {
      id: uid('dose'),
      units: 4.5,
      carbs: 48,
      note: 'فطور',
      timestamp: now - 2 * 60 * 60 * 1000,
      glucose: limit(Math.round(baseGlucose + 8), 60, 260),
    },
    {
      id: uid('dose'),
      units: 6,
      carbs: 70,
      note: 'غداء',
      timestamp: now - 8 * 60 * 60 * 1000,
      glucose: limit(Math.round(baseGlucose + 22), 60, 260),
    },
  ];
}

function createSeedPatients() {
  return PATIENT_LIBRARY.map((patient) => ({
    id: patient.id,
    name: patient.name,
    label: patient.label,
    age: patient.age,
    icon: patient.icon,
    updatedAt: Date.now(),
    glucose: patient.baseGlucose,
    history: generateSeedHistory(patient.baseGlucose),
    alerts: [],
    reports: [],
    activity: [createActivity('system', 'تم تشغيل ملف المريض.')],
    doseLog: createSeedDoseLog(patient.baseGlucose),
    favoriteMeals: [],
    goals: {
      waterMl: 2000,
      exerciseMinutes: 30,
      checksPerDay: 4,
      targetLow: 80,
      targetIdealHigh: 120,
    },
    waterMlToday: 750,
    exerciseMinutesToday: 20,
    plannedExercise: {
      type: 'none',
      intensity: 'medium',
      minutes: 0,
      label: 'لا توجد رياضة مخططة',
      updatedAt: null,
    },
    location: null,
    care: {
      lastHypoTreatmentAt: null,
      recheckAt: null,
      lastKetoneCheckAt: null,
    },
    pump: {
      status: 'idle',
      progress: 0,
      lastDoseUnits: 0,
      startedAt: null,
      completedAt: null,
      simulatedDrops: 0,
    },
    automation: {
      autoGlucose: true,
      lastAutoReadingAt: Date.now(),
      noResponseEscalatedAt: null,
    },
    lastPatientResponseAt: Date.now(),
  }));
}

function initialRoom() {
  return {
    roomId: ROOM_ID,
    updatedAt: Date.now(),
    updatedBy: 'local-seed',
    hardware: {},
    patients: createSeedPatients(),
    mission: {
      active: false,
      updatedAt: Date.now(),
      patientId: null,
      status: 'idle',
      etaMinutes: null,
      ambulanceLocation: null,
      responders: {
        family: false,
        doctor: false,
        emergency: false,
      },
      timeline: [createActivity('system', 'غرفة المتابعة جاهزة.')],
    },
  };
}

function getPatientById(room, patientId) {
  const fallbackPatient = createSeedPatients()[0];
  const foundPatient =
    room.patients.find((item) => item.id === patientId) ||
    room.patients[0] ||
    fallbackPatient;
  return normalizePatient(foundPatient, foundPatient?.updatedAt || Date.now());
}

function filterHistoryByRange(history, days) {
  const cutoff = Date.now() - days * DAY_MS;
  return history.filter((item) => item.timestamp >= cutoff);
}

function getMetrics(history) {
  if (!history.length) {
    return {
      average: 0,
      inRange: 0,
      lowCount: 0,
      highCount: 0,
      max: 0,
      min: 0,
    };
  }

  const values = history.map((item) => item.value);
  const average = Math.round(
    values.reduce((sum, item) => sum + item, 0) / values.length
  );
  const inRange = Math.round(
    (values.filter((item) => item >= 70 && item <= 180).length /
      values.length) *
      100
  );

  return {
    average,
    inRange,
    lowCount: values.filter((item) => item < 70).length,
    highCount: values.filter((item) => item > 180).length,
    max: Math.max(...values),
    min: Math.min(...values),
  };
}

function getAutoRecommendation(patient) {
  const trend = getTrend(patient.history);
  const glucose = patient.glucose;

  if (glucose < 70) return 'تناول 15 جم سكر سريع وأعد القياس بعد 15 دقيقة.';
  if (glucose >= 70 && glucose < 80)
    return 'راقب القراءة خلال 15 دقيقة وفكر بسناك خفيف.';
  if (glucose >= 80 && glucose <= 120 && trend.label === 'مستقر')
    return 'الوضع ممتاز، استمر على المتابعة الحالية.';
  if (glucose > 120 && glucose <= 180)
    return 'راجع الوجبة الأخيرة وواصل القياس المنتظم.';
  if (glucose > 180 && glucose <= 250)
    return 'يفضل شرب ماء إضافي وإعادة القياس ومراجعة الجرعة.';
  return 'الحالة تحتاج تصعيدًا وفحص كيتون/سكر بالدم مع إشعار الطبيب أو الطوارئ.';
}

function predictNextGlucose(patient) {
  const trend = getTrend(patient.history);
  const glucose = patient.glucose;
  const lastDose = patient.doseLog?.[0];
  const minutesSinceDose = lastDose
    ? (Date.now() - lastDose.timestamp) / 60000
    : 999;
  const doseEffect =
    minutesSinceDose <= 120 ? Number(lastDose.units || 0) * -5 : 0;
  const lifestyleEffect =
    Math.min(18, Math.round((patient.exerciseMinutesToday || 0) / 10)) * -1;
  const trendEffect =
    trend.label === 'صاعد' ? 18 : trend.label === 'هابط' ? -18 : 0;
  const predicted = limit(
    Math.round(glucose + trendEffect + doseEffect + lifestyleEffect),
    40,
    400
  );

  return {
    value: predicted,
    trend:
      predicted > glucose + 10
        ? 'متوقع ارتفاع'
        : predicted < glucose - 10
        ? 'متوقع انخفاض'
        : 'متوقع استقرار',
  };
}

function simulateNextGlucose(patient) {
  const trend = getTrend(patient.history);
  const pumpRunning = patient.pump?.status === 'pumping';
  const trendShift =
    trend.label === 'صاعد' ? 5 : trend.label === 'هابط' ? -5 : 0;
  const doseShift = pumpRunning ? -4 : 0;
  const exerciseShift = patient.exerciseMinutesToday > 0 ? -1 : 0;
  const randomShift = Math.round(Math.random() * 10) - 5;

  return limit(
    Math.round(
      patient.glucose + trendShift + doseShift + exerciseShift + randomShift
    ),
    40,
    400
  );
}

function getPumpStatusText(status) {
  if (status === 'pumping') return 'المضخة تعمل الآن';
  if (status === 'completed') return 'اكتمل ضخ آخر جرعة';
  if (status === 'paused') return 'المضخة متوقفة مؤقتًا';
  return 'المضخة جاهزة';
}

function getDailySummary(patient) {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const cutoff = todayStart.getTime();

  const todayReadings = patient.history.filter(
    (item) => item.timestamp >= cutoff
  );
  const todayValues = todayReadings.map((item) => item.value);
  const average = todayValues.length
    ? Math.round(
        todayValues.reduce((sum, item) => sum + item, 0) / todayValues.length
      )
    : patient.glucose;

  return {
    readingCount: todayReadings.length,
    average,
    hypoCount: todayValues.filter((item) => item < 70).length,
    hyperCount: todayValues.filter((item) => item > 180).length,
    waterMl: patient.waterMlToday,
    exerciseMinutes: patient.exerciseMinutesToday,
    doseCount: patient.doseLog.filter((item) => item.timestamp >= cutoff)
      .length,
  };
}

function getEngagementScore(patient) {
  const summary = getDailySummary(patient);
  const checks = Math.min(
    100,
    Math.round(
      (summary.readingCount / Math.max(patient.goals.checksPerDay, 1)) * 100
    )
  );
  const water = Math.min(
    100,
    Math.round(
      (patient.waterMlToday / Math.max(patient.goals.waterMl, 1)) * 100
    )
  );
  const exercise = Math.min(
    100,
    Math.round(
      (patient.exerciseMinutesToday /
        Math.max(patient.goals.exerciseMinutes, 1)) *
        100
    )
  );

  return {
    score: Math.round((checks + water + exercise) / 3),
    checks,
    water,
    exercise,
  };
}

function missionText(status) {
  if (status === 'awaiting_response') return 'تصعيد داخلي بانتظار المتابعة';
  if (status === 'dispatched') return 'تم إرسال الفريق';
  if (status === 'arriving') return 'الفريق في الطريق';
  if (status === 'arrived') return 'وصل الفريق';
  if (status === 'resolved') return 'تم إغلاق الحالة';
  return 'لا توجد مهمة';
}

function distanceKm(from, to) {
  if (!from || !to) return null;

  const latKm = (from.lat - to.lat) * 110.574;
  const avgLat = ((from.lat + to.lat) / 2) * (Math.PI / 180);
  const lngKm = (from.lng - to.lng) * 111.32 * Math.cos(avgLat);

  return Math.sqrt(latKm * latKm + lngKm * lngKm);
}

function moveTowards(from, to, ratio = 0.35) {
  if (!from || !to) return from || to || null;

  return {
    lat: Number((from.lat + (to.lat - from.lat) * ratio).toFixed(6)),
    lng: Number((from.lng + (to.lng - from.lng) * ratio).toFixed(6)),
    updatedAt: Date.now(),
    source: 'gps',
  };
}

function toMapPoint(location) {
  if (!location) return null;

  return {
    latitude: location.lat,
    longitude: location.lng,
  };
}

function buildMapRegion(patientLocation, emergencyLocation) {
  const availablePoints = [patientLocation, emergencyLocation].filter(Boolean);

  if (!availablePoints.length) {
    return {
      latitude: 24.7136,
      longitude: 46.6753,
      latitudeDelta: 0.08,
      longitudeDelta: 0.08,
    };
  }

  const averageLatitude =
    availablePoints.reduce((sum, item) => sum + item.lat, 0) /
    availablePoints.length;
  const averageLongitude =
    availablePoints.reduce((sum, item) => sum + item.lng, 0) /
    availablePoints.length;

  const latitudes = availablePoints.map((item) => item.lat);
  const longitudes = availablePoints.map((item) => item.lng);
  const latitudeDelta = Math.max(
    0.01,
    (Math.max(...latitudes) - Math.min(...latitudes)) * 2.2
  );
  const longitudeDelta = Math.max(
    0.01,
    (Math.max(...longitudes) - Math.min(...longitudes)) * 2.2
  );

  return {
    latitude: averageLatitude,
    longitude: averageLongitude,
    latitudeDelta,
    longitudeDelta,
  };
}

function filterTimeline(items, filterKey) {
  if (!Array.isArray(items)) return [];
  if (!filterKey || filterKey === 'all') return items;

  const mapped = {
    reading: ['reading'],
    dose: ['dose'],
    alert: ['alert'],
    report: ['report'],
    emergency: ['emergency', 'dispatch', 'response', 'escalation'],
    lifestyle: ['water', 'exercise'],
    location: ['location'],
    care: ['care'],
    contact: ['contact'],
  };

  return items.filter((item) => mapped[filterKey]?.includes(item.kind));
}

function buildDoctorReportText(
  patient,
  rangeLabel,
  metrics,
  trend,
  recommendation
) {
  return [
    'نموذج هندسي تجريبي — لا يمثل تقريرًا طبيًا معتمدًا.',
    `تقرير مريض: ${patient.label}`,
    `الفترة: ${rangeLabel}`,
    `القراءة الحالية: ${patient.glucose} mg/dL`,
    `المتوسط: ${metrics.average} mg/dL`,
    `نسبة العينات داخل النطاق (ليست نسبة الوقت): ${metrics.inRange}%`,
    `انخفاضات: ${metrics.lowCount}`,
    `ارتفاعات: ${metrics.highCount}`,
    `الاتجاه: ${trend.label}`,
    `ملاحظة معادلات العرض: ${recommendation}`,
    '',
    clinicianSummary(patient, 7).text,
  ].join('\n');
}

async function shareTextReport(title, message) {
  try {
    await Share.share({ title, message });
  } catch (error) {
    console.log('Share error:', error);
  }
}

async function requestNotificationPermission() {
  try {
    const existing = await Notifications.getPermissionsAsync();

    if (!existing.granted) {
      await Notifications.requestPermissionsAsync();
    }

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('alerts', {
        name: 'alerts',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 200, 250],
        sound: 'default',
      });
    }
  } catch (error) {
    console.log('Notification permission error:', error);
  }
}

async function scheduleLocalAlert(title, body) {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title: translateCurrent(title), body: translateCurrent(body), sound: true },
      trigger: null,
    });
  } catch (error) {
    console.log('Notification schedule error:', error);
  }
}

function triggerAlertFeedback(type = 'warning') {
  Vibration.cancel();
  Vibration.vibrate();

  if (type === 'critical') {
    setTimeout(() => Vibration.vibrate(), 220);
    setTimeout(() => Vibration.vibrate(), 520);
  } else {
    setTimeout(() => Vibration.vibrate(), 240);
  }
}

function createGpsLocation(coords) {
  return {
    lat: Number(coords.latitude.toFixed(6)),
    lng: Number(coords.longitude.toFixed(6)),
    updatedAt: Date.now(),
    source: 'gps',
  };
}

async function getRealGpsLocation() {
  const permission = await Location.requestForegroundPermissionsAsync();

  if (permission.status !== 'granted') {
    throw new Error('location-permission-denied');
  }

  const currentLocation = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.High,
  });

  return createGpsLocation(currentLocation.coords);
}

function Card({ children }) {
  return <View style={styles.card}>{children}</View>;
}

function Button({ title, onPress, type = 'primary', disabled = false }) {
  const buttonStyle =
    type === 'danger'
      ? styles.buttonDanger
      : type === 'ghost'
      ? styles.buttonGhost
      : styles.buttonPrimary;

  const textStyle =
    type === 'primary' ? styles.buttonTextDark : styles.buttonTextLight;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        buttonStyle,
        pressed && !disabled && styles.buttonPressed,
        disabled && styles.buttonDisabled,
      ]}>
      <Text style={[textStyle, disabled && styles.buttonTextDisabled]}>
        {title}
      </Text>
    </Pressable>
  );
}

function Metric({ icon, title, value, note, color }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricIcon}>{icon}</Text>
      <Text style={styles.metricTitle}>{title}</Text>
      <Text style={[styles.metricValue, color ? { color } : null]}>
        {value}
      </Text>
      <Text style={styles.metricNote}>{note}</Text>
    </View>
  );
}

function SectionTitle({ children }) {
  return <Text style={styles.sectionTitle}>{children}</Text>;
}

function Chip({ label, active, onPress }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}>
      <Text style={[styles.chipText, active && styles.chipTextActive]}>
        {label}
      </Text>
    </Pressable>
  );
}

function MealOptionCard({ meal, active, favorite, onPress }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.mealOptionCard,
        active && styles.mealOptionActive,
        pressed && styles.buttonPressed,
      ]}>
      <View style={styles.mealOptionTop}>
        <Text style={styles.mealOptionIcon}>{getMealIcon(meal)}</Text>
        <Text style={styles.mealOptionFavorite}>{favorite ? '★' : '☆'}</Text>
      </View>
      <Text style={styles.mealOptionArabic}>{meal.ar}</Text>
      <Text style={styles.mealOptionEnglish}>{meal.name}</Text>
      <Text style={styles.mealOptionMeta}>{getMealCategoryLabel(meal)}</Text>
      <Text style={styles.mealOptionCarbs}>
        {meal.carbsPer100g}g كارب / 100g
      </Text>
    </Pressable>
  );
}

function RiskBar({ glucose }) {
  const risk = getRiskMeta(glucose);

  return (
    <View style={styles.riskWrap}>
      <View style={styles.riskHeader}>
        <Text style={styles.listTitle}>مؤشر الخطر</Text>
        <Text style={[styles.riskLabel, { color: risk.color }]}>
          {risk.label} - {risk.score}%
        </Text>
      </View>
      <View style={styles.riskTrack}>
        <View
          style={[
            styles.riskFill,
            { width: `${risk.score}%`, backgroundColor: risk.color },
          ]}
        />
      </View>
      <Text style={styles.itemText}>
        80-120 أزرق، 70-80 و120-180 أخضر، ثم برتقالي فأحمر كلما ارتفع الخطر.
      </Text>
    </View>
  );
}

function TimelineCard({ timeline, title = 'السجل الزمني للحالة' }) {
  const [filterKey, setFilterKey] = useState('all');

  const safeTimeline = useMemo(() => {
    return Array.isArray(timeline) ? timeline : [];
  }, [timeline]);

  const filtered = useMemo(() => {
    return filterTimeline(safeTimeline, filterKey);
  }, [safeTimeline, filterKey]);

  return (
    <Card>
      <SectionTitle>{title}</SectionTitle>

      <ScrollView
        horizontal={!IS_SMALL}
        scrollEnabled={!IS_SMALL}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}>
        {TIMELINE_FILTERS.map((item) => (
          <Chip
            key={item.key}
            label={item.label}
            active={filterKey === item.key}
            onPress={() => setFilterKey(item.key)}
          />
        ))}
      </ScrollView>

      <Text style={styles.smallText}>
        المعروض: {filtered.length} من أصل {safeTimeline.length}
      </Text>

      {filtered.length ? (
        filtered.slice(0, 12).map((item) => (
          <View key={item.id} style={styles.listItem}>
            <Text style={styles.listTitle}>{item.text}</Text>
            <Text style={styles.listSub}>{formatDate(item.timestamp)}</Text>
          </View>
        ))
      ) : (
        <Text style={styles.itemText}>لا يوجد عناصر ضمن هذا الفلتر.</Text>
      )}
    </Card>
  );
}

function SummaryCard({ patient }) {
  const summary = getDailySummary(patient);

  return (
    <Card>
      <SectionTitle>الملخص اليومي</SectionTitle>
      <Text style={styles.itemText}>
        عدد القراءات اليوم: {summary.readingCount}
      </Text>
      <Text style={styles.itemText}>متوسط اليوم: {summary.average} mg/dL</Text>
      <Text style={styles.itemText}>انخفاضات اليوم: {summary.hypoCount}</Text>
      <Text style={styles.itemText}>ارتفاعات اليوم: {summary.hyperCount}</Text>
      <Text style={styles.itemText}>الماء: {summary.waterMl} ml</Text>
      <Text style={styles.itemText}>
        الرياضة: {summary.exerciseMinutes} دقيقة
      </Text>
      <Text style={styles.itemText}>
        عدد الجرعات اليوم: {summary.doseCount}
      </Text>
    </Card>
  );
}

function GoalsCard({ patient }) {
  const waterProgress = Math.min(
    100,
    Math.round(
      (patient.waterMlToday / Math.max(patient.goals.waterMl, 1)) * 100
    )
  );
  const exerciseProgress = Math.min(
    100,
    Math.round(
      (patient.exerciseMinutesToday /
        Math.max(patient.goals.exerciseMinutes, 1)) *
        100
    )
  );

  return (
    <Card>
      <SectionTitle>الأهداف اليومية</SectionTitle>

      <Text style={styles.itemText}>
        الماء: {patient.waterMlToday} / {patient.goals.waterMl} ml
      </Text>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            { width: `${waterProgress}%`, backgroundColor: '#38BDF8' },
          ]}
        />
      </View>

      <Text style={[styles.itemText, { marginTop: 10 }]}>
        الرياضة: {patient.exerciseMinutesToday} /{' '}
        {patient.goals.exerciseMinutes} دقيقة
      </Text>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            { width: `${exerciseProgress}%`, backgroundColor: '#34D399' },
          ]}
        />
      </View>

      <Text style={[styles.smallText, { marginTop: 10 }]}>
        الهدف المثالي للسكر: {patient.goals.targetLow} -{' '}
        {patient.goals.targetIdealHigh} mg/dL
      </Text>
    </Card>
  );
}

function DoseLogCard({ patient }) {
  return (
    <Card>
      <SectionTitle>سجل الجرعات</SectionTitle>

      {patient.doseLog.length ? (
        patient.doseLog.slice(0, 8).map((dose) => (
          <View key={dose.id} style={styles.listItem}>
            <Text style={styles.listTitle}>{dose.units} وحدة</Text>
            <Text style={styles.listSub}>{formatDate(dose.timestamp)}</Text>
            <Text style={styles.itemText}>الكربوهيدرات: {dose.carbs}g</Text>
            <Text style={styles.itemText}>
              القراءة وقت الجرعة: {dose.glucose} mg/dL
            </Text>
            <Text style={styles.itemText}>ملاحظة: {dose.note}</Text>
          </View>
        ))
      ) : (
        <Text style={styles.itemText}>لا توجد جرعات محفوظة بعد.</Text>
      )}
    </Card>
  );
}

function ReportsCard({ patient, title = 'التقارير' }) {
  return (
    <Card>
      <SectionTitle>{title}</SectionTitle>

      {patient.reports.length ? (
        patient.reports.slice(0, 8).map((report) => (
          <View key={report.id} style={styles.listItem}>
            <Text style={styles.listTitle}>{report.title}</Text>
            <Text style={styles.listSub}>{formatDate(report.timestamp)}</Text>
            <Text style={styles.itemText}>{report.body}</Text>
          </View>
        ))
      ) : (
        <Text style={styles.itemText}>لا توجد تقارير حتى الآن.</Text>
      )}
    </Card>
  );
}

function PermissionsCard({ role }) {
  const meta = ROLE_META[role] || ROLE_META.patient;

  return (
    <Card>
      <SectionTitle>الصلاحيات</SectionTitle>
      {meta.permissions.map((item) => (
        <Text key={item} style={styles.itemText}>
          • {item}
        </Text>
      ))}
    </Card>
  );
}

function EngagementCard({ patient }) {
  const engagement = getEngagementScore(patient);

  return (
    <Card>
      <SectionTitle>مؤشر الالتزام</SectionTitle>
      <Text style={styles.listTitle}>{engagement.score}%</Text>
      <Text style={styles.itemText}>القياسات: {engagement.checks}%</Text>
      <Text style={styles.itemText}>الماء: {engagement.water}%</Text>
      <Text style={styles.itemText}>الرياضة: {engagement.exercise}%</Text>
    </Card>
  );
}

function AlertsCard({ patient }) {
  return (
    <Card>
      <SectionTitle>التنبيهات</SectionTitle>

      {patient.alerts.length ? (
        patient.alerts.slice(0, 8).map((alert) => (
          <View key={alert.id} style={styles.listItem}>
            <Text style={styles.listTitle}>{alert.title}</Text>
            <Text style={styles.listSub}>{formatDate(alert.timestamp)}</Text>
            <Text style={styles.itemText}>{alert.message}</Text>
            <Text
              style={{
                color: alert.resolved ? '#4ADE80' : '#FB7185',
                fontWeight: '900',
                marginTop: 4,
              }}>
              {alert.resolved ? 'تم التأكيد' : 'نشط'}
            </Text>
          </View>
        ))
      ) : (
        <Text style={styles.itemText}>لا توجد تنبيهات.</Text>
      )}
    </Card>
  );
}

function CloudSyncStatusCard({ syncState, room }) {
  const isOnline = syncState === 'online';
  const label = isOnline
    ? 'متصل مباشر'
    : syncState === 'connecting'
    ? 'جاري الاتصال'
    : 'غير متصل';

  return (
    <Card>
      <SectionTitle>مزامنة الأجهزة المباشرة</SectionTitle>
      <Text
        style={[
          styles.itemText,
          { color: isOnline ? '#4ADE80' : '#FB7185', fontWeight: '900' },
        ]}>
        الحالة: {label}
      </Text>
      <Text style={styles.itemText}>الغرفة المشتركة: {ROOM_ID}</Text>
      <Text style={styles.itemText}>
        آخر تحديث مشترك:{' '}
        {room.updatedAt ? formatDate(room.updatedAt) : 'غير متاح'}
      </Text>
      <Text style={styles.smallText}>
        افتح نفس التطبيق على أكثر من جوال وبنفس رابط Firebase، وستظهر الاستغاثة
        والمواقع والقراءات في جميع الأجهزة.
      </Text>
    </Card>
  );
}

function LiveRelativeMapCard({ patient, mission, viewerRole = 'patient' }) {
  const patientLocation = patient.location;
  const emergencyLocation = mission.ambulanceLocation;
  const hasPatientLocation = Boolean(patientLocation);
  const hasEmergencyLocation = Boolean(emergencyLocation);
  const hasBoth = Boolean(patientLocation && emergencyLocation);
  const distance = hasBoth
    ? distanceKm(emergencyLocation, patientLocation)
    : null;
  const region = buildMapRegion(patientLocation, emergencyLocation);
  const patientPoint = toMapPoint(patientLocation);
  const emergencyPoint = toMapPoint(emergencyLocation);
  const routeCoordinates = hasBoth ? [emergencyPoint, patientPoint] : [];

  return (
    <Card>
      <SectionTitle>
        {viewerRole === 'emergency'
          ? 'موقع المريض المباشر'
          : 'موقع الطوارئ المباشر'}
      </SectionTitle>

      {hasPatientLocation || hasEmergencyLocation ? (
        <MapView style={styles.realMap} region={region} showsCompass showsScale>
          {patientPoint ? (
            <Marker
              coordinate={patientPoint}
              title="موقع المريض"
              description={
                patientLocation ? formatDate(patientLocation.updatedAt) : ''
              }>
              <View style={[styles.markerBubble, styles.patientMarker]}>
                <Text style={styles.markerText}>🧑</Text>
              </View>
            </Marker>
          ) : null}

          {emergencyPoint ? (
            <Marker
              coordinate={emergencyPoint}
              title="موقع الطوارئ"
              description={
                emergencyLocation ? formatDate(emergencyLocation.updatedAt) : ''
              }>
              <View style={[styles.markerBubble, styles.emergencyMarker]}>
                <Text style={styles.markerText}>🚑</Text>
              </View>
            </Marker>
          ) : null}

          {routeCoordinates.length === 2 ? (
            <Polyline coordinates={routeCoordinates} strokeWidth={4} />
          ) : null}
        </MapView>
      ) : (
        <View style={styles.mapPlaceholder}>
          <Text style={styles.mapPlaceholderText}>
            بانتظار تحديث موقع المريض أو الطوارئ من GPS
          </Text>
        </View>
      )}

      <Text style={styles.itemText}>
        المسافة التقريبية بين المريض والطوارئ:{' '}
        {distance != null
          ? `${distance.toFixed(2)} كم`
          : 'تظهر بعد توفر موقع الجهازين'}
      </Text>
      <Text style={styles.smallText}>
        الخريطة تستخدم الإحداثيات الفعلية المحفوظة من GPS، ويمكن فتح الموقع
        الخارجي من أزرار Google Maps.
      </Text>
    </Card>
  );
}

function LocationStatusCard({ patient, mission }) {
  const patientLocation = patient.location;
  const emergencyLocation = mission.ambulanceLocation;

  return (
    <Card>
      <SectionTitle>حالة الموقع الحقيقي</SectionTitle>
      <Text style={styles.itemText}>
        موقع المريض:{' '}
        {patientLocation
          ? 'تم تحديثه من GPS'
          : 'بانتظار تحديث موقع المريض من GPS'}
      </Text>
      <Text style={styles.itemText}>
        آخر تحديث للمريض:{' '}
        {patientLocation ? formatDate(patientLocation.updatedAt) : 'غير متاح'}
      </Text>
      <Text style={styles.itemText}>
        موقع الطوارئ:{' '}
        {emergencyLocation
          ? 'تم تحديثه من GPS'
          : 'بانتظار تحديث موقع الطوارئ من GPS'}
      </Text>
      <Text style={styles.itemText}>
        آخر تحديث للطوارئ:{' '}
        {emergencyLocation
          ? formatDate(emergencyLocation.updatedAt)
          : 'غير متاح'}
      </Text>
    </Card>
  );
}

function MapCard({ patient, mission }) {
  const patientLocation = patient.location;
  const emergencyLocation = mission.ambulanceLocation;
  const hasPatientLocation = Boolean(patientLocation);
  const hasEmergencyLocation = Boolean(emergencyLocation);
  const distance =
    hasPatientLocation && hasEmergencyLocation
      ? distanceKm(emergencyLocation, patientLocation)
      : null;

  const openInMaps = async (location) => {
    if (!location) {
      Alert.alert('تنبيه', 'لا يوجد موقع حقيقي محفوظ حتى الآن.');
      return;
    }

    const url = `https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lng}`;

    try {
      await Linking.openURL(url);
    } catch (error) {
      console.log('Open maps error:', error);
      Alert.alert('خطأ', 'تعذر فتح خرائط الجهاز.');
    }
  };

  return (
    <Card>
      <SectionTitle>الموقع الحقيقي</SectionTitle>

      <Text style={styles.itemText}>
        موقع المريض:{' '}
        {hasPatientLocation
          ? `${patientLocation.lat}, ${patientLocation.lng}`
          : 'لم يتم تحديثه بعد'}
      </Text>

      <Text style={styles.itemText}>
        موقع الطوارئ:{' '}
        {hasEmergencyLocation
          ? `${emergencyLocation.lat}, ${emergencyLocation.lng}`
          : 'لم يتم تحديثه بعد'}
      </Text>

      <Text style={styles.itemText}>
        المسافة التقريبية:{' '}
        {distance != null
          ? `${distance.toFixed(1)} كم`
          : 'تظهر بعد توفر الموقعين'}
      </Text>

      <View style={styles.row}>
        <Button
          title="فتح موقع المريض"
          type="ghost"
          onPress={() => openInMaps(patientLocation)}
        />
        <Button
          title="فتح موقع الطوارئ"
          type="ghost"
          onPress={() => openInMaps(emergencyLocation)}
        />
      </View>
    </Card>
  );
}

function GlowOrb({ colors, style, animatedStyle }) {
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.glowOrb, style, animatedStyle]}>
      <LinearGradient
        colors={colors}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.orbGradient}
      />
    </Animated.View>
  );
}

function TechGrid() {
  return (
    <View pointerEvents="none" style={styles.techGrid}>
      {Array.from({ length: 8 }).map((_, index) => (
        <View
          key={`h-${index}`}
          style={[styles.gridLineHorizontal, { top: `${7 + index * 12}%` }]}
        />
      ))}
      {Array.from({ length: 8 }).map((_, index) => (
        <View
          key={`v-${index}`}
          style={[styles.gridLineVertical, { left: `${6 + index * 13}%` }]}
        />
      ))}
    </View>
  );
}

function RolePhotoLayer({ theme }) {
  if (!theme.photo) return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.rolePhotoLayer, { opacity: theme.photoOpacity || 0.2 }]}>
      <ImageBackground
        source={{ uri: theme.photo }}
        resizeMode="cover"
        style={StyleSheet.absoluteFill}
        imageStyle={styles.rolePhotoImage}
      />
    </View>
  );
}

function PatientPumpIllustration({ theme }) {
  return (
    <View style={styles.roleObjectWrap}>
      <View style={styles.objectShadow} />
      <LinearGradient
        colors={[
          'rgba(248,250,252,0.95)',
          'rgba(148,163,184,0.86)',
          'rgba(226,232,240,0.96)',
        ]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.pump3DBody}>
        <View style={styles.pump3DTopRow}>
          <View
            style={[styles.pump3DLight, { backgroundColor: theme.accent }]}
          />
          <Text style={styles.pump3DLabel}>INSULIN PATCH</Text>
        </View>
        <View style={styles.pump3DScreen}>
          <Text style={styles.pump3DScreenText}>120</Text>
          <Text style={styles.pump3DScreenUnit}>mg/dL</Text>
        </View>
        <View style={styles.pump3DReservoir}>
          <View
            style={[
              styles.pump3DReservoirFill,
              { backgroundColor: theme.accent },
            ]}
          />
        </View>
      </LinearGradient>
      <View style={styles.pump3DTube} />
      <View style={[styles.pump3DDrop, { backgroundColor: theme.accent }]} />
    </View>
  );
}

function FamilyAlertIllustration({ theme }) {
  return (
    <View style={styles.roleObjectWrap}>
      <View style={styles.objectShadow} />
      <View
        style={[styles.familyPulseRing, { borderColor: `${theme.accent}55` }]}
      />
      <LinearGradient
        colors={['rgba(30,41,59,0.96)', 'rgba(15,23,42,0.92)']}
        style={styles.phone3D}>
        <View style={styles.phoneSpeaker} />
        <View style={styles.alertScreen}>
          <Text style={styles.alertBell}>🔔</Text>
          <Text style={styles.alertTitle3D}>Critical Alert</Text>
          <View style={[styles.alertWave, { backgroundColor: theme.accent }]} />
          <View style={styles.familyDotsRow}>
            <View style={styles.familyDot} />
            <View style={styles.familyDot} />
            <View style={styles.familyDot} />
          </View>
        </View>
      </LinearGradient>
    </View>
  );
}

function DoctorReviewIllustration({ theme }) {
  return (
    <View style={styles.roleObjectWrap}>
      <View style={styles.objectShadow} />
      <LinearGradient
        colors={[
          'rgba(240,253,250,0.94)',
          'rgba(153,246,228,0.74)',
          'rgba(15,23,42,0.82)',
        ]}
        style={styles.doctorPanel3D}>
        <View style={styles.doctorAvatar3D}>
          <Text style={styles.doctorAvatarIcon}>🩺</Text>
        </View>
        <View style={styles.doctorChart3D}>
          <View
            style={[
              styles.chartBar3D,
              { height: 28, backgroundColor: theme.accent },
            ]}
          />
          <View
            style={[
              styles.chartBar3D,
              { height: 46, backgroundColor: '#38BDF8' },
            ]}
          />
          <View
            style={[
              styles.chartBar3D,
              { height: 34, backgroundColor: '#A78BFA' },
            ]}
          />
          <View
            style={[
              styles.chartBar3D,
              { height: 58, backgroundColor: '#34D399' },
            ]}
          />
        </View>
        <Text style={styles.doctorPanelText}>CLINICAL REVIEW</Text>
      </LinearGradient>
    </View>
  );
}

function EmergencyResponseIllustration({ theme }) {
  return (
    <View style={styles.roleObjectWrap}>
      <View style={styles.objectShadow} />
      <LinearGradient
        colors={[
          'rgba(248,250,252,0.96)',
          'rgba(254,226,226,0.92)',
          'rgba(248,113,113,0.78)',
        ]}
        style={styles.ambulance3D}>
        <View style={styles.ambulanceCab} />
        <View style={styles.ambulanceWindow} />
        <View style={styles.ambulanceMedicalMark}>
          <Text style={styles.ambulanceMarkText}>☾</Text>
        </View>
        <View style={styles.ambulanceLightBar}>
          <View
            style={[styles.ambulanceLight, { backgroundColor: theme.accent }]}
          />
          <View
            style={[styles.ambulanceLight, { backgroundColor: '#38BDF8' }]}
          />
        </View>
        <View style={styles.ambulanceWheelLeft} />
        <View style={styles.ambulanceWheelRight} />
      </LinearGradient>
      <Text style={styles.emergency3DText}>HELP RESPONSE</Text>
    </View>
  );
}

function UpdatesIllustration({ theme }) {
  return (
    <View style={styles.roleObjectWrap}>
      <View style={styles.objectShadow} />
      <LinearGradient
        colors={['rgba(129,140,248,0.88)', 'rgba(15,23,42,0.92)']}
        style={styles.aiCube3D}>
        <Text style={styles.aiCubeIcon}>AI</Text>
        <View style={styles.aiNodeRow}>
          <View style={[styles.aiNode, { backgroundColor: theme.accent }]} />
          <View style={styles.aiLine} />
          <View style={[styles.aiNode, { backgroundColor: '#38BDF8' }]} />
        </View>
        <View style={styles.aiNodeRow}>
          <View style={[styles.aiNode, { backgroundColor: '#34D399' }]} />
          <View style={styles.aiLine} />
          <View style={[styles.aiNode, { backgroundColor: '#FB7185' }]} />
        </View>
      </LinearGradient>
    </View>
  );
}

function Role3DScene({ variant, theme, floatAnim, pulseAnim }) {
  const translateY = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [8, -20],
  });
  const translateX = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-8, 12],
  });
  const rotate = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['-5deg', '6deg'],
  });
  const scale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1.05],
  });
  const glowOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.34, 0.72],
  });

  const renderObject = () => {
    if (variant === 'patient' || variant === 'login')
      return <PatientPumpIllustration theme={theme} />;
    if (variant === 'family') return <FamilyAlertIllustration theme={theme} />;
    if (variant === 'doctor') return <DoctorReviewIllustration theme={theme} />;
    if (variant === 'emergency')
      return <EmergencyResponseIllustration theme={theme} />;
    return <UpdatesIllustration theme={theme} />;
  };

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.roleScene3D,
        {
          borderColor: `${theme.accent}44`,
          transform: [{ translateY }, { translateX }, { rotate }, { scale }],
        },
      ]}>
      <Animated.View
        style={[
          styles.roleSceneGlow,
          {
            opacity: glowOpacity,
            backgroundColor: theme.glow,
          },
        ]}
      />
      {renderObject()}
      <Text style={styles.roleSceneTitle}>
        {theme.objectTitle || theme.sceneLabel}
      </Text>
    </Animated.View>
  );
}

function FloatingMedicalScene({ theme, floatAnim, pulseAnim }) {
  const translateY = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -18],
  });
  const rotate = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['-8deg', '8deg'],
  });
  const opacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.32, 0.72],
  });
  const scale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1.04],
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.floatingScene,
        {
          borderColor: `${theme.accent}33`,
          opacity,
          transform: [{ translateY }, { rotate }, { scale }],
        },
      ]}>
      <Text style={styles.floatingIcon}>{theme.sceneIcon}</Text>
      <Text style={styles.floatingLabel}>{theme.sceneLabel}</Text>
      <View
        style={[styles.floatingSignal, { backgroundColor: theme.accent }]}
      />
    </Animated.View>
  );
}

function EpicBackground({ variant = 'patient', children }) {
  const theme = BACKGROUND_THEMES[variant] || BACKGROUND_THEMES.patient;
  const floatAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const floating = Animated.loop(
      Animated.sequence([
        Animated.timing(floatAnim, {
          toValue: 1,
          duration: 3600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(floatAnim, {
          toValue: 0,
          duration: 3600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ])
    );

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1800,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 1800,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    );

    floating.start();
    pulse.start();

    return () => {
      floating.stop();
      pulse.stop();
    };
  }, [floatAnim, pulseAnim]);

  const orbLift = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -28],
  });
  const orbDrift = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 18],
  });
  const orbPulse = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.72, 1],
  });
  const beamRotate = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['-26deg', '-18deg'],
  });

  return (
    <View style={styles.backgroundRoot}>
      <LinearGradient
        colors={theme.colors}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      <RolePhotoLayer theme={theme} />
      <View pointerEvents="none" style={styles.photoVignette} />

      <View pointerEvents="none" style={styles.backgroundDecor}>
        <GlowOrb
          colors={theme.orb1}
          style={styles.orbTopLeft}
          animatedStyle={{
            opacity: orbPulse,
            transform: [{ translateY: orbLift }],
          }}
        />
        <GlowOrb
          colors={theme.orb2}
          style={styles.orbTopRight}
          animatedStyle={{
            opacity: orbPulse,
            transform: [{ translateX: orbDrift }],
          }}
        />
        <GlowOrb
          colors={theme.orb3}
          style={styles.orbBottom}
          animatedStyle={{
            opacity: orbPulse,
            transform: [{ translateY: orbDrift }],
          }}
        />

        <Animated.View
          style={[
            styles.ringLarge,
            {
              borderColor: `${theme.accent}33`,
              transform: [{ rotate: beamRotate }],
            },
          ]}
        />
        <Animated.View
          style={[
            styles.ringSmall,
            {
              borderColor: `${theme.accent}22`,
              opacity: orbPulse,
              transform: [{ translateY: orbLift }],
            },
          ]}
        />
        <Animated.View
          style={[
            styles.glassBeam,
            {
              backgroundColor: theme.glow,
              transform: [{ rotate: beamRotate }, { translateX: orbDrift }],
            },
          ]}
        />

        <Role3DScene
          variant={variant}
          theme={theme}
          floatAnim={floatAnim}
          pulseAnim={pulseAnim}
        />
        <FloatingMedicalScene
          theme={theme}
          floatAnim={floatAnim}
          pulseAnim={pulseAnim}
        />
        <TechGrid />
      </View>

      {children}
    </View>
  );
}

function HeroBanner({ meta, user, screen, room, patient }) {
  const theme = BACKGROUND_THEMES[screen] || BACKGROUND_THEMES.patient;
  const entrance = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    entrance.setValue(0);
    Animated.timing(entrance, {
      toValue: 1,
      duration: 720,
      easing: Easing.out(Easing.exp),
      useNativeDriver: true,
    }).start();
  }, [entrance, screen]);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1200,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 1200,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const translateY = entrance.interpolate({
    inputRange: [0, 1],
    outputRange: [22, 0],
  });
  const scale = entrance.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1],
  });
  const pulseScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.08],
  });
  const pulseOpacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.5, 1],
  });
  const activePatientLabel = patient?.label || '-';
  const activeMission = room?.mission?.active ? 'ACTIVE' : 'READY';

  return (
    <Animated.View
      style={{ opacity: entrance, transform: [{ translateY }, { scale }] }}>
      <LinearGradient
        colors={[
          'rgba(255,255,255,0.16)',
          'rgba(255,255,255,0.08)',
          'rgba(255,255,255,0.035)',
        ]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.heroBanner, { borderColor: `${theme.accent}55` }]}>
        <View style={styles.heroHeaderRow}>
          <View style={styles.heroMainContent}>
            <Text style={[styles.heroMiniTitle, { color: theme.accent }]}>
              SMART MONITORING INTERFACE
            </Text>
            <Text style={styles.heroTitle}>
              {meta.icon} {meta.title}
            </Text>
            <Text style={styles.heroSubtitle}>
              المستخدم الحالي: {user.name}
            </Text>
            <Text style={styles.heroSubtitle}>
              المريض النشط: {activePatientLabel}
            </Text>
          </View>

          <Animated.View
            style={[
              styles.heroBadge,
              {
                borderColor: `${theme.accent}66`,
                opacity: pulseOpacity,
                transform: [{ scale: pulseScale }],
              },
            ]}>
            <Text style={styles.heroBadgeValue}>{screen.toUpperCase()}</Text>
            <Text style={styles.heroBadgeLabel}>MODE</Text>
          </Animated.View>
        </View>

        <View style={styles.heroStatsRow}>
          <View style={styles.heroStatCard}>
            <Text style={styles.heroStatValue}>LIVE</Text>
            <Text style={styles.heroStatLabel}>Firebase Sync</Text>
          </View>
          <View style={styles.heroStatCard}>
            <Text style={styles.heroStatValue}>GPS</Text>
            <Text style={styles.heroStatLabel}>Real Location</Text>
          </View>
          <View style={styles.heroStatCard}>
            <Text style={styles.heroStatValue}>{activeMission}</Text>
            <Text style={styles.heroStatLabel}>Mission Status</Text>
          </View>
        </View>
      </LinearGradient>
    </Animated.View>
  );
}

function LoginScreen({ onSelectRole }) {
  const { language } = useLocale();
  return (
    <EpicBackground variant="login">
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="light-content" />
        <View style={{ alignItems: 'flex-end', paddingHorizontal: 18, paddingTop: 8 }}>
          <LanguageToggle style={{ color: '#e2e8f0', backgroundColor: '#15283e', overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, fontWeight: '700' }} />
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.centerScreen}>
          <LinearGradient
            colors={[
              'rgba(15,23,42,0.96)',
              'rgba(15,23,42,0.88)',
              'rgba(30,41,59,0.82)',
            ]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.loginHeroCard}>
            <Text style={styles.loginOverline}>
              NEXT-GENERATION CARE SYSTEM
            </Text>
            <Text style={styles.mainTitle}>{APP_NAME}</Text>
            <Text style={styles.subtitle}>
              متابعة ذكية للسكر مع المريض والعائلة والطبيب والطوارئ، وموقع حقيقي
              باستخدام GPS.
            </Text>

            <View style={styles.loginGlowLine} />
            <Text style={styles.rolePickerTitle}>اختر الواجهة للدخول</Text>
            <Text style={styles.rolePickerHint}>
              اختر بطاقة لفتح واجهة العرض مباشرةً، بدون كلمة مرور.
            </Text>
            <View style={styles.rolePickerGrid}>
              {USERS.map((account) => {
                const role = ROLE_META[account.role] || ROLE_META.patient;
                return (
                  <Pressable
                    key={account.id}
                    accessibilityRole="button"
                    accessibilityLabel={translate(`فتح ${account.label}`, language)}
                    onPress={() => onSelectRole(account)}
                    style={[
                      styles.rolePickerCard,
                      { borderColor: `${role.color}88` },
                    ]}>
                    <Text style={styles.rolePickerIcon}>{role.icon}</Text>
                    <Text style={styles.rolePickerName}>{account.name}</Text>
                    <Text style={styles.rolePickerLabel}>{account.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </LinearGradient>
        </ScrollView>
      </SafeAreaView>
    </EpicBackground>
  );
}


function MiniTrendChart({ history, accent = '#38BDF8' }) {
  const recent = Array.isArray(history) ? history.slice(0, 12).reverse() : [];
  const values = recent.map((item) => item.value);
  const safeValues = values.length ? values : [120];
  const min = Math.min(...safeValues, 70);
  const max = Math.max(...safeValues, 220);
  const range = Math.max(max - min, 1);

  return (
    <View style={styles.miniTrendChart}>
      {recent.length ? (
        recent.map((item, index) => {
          const normalized = (item.value - min) / range;
          const height = 22 + normalized * 54;
          const color =
            item.value < 70
              ? '#FB7185'
              : item.value > 180
              ? '#FB923C'
              : accent;

          return (
            <View key={`${item.id}-${index}`} style={styles.miniTrendColumn}>
              <View
                style={[
                  styles.miniTrendBar,
                  { height, backgroundColor: color },
                ]}
              />
              {index % 3 === 0 ? (
                <Text style={styles.miniTrendLabel}>{item.value}</Text>
              ) : null}
            </View>
          );
        })
      ) : (
        <Text style={styles.smallText}>لا توجد قراءات كافية للرسم.</Text>
      )}
    </View>
  );
}

function SystemOverviewCard({ patient, mission, role = 'patient', hardwareState }) {
  const status = getGlucoseStatus(patient.glucose);
  const risk = getRiskMeta(patient.glucose);
  const trend = getTrend(patient.history);
  const prediction = predictNextGlucose(patient);
  const theme = BACKGROUND_THEMES[role] || BACKGROUND_THEMES.patient;
  const pumpStatus = patient.pump?.status || 'idle';
  const missionActive = mission?.active && mission?.patientId === patient.id;
  const lastReading = patient.history?.[0]?.timestamp;

  return (
    <LinearGradient
      colors={[
        'rgba(15,23,42,0.88)',
        'rgba(15,23,42,0.70)',
        'rgba(255,255,255,0.07)',
      ]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.commandCenterCard, { borderColor: `${theme.accent}55` }]}>
      <View style={styles.commandHeader}>
        <View>
          <Text style={[styles.commandOverline, { color: theme.accent }]}>
            LIVE CLINICAL COMMAND CENTER
          </Text>
          <Text style={styles.commandTitle}>{patient.label}</Text>
          <Text style={styles.commandSub}>
            آخر قراءة: {lastReading ? formatDate(lastReading) : 'غير متاح'}
          </Text>
        </View>

        <View
          style={[
            styles.commandStatusBadge,
            { backgroundColor: `${status.color}24`, borderColor: status.color },
          ]}>
          <Text style={styles.commandStatusIcon}>{status.icon}</Text>
          <Text style={[styles.commandStatusText, { color: status.color }]}>
            {status.label}
          </Text>
        </View>
      </View>

      <View style={styles.commandMainRow}>
        <View style={styles.glucoseDial}>
          <Text style={[styles.glucoseDialValue, { color: status.color }]}>
            {patient.glucose}
          </Text>
          <Text style={styles.glucoseDialUnit}>mg/dL</Text>
          <View style={[styles.glucoseDialGlow, { backgroundColor: `${status.color}22` }]} />
        </View>

        <View style={styles.commandInfoStack}>
          <View style={styles.commandMiniStat}>
            <Text style={styles.commandMiniLabel}>Risk</Text>
            <Text style={[styles.commandMiniValue, { color: risk.color }]}>
              {risk.score}% · {risk.label}
            </Text>
          </View>
          <View style={styles.commandMiniStat}>
            <Text style={styles.commandMiniLabel}>Trend</Text>
            <Text style={[styles.commandMiniValue, { color: trend.color }]}>
              {trend.icon} {trend.label}
            </Text>
          </View>
          <View style={styles.commandMiniStat}>
            <Text style={styles.commandMiniLabel}>30-min Prediction</Text>
            <Text style={styles.commandMiniValue}>
              {prediction.value} · {prediction.trend}
            </Text>
          </View>
        </View>
      </View>

      <MiniTrendChart history={patient.history} accent={theme.accent} />

      <View style={styles.commandFooterGrid}>
        <View style={styles.commandFooterItem}>
          <Text style={styles.commandFooterLabel}>Pump</Text>
          <Text style={styles.commandFooterValue}>{getPumpStatusText(pumpStatus)}</Text>
        </View>
        <View style={styles.commandFooterItem}>
          <Text style={styles.commandFooterLabel}>Hardware</Text>
          <Text style={styles.commandFooterValue}>
            {hardwareState?.pumpStatus || 'Standby'}
          </Text>
        </View>
        <View style={styles.commandFooterItem}>
          <Text style={styles.commandFooterLabel}>Mission</Text>
          <Text
            style={[
              styles.commandFooterValue,
              { color: missionActive ? '#FB7185' : '#4ADE80' },
            ]}>
            {missionActive ? missionText(mission.status) : 'Ready'}
          </Text>
        </View>
      </View>
    </LinearGradient>
  );
}

function SmartDeviceCard({ patient, hardwareState }) {
  const usedDoseToday = patient.doseLog
    .filter((dose) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      return dose.timestamp >= today.getTime();
    })
    .reduce((sum, dose) => sum + Number(dose.units || 0), 0);
  const reservoirLevel = limit(Math.round(100 - usedDoseToday * 4), 12, 100);
  const batteryLevel = patient.pump?.status === 'pumping' ? 82 : 88;
  const hardwareProgress = Number(hardwareState?.pumpProgress || 0);

  return (
    <Card>
      <SectionTitle>حالة الجهاز الذكي</SectionTitle>

      <View style={styles.deviceVisualRow}>
        <View style={styles.devicePod}>
          <View style={styles.devicePodScreen}>
            <Text style={styles.devicePodValue}>{patient.glucose}</Text>
            <Text style={styles.devicePodUnit}>mg/dL</Text>
          </View>
          <View style={styles.deviceLedRow}>
            <View style={[styles.deviceLed, { backgroundColor: '#4ADE80' }]} />
            <View style={[styles.deviceLed, { backgroundColor: '#FBBF24' }]} />
            <View style={[styles.deviceLed, { backgroundColor: '#FB7185' }]} />
          </View>
          <View style={styles.deviceNeedle} />
        </View>

        <View style={styles.deviceDataStack}>
          <Text style={styles.deviceDataTitle}>Smart Patch Pump</Text>
          <Text style={styles.itemText}>البطارية: {batteryLevel}%</Text>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                { width: `${batteryLevel}%`, backgroundColor: '#38BDF8' },
              ]}
            />
          </View>

          <Text style={[styles.itemText, { marginTop: 10 }]}>
            الخزان التقريبي: {reservoirLevel}%
          </Text>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                { width: `${reservoirLevel}%`, backgroundColor: '#34D399' },
              ]}
            />
          </View>

          <Text style={[styles.itemText, { marginTop: 10 }]}>
            مصدر قراءة المختبر: {hardwareState?.online ? 'ESP32 متصل' : 'غير متصل'}
          </Text>
          <Text style={styles.smallText}>
            ADC RAW: {hardwareState?.raw ?? '-'} | Stable: {hardwareState?.readingStable ? (hardwareState?.stableADC ?? '-') : 'WAIT'} | محلول: {hardwareState?.solutionSlot || '-'}
          </Text>
        </View>
      </View>
    </Card>
  );
}


function PumpSimulationCard({ patient, prediction, hardwareState }) {
  const pump = patient.pump || {
    status: 'idle',
    progress: 0,
    simulatedDrops: 0,
    lastDoseUnits: 0,
  };
  const progress = limit(Math.round(pump.progress || 0), 0, 100);
  const dropCount =
    pump.status === 'pumping'
      ? Math.max(1, Math.min(6, Math.ceil(progress / 18)))
      : 0;

  return (
    <Card>
      <SectionTitle>محاكاة المضخة والذكاء التوقعي</SectionTitle>
      <Text style={styles.itemText}>
        حالة المضخة داخل التطبيق: {getPumpStatusText(pump.status)}
      </Text>
      <Text style={styles.itemText}>
        آخر جرعة مؤكدة: {pump.lastDoseUnits || 0} وحدة
      </Text>
      <Text style={styles.itemText}>
        توقع السكر بعد 30 دقيقة: {prediction.value} mg/dL - {prediction.trend}
      </Text>
      <Text style={styles.itemText}>
        حالة المضخة (اختبار ماء): {hardwareState?.pumpStatus || 'بانتظار الربط'}
      </Text>
      <Text style={styles.smallText}>
        تسجيل الجرعات هنا محاكاة داخل التطبيق؛ لا يتم إرسال جرعات أو أوامر تشغيل إلى المضخة الحقيقية.
      </Text>

      <View style={styles.pumpShell}>
        <View style={styles.pumpWindow}>
          <Text style={styles.pumpText}>{progress}%</Text>
          <Text style={styles.pumpSubText}>
            {pump.status === 'pumping' ? 'جاري الضخ' : 'Ready'}
          </Text>
        </View>
        <View style={styles.pumpTube} />
        <View style={styles.dropsRow}>
          {Array.from({ length: 6 }).map((_, index) => (
            <Text
              key={index}
              style={[styles.drop, index < dropCount && styles.dropActive]}>
              ●
            </Text>
          ))}
        </View>
      </View>

      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${progress}%`,
              backgroundColor:
                pump.status === 'pumping' ? '#38BDF8' : '#34D399',
            },
          ]}
        />
      </View>

      <Text style={styles.smallText}>
        المحاكاة هنا تعرض حركة الضخ داخل التطبيق فقط، ولا تعني توصيل جرعة حقيقية
        بدون جهاز طبي معتمد.
      </Text>
    </Card>
  );
}

const forecastNoticeByPatient = new Map();

function PatientForecastCard({ patientId, forecast, mealCount, carbs, activityCount, activityMinutes }) {
  const { language } = useLocale();
  const level = forecast.risk.level;
  const critical = ['Low Risk', 'Critical High', 'High Risk'].includes(level);
  const direction = forecast.predictions.after30 > forecast.currentGlucose + 10
    ? 'صاعد'
    : forecast.predictions.after30 < forecast.currentGlucose - 10
    ? 'هابط'
    : 'غير واضح';

  useEffect(() => {
    if (!critical) { forecastNoticeByPatient.delete(patientId); return; }
    if (Platform.OS === 'web') return;
    if (forecastNoticeByPatient.get(patientId) === level) return;
    forecastNoticeByPatient.set(patientId, level);
    const message = level === 'Low Risk'
      ? 'قد يشير نموذج العرض إلى اتجاه منخفض. تحقّق من قراءة فعلية واتبع خطة الرعاية التي أقرها فريقك.'
      : 'قد يشير نموذج العرض إلى اتجاه مرتفع. تحقّق من قراءة فعلية واتبع خطة الرعاية التي أقرها فريقك.';
    scheduleLocalAlert(translate('تنبيه توقع تجريبي', language), translate(message, language));
  }, [critical, language, level, patientId]);

  return <Card>
    <SectionTitle>توقع الاتجاه والتنبيه التجريبي</SectionTitle>
    <Text style={styles.message}>يستخدم هذا العرض آخر القراءات مع الوجبات والنشاط المسجل خلال اليوم. النتائج معادلة محاكاة ثابتة وليست توقعًا سريريًا.</Text>
    <View style={styles.grid}>
      <Metric icon="⏱️" title="محاكاة 15 دقيقة" value={`${forecast.predictions.after15} mg/dL`} note="تجريبي" color="#38BDF8" />
      <Metric icon="📈" title="محاكاة 30 دقيقة" value={`${forecast.predictions.after30} mg/dL`} note={direction} color={forecast.risk.color} />
      <Metric icon="🕐" title="محاكاة ساعة" value={`${forecast.predictions.after60} mg/dL`} note="تجريبي" color="#A78BFA" />
    </View>
    <Text style={[styles.itemText, { color: critical ? forecast.risk.color : '#cbd5e1' }]}>
      {critical ? `تنبيه توقع: ${forecast.risk.ar} محتمل وفق محاكاة العرض.` : `مؤشر النموذج: ${forecast.risk.ar}؛ الاتجاه المتوقع ${direction}.`}
    </Text>
    <Text style={styles.itemText}>السجل المستخدم: {mealCount} وجبات / {Number(carbs.toFixed(1))} غ كارب · {activityCount} أنشطة / {activityMinutes} دقيقة.</Text>
    <Text style={styles.smallText}>هذا تنبيه داخل النموذج الأولي على الجهاز، وقد يظهر عند تغير فئة التوقع أثناء فتح واجهة المريض. تحقّق من القياسات الفعلية ولا تغيّر العلاج بناءً عليه.</Text>
  </Card>;
}

function PatientPanel({
  patient,
  mission,
  onUpdateReading,
  onConfirmDose,
  onSendSOS,
  onAddWater,
  onAddExercise,
  onUpdatePatientLocation,
  onTreatLow,
  onKetoneCheck,
  onToggleFavoriteMeal,
  onAcknowledgePatientAlerts,
  hardwareState,
}) {
  const [showSimulation, setShowSimulation] = useState(false);
  const [glucoseInput, setGlucoseInput] = useState(String(patient.glucose));
  const [mealMode, setMealMode] = useState('direct');
  const [carbsInput, setCarbsInput] = useState('60');
  const [mealWeight, setMealWeight] = useState('250');
  const [selectedMeal, setSelectedMeal] = useState(MEALS[0]);
  const [mealCategory, setMealCategory] = useState('popular');
  const [mealSearch, setMealSearch] = useState('');
  const [waterInput, setWaterInput] = useState('250');
  const [exerciseInput, setExerciseInput] = useState('20');
  const [plannedExerciseType, setPlannedExerciseType] = useState('none');
  const [plannedExerciseIntensity, setPlannedExerciseIntensity] = useState('medium');
  const [aiMealQuestion, setAiMealQuestion] = useState('كبسة 300g');

  useEffect(() => {
    setGlucoseInput(String(patient.glucose));
  }, [patient.glucose]);

  const status = getGlucoseStatus(patient.glucose);
  const risk = getRiskMeta(patient.glucose);
  const trend = getTrend(patient.history);
  const suggestion = getAutoRecommendation(patient);
  const prediction = predictNextGlucose(patient);
  const loggedEvents = (patient.assistantEvents || []).filter(event => Number.isFinite(event?.timestamp) && event.timestamp <= Date.now() && event.timestamp >= Date.now() - 24 * 60 * 60 * 1000);
  const loggedMeals = loggedEvents.filter(event => event.kind === 'meal');
  const loggedActivities = loggedEvents.filter(event => event.kind === 'movement');
  const loggedCarbs = loggedMeals.reduce((sum, event) => sum + Math.max(0, toNum(event.carbs, 0)), 0);
  const loggedActivityMinutes = loggedActivities.reduce((sum, event) => sum + Math.max(0, toNum(event.minutes, 0)), 0);
  const patientForecastAI = useMemo(() => analyzePatientAI(patient, {
    carbs: loggedCarbs,
    activityMinutes: loggedActivityMinutes || patient.exerciseMinutesToday || 0,
    plannedExerciseType: 'none',
    plannedExerciseMinutes: 0,
  }), [patient, loggedCarbs, loggedActivityMinutes]);

  const favoriteMeals = useMemo(
    () => MEALS.filter((meal) => patient.favoriteMeals.includes(meal.name)),
    [patient.favoriteMeals]
  );

  const visibleMeals = useMemo(
    () =>
      getFilteredMeals(MEALS, mealCategory, mealSearch, patient.favoriteMeals),
    [mealCategory, mealSearch, patient.favoriteMeals]
  );

  const usedCarbs =
    mealMode === 'direct'
      ? toNum(carbsInput)
      : Number(
          ((toNum(mealWeight) * selectedMeal.carbsPer100g) / 100).toFixed(1)
        );

  const dose = calculateDose(patient.glucose, usedCarbs);
  const latestDoseForAI = getLatestDose(patient);
  const patientAI = useMemo(
    () =>
      analyzePatientAI(patient, {
        carbs: usedCarbs,
        activityMinutes: patient.exerciseMinutesToday || 0,
        lastDoseUnits: latestDoseForAI?.units || 0,
        plannedExerciseType,
        plannedExerciseIntensity,
        plannedExerciseMinutes: toNum(exerciseInput, 0),
      }),
    [
      latestDoseForAI?.units,
      patient,
      plannedExerciseIntensity,
      plannedExerciseType,
      exerciseInput,
      usedCarbs,
    ]
  );
  const aiCarbEstimate = useMemo(
    () => estimateCarbsFromText(aiMealQuestion, 250),
    [aiMealQuestion]
  );
  const unresolvedCriticalAlerts = getRecentUnresolvedCriticalAlerts(patient);
  const needsPatientOk = unresolvedCriticalAlerts.length > 0;
  const patientQuickSummary = getDailySummary(patient);
  const latestPatientDose = patient.doseLog?.[0];
  const latestPatientReport = patient.reports?.[0];
  const latestPatientActivity = patient.activity?.[0];

  return (
    <>
      <View style={styles.grid}>
        <Metric
          icon={status.icon}
          title="قراءة السكر"
          value={`${patient.glucose} mg/dL`}
          note={status.label}
          color={status.color}
        />
        <Metric
          icon="🛡️"
          title="الخطر"
          value={`${risk.score}%`}
          note={risk.label}
          color={risk.color}
        />
        <Metric
          icon={trend.icon}
          title="الاتجاه"
          value={trend.label}
          note="توقع القراءة"
          color={trend.color}
        />
        <Metric
          icon="📍"
          title="الموقع"
          value={patient.location ? 'حقيقي' : 'بانتظار'}
          note={
            patient.location
              ? formatDate(patient.location.updatedAt)
              : 'لم يحدث بعد'
          }
        />
      </View>

      <SystemOverviewCard
        patient={patient}
        mission={mission}
        role="patient"
        hardwareState={hardwareState}
      />
      <PatientForecastCard patientId={patient.id} forecast={patientForecastAI} mealCount={loggedMeals.length} carbs={loggedCarbs} activityCount={loggedActivities.length} activityMinutes={loggedActivityMinutes || patient.exerciseMinutesToday || 0} />
      <Button title={showSimulation ? "إغلاق محاكاة الوجبة والمضخة" : "فتح محاكاة الوجبة والمضخة"} type="ghost" onPress={() => setShowSimulation(!showSimulation)} />
      {showSimulation && <LinearGradient
        colors={[
          'rgba(34,211,238,0.24)',
          'rgba(15,23,42,0.82)',
          'rgba(15,23,42,0.94)',
        ]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.commandCenterCard, { borderColor: '#22D3EE66' }]}>
        <View style={styles.commandHeader}>
          <View style={styles.heroMainContent}>
            <Text style={[styles.commandOverline, { color: '#22D3EE' }]}>
              LEGACY SIMULATION • NOT GPT
            </Text>
            <Text style={styles.commandTitle}>🧪 محاكاة الوجبة والرياضة</Text>
            <Text style={styles.commandSub}>
              الأرقام التالية ناتجة عن معادلات عرض ثابتة وليست توقعات طبية أو نتائج GPT. قائمة الطعام تقديرية وغير موثقة. استخدم المساعد أعلاه لتسجيل ما أكلته فعليًا.
            </Text>
          </View>

          <View
            style={[
              styles.commandStatusBadge,
              {
                backgroundColor: `${patientAI.risk.color}24`,
                borderColor: patientAI.risk.color,
              },
            ]}>
            <Text style={styles.commandStatusIcon}>{patientAI.risk.icon}</Text>
            <Text
              style={[styles.commandStatusText, { color: patientAI.risk.color }]}>
              {patientAI.risk.ar}
            </Text>
          </View>
        </View>

        <View style={styles.grid}>
          <Metric
            icon="⏱️"
            title="محاكاة 15 دقيقة"
            value={`${patientAI.predictions.after15}`}
            note="mg/dL"
            color="#38BDF8"
          />
          <Metric
            icon="📈"
            title="محاكاة 30 دقيقة"
            value={`${patientAI.predictions.after30}`}
            note="mg/dL"
            color={patientAI.risk.color}
          />
          <Metric
            icon="🕐"
            title="محاكاة ساعة"
            value={`${patientAI.predictions.after60}`}
            note="mg/dL"
            color="#A78BFA"
          />
          <Metric
            icon={patientAI.trend.icon}
            title="الاتجاه"
            value={patientAI.trend.label}
            note={patientAI.timeBlock}
            color={patientAI.trend.color}
          />
        </View>

        <View style={styles.summaryBox}>
          <Text style={styles.listTitle}>اقتراحات AI للمريض الآن</Text>
          <Text style={styles.summaryText}>• {patientAI.patientSuggestion}</Text>
          <Text style={styles.summaryText}>• {patientAI.reminder}</Text>
          <Text style={styles.summaryText}>• {patientAI.doseSuggestion}</Text>
          <Text style={styles.summaryText}>
            الإنسولين النشط التقريبي: {patientAI.activeInsulin.label}
          </Text>
          {patientAI.patientActionPlan.map((item) => (
            <Text key={item} style={styles.summaryText}>• {item}</Text>
          ))}
        </View>

        <View style={styles.summaryBox}>
          <Text style={styles.listTitle}>خطة قبل الرياضة داخل AI</Text>
          <Text style={styles.summaryText}>
            {patientAI.exerciseMeta.icon} {patientAI.exerciseMeta.label} - {patientAI.exerciseMeta.minutes} دقيقة - {patientAI.exerciseMeta.summary}
          </Text>
          <Text style={[styles.summaryText, { color: patientAI.exerciseMeta.correctionAllowed ? '#4ADE80' : '#FB7185' }]}>
            {patientAI.exerciseMeta.correctionAllowed
              ? 'التصحيح مسموح بحذر لكن AI لا يزيد الجرعة بسبب الرياضة.'
              : 'جرعة التصحيح معطلة وقت هذا التمرين.'}
          </Text>

          <Text style={styles.label}>نوع الرياضة قبل البدء</Text>
          <ScrollView
            horizontal={!IS_SMALL}
            scrollEnabled={!IS_SMALL}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}>
            {EXERCISE_PLAN_OPTIONS.map((option) => (
              <Chip
                key={option.key}
                label={`${option.icon} ${option.label}`}
                active={plannedExerciseType === option.key}
                onPress={() => setPlannedExerciseType(option.key)}
              />
            ))}
          </ScrollView>

          <Text style={styles.label}>شدة التمرين</Text>
          <ScrollView
            horizontal={!IS_SMALL}
            scrollEnabled={!IS_SMALL}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}>
            {EXERCISE_INTENSITY_OPTIONS.map((option) => (
              <Chip
                key={option.key}
                label={option.label}
                active={plannedExerciseIntensity === option.key}
                onPress={() => setPlannedExerciseIntensity(option.key)}
              />
            ))}
          </ScrollView>

          <Text style={styles.label}>مدة التمرين المخطط بالدقائق</Text>
          <TextInput
            style={styles.input}
            value={exerciseInput}
            onChangeText={setExerciseInput}
            keyboardType="numeric"
            placeholder="مثال: 20"
            placeholderTextColor="#94A3B8"
          />

          <View style={styles.row}>
            <Button
              title="تسجيل خطة الرياضة لليوم"
              type="ghost"
              onPress={() =>
                onAddExercise({
                  minutes: exerciseInput,
                  type: plannedExerciseType,
                  intensity: plannedExerciseIntensity,
                  label: patientAI.exerciseMeta.label,
                })
              }
            />
            <Button
              title="بدون رياضة"
              type="ghost"
              onPress={() => setPlannedExerciseType('none')}
            />
          </View>
        </View>

        {needsPatientOk ? (
          <View style={styles.summaryBox}>
            <Text style={[styles.listTitle, { color: '#FB7185' }]}>تنبيه يحتاج تأكيد</Text>
            <Text style={styles.summaryText}>
              لديك تنبيه حرج غير مؤكد. إذا لم تضغط موافق خلال 30 ثانية، يُسجل تصعيد تجريبي في واجهة المتابعة.
            </Text>
            <Button title="إقرار استلام التنبيه" type="ghost" onPress={onAcknowledgePatientAlerts} />
          </View>
        ) : null}

        <View style={styles.summaryBox}>
          <Text style={styles.listTitle}>الكارب والوجبات داخل AI</Text>
          <Text style={styles.label}>اسأل عن وجبة أو اكتب كمية مباشرة</Text>
          <TextInput
            style={styles.input}
            value={aiMealQuestion}
            onChangeText={setAiMealQuestion}
            placeholder="مثال: رز 250g أو Spanish Latte 300ml"
            placeholderTextColor="#94A3B8"
          />

          <View style={styles.summaryBox}>
            <Text style={styles.summaryTotal}>
              {aiCarbEstimate.estimatedCarbs}g كارب
            </Text>
            <Text style={styles.summaryText}>{aiCarbEstimate.message}</Text>
            <Text style={styles.smallText}>
              التقدير مبني على قائمة الوجبات داخل التطبيق. القرار النهائي للمريض/الطبيب.
            </Text>
          </View>

          {aiCarbEstimate.found ? (
            <Button
              title="استخدام الكارب في الحساب"
              onPress={() => {
                setMealMode('direct');
                setCarbsInput(String(aiCarbEstimate.estimatedCarbs));
              }}
            />
          ) : null}

          <View style={styles.row}>
            <Button
              title="إدخال الكارب"
              type={mealMode === 'direct' ? 'primary' : 'ghost'}
              onPress={() => setMealMode('direct')}
            />
            <Button
              title="اختيار وجبة من القائمة"
              type={mealMode === 'meal' ? 'primary' : 'ghost'}
              onPress={() => setMealMode('meal')}
            />
          </View>

          {favoriteMeals.length ? (
            <>
              <Text style={styles.label}>الوجبات المفضلة</Text>
              <ScrollView
                horizontal={!IS_SMALL}
                scrollEnabled={!IS_SMALL}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chips}>
                {favoriteMeals.map((meal) => (
                  <Chip
                    key={meal.name}
                    label={meal.ar}
                    active={selectedMeal.name === meal.name}
                    onPress={() => {
                      setSelectedMeal(meal);
                      setMealMode('meal');
                    }}
                  />
                ))}
              </ScrollView>
            </>
          ) : null}

          {mealMode === 'direct' ? (
            <>
              <Text style={styles.label}>كمية الكربوهيدرات g</Text>
              <TextInput
                style={styles.input}
                value={carbsInput}
                onChangeText={setCarbsInput}
                keyboardType="numeric"
              />
            </>
          ) : (
            <>
              <Text style={styles.label}>ابحث عن وجبة / مشروب / سناك</Text>
              <TextInput
                style={styles.input}
                value={mealSearch}
                onChangeText={setMealSearch}
                placeholder="مثال: كبسة، لاتيه، سناكات، برغر..."
                placeholderTextColor="#94A3B8"
              />

              <ScrollView
                horizontal={!IS_SMALL}
                scrollEnabled={!IS_SMALL}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chips}>
                {MEAL_CATEGORIES.map((category) => (
                  <Chip
                    key={category.key}
                    label={`${category.icon} ${category.label}`}
                    active={mealCategory === category.key}
                    onPress={() => setMealCategory(category.key)}
                  />
                ))}
              </ScrollView>

              <View style={styles.mealSelectedBox}>
                <Text style={styles.mealSelectedTitle}>
                  {getMealIcon(selectedMeal)} الوجبة المختارة: {selectedMeal.ar}
                </Text>
                <Text style={styles.mealSelectedSub}>
                  {selectedMeal.name} - {getMealCategoryLabel(selectedMeal)} -{' '}
                  {selectedMeal.carbsPer100g}g كارب لكل 100g
                </Text>
              </View>

              <Text style={styles.smallText}>
                المعروض الآن: {visibleMeals.length} عنصر. استخدم البحث أو التصنيف لتقليل القائمة.
              </Text>

              <ScrollView
                horizontal={!IS_SMALL}
                scrollEnabled={!IS_SMALL}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.mealCardsRow}>
                {visibleMeals.length ? (
                  visibleMeals.map((meal) => (
                    <MealOptionCard
                      key={meal.name}
                      meal={meal}
                      active={selectedMeal.name === meal.name}
                      favorite={patient.favoriteMeals.includes(meal.name)}
                      onPress={() => setSelectedMeal(meal)}
                    />
                  ))
                ) : (
                  <View style={styles.emptyMealBox}>
                    <Text style={styles.itemText}>
                      ما فيه نتيجة مطابقة. جرّب كلمة بحث مختلفة أو اختر "الكل".
                    </Text>
                  </View>
                )}
              </ScrollView>

              <View style={styles.row}>
                <Button
                  title={
                    patient.favoriteMeals.includes(selectedMeal.name)
                      ? 'إزالة من المفضلة'
                      : 'حفظ كمفضلة'
                  }
                  type="ghost"
                  onPress={() => onToggleFavoriteMeal(selectedMeal.name)}
                />
              </View>

              <Text style={styles.label}>اقتراحات كمية سريعة</Text>
              <View style={styles.row}>
                {getMealQuickPortions(selectedMeal).map((portion) => (
                  <Button
                    key={portion.label}
                    title={portion.label}
                    type="ghost"
                    onPress={() => setMealWeight(String(portion.grams))}
                  />
                ))}
              </View>

              <Text style={styles.label}>وزن الوجبة أو حجم المشروب g/ml</Text>
              <TextInput
                style={styles.input}
                value={mealWeight}
                onChangeText={setMealWeight}
                keyboardType="numeric"
              />

              <Text style={styles.smallText}>
                الكارب محسوب تقديريًا من: {selectedMeal.ar} × الكمية المدخلة.
              </Text>
            </>
          )}

          <View style={styles.summaryBox}>
            <Text style={styles.summaryText}>الكارب المستخدم: {usedCarbs}g</Text>
            <Text style={styles.summaryText}>جرعة الوجبة: {patientAI.safeDoseBreakdown.mealDose}</Text>
            <Text style={styles.summaryText}>جرعة التصحيح بعد الأمان: {patientAI.safeDoseBreakdown.correctionDose}</Text>
            <Text style={styles.summaryText}>تعديل AI بعد الرياضة: {patientAI.safeDoseBreakdown.aiAdjustment}</Text>
            <Text style={styles.summaryText}>جرعة الراحة قبل تعديل الرياضة: {patientAI.safeDoseBreakdown.normalTotal} وحدة</Text>
            <Text style={[styles.summaryText, { color: patientAI.safeDoseBreakdown.correctionBlocked ? '#FB7185' : '#4ADE80', fontWeight: '900' }]}>
              {patientAI.safeDoseBreakdown.note}
            </Text>
            <Text style={styles.summaryTotal}>ناتج معادلة العرض فقط: {patientAI.safeDoseBreakdown.total} وحدة</Text>
            <Text style={styles.medicalNote}>
              هذا مقترح للمراجعة والتأكيد من المريض فقط. إذا كانت المقاومة/HIIT مفعلة، التصحيح يتعطل ولا يرسل النظام جرعة أكبر من وضع الراحة.
            </Text>
          </View>

          <Button
            title="تأكيد الجرعة من المريض"
            onPress={() =>
              onConfirmDose({
                units: toNum(patientAI.safeDoseBreakdown.total),
                carbs: usedCarbs,
                note:
                  mealMode === 'meal'
                    ? `${selectedMeal.ar} - ${patientAI.exerciseMeta.label}`
                    : `إدخال مباشر - ${patientAI.exerciseMeta.label}`,
              })
            }
          />
        </View>

        <View style={styles.summaryBox}>
          <Text style={styles.listTitle}>ماء، موقع، وإجراءات سريعة</Text>
          <Text style={styles.label}>كمية الماء ml</Text>
          <TextInput
            style={styles.input}
            value={waterInput}
            onChangeText={setWaterInput}
            keyboardType="numeric"
            placeholder="مثال: 300"
            placeholderTextColor="#94A3B8"
          />

          <View style={styles.row}>
            <Button title="+250ml ماء" onPress={() => onAddWater(250)} />
            <Button
              title="إضافة كمية الماء"
              type="ghost"
              onPress={() => onAddWater(waterInput)}
            />
            <Button
              title="تحديث الموقع الحقيقي"
              type="ghost"
              onPress={onUpdatePatientLocation}
            />
            <Button title="علاج انخفاض 15g" type="ghost" onPress={onTreatLow} />
            <Button
              title="فحص كيتون/سكر بالدم"
              type="ghost"
              onPress={onKetoneCheck}
            />
          </View>

          <Text style={styles.smallText}>
            آخر تحديث للموقع: {patient.location ? formatDate(patient.location.updatedAt) : 'لم يتم تحديث الموقع الحقيقي بعد'}
          </Text>
          <Text style={styles.smallText}>
            آخر علاج انخفاض: {patient.care.lastHypoTreatmentAt ? formatDate(patient.care.lastHypoTreatmentAt) : 'لا يوجد'}
          </Text>
        </View>

        <Text style={styles.medicalNote}>{patientAI.disclaimer}</Text>
      </LinearGradient>}

      <Card>
        <SectionTitle>لوحة المريض</SectionTitle>
        <Text style={styles.message}>{status.message}</Text>
        <Text style={styles.itemText}>الاقتراح التلقائي: {suggestion}</Text>
        <RiskBar glucose={patient.glucose} />

        <Text style={styles.label}>قراءة السكر الجديدة</Text>
        <TextInput
          style={styles.input}
          value={glucoseInput}
          onChangeText={setGlucoseInput}
          keyboardType="numeric"
        />

        <View style={styles.row}>
          <Button
            title="-10"
            type="ghost"
            onPress={() =>
              setGlucoseInput(String(limit(toNum(glucoseInput) - 10, 40, 400)))
            }
          />
          <Button
            title="+10"
            type="ghost"
            onPress={() =>
              setGlucoseInput(String(limit(toNum(glucoseInput) + 10, 40, 400)))
            }
          />
          <Button
            title="تحديث القراءة"
            onPress={() =>
              onUpdateReading(
                limit(toNum(glucoseInput, patient.glucose), 40, 400)
              )
            }
          />
          <Button title="طلب استغاثة" type="danger" onPress={onSendSOS} />
        </View>
      </Card>

      <Card>
        <SectionTitle>ملخص سريع للمريض</SectionTitle>
        <View style={styles.grid}>
          <Metric
            icon="💧"
            title="الماء اليوم"
            value={`${patientQuickSummary.waterMl} ml`}
            note={`الهدف ${patient.goals.waterMl} ml`}
            color="#38BDF8"
          />
          <Metric
            icon="🏃"
            title="الرياضة"
            value={`${patientQuickSummary.exerciseMinutes} دقيقة`}
            note={`الهدف ${patient.goals.exerciseMinutes} دقيقة`}
            color="#34D399"
          />
          <Metric
            icon="💉"
            title="آخر جرعة"
            value={latestPatientDose ? `${latestPatientDose.units} وحدة` : '-'}
            note={latestPatientDose ? formatDate(latestPatientDose.timestamp) : 'لا توجد جرعات'}
          />
          <Metric
            icon="🔋"
            title="الهاردوير"
            value={hardwareState?.pumpStatus || patient.pump?.status || 'Standby'}
            note={`Wokwi ${hardwareState?.pumpProgress ?? patient.pump?.progress ?? 0}%`}
          />
        </View>
        <Text style={styles.itemText}>
          الموقع: {patient.location ? `محدث - ${formatDate(patient.location.updatedAt)}` : 'بانتظار GPS'}
        </Text>
        <Text style={styles.itemText}>
          آخر تقرير: {latestPatientReport ? latestPatientReport.title : 'لا توجد تقارير حديثة'}
        </Text>
        <Text style={styles.itemText}>
          آخر نشاط: {latestPatientActivity ? latestPatientActivity.text : 'لا يوجد نشاط حديث'}
        </Text>
      </Card>
    </>
  );
}

function FamilyPanel({
  patient,
  mission,
  onCallPatient,
  onSendMessage,
  onAcknowledge,
}) {
  const status = getGlucoseStatus(patient.glucose);
  const trend = getTrend(patient.history);
  const suggestion = getAutoRecommendation(patient);
  const prediction = predictNextGlucose(patient);
  const familySummary = getDailySummary(patient);
  const latestFamilyAlert = patient.alerts?.[0];
  const latestFamilyDose = patient.doseLog?.[0];
  const latestMissionEvent = mission.timeline?.[0];

  return (
    <>
      <View style={styles.grid}>
        <Metric
          icon="👨‍👩‍👧‍👦"
          title="المريض"
          value={patient.label}
          note={`العمر ${patient.age}`}
        />
        <Metric
          icon={status.icon}
          title="الحالة الحالية"
          value={status.label}
          note={`${patient.glucose} mg/dL`}
          color={status.color}
        />
        <Metric
          icon={trend.icon}
          title="الاتجاه"
          value={trend.label}
          note="تحليل سريع"
          color={trend.color}
        />
        <Metric
          icon="📍"
          title="الموقع"
          value={patient.location ? 'حقيقي' : 'بانتظار'}
          note={
            patient.location
              ? formatDate(patient.location.updatedAt)
              : 'لم يحدث بعد'
          }
        />
      </View>

      <SystemOverviewCard patient={patient} mission={mission} role="family" />

      <Card>
        <SectionTitle>لوحة العائلة</SectionTitle>
        <Text style={styles.message}>{status.message}</Text>
        <Text style={styles.itemText}>الاقتراح التلقائي: {suggestion}</Text>

        <View style={styles.row}>
          <Button title="الاتصال بالمريض" onPress={onCallPatient} />
          <Button title="إرسال رسالة" type="ghost" onPress={onSendMessage} />
          <Button
            title="تأكيد التنبيهات"
            type="ghost"
            onPress={onAcknowledge}
            disabled={!patient.alerts.some((item) => !item.resolved)}
          />
        </View>
      </Card>

      <Card>
        <SectionTitle>مختصر المتابعة للعائلة</SectionTitle>
        <View style={styles.grid}>
          <Metric icon="📊" title="متوسط اليوم" value={`${familySummary.average}`} note="mg/dL" />
          <Metric icon="💧" title="الماء" value={`${familySummary.waterMl} ml`} note="اليوم" color="#38BDF8" />
          <Metric icon="💉" title="آخر جرعة" value={latestFamilyDose ? `${latestFamilyDose.units} وحدة` : '-'} note={latestFamilyDose ? formatDate(latestFamilyDose.timestamp) : 'لا توجد'} />
          <Metric icon="🚨" title="آخر تنبيه" value={latestFamilyAlert ? latestFamilyAlert.title : 'لا يوجد'} note={latestFamilyAlert ? formatDate(latestFamilyAlert.timestamp) : 'مستقر'} color={latestFamilyAlert && !latestFamilyAlert.resolved ? '#FB7185' : '#4ADE80'} />
        </View>
        <Text style={styles.itemText}>
          آخر حدث في الحالة: {latestMissionEvent ? latestMissionEvent.text : 'لا يوجد حدث حديث'}
        </Text>
        <Text style={styles.itemText}>
          موقع المريض: {patient.location ? `محدث - ${formatDate(patient.location.updatedAt)}` : 'بانتظار GPS'}
        </Text>
      </Card>
    </>
  );
}

function DoctorPanel({
  patient,
  mission,
  onGenerateReport,
  onSendRecommendation,
}) {
  const [showSimulation, setShowSimulation] = useState(false);
  const [rangeKey, setRangeKey] = useState('30d');
  const [reportDraft, setReportDraft] = useState('');
  const [recommendationDraft, setRecommendationDraft] = useState('');

  const range =
    RANGE_OPTIONS.find((item) => item.key === rangeKey) || RANGE_OPTIONS[1];
  const filteredHistory = useMemo(
    () => filterHistoryByRange(patient.history, range.days),
    [patient.history, range.days]
  );
  const metrics = useMemo(() => getMetrics(filteredHistory), [filteredHistory]);
  const trend = useMemo(() => getTrend(filteredHistory), [filteredHistory]);
  const status = getGlucoseStatus(patient.glucose);
  const suggestion = getAutoRecommendation(patient);
  const prediction = predictNextGlucose(patient);
  const latestDoseForAI = getLatestDose(patient);
  const doctorAI = useMemo(
    () =>
      analyzePatientAI(patient, {
        carbs: latestDoseForAI?.carbs || 0,
        activityMinutes: patient.exerciseMinutesToday || 0,
        lastDoseUnits: latestDoseForAI?.units || 0,
        plannedExerciseType: patient.plannedExercise?.type || 'none',
        plannedExerciseIntensity: patient.plannedExercise?.intensity || 'medium',
        plannedExerciseMinutes: patient.plannedExercise?.minutes || 0,
      }),
    [latestDoseForAI?.carbs, latestDoseForAI?.units, patient]
  );

  const exportReport = async () => {
    const text = buildDoctorReportText(
      patient,
      range.label,
      metrics,
      trend,
      suggestion
    );
    await shareTextReport(`تقرير ${patient.label}`, text);
  };

  return (
    <>
      <Card>
        <SectionTitle>اختيار السجل الطبي</SectionTitle>
        <ScrollView
          horizontal={!IS_SMALL}
          scrollEnabled={!IS_SMALL}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}>
          {RANGE_OPTIONS.map((option) => (
            <Chip
              key={option.key}
              label={option.label}
              active={rangeKey === option.key}
              onPress={() => setRangeKey(option.key)}
            />
          ))}
        </ScrollView>
      </Card>

      <View style={styles.grid}>
        <Metric
          icon="📊"
          title="متوسط السكر"
          value={`${metrics.average} mg/dL`}
          note={range.label}
        />
        <Metric
          icon="✅"
          title="داخل النطاق"
          value={`${metrics.inRange}%`}
          note="70-180"
        />
        <Metric
          icon="⚠️"
          title="انخفاضات"
          value={metrics.lowCount}
          note="عدد الحالات"
        />
        <Metric
          icon="🔔"
          title="ارتفاعات"
          value={metrics.highCount}
          note="عدد الحالات"
        />
      </View>

      <SystemOverviewCard patient={patient} mission={mission} role="doctor" />

      <Button title={showSimulation ? "إغلاق سيناريو المحاكاة" : "عرض سيناريو المحاكاة"} type="ghost" onPress={() => setShowSimulation(!showSimulation)} />
      {showSimulation && <LinearGradient
        colors={[
          'rgba(52,211,153,0.22)',
          'rgba(15,23,42,0.84)',
          'rgba(15,23,42,0.94)',
        ]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.commandCenterCard, { borderColor: '#34D39966' }]}>
        <View style={styles.commandHeader}>
          <View style={styles.heroMainContent}>
            <Text style={[styles.commandOverline, { color: '#34D399' }]}>
              LEGACY SIMULATION • NOT CLINICALLY VALIDATED
            </Text>
            <Text style={styles.commandTitle}>🧪 سيناريو العرض التجريبي</Text>
            <Text style={styles.commandSub}>
              معادلات تجريبية غير متحقق منها. للملخص الوصفي والأدلة استخدم لوحة مراجعة الطبيب أعلاه؛ هذه الأرقام ليست توقعات جلوكوز طبية.
            </Text>
          </View>

          <View
            style={[
              styles.commandStatusBadge,
              {
                backgroundColor: `${doctorAI.risk.color}24`,
                borderColor: doctorAI.risk.color,
              },
            ]}>
            <Text style={styles.commandStatusIcon}>{doctorAI.risk.icon}</Text>
            <Text style={[styles.commandStatusText, { color: doctorAI.risk.color }]}>
              {doctorAI.risk.ar}
            </Text>
          </View>
        </View>

        <View style={styles.grid}>
          <Metric
            icon="15"
            title="محاكاة 15 دقيقة"
            value={`${doctorAI.predictions.after15}`}
            note="mg/dL"
            color="#38BDF8"
          />
          <Metric
            icon="30"
            title="محاكاة 30 دقيقة"
            value={`${doctorAI.predictions.after30}`}
            note="mg/dL"
            color={doctorAI.risk.color}
          />
          <Metric
            icon="60"
            title="محاكاة ساعة"
            value={`${doctorAI.predictions.after60}`}
            note="mg/dL"
            color="#A78BFA"
          />
          <Metric
            icon={doctorAI.trend.icon}
            title="الاتجاه"
            value={doctorAI.trend.label}
            note={doctorAI.timeBlock}
            color={doctorAI.trend.color}
          />
        </View>

        <View style={styles.summaryBox}>
          <Text style={styles.summaryText}>{doctorAI.doctorInsight}</Text>
          <Text style={styles.summaryText}>
            الإنسولين النشط التقريبي: {doctorAI.activeInsulin.label}
          </Text>
          <Text style={styles.summaryText}>
            مقترح الجرعة الظاهر للمريض: {doctorAI.doseSuggestion}
          </Text>
        </View>

        <View style={styles.summaryBox}>
          <Text style={styles.listTitle}>توصيات AI للطبيب</Text>
          {doctorAI.doctorRecommendations.map((item) => (
            <Text key={item} style={styles.summaryText}>• {item}</Text>
          ))}
        </View>

        <Text style={styles.medicalNote}>
          AI هنا يدعم الطبيب في قراءة النمط، ولا يستبدل القرار الطبي أو إعدادات الجرعات المعتمدة لكل مريض.
        </Text>
      </LinearGradient>}

      <Card>
        <SectionTitle>لوحة الطبيب</SectionTitle>
        <Text style={styles.itemText}>المريض: {patient.label}</Text>
        <Text style={styles.itemText}>الحالة الحالية: {status.label}</Text>
        <Text style={styles.itemText}>الاتجاه المتوقع: {trend.label}</Text>
        <Text style={styles.itemText}>التوصية التلقائية: {suggestion}</Text>

        <Text style={styles.label}>اكتب التقرير الطبي</Text>
        <TextInput
          style={[styles.input, styles.textArea]}
          value={reportDraft}
          onChangeText={setReportDraft}
          placeholder="اكتب تقرير الطبيب للمريض هنا..."
          placeholderTextColor="#94A3B8"
          multiline
        />

        <Text style={styles.label}>اكتب توصية الطبيب</Text>
        <TextInput
          style={[styles.input, styles.textArea]}
          value={recommendationDraft}
          onChangeText={setRecommendationDraft}
          placeholder="اكتب التوصية التي ستظهر للمريض هنا..."
          placeholderTextColor="#94A3B8"
          multiline
        />

        <View style={styles.row}>
          <Button
            title="إنشاء تقرير"
            onPress={() =>
              onGenerateReport(range, metrics, trend, suggestion, reportDraft)
            }
          />
          <Button
            title="إرسال توصية"
            type="ghost"
            onPress={() => onSendRecommendation(recommendationDraft)}
          />
          <Button title="تصدير التقرير" type="ghost" onPress={exportReport} />
        </View>
      </Card>

      <Card>
        <SectionTitle>ملخص سريري مختصر</SectionTitle>
        <View style={styles.grid}>
          <Metric icon="📉" title="أقل قراءة" value={`${metrics.min}`} note="mg/dL" color={metrics.min < 70 ? '#FB7185' : '#38BDF8'} />
          <Metric icon="📈" title="أعلى قراءة" value={`${metrics.max}`} note="mg/dL" color={metrics.max > 180 ? '#FB923C' : '#4ADE80'} />
          <Metric icon="💉" title="آخر جرعة" value={latestDoseForAI ? `${latestDoseForAI.units} وحدة` : '-'} note={latestDoseForAI ? `${latestDoseForAI.carbs || 0}g كارب` : 'لا توجد'} />
          <Metric icon="📍" title="الموقع" value={patient.location ? 'محدث' : 'بانتظار'} note={patient.location ? formatDate(patient.location.updatedAt) : 'GPS'} />
        </View>
        <Text style={styles.itemText}>آخر تقرير: {patient.reports?.[0]?.title || 'لا توجد تقارير حديثة'}</Text>
        <Text style={styles.itemText}>آخر نشاط: {patient.activity?.[0]?.text || 'لا يوجد نشاط حديث'}</Text>
      </Card>
    </>
  );
}


function EmergencyPanel({
  patient,
  mission,
  onDispatch,
  onMoveTeam,
  onResolveCase,
  onAcknowledgeEmergency,
  onUpdateEmergencyLocation,
  onCallEmergencyNumber,
}) {
  const status = getGlucoseStatus(patient.glucose);
  const distance = distanceKm(mission.ambulanceLocation, patient.location);

  return (
    <>
      <View style={styles.grid}>
        <Metric
          icon="🚑"
          title="المريض"
          value={patient.label}
          note="الحالة المختارة"
        />
        <Metric
          icon={status.icon}
          title="السكر الحالي"
          value={`${patient.glucose} mg/dL`}
          note={status.label}
          color={status.color}
        />
        <Metric
          icon="⏱️"
          title="وصول الفريق"
          value={
            mission.etaMinutes != null ? `${mission.etaMinutes} دقيقة` : '-'
          }
          note={missionText(mission.status)}
        />
        <Metric
          icon="📍"
          title="المسافة"
          value={distance != null ? `${distance.toFixed(1)} كم` : '-'}
          note="تقريبية"
        />
      </View>

      <SystemOverviewCard patient={patient} mission={mission} role="emergency" />

      <Card>
        <SectionTitle>لوحة الطوارئ</SectionTitle>
        <Text style={styles.message}>{status.message}</Text>

        <View style={styles.row}>
          <Button
            title="تحديث موقع الطوارئ الحقيقي"
            onPress={onUpdateEmergencyLocation}
          />
          <Button
            title="اتصال 997"
            type="danger"
            onPress={onCallEmergencyNumber}
          />
          <Button title="إرسال فريق" type="danger" onPress={onDispatch} />
          <Button
            title="تحديث وصول الفريق"
            type="ghost"
            onPress={onMoveTeam}
            disabled={!mission.active || mission.patientId !== patient.id}
          />
          <Button
            title="تأكيد الاستجابة"
            type="ghost"
            onPress={onAcknowledgeEmergency}
          />
          <Button title="إغلاق الحالة" type="ghost" onPress={onResolveCase} />
        </View>
      </Card>

      <LiveRelativeMapCard
        patient={patient}
        mission={mission}
        viewerRole="emergency"
      />
      <Card>
        <SectionTitle>مختصر المهمة</SectionTitle>
        <Text style={styles.itemText}>موقع المريض: {patient.location ? `محدث - ${formatDate(patient.location.updatedAt)}` : 'بانتظار GPS'}</Text>
        <Text style={styles.itemText}>موقع الطوارئ: {mission.ambulanceLocation ? `محدث - ${formatDate(mission.ambulanceLocation.updatedAt)}` : 'بانتظار GPS'}</Text>
        <Text style={styles.itemText}>آخر حدث: {mission.timeline?.[0]?.text || 'لا يوجد حدث حديث'}</Text>
      </Card>
    </>
  );
}

function UpdatesPanel() {
  return (
    <>
      <Card>
        <SectionTitle>مميزات النظام</SectionTitle>
        <Text style={styles.itemText}>
          • دعم الموقع الحقيقي للمريض باستخدام GPS.
        </Text>
        <Text style={styles.itemText}>
          • دعم الموقع الحقيقي لفريق الطوارئ باستخدام GPS.
        </Text>
        <Text style={styles.itemText}>
          • حساب الكربوهيدرات بالإدخال المباشر أو حسب وزن الوجبة المختارة.
        </Text>
        <Text style={styles.itemText}>
          • دمج مساعد AI داخل واجهة المريض للتوقعات والتذكيرات ومساعد الكارب.
        </Text>
        <Text style={styles.itemText}>
          • دمج تحليل AI داخل واجهة الطبيب لقراءة الأنماط وتوقع السكر بدون التحكم بالضخ.
        </Text>
        <Text style={styles.itemText}>
          • AI Coach يعطي للمريض اقتراحات جرعة مراجعة، رياضة، سناك، ماء، وتذكيرات قياس حسب الحالة.
        </Text>
        <Text style={styles.itemText}>
          • AI للطبيب يعطي توصيات نمط حياة ومراجعة معامل الكارب ومعامل التصحيح عند ظهور نمط متكرر.
        </Text>
        <Text style={styles.itemText}>
          • التصعيد للطوارئ يتم بعد تنبيه حرج واحد إذا لم يضغط المريض موافق خلال 30 ثانية.
        </Text>
        <Text style={styles.itemText}>
          • قائمة وجبات موسعة تشمل أطعمة محلية وعالمية.
        </Text>
        <Text style={styles.itemText}>
          • تصنيف وبحث داخل قائمة الأكل: محلي، مطاعم، صحي، فواكه، حلويات،
          سناكات، ومشروبات.
        </Text>
        <Text style={styles.itemText}>
          • خلفيات واقعية ومجسمات 3D متحركة مختلفة لكل واجهة.
        </Text>
        <Text style={styles.itemText}>
          • تسجيل كمية الماء اليومية ومدة الرياضة.
        </Text>
        <Text style={styles.itemText}>
          • تنبيهات للحالات الحرجة مثل الانخفاض والارتفاع الشديد.
        </Text>
        <Text style={styles.itemText}>
          • لوحة للطبيب لكتابة تقرير وتوصية للمريض.
        </Text>
        <Text style={styles.itemText}>
          • لوحة للطوارئ مع موقع حقيقي ومسافة تقديرية ووصول الفريق.
        </Text>
        <Text style={styles.itemText}>
          • سجل نشاطات للمريض والعائلة والطبيب والطوارئ.
        </Text>
        <Text style={styles.itemText}>
          • مشاركة البيانات لحظيًا بين عدة جوالات عبر Firebase Realtime
          Database.
        </Text>
        <Text style={styles.itemText}>
          • ظهور موقع الطوارئ في واجهة المريض، وظهور موقع المريض في واجهة
          الطوارئ عند SOS.
        </Text>
        <Text style={styles.itemText}>
          • استقبال قراءة الحساس من ESP32 عبر Firebase وتحديث السكر في التطبيق مباشرة.
        </Text>
        <Text style={styles.itemText}>
          • مساعد ذكاء اصطناعي يتوقع السكر خلال 15/30/60 دقيقة ويعطي اقتراحات وتذكيرات وتحليل للطبيب بدون تحكم مباشر بالمضخة.
        </Text>
        <Text style={styles.itemText}>
          • محاكاة حركة المضخة بعد تأكيد الجرعة.
        </Text>
        <Text style={styles.itemText}>
          • تصعيد تلقائي عند عدم استجابة المريض للتنبيه الحرج.
        </Text>
        <Text style={styles.itemText}>
          • تبديل لغة الواجهة الأساسية بين العربية والإنجليزية.
        </Text>
        <Text style={styles.itemText}>
          • مشاركة موقع المريض مع طلب الاستغاثة.
        </Text>
      </Card>

      <Card>
        <SectionTitle>نطاق العمل الحالي</SectionTitle>
        <Text style={styles.itemText}>
          يركز النظام على متابعة قراءة السكر، حساب جرعة الوجبة، تسجيل الأنشطة
          اليومية، وإدارة الاستجابة للحالات الحرجة بين المريض والعائلة والطبيب
          والطوارئ.
        </Text>
      </Card>
    </>
  );
}

function CriticalPatientAlertModal({ visible, patient, countdown, onAcknowledge }) {
  const latestAlert = getRecentUnresolvedCriticalAlerts(patient)[0];

  return (
    <Modal visible={visible} transparent animationType="fade">
      <View style={styles.modalOverlay}>
        <LinearGradient
          colors={[
            'rgba(127,29,29,0.96)',
            'rgba(15,23,42,0.96)',
            'rgba(15,23,42,0.98)',
          ]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.criticalModalCard}>
          <Text style={styles.criticalModalIcon}>🚨</Text>
          <Text style={styles.criticalModalTitle}>تنبيه حرج يحتاج موافقة</Text>
          <Text style={styles.criticalModalText}>
            {latestAlert?.message || 'تم تسجيل قراءة حرجة وتحتاج تأكيد حالة المريض.'}
          </Text>
          <Text style={styles.criticalModalText}>
            إذا لم تضغط موافق خلال 30 ثانية، يُسجل تصعيد تجريبي في واجهة المتابعة؛ لا يُرسل بلاغ إسعاف خارجي.
          </Text>
          <View style={styles.countdownPill}>
            <Text style={styles.countdownText}>{countdown}s</Text>
          </View>
          <Button title="إقرار استلام التنبيه" onPress={onAcknowledge} />
        </LinearGradient>
      </View>
    </Modal>
  );
}

function Dashboard({ user, onLogout }) {
  const [workspace, setWorkspace] = useState('home');
  const contentScrollRef = useRef(null);
  const navigateWorkspace = next => {
    Keyboard.dismiss();
    setWorkspace(next);
    contentScrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (workspace === 'home') return false;
      navigateWorkspace('home');
      return true;
    });
    return () => listener.remove();
  }, [workspace]);
  const [room, setRoom] = useState(initialRoom);
  const [hydrated, setHydrated] = useState(false);
  const persistenceRef = useRef(Promise.resolve());
  const cloudWriteRef = useRef(Promise.resolve());
  const cloudRetryRef = useRef(false);
  const queuedCloudWritesRef = useRef(0);
  const [syncState, setSyncState] = useState('connecting');
  const screen = user.role;
  const [selectedPatientsByScreen, setSelectedPatientsByScreen] = useState({
    patient: user.role === 'patient' ? user.patientId : 'p1',
    family: 'p1',
    doctor: 'p1',
    emergency: 'p1',
  });

  const patientWatchRef = useRef(null);
  const emergencyWatchRef = useRef(null);
  const deviceIdRef = useRef(getDeviceId());
  const roomRef = useRef(room);
  const firstCloudLoadRef = useRef(false);
  const hasLocalDataRef = useRef(false);
  const cloudPullInFlightRef = useRef(false);
  const esp32PullInFlightRef = useRef(false);
  const [alertTick, setAlertTick] = useState(Date.now());

  useEffect(() => {
    if (user.role !== 'patient') return undefined;

    const timer = setInterval(() => setAlertTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [user.role]);

  const activePatientId =
    screen === 'updates'
      ? 'p1'
      : screen === 'patient' && user.role === 'patient'
      ? user.patientId
      : selectedPatientsByScreen[screen] || 'p1';

  const patient = getPatientById(room, activePatientId);
  const meta = ROLE_META[screen] || ROLE_META.patient;
  const showPatientSwitcher =
    screen !== 'updates' && !(screen === 'patient' && user.role === 'patient');
  const patientCriticalAlerts = getRecentUnresolvedCriticalAlerts(patient);
  const latestPatientCriticalAt = Number(patientCriticalAlerts[0]?.timestamp || 0);
  const patientAlertRemainingSeconds = latestPatientCriticalAt
    ? Math.max(
        0,
        Math.ceil(
          (NO_RESPONSE_ESCALATION_MS - (Math.max(alertTick, latestPatientCriticalAt) - latestPatientCriticalAt)) /
            1000
        )
      )
    : 0;

  const appendMissionTimeline = useCallback((mission, kind, text) => {
    return {
      ...mission,
      updatedAt: Date.now(),
      timeline: [createActivity(kind, text), ...(mission.timeline || [])].slice(
        0,
        160
      ),
    };
  }, []);

  const publishRoom = useCallback((nextRoom) => {
    hasLocalDataRef.current = true;
    roomRef.current = nextRoom;
    persistenceRef.current = persistenceRef.current.catch(()=>{}).then(()=>AsyncStorage.setItem('smart-care-room-v1',JSON.stringify(nextRoom))).catch(()=>setSyncState('offline'));
    queuedCloudWritesRef.current++;
    cloudWriteRef.current = cloudWriteRef.current.catch(()=>{}).then(()=>saveCloudRoom(nextRoom)).then(()=>{
      cloudRetryRef.current=false; setSyncState('online');
    }).catch(()=>{cloudRetryRef.current=true;setSyncState('offline');}).finally(()=>{queuedCloudWritesRef.current--;});
  }, []);

  const commitRoom = useCallback(
    (updater) => {
      const currentRoom = roomRef.current;
      const rawNextRoom = typeof updater === 'function' ? updater(currentRoom) : updater;
      if (!rawNextRoom || rawNextRoom === currentRoom) return;
      const nextRoom = withCloudMeta(rawNextRoom, deviceIdRef.current);
      roomRef.current = nextRoom;
      setRoom(nextRoom);
      publishRoom(nextRoom);
    },
    [publishRoom]
  );

  useEffect(() => {
    let active=true;
    AsyncStorage.getItem('smart-care-room-v1').then(raw=>{
      if(!active) return;
      if(raw) {const cached=JSON.parse(raw); if(Array.isArray(cached.patients)&&cached.mission){hasLocalDataRef.current=true;roomRef.current=cached;setRoom(cached);}}
    }).catch(()=>setSyncState('offline')).finally(()=>{if(active)setHydrated(true);});
    return ()=>{active=false;};
  }, []);
  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    if (Platform.OS !== 'web') requestNotificationPermission();
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    let mounted = true;

    const pullCloudRoom = async () => {
      if (cloudPullInFlightRef.current) return;
      cloudPullInFlightRef.current = true;

      try {
        const cloudRoom = await loadCloudRoom();

        if (!mounted) return;

        if (cloudRoom && cloudRoom.patients && cloudRoom.mission) {
          const normalizedCloudRoom = normalizeRoomFromCloud(cloudRoom);
          const localUpdatedAt = Number(roomRef.current?.updatedAt || 0);
          const cloudUpdatedAt = Number(normalizedCloudRoom.updatedAt || 0);
          const localHardwareUpdatedAt = getLatestHardwareUpdatedAt(
            roomRef.current?.hardware
          );
          const cloudHardwareUpdatedAt = getLatestHardwareUpdatedAt(
            normalizedCloudRoom.hardware
          );

          if (!firstCloudLoadRef.current) {
            const restored = hasLocalDataRef.current ? mergeRoomWithCloud(roomRef.current, normalizedCloudRoom) : normalizedCloudRoom;
            roomRef.current = restored;
            setRoom(restored);
            publishRoom(restored);
            firstCloudLoadRef.current = true;
          } else if (
            cloudUpdatedAt > localUpdatedAt ||
            cloudHardwareUpdatedAt > localHardwareUpdatedAt
          ) {
            const mergedRoom = mergeRoomWithCloud(
              roomRef.current,
              normalizedCloudRoom
            );
            roomRef.current = mergedRoom;
            setRoom(mergedRoom);
          }
        } else {
          const seededRoom = withCloudMeta(roomRef.current, deviceIdRef.current);
          roomRef.current = seededRoom;
          setRoom(seededRoom);
          firstCloudLoadRef.current = true;
          publishRoom(seededRoom);
        }

        if(cloudRetryRef.current && queuedCloudWritesRef.current===0) publishRoom(roomRef.current);
        setSyncState('online');
      } catch (error) {
        console.log('Cloud sync error:', error);
        if (mounted) setSyncState('offline');
      } finally {
        cloudPullInFlightRef.current = false;
      }
    };

    pullCloudRoom();
    const timer = setInterval(pullCloudRoom, CLOUD_SYNC_INTERVAL_MS);

    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [publishRoom, hydrated]);

  // ESP32 laboratory telemetry is separate from the medical demo record.
  // TDS/conductivity ADC values are NOT glucose measurements.
  useEffect(() => {
    let mounted = true;
    const pullTelemetry = async () => {
      if (esp32PullInFlightRef.current) return;
      esp32PullInFlightRef.current = true;
      try {
        const telemetry = await loadEsp32LiveData();
        if (!mounted || !telemetry) return;
        const stamp = Date.now();
        setRoom(current => {
          const previous = current.hardware?.[ESP32_PATIENT_ID] || {};
          const next = {
            ...previous,
            source: 'esp32',
            online: telemetry.online === true,
            raw: telemetry.raw_adc ?? null,
            stableADC: telemetry.stable_adc ?? null,
            readingStable: telemetry.stable === true,
            solutionSlot: Number(telemetry.solution_slot || 0),
            pumpStatus: telemetry.pump_active === true ? 'WATER TEST ON' : 'OFF',
            pumpProgress: telemetry.pump_active === true ? 1 : 0,
            status: 'LAB ADC ONLY',
            updatedAt: stamp,
          };
          const nextRoom = {
            ...current,
            hardware: { ...current.hardware, [ESP32_PATIENT_ID]: next },
          };
          roomRef.current = nextRoom;
          return nextRoom;
        });
      } catch (error) {
        if (!mounted) return;
        setRoom(current => ({
          ...current,
          hardware: {
            ...current.hardware,
            [ESP32_PATIENT_ID]: {
              ...(current.hardware?.[ESP32_PATIENT_ID] || {}),
              source: 'esp32', online: false, pumpStatus: 'UNKNOWN',
            },
          },
        }));
      } finally {
        esp32PullInFlightRef.current = false;
      }
    };
    pullTelemetry();
    const timer = setInterval(pullTelemetry, 5000);
    return () => { mounted = false; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (user.role !== 'patient' || !user.patientId) return undefined;

    const timer = setInterval(() => {
      commitRoom((currentRoom) => {
        const targetPatient = currentRoom.patients.find(
          (item) => item.id === user.patientId
        );

        if (!targetPatient?.pump || targetPatient.pump.status !== 'pumping') {
          return currentRoom;
        }

        return {
          ...currentRoom,
          patients: currentRoom.patients.map((currentPatient) => {
            if (currentPatient.id !== user.patientId) return currentPatient;

            const pump = currentPatient.pump;
            const nextProgress = limit(
              (pump.progress || 0) + Math.ceil(100 / PUMP_DURATION_SECONDS),
              0,
              100
            );
            const completed = nextProgress >= 100;

            return {
              ...currentPatient,
              updatedAt: Date.now(),
              pump: {
                ...pump,
                status: completed ? 'completed' : 'pumping',
                progress: nextProgress,
                completedAt: completed ? Date.now() : pump.completedAt,
                simulatedDrops: (pump.simulatedDrops || 0) + 1,
              },
              activity: completed
                ? [
                    createActivity('dose', 'اكتملت محاكاة ضخ الجرعة.'),
                    ...currentPatient.activity,
                  ].slice(0, 120)
                : currentPatient.activity,
            };
          }),
        };
      });
    }, PUMP_TICK_MS);

    return () => clearInterval(timer);
  }, [commitRoom, user.role, user.patientId]);

  useEffect(() => {
    const timer = setInterval(() => {
      commitRoom((currentRoom) => {
        let nextMission = currentRoom.mission;
        let didEscalate = false;
        const nextPatients = currentRoom.patients.map((currentPatient) => {
          const recentCriticalAlerts = getRecentUnresolvedCriticalAlerts(currentPatient);
          const hasCriticalAlert =
            recentCriticalAlerts.length >= CRITICAL_ALERT_REPEAT_COUNT;
          const latestCriticalAlertAt = Number(recentCriticalAlerts[0]?.timestamp || 0);
          const alreadyEscalated =
            Number(currentPatient.automation?.noResponseEscalatedAt || 0) >= latestCriticalAlertAt;

          if (
            !hasCriticalAlert ||
            alreadyEscalated ||
            Date.now() - latestCriticalAlertAt < NO_RESPONSE_ESCALATION_MS ||
            (nextMission.active && nextMission.patientId && nextMission.patientId !== currentPatient.id)
          ) {
            return currentPatient;
          }

          didEscalate = true;
          nextMission = appendMissionTimeline(
            {
              ...nextMission,
              active: true,
              patientId: currentPatient.id,
              status:
                nextMission.status === 'resolved' ||
                nextMission.status === 'idle'
                  ? 'awaiting_response'
                  : nextMission.status,
              etaMinutes: nextMission.etaMinutes ?? null,
            },
            'escalation',
            `تصعيد تجريبي داخل التطبيق بعد عدم إقرار ${currentPatient.label} خلال 30 ثانية؛ لا يوجد تأكيد بلاغ خارجي.`
          );

          scheduleLocalAlert(
            `${currentPatient.label} - تصعيد تلقائي`,
            'ظهر تنبيه حرج ولم يتم ضغط موافق داخل التطبيق خلال 30 ثانية.'
          );

          return {
            ...currentPatient,
            updatedAt: Date.now(),
            automation: {
              ...currentPatient.automation,
              noResponseEscalatedAt: Date.now(),
            },
            activity: [
              createActivity(
                'escalation',
                'تم تصعيد الحالة تلقائيًا بعد تنبيه حرج واحد بدون ضغط موافق.'
              ),
              ...currentPatient.activity,
            ].slice(0, 120),
          };
        });

        if (!didEscalate) return currentRoom;

        return { ...currentRoom, patients: nextPatients, mission: nextMission };
      });
    }, 5 * 1000);

    return () => clearInterval(timer);
  }, [appendMissionTimeline, commitRoom]);

  const updatePatient = useCallback(
    (patientId, updater) => {
      commitRoom((currentRoom) => ({
        ...currentRoom,
        patients: currentRoom.patients.map((item) => {
          if (item.id !== patientId) return item;

          const nextPatient = updater(item);
          return {
            ...nextPatient,
            updatedAt: Date.now(),
          };
        }),
      }));
    },
    [commitRoom]
  );

  const updateMission = useCallback(
    (updater) => {
      commitRoom((currentRoom) => {
        const nextMission = updater(currentRoom.mission);

        return {
          ...currentRoom,
          mission: {
            ...nextMission,
            updatedAt: Date.now(),
          },
        };
      });
    },
    [commitRoom]
  );

  const savePatientLocation = useCallback(
    (patientId, location) => {
      updatePatient(patientId, (currentPatient) => ({
        ...currentPatient,
        location,
        activity: [
          createActivity('location', 'تم تحديث الموقع الحقيقي للمريض من GPS.'),
          ...currentPatient.activity,
        ],
      }));
    },
    [updatePatient]
  );

  const saveEmergencyLocation = useCallback(
    (location) => {
      updateMission((mission) =>
        appendMissionTimeline(
          {
            ...mission,
            ambulanceLocation: location,
            responders: {
              ...mission.responders,
              emergency: true,
            },
          },
          'dispatch',
          'تم تحديث موقع الطوارئ الحقيقي من GPS.'
        )
      );
    },
    [appendMissionTimeline, updateMission]
  );

  useEffect(() => {
    let mounted = true;

    const startPatientWatch = async () => {
      if (user.role !== 'patient' || !user.patientId) return;

      try {
        const firstLocation = await getRealGpsLocation();
        if (!mounted) return;

        savePatientLocation(user.patientId, firstLocation);

        patientWatchRef.current = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 5000,
            distanceInterval: 5,
          },
          (position) => {
            if (!mounted) return;
            savePatientLocation(
              user.patientId,
              createGpsLocation(position.coords)
            );
          }
        );
      } catch (error) {
        console.log('Patient GPS error:', error);
        Alert.alert(
          'تنبيه',
          'لم يتم تفعيل موقع المريض. تأكد من السماح بصلاحية الموقع وتشغيل GPS.'
        );
      }
    };

    startPatientWatch();

    return () => {
      mounted = false;

      if (patientWatchRef.current) {
        patientWatchRef.current.remove();
        patientWatchRef.current = null;
      }
    };
  }, [user.role, user.patientId, savePatientLocation]);

  useEffect(() => {
    let mounted = true;

    const startEmergencyWatch = async () => {
      if (user.role !== 'emergency') return;

      try {
        const firstLocation = await getRealGpsLocation();
        if (!mounted) return;

        saveEmergencyLocation(firstLocation);

        emergencyWatchRef.current = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 5000,
            distanceInterval: 5,
          },
          (position) => {
            if (!mounted) return;
            saveEmergencyLocation(createGpsLocation(position.coords));
          }
        );
      } catch (error) {
        console.log('Emergency GPS error:', error);
        Alert.alert(
          'تنبيه',
          'لم يتم تفعيل موقع الطوارئ. تأكد من السماح بصلاحية الموقع وتشغيل GPS.'
        );
      }
    };

    startEmergencyWatch();

    return () => {
      mounted = false;

      if (emergencyWatchRef.current) {
        emergencyWatchRef.current.remove();
        emergencyWatchRef.current = null;
      }
    };
  }, [user.role, saveEmergencyLocation]);

  const selectPatientForCurrentScreen = (patientId) => {
    setSelectedPatientsByScreen((current) => ({
      ...current,
      [screen]: patientId,
    }));
  };

  const updateReading = async (rawValue) => {
    const parsed = Number(rawValue);

    if (!Number.isFinite(parsed)) {
      Alert.alert('تنبيه', 'أدخل قراءة صحيحة للسكر قبل التحديث.');
      return;
    }

    const glucose = limit(Math.round(parsed), 40, 400);
    const severe = glucose < 70 || glucose > 250;
    const alert =
      glucose < 70
        ? createAlert(
            'تنبيه انخفاض السكر',
            'القراءة منخفضة وتحتاج علاج انخفاض ومتابعة.',
            'critical'
          )
        : glucose > 250
        ? createAlert(
            'تنبيه ارتفاع حرج',
            'القراءة مرتفعة جدًا وتحتاج متابعة وتصعيد.',
            'critical'
          )
        : null;

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      glucose,
      history: [
        { id: `reading-${Date.now()}`, value: glucose, timestamp: Date.now() },
        ...currentPatient.history,
      ],
      alerts: alert ? [alert, ...currentPatient.alerts] : currentPatient.alerts,
      lastPatientResponseAt: Date.now(),
      automation: {
        ...currentPatient.automation,
        noResponseEscalatedAt: null,
      },
      activity: [
        createActivity('reading', `تم تحديث قراءة السكر إلى ${glucose} mg/dL.`),
        ...currentPatient.activity,
      ],
    }));

    if (severe) {
      updateMission((mission) =>
        appendMissionTimeline(
          {
            ...mission,
            active: true,
            patientId: patient.id,
            status:
              mission.status === 'idle' || mission.status === 'resolved'
                ? 'dispatched'
                : mission.status,
            etaMinutes: mission.etaMinutes ?? 12,
            responders: {
              family: false,
              doctor: false,
              emergency: mission.responders.emergency,
            },
          },
          'alert',
          `تم تسجيل حالة حرجة للمريض ${patient.label}.`
        )
      );

      triggerAlertFeedback('critical');
      scheduleLocalAlert(`${patient.label} - تنبيه حرج`, alert.message);
    }

    Alert.alert('تم', `تم تحديث القراءة إلى ${glucose} mg/dL`);
  };

  const confirmDose = ({ units, carbs, note }) => {
    const safeUnits = Number(units);
    const safeCarbs = Number(carbs);

    if (!Number.isFinite(safeUnits) || safeUnits < 0) {
      Alert.alert('تنبيه', 'قيمة الجرعة غير صحيحة.');
      return;
    }

    if (!Number.isFinite(safeCarbs) || safeCarbs < 0) {
      Alert.alert('تنبيه', 'قيمة الكربوهيدرات غير صحيحة.');
      return;
    }

    const now = Date.now();
    const hardwareCommand = {
      glucose: patient.glucose,
      carbs: Number(safeCarbs.toFixed(1)),
      dose: Number(safeUnits.toFixed(1)),
      confirmDose: true,
      commandId: String(now),
      pumpStatus: safeUnits > 0 ? 'waiting' : 'idle',
      pumpProgress: 0,
      sos: false,
      updatedAt: now,
    };

    commitRoom((currentRoom) => ({
      ...currentRoom,
      hardware: {
        ...(currentRoom.hardware || {}),
        [patient.id]: hardwareCommand,
      },
      patients: currentRoom.patients.map((currentPatient) => {
        if (currentPatient.id !== patient.id) return currentPatient;

        return {
          ...currentPatient,
          updatedAt: now,
          doseLog: [
            {
              id: `dose-${now}`,
              units: Number(safeUnits.toFixed(1)),
              carbs: Number(safeCarbs.toFixed(1)),
              note,
              timestamp: now,
              glucose: currentPatient.glucose,
            },
            ...currentPatient.doseLog,
          ],
          reports: [
            {
              id: `report-${now}`,
              title: 'تأكيد جرعة',
              body: `تم تأكيد جرعة ${safeUnits.toFixed(
                1
              )} وحدة بكمية كربوهيدرات ${safeCarbs.toFixed(1)}g.`,
              timestamp: now,
            },
            ...currentPatient.reports,
          ],
          pump: {
            ...currentPatient.pump,
            status: safeUnits > 0 ? 'pumping' : 'idle',
            progress: 0,
            lastDoseUnits: Number(safeUnits.toFixed(1)),
            startedAt: now,
            completedAt: null,
            simulatedDrops: 0,
          },
          lastPatientResponseAt: now,
          activity: [
            createActivity(
              'dose',
              `تم تسجيل جرعة ${safeUnits.toFixed(1)} وحدة وبدء محاكاة الضخ.`,
              now
            ),
            ...currentPatient.activity,
          ],
        };
      }),
    }));

    Alert.alert('تم', 'تم تسجيل الجرعة كمحاكاة داخل التطبيق فقط، بدون إرسال أي أمر للمضخة الحقيقية.');
  };

  const sendSOS = async () => {
    let sosLocation = patient.location;

    if (user.role === 'patient' && user.patientId) {
      try {
        sosLocation = await getRealGpsLocation();
        savePatientLocation(user.patientId, sosLocation);
      } catch (error) {
        console.log('SOS location error:', error);
      }
    }

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      location: sosLocation || currentPatient.location,
      lastPatientResponseAt: Date.now(),
      alerts: [
        createAlert(
          'طلب استغاثة',
          'المريض أرسل طلب استغاثة طارئة مع مشاركة الموقع الفعلي.',
          'critical'
        ),
        ...currentPatient.alerts,
      ],
      activity: [
        createActivity('emergency', 'تم إرسال طلب استغاثة من المريض.'),
        ...currentPatient.activity,
      ],
    }));

    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          active: true,
          patientId: patient.id,
          status: 'dispatched',
          etaMinutes: 12,
          responders: {
            family: false,
            doctor: false,
            emergency: mission.responders.emergency,
          },
        },
        'emergency',
        `بدأت حالة استغاثة للمريض ${patient.label}.`
      )
    );

    triggerAlertFeedback('critical');
    scheduleLocalAlert(
      `${patient.label} - طلب استغاثة`,
      'المريض أرسل طلب استغاثة طارئة.'
    );

    const mapUrl = sosLocation
      ? `https://www.google.com/maps/search/?api=1&query=${sosLocation.lat},${sosLocation.lng}`
      : 'لم يتم تحديث الموقع الحقيقي بعد.';

    try {
      await Share.share({
        title: `${patient.label} - SOS`,
        message: `طلب استغاثة طارئ للمريض ${patient.label}. قراءة السكر الحالية: ${patient.glucose} mg/dL. الموقع: ${mapUrl}`,
      });
    } catch (error) {
      console.log('SOS share error:', error);
    }

    Alert.alert('تم', 'تم إرسال طلب الاستغاثة ومشاركة بيانات الحالة.');
  };

  const addWater = (amount) => {
    const ml = Math.round(toNum(amount, 0));

    if (!Number.isFinite(ml) || ml <= 0 || ml > 5000) {
      Alert.alert('تنبيه', 'أدخل كمية ماء صحيحة بين 1 و 5000 ml.');
      return;
    }

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      waterMlToday: currentPatient.waterMlToday + ml,
      activity: [
        createActivity('water', `تم تسجيل شرب ${ml}ml ماء.`),
        ...currentPatient.activity,
      ],
    }));
  };

  const addExercise = (amount) => {
    const exercisePayload =
      typeof amount === 'object' && amount !== null ? amount : { minutes: amount };
    const minutes = Math.round(toNum(exercisePayload.minutes, 0));
    const exerciseType = exercisePayload.type || 'none';
    const exerciseIntensity = exercisePayload.intensity || 'medium';
    const exerciseLabel = exercisePayload.label || 'رياضة';

    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600) {
      Alert.alert('تنبيه', 'أدخل وقت رياضة صحيح بين 1 و 600 دقيقة.');
      return;
    }

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      exerciseMinutesToday: currentPatient.exerciseMinutesToday + minutes,
      plannedExercise: {
        type: exerciseType,
        intensity: exerciseIntensity,
        minutes,
        label: exerciseLabel,
        updatedAt: Date.now(),
      },
      activity: [
        createActivity('exercise', `تم تسجيل خطة رياضة: ${exerciseLabel} لمدة ${minutes} دقيقة.`),
        ...currentPatient.activity,
      ],
    }));
  };

  const updatePatientRealLocation = async () => {
    if (user.role !== 'patient' || !user.patientId) {
      Alert.alert('تنبيه', 'تحديث موقع المريض متاح من حساب المريض فقط.');
      return;
    }

    try {
      const location = await getRealGpsLocation();
      savePatientLocation(user.patientId, location);
      Alert.alert('تم', 'تم تحديث موقع المريض الحقيقي.');
    } catch (error) {
      console.log('Patient location error:', error);
      Alert.alert(
        'خطأ',
        'تعذر الحصول على موقع المريض الحقيقي. تأكد من السماح بصلاحية الموقع وتشغيل GPS.'
      );
    }
  };

  const updateEmergencyRealLocation = async () => {
    if (user.role !== 'emergency') {
      Alert.alert('تنبيه', 'تحديث موقع الطوارئ متاح من حساب الطوارئ فقط.');
      return;
    }

    try {
      const location = await getRealGpsLocation();
      saveEmergencyLocation(location);
      Alert.alert('تم', 'تم تحديث موقع الطوارئ الحقيقي.');
    } catch (error) {
      console.log('Emergency location error:', error);
      Alert.alert(
        'خطأ',
        'تعذر الحصول على موقع الطوارئ الحقيقي. تأكد من السماح بصلاحية الموقع وتشغيل GPS.'
      );
    }
  };

  const treatLow = async () => {
    const recheckAt = Date.now() + 15 * 60 * 1000;

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      care: {
        ...currentPatient.care,
        lastHypoTreatmentAt: Date.now(),
        recheckAt,
      },
      activity: [
        createActivity('care', 'تم تسجيل علاج انخفاض: 15 جم سكر سريع.'),
        ...currentPatient.activity,
      ],
    }));

    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'إعادة قياس السكر',
          body: `حان وقت إعادة قياس السكر للمريض ${patient.label}.`,
          sound: true,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
          seconds: 15 * 60,
        },
      });
    } catch (error) {
      console.log('Recheck notification error:', error);
    }

    Alert.alert('تم', 'تم تسجيل علاج الانخفاض وجدولة إعادة القياس.');
  };

  const ketoneCheck = () => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      care: {
        ...currentPatient.care,
        lastKetoneCheckAt: Date.now(),
      },
      reports: [
        {
          id: `report-${Date.now()}`,
          title: 'فحص كيتون/سكر بالدم',
          body: 'تم تسجيل فحص كيتون/سكر بالدم بسبب الحاجة للمتابعة.',
          timestamp: Date.now(),
        },
        ...currentPatient.reports,
      ],
      activity: [
        createActivity('care', 'تم تسجيل فحص كيتون/سكر بالدم.'),
        ...currentPatient.activity,
      ],
    }));

    Alert.alert('تم', 'تم تسجيل فحص كيتون/سكر بالدم.');
  };

  const toggleFavoriteMeal = (mealName) => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      favoriteMeals: currentPatient.favoriteMeals.includes(mealName)
        ? currentPatient.favoriteMeals.filter((item) => item !== mealName)
        : [...currentPatient.favoriteMeals, mealName],
      activity: [
        createActivity('dose', `تم تحديث الوجبات المفضلة: ${mealName}`),
        ...currentPatient.activity,
      ],
    }));
  };


  const acknowledgePatientAlerts = () => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      alerts: currentPatient.alerts.map((alert) =>
        alert.resolved
          ? alert
          : { ...alert, resolved: true, resolvedAt: Date.now(), resolvedBy: 'patient' }
      ),
      lastPatientResponseAt: Date.now(),
      automation: {
        ...currentPatient.automation,
        noResponseEscalatedAt: null,
      },
      activity: [
        createActivity('response', 'المريض ضغط إقرار استلام التنبيه وتم تأكيد التنبيهات.'),
        ...currentPatient.activity,
      ].slice(0, 120),
    }));

    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          responders: {
            ...mission.responders,
            family: mission.responders.family,
          },
        },
        'response',
        `المريض ${patient.label} ضغط إقرار استلام التنبيه داخل التطبيق.`
      )
    );

    Alert.alert('تم', 'تم تأكيد التنبيهات وإيقاف التصعيد التلقائي لهذه الحالة.');
  };

  const callPatient = () => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      activity: [
        createActivity('contact', 'العائلة بدأت اتصالًا سريعًا مع المريض.'),
        ...currentPatient.activity,
      ],
    }));

    Alert.alert('تم', 'تم تسجيل محاولة الاتصال بالمريض.');
  };

  const sendMessage = () => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      activity: [
        createActivity('contact', 'العائلة أرسلت رسالة للمريض لإعادة القياس.'),
        ...currentPatient.activity,
      ],
    }));

    Alert.alert('تم', 'تم تسجيل إرسال رسالة للمريض.');
  };

  const acknowledgeFamily = () => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      alerts: currentPatient.alerts.map((alert) =>
        alert.resolved
          ? alert
          : { ...alert, resolved: true, resolvedAt: Date.now() }
      ),
      activity: [
        createActivity('contact', 'العائلة أكدت استلام التنبيهات.'),
        ...currentPatient.activity,
      ],
    }));

    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          responders: {
            ...mission.responders,
            family: true,
          },
        },
        'response',
        'العائلة أكدت استلام الحالة.'
      )
    );
  };

  const generateDoctorReport = (
    range,
    metrics,
    trend,
    recommendation,
    customReport = ''
  ) => {
    const manualReport = String(customReport || '').trim();

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      reports: [
        {
          id: `report-${Date.now()}`,
          title: `تقرير طبي - ${range.label}`,
          body:
            manualReport ||
            `المتوسط ${metrics.average} mg/dL، داخل النطاق ${metrics.inRange}%، انخفاضات ${metrics.lowCount}، ارتفاعات ${metrics.highCount}، الاتجاه ${trend.label}، التوصية: ${recommendation}`,
          timestamp: Date.now(),
        },
        ...currentPatient.reports,
      ],
      activity: [
        createActivity('report', `الطبيب أنشأ تقريرًا للفترة ${range.label}.`),
        ...currentPatient.activity,
      ],
    }));

    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          responders: {
            ...mission.responders,
            doctor: true,
          },
        },
        'response',
        `الطبيب راجع السجل لفترة ${range.label}.`
      )
    );

    Alert.alert('تم', 'تم إنشاء التقرير الطبي.');
  };

  const sendDoctorRecommendation = (customRecommendation = '') => {
    const recommendation =
      String(customRecommendation || '').trim() ||
      getAutoRecommendation(patient);

    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      reports: [
        {
          id: `report-${Date.now()}`,
          title: 'توصية الطبيب',
          body: recommendation,
          timestamp: Date.now(),
        },
        ...currentPatient.reports,
      ],
      activity: [
        createActivity('report', 'الطبيب أرسل توصية للمريض والعائلة.'),
        ...currentPatient.activity,
      ],
    }));

    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          responders: {
            ...mission.responders,
            doctor: true,
          },
        },
        'response',
        'الطبيب أرسل توصية سريرية.'
      )
    );

    Alert.alert('تم', 'تم إرسال التوصية.');
  };

  const callEmergencyNumber = async () => {
    try {
      await Linking.openURL(`tel:${EMERGENCY_PHONE}`);
    } catch (error) {
      console.log('Emergency call error:', error);
      Alert.alert('تنبيه', 'تعذر فتح الاتصال بالطوارئ من الجهاز.');
    }
  };

  const emergencyAcknowledge = () => {
    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          responders: {
            ...mission.responders,
            emergency: true,
          },
        },
        'response',
        'الطوارئ أكدت استلام الحالة.'
      )
    );
  };

  const dispatchTeam = () => {
    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          active: true,
          patientId: patient.id,
          status: 'dispatched',
          etaMinutes: mission.etaMinutes ?? 12,
          responders: {
            ...mission.responders,
            emergency: true,
          },
        },
        'dispatch',
        `تم إرسال فريق الطوارئ للمريض ${patient.label}.`
      )
    );

    triggerAlertFeedback('critical');
    Alert.alert('تم', 'تم إرسال فريق الطوارئ.');
  };

  const moveTeam = () => {
    updateMission((mission) => {
      const nextAmbulance = moveTowards(
        mission.ambulanceLocation,
        patient.location,
        0.42
      );
      const remaining = distanceKm(nextAmbulance, patient.location);
      const nextEta =
        remaining == null
          ? mission.etaMinutes
          : remaining <= 0.2
          ? 0
          : Math.max(0, (mission.etaMinutes || 12) - 3);

      return appendMissionTimeline(
        {
          ...mission,
          ambulanceLocation: nextAmbulance,
          etaMinutes: nextEta,
          active: remaining == null ? mission.active : remaining > 0.2,
          status:
            remaining != null && remaining <= 0.2 ? 'arrived' : 'arriving',
        },
        'dispatch',
        remaining != null && remaining <= 0.2
          ? 'وصل الفريق الطبي إلى موقع المريض.'
          : 'تم تحديث موقع الإسعاف.'
      );
    });
  };

  const resolveCase = () => {
    updatePatient(patient.id, (currentPatient) => ({
      ...currentPatient,
      alerts: currentPatient.alerts.map((alert) => ({
        ...alert,
        resolved: true,
        resolvedAt: Date.now(),
      })),
      activity: [
        createActivity('emergency', 'تم إغلاق الحالة بعد المتابعة.'),
        ...currentPatient.activity,
      ],
    }));

    updateMission((mission) =>
      appendMissionTimeline(
        {
          ...mission,
          active: false,
          status: 'resolved',
          etaMinutes: 0,
        },
        'emergency',
        'تم إغلاق الحالة.'
      )
    );
  };

  const resetRoom = () => {
    Alert.alert(
      'إعادة تهيئة',
      'سيتم إرجاع جميع البيانات للحالة الافتراضية للتجربة.',
      [
        { text: 'إلغاء', style: 'cancel' },
        {
          text: 'متابعة',
          style: 'destructive',
          onPress: () => {
            commitRoom(initialRoom());
            Alert.alert('تم', 'تمت إعادة تهيئة الغرفة المشتركة.');
          },
        },
      ]
    );
  };

  if (!hydrated) return <View><Text>جارٍ استعادة السجل المحلي…</Text></View>;
  return (
    <EpicBackground variant={screen}>
      <CriticalPatientAlertModal
        visible={user.role === 'patient' && patientCriticalAlerts.length > 0}
        patient={patient}
        countdown={patientAlertRemainingSeconds}
        onAcknowledge={acknowledgePatientAlerts}
      />
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="light-content" />
        <KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView ref={contentScrollRef} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.container, {paddingBottom:24}]}>
          <Text style={{color:"#fbbf24",textAlign:"right",padding:12}}>قيم السكر والجرعات والتوقعات الظاهرة بيانات عرض تجريبية؛ قراءة حساس ESP32 تعرض منفصلة بوحدة ADC ولا تمثل قياس سكر الدم. لا توجد أوامر علاجية للمضخة.</Text>
          <WorkspaceHeader title={meta.title} patientName={patient.label} syncState={syncState} onLogout={onLogout} />
          {workspace === 'home' && <>
            <HeroBanner meta={meta} user={user} screen={screen} room={room} patient={patient} />
            <AssistantLaunchCard role={screen} onNavigate={navigateWorkspace} />
          </>}
          {showPatientSwitcher ? (
            <Card>
              <SectionTitle>اختيار المريض</SectionTitle>
              <ScrollView
                horizontal={!IS_SMALL}
                scrollEnabled={!IS_SMALL}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chips}>
                {room.patients.map((item) => (
                  <Chip
                    key={item.id}
                    label={`${item.icon} ${item.label}`}
                    active={activePatientId === item.id}
                    onPress={() => selectPatientForCurrentScreen(item.id)}
                  />
                ))}
              </ScrollView>
            </Card>
          ) : null}

          {['patient', 'doctor', 'family', 'emergency', 'ai'].includes(screen) ? (
            <View style={workspace === "home" ? {display:"none"} : undefined}>
            <AssistantPanel
              key={`${screen}-${patient.id}`}
              patient={patient}
              role={screen}
              section={workspace === "home" ? (screen === "doctor" ? "review" : screen === "patient" || screen === "ai" ? "chat" : "alerts") : workspace}
              onNavigate={navigateWorkspace}
              syncState={syncState}
              onAcknowledge={acknowledgePatientAlerts}
              onDemoAlert={() => updatePatient(patient.id, current => ({
                ...current,
                alerts: [{ ...createAlert('اختبار تنبيه تجريبي', 'اختبار إقرار التنبيه وتصعيده داخل واجهات المشروع فقط.', 'critical'), source: 'assistant-demo' }, ...(current.alerts || [])],
                automation: { ...current.automation, noResponseEscalatedAt: null },
              }))}
              onSaveEvent={event => {
                authorizeEvent(user, patient.id, event);
                updatePatient(patient.id, current => ({ ...current, assistantEvents: appendEvent(current.assistantEvents, event) }));
              }}
            />
            </View>
          ) : null}

          {screen === 'patient' && workspace === 'home' ? (
            <PatientPanel
              patient={patient}
              mission={room.mission}
              onUpdateReading={updateReading}
              onConfirmDose={confirmDose}
              onSendSOS={sendSOS}
              onAddWater={addWater}
              onAddExercise={addExercise}
              onUpdatePatientLocation={updatePatientRealLocation}
              onTreatLow={treatLow}
              onKetoneCheck={ketoneCheck}
              onToggleFavoriteMeal={toggleFavoriteMeal}
              onAcknowledgePatientAlerts={acknowledgePatientAlerts}
              hardwareState={room.hardware?.[patient.id]}
            />
          ) : null}

          {screen === 'family' && workspace === 'home' ? (
            <FamilyPanel
              patient={patient}
              mission={room.mission}
              onCallPatient={callPatient}
              onSendMessage={sendMessage}
              onAcknowledge={acknowledgeFamily}
            />
          ) : null}

          {screen === 'doctor' && workspace === 'home' ? (
            <DoctorPanel
              patient={patient}
              mission={room.mission}
              onGenerateReport={generateDoctorReport}
              onSendRecommendation={sendDoctorRecommendation}
            />
          ) : null}

          {screen === 'emergency' && workspace === 'home' ? (
            <EmergencyPanel
              patient={patient}
              mission={room.mission}
              onDispatch={dispatchTeam}
              onMoveTeam={moveTeam}
              onResolveCase={resolveCase}
              onAcknowledgeEmergency={emergencyAcknowledge}
              onUpdateEmergencyLocation={updateEmergencyRealLocation}
              onCallEmergencyNumber={callEmergencyNumber}
            />
          ) : null}


          {screen === 'updates' ? <UpdatesPanel /> : null}
        </ScrollView>
        <CareNavigation role={screen} active={workspace} onNavigate={navigateWorkspace} alertCount={patientCriticalAlerts.length} />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </EpicBackground>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [language, setLanguage] = useState('ar');

  useEffect(() => {
    AsyncStorage.getItem('smart-care-language-v1').then(value => {
      if (value === 'ar' || value === 'en') setLanguage(value);
    }).catch(() => {});
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguage(current => {
      const next = current === 'ar' ? 'en' : 'ar';
      AsyncStorage.setItem('smart-care-language-v1', next).catch(() => {});
      return next;
    });
  }, []);

  const appContent = !user ? (
    <LoginScreen onSelectRole={setUser} />
  ) : (
    <Dashboard user={user} onLogout={() => setUser(null)} />
  );

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <LocaleProvider value={{ language, toggleLanguage }}>{appContent}</LocaleProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create(responsiveStyles({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  criticalModalCard: {
    width: '100%',
    maxWidth: 460,
    borderRadius: 30,
    padding: 20,
    borderWidth: 1,
    borderColor: 'rgba(251,113,133,0.55)',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 16 },
    elevation: 14,
  },
  criticalModalIcon: {
    fontSize: 42,
    textAlign: 'center',
    marginBottom: 8,
  },
  criticalModalTitle: {
    color: '#FFFFFF',
    fontSize: 21,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 10,
  },
  criticalModalText: {
    color: '#FEE2E2',
    fontSize: 14,
    lineHeight: 23,
    textAlign: 'center',
    marginBottom: 8,
    fontWeight: '700',
  },
  countdownPill: {
    alignSelf: 'center',
    backgroundColor: 'rgba(251,113,133,0.24)',
    borderWidth: 1,
    borderColor: 'rgba(251,113,133,0.65)',
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 8,
    marginVertical: 12,
  },
  countdownText: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '900',
  },
  roleLockedBox: {
    marginTop: 10,
    padding: 12,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  roleLockedText: {
    color: '#CBD5E1',
    fontSize: 12,
    lineHeight: 20,
    fontWeight: '800',
    textAlign: 'right',
  },
  safe: {
    flex: 1,
    width: '100%',
    maxWidth: '100%',
    overflow: 'hidden',
    alignSelf: 'stretch',
    backgroundColor: 'transparent',
  },
  centerScreen: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    padding: 18,
    justifyContent: 'center',
  },
  container: {
    width: '100%',
    maxWidth: 960,
    alignSelf: 'center',
    padding: 20,
    paddingBottom: 50,
  },
  card: {
    backgroundColor: 'rgba(15, 23, 42, 0.62)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    borderTopColor: 'rgba(255,255,255,0.32)',
    borderRadius: 30,
    padding: 20,
    marginBottom: 18,
    shadowColor: '#000',
    shadowOpacity: 0.36,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 14 },
    elevation: 12,
  },
  mainTitle: {
    color: '#F8FAFC',
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: -0.4,
    marginBottom: 8,
    textAlign: 'left',
  },
  subtitle: {
    color: '#CBD5E1',
    fontSize: 14,
    lineHeight: 22,
    marginBottom: 12,
  },
  syncText: {
    color: '#86EFAC',
    fontSize: 13,
    fontWeight: '800',
    marginTop: 2,
  },
  sectionTitle: {
    color: '#F8FAFC',
    fontSize: 20,
    fontWeight: '900',
    marginBottom: 14,
    textAlign: 'right',
  },
  label: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 7,
    marginTop: 8,
    textAlign: 'right',
  },
  input: {
    backgroundColor: 'rgba(255,255,255,0.11)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    color: '#FFFFFF',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 15,
    fontSize: 16,
    marginBottom: 12,
    textAlign: 'right',
  },
  textArea: {
    minHeight: 92,
    textAlignVertical: 'top',
  },
  button: {
    borderRadius: 20,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 4,
    minWidth: 90,
  },
  buttonPrimary: {
    backgroundColor: '#38BDF8',
    shadowColor: '#38BDF8',
    shadowOpacity: 0.35,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  buttonDanger: {
    backgroundColor: '#FB7185',
    shadowColor: '#FB7185',
    shadowOpacity: 0.32,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  buttonGhost: {
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  buttonPressed: {
    transform: [{ scale: 0.97 }],
    opacity: 0.85,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonTextDark: {
    color: '#082F49',
    fontSize: 14,
    fontWeight: '900',
  },
  buttonTextLight: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '900',
  },
  buttonTextDisabled: {
    color: '#CBD5E1',
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
    marginTop: 8,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  metric: {
    flexGrow: 1,
    flexBasis: '46%',
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    borderRadius: 24,
    padding: 14,
    shadowColor: '#000',
    shadowOpacity: 0.24,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
  },
  metricIcon: {
    fontSize: 24,
    marginBottom: 8,
    textAlign: 'right',
  },
  metricTitle: {
    color: '#CBD5E1',
    fontSize: 12,
    marginBottom: 5,
    textAlign: 'right',
  },
  metricValue: {
    color: '#F8FAFC',
    fontSize: 21,
    fontWeight: '900',
    textAlign: 'right',
  },
  metricNote: {
    color: '#94A3B8',
    marginTop: 4,
    fontSize: 12,
    textAlign: 'right',
  },
  message: {
    color: '#E2E8F0',
    fontSize: 14,
    lineHeight: 22,
    marginBottom: 10,
    textAlign: 'right',
  },
  smallText: {
    color: '#CBD5E1',
    fontSize: 12,
    marginBottom: 8,
    lineHeight: 20,
    textAlign: 'right',
  },
  itemText: {
    color: '#E2E8F0',
    fontSize: 13,
    lineHeight: 22,
    marginBottom: 4,
    textAlign: 'right',
  },
  summaryBox: {
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    borderRadius: 18,
    padding: 14,
    marginVertical: 10,
  },
  summaryText: {
    color: '#E2E8F0',
    fontSize: 13,
    marginBottom: 4,
    textAlign: 'right',
  },
  summaryTotal: {
    color: '#38BDF8',
    fontSize: 20,
    fontWeight: '900',
    marginTop: 6,
    textAlign: 'right',
  },
  medicalNote: {
    color: '#CBD5E1',
    fontSize: 12,
    lineHeight: 20,
    marginTop: 8,
    fontWeight: '700',
    textAlign: 'right',
  },
  listItem: {
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    borderRadius: 18,
    padding: 12,
    marginBottom: 8,
  },
  listTitle: {
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '900',
    marginBottom: 4,
    textAlign: 'right',
  },
  listSub: {
    color: '#94A3B8',
    fontSize: 12,
    marginBottom: 4,
    textAlign: 'right',
  },
  chips: {
    gap: 8,
    flexDirection: 'row',
    paddingVertical: 4,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  chipActive: {
    backgroundColor: '#38BDF8',
    borderColor: '#38BDF8',
  },
  chipText: {
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '800',
  },
  chipTextActive: {
    color: '#082F49',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    alignItems: 'flex-start',
  },
  headerText: {
    flex: 1,
  },
  tabs: {
    gap: 8,
    paddingTop: 6,
  },
  tab: {
    minWidth: 92,
    padding: 10,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
  },
  tabIcon: {
    fontSize: 22,
    marginBottom: 4,
  },
  tabText: {
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '900',
    textAlign: 'center',
  },
  demoBox: {
    marginTop: 14,
    padding: 12,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  demoTitle: {
    color: '#F8FAFC',
    fontWeight: '900',
    marginBottom: 8,
    textAlign: 'right',
  },
  demoText: {
    color: '#CBD5E1',
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
  },
  progressTrack: {
    width: '100%',
    height: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.10)',
    overflow: 'hidden',
    marginTop: 6,
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  riskWrap: {
    marginTop: 4,
    marginBottom: 6,
  },
  riskHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  riskLabel: {
    fontSize: 13,
    fontWeight: '900',
  },
  riskTrack: {
    width: '100%',
    height: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.10)',
    overflow: 'hidden',
    marginBottom: 8,
  },
  riskFill: {
    height: '100%',
    borderRadius: 999,
  },
  realMap: {
    width: '100%',
    height: 260,
    borderRadius: 24,
    marginBottom: 12,
  },
  mapPlaceholder: {
    height: 220,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
    padding: 16,
  },
  mapPlaceholderText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 22,
  },
  markerBubble: {
    width: 42,
    height: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  patientMarker: {
    backgroundColor: '#38BDF8',
  },
  emergencyMarker: {
    backgroundColor: '#FB7185',
  },
  markerText: {
    fontSize: 22,
  },
  pumpShell: {
    marginTop: 12,
    marginBottom: 12,
    borderRadius: 24,
    padding: 14,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  pumpWindow: {
    minHeight: 72,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(2, 6, 23, 0.70)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  pumpText: {
    color: '#F8FAFC',
    fontSize: 28,
    fontWeight: '900',
  },
  pumpSubText: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '800',
    marginTop: 4,
  },
  pumpTube: {
    alignSelf: 'center',
    width: 4,
    height: 28,
    backgroundColor: 'rgba(255,255,255,0.24)',
    marginTop: 8,
    borderRadius: 999,
  },
  dropsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    marginTop: 8,
  },
  drop: {
    color: 'rgba(255,255,255,0.18)',
    fontSize: 16,
  },
  dropActive: {
    color: '#38BDF8',
  },

  backgroundRoot: {
    flex: 1,
    width: '100%',
    overflow: 'hidden',
  },
  backgroundDecor: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
  },
  glowOrb: {
    position: 'absolute',
    borderRadius: 9999,
  },
  orbGradient: {
    flex: 1,
    borderRadius: 9999,
  },
  orbTopLeft: {
    width: 460,
    height: 460,
    top: -140,
    left: -120,
  },
  orbTopRight: {
    width: 420,
    height: 420,
    top: 40,
    right: -160,
  },
  orbBottom: {
    width: 560,
    height: 560,
    bottom: -220,
    left: -40,
  },
  ringLarge: {
    position: 'absolute',
    width: 520,
    height: 520,
    borderRadius: 999,
    borderWidth: 2,
    top: 90,
    right: -180,
  },
  ringSmall: {
    position: 'absolute',
    width: 240,
    height: 240,
    borderRadius: 999,
    borderWidth: 1.5,
    bottom: 120,
    left: -60,
  },
  glassBeam: {
    position: 'absolute',
    width: 620,
    height: 90,
    borderRadius: 999,
    top: 140,
    left: -80,
  },
  techGrid: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.26,
  },
  gridLineHorizontal: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.10)',
  },
  gridLineVertical: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  floatingScene: {
    position: 'absolute',
    top: 92,
    right: 18,
    minWidth: 132,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 24,
    borderWidth: 1,
    backgroundColor: 'rgba(15,23,42,0.42)',
    alignItems: 'center',
  },
  floatingIcon: {
    fontSize: 31,
    marginBottom: 4,
  },
  floatingLabel: {
    color: '#E2E8F0',
    fontSize: 11,
    fontWeight: '900',
    textAlign: 'center',
  },
  floatingSignal: {
    width: 42,
    height: 3,
    borderRadius: 999,
    marginTop: 8,
  },
  heroBanner: {
    borderRadius: 30,
    borderWidth: 1,
    padding: 18,
    marginBottom: 14,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 8,
  },
  heroHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  heroMainContent: {
    flex: 1,
  },
  heroMiniTitle: {
    fontSize: 11,
    letterSpacing: 1.2,
    fontWeight: '900',
    marginBottom: 6,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '900',
    marginBottom: 4,
    textAlign: 'left',
  },
  heroSubtitle: {
    color: '#CBD5E1',
    fontSize: 13,
    marginTop: 2,
  },
  heroBadge: {
    minWidth: 92,
    borderWidth: 1,
    borderRadius: 22,
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroBadgeValue: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '900',
  },
  heroBadgeLabel: {
    color: '#94A3B8',
    fontSize: 11,
    marginTop: 4,
    fontWeight: '800',
  },
  heroStatsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 14,
  },
  heroStatCard: {
    flexGrow: 1,
    minWidth: 95,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 10,
  },
  heroStatValue: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '900',
    textAlign: 'center',
  },
  heroStatLabel: {
    color: '#CBD5E1',
    fontSize: 11,
    textAlign: 'center',
    marginTop: 4,
  },
  loginHeroCard: {
    borderRadius: 34,
    padding: 22,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 14 },
    elevation: 10,
  },
  loginOverline: {
    color: '#7DD3FC',
    fontSize: 11,
    letterSpacing: 1.3,
    fontWeight: '900',
    marginBottom: 10,
  },
  loginGlowLine: {
    height: 1,
    backgroundColor: 'rgba(56,189,248,0.38)',
    marginBottom: 16,
    marginTop: 4,
  },
  rolePickerTitle: {
    color: '#F8FAFC',
    fontSize: 18,
    fontWeight: '900',
    textAlign: 'right',
    marginTop: 4,
    marginBottom: 4,
  },
  rolePickerHint: {
    color: '#CBD5E1',
    fontSize: 13,
    lineHeight: 21,
    textAlign: 'right',
    marginBottom: 10,
  },
  rolePickerGrid: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 10,
    width: '100%',
    alignSelf: 'center',
  },
  rolePickerCard: {
    flexBasis: '44%',
    flexGrow: 1,
    minWidth: 108,
    minHeight: 116,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 12,
    borderWidth: 1,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  rolePickerIcon: {
    fontSize: 27,
    marginBottom: 5,
  },
  rolePickerName: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '900',
    textAlign: 'center',
  },
  rolePickerLabel: {
    color: '#CBD5E1',
    fontSize: 11,
    textAlign: 'center',
    marginTop: 4,
  },
  rolePhotoLayer: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#020617',
  },
  rolePhotoImage: {
    opacity: 1,
  },
  photoVignette: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(2,6,23,0.38)',
  },
  roleScene3D: {
    position: 'absolute',
    top: 88,
    left: 16,
    width: 190,
    minHeight: 188,
    borderRadius: 32,
    borderWidth: 1,
    backgroundColor: 'rgba(15,23,42,0.30)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    shadowColor: '#000',
    shadowOpacity: 0.34,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 16 },
    elevation: 10,
  },
  roleSceneGlow: {
    position: 'absolute',
    width: 180,
    height: 180,
    borderRadius: 999,
  },
  roleSceneTitle: {
    color: '#E2E8F0',
    fontSize: 10,
    fontWeight: '900',
    textAlign: 'center',
    marginTop: 8,
    letterSpacing: 0.8,
  },
  roleObjectWrap: {
    width: 148,
    minHeight: 130,
    alignItems: 'center',
    justifyContent: 'center',
  },
  objectShadow: {
    position: 'absolute',
    bottom: 6,
    width: 116,
    height: 18,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.32)',
    transform: [{ scaleX: 1.2 }],
  },
  pump3DBody: {
    width: 116,
    height: 92,
    borderRadius: 34,
    padding: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.66)',
    transform: [{ rotate: '-8deg' }],
  },
  pump3DTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pump3DLight: {
    width: 13,
    height: 13,
    borderRadius: 999,
  },
  pump3DLabel: {
    color: '#0F172A',
    fontSize: 7,
    fontWeight: '900',
  },
  pump3DScreen: {
    marginTop: 8,
    height: 33,
    borderRadius: 14,
    backgroundColor: 'rgba(15,23,42,0.86)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pump3DScreenText: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '900',
    lineHeight: 18,
  },
  pump3DScreenUnit: {
    color: '#BAE6FD',
    fontSize: 7,
    fontWeight: '900',
  },
  pump3DReservoir: {
    height: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.18)',
    marginTop: 8,
    overflow: 'hidden',
  },
  pump3DReservoirFill: {
    width: '68%',
    height: '100%',
    borderRadius: 999,
  },
  pump3DTube: {
    position: 'absolute',
    width: 54,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(226,232,240,0.75)',
    bottom: 29,
    right: 6,
    transform: [{ rotate: '32deg' }],
  },
  pump3DDrop: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 999,
    bottom: 18,
    right: 2,
  },
  phone3D: {
    width: 94,
    height: 132,
    borderRadius: 24,
    padding: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.24)',
    transform: [{ rotate: '7deg' }],
  },
  phoneSpeaker: {
    alignSelf: 'center',
    width: 28,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.30)',
    marginBottom: 8,
  },
  alertScreen: {
    flex: 1,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.10)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  alertBell: {
    fontSize: 28,
    marginBottom: 3,
  },
  alertTitle3D: {
    color: '#F8FAFC',
    fontSize: 10,
    fontWeight: '900',
  },
  alertWave: {
    width: 54,
    height: 4,
    borderRadius: 999,
    marginTop: 8,
  },
  familyPulseRing: {
    position: 'absolute',
    width: 130,
    height: 130,
    borderRadius: 999,
    borderWidth: 2,
  },
  familyDotsRow: {
    flexDirection: 'row',
    gap: 5,
    marginTop: 10,
  },
  familyDot: {
    width: 14,
    height: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.80)',
  },
  doctorPanel3D: {
    width: 132,
    height: 112,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.32)',
    padding: 12,
    transform: [{ rotate: '-4deg' }],
  },
  doctorAvatar3D: {
    position: 'absolute',
    top: -18,
    left: 14,
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(15,23,42,0.16)',
  },
  doctorAvatarIcon: {
    fontSize: 24,
  },
  doctorChart3D: {
    flex: 1,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    marginTop: 18,
  },
  chartBar3D: {
    width: 14,
    borderRadius: 999,
  },
  doctorPanelText: {
    color: '#ECFEFF',
    fontSize: 9,
    fontWeight: '900',
    marginTop: 8,
    textAlign: 'right',
  },
  ambulance3D: {
    width: 136,
    height: 76,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.62)',
    transform: [{ rotate: '3deg' }],
  },
  ambulanceCab: {
    position: 'absolute',
    right: 0,
    top: 18,
    width: 42,
    height: 38,
    borderTopRightRadius: 20,
    borderBottomRightRadius: 14,
    backgroundColor: 'rgba(15,23,42,0.24)',
  },
  ambulanceWindow: {
    position: 'absolute',
    right: 10,
    top: 25,
    width: 21,
    height: 16,
    borderRadius: 6,
    backgroundColor: 'rgba(56,189,248,0.58)',
  },
  ambulanceMedicalMark: {
    position: 'absolute',
    left: 20,
    top: 18,
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: 'rgba(239,68,68,0.90)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ambulanceMarkText: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '900',
    lineHeight: 31,
  },
  ambulanceLightBar: {
    position: 'absolute',
    top: -7,
    left: 49,
    flexDirection: 'row',
    gap: 5,
  },
  ambulanceLight: {
    width: 19,
    height: 8,
    borderRadius: 999,
  },
  ambulanceWheelLeft: {
    position: 'absolute',
    left: 20,
    bottom: -8,
    width: 24,
    height: 24,
    borderRadius: 999,
    backgroundColor: '#0F172A',
    borderWidth: 4,
    borderColor: '#CBD5E1',
  },
  ambulanceWheelRight: {
    position: 'absolute',
    right: 24,
    bottom: -8,
    width: 24,
    height: 24,
    borderRadius: 999,
    backgroundColor: '#0F172A',
    borderWidth: 4,
    borderColor: '#CBD5E1',
  },
  emergency3DText: {
    color: '#FEE2E2',
    fontSize: 10,
    fontWeight: '900',
    marginTop: 12,
  },
  aiCube3D: {
    width: 112,
    height: 112,
    borderRadius: 28,
    padding: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.24)',
    transform: [{ rotate: '-7deg' }],
  },
  aiCubeIcon: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '900',
    marginBottom: 12,
  },
  aiNodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 3,
  },
  aiNode: {
    width: 12,
    height: 12,
    borderRadius: 999,
  },
  aiLine: {
    width: 34,
    height: 2,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },
  mealCardsRow: {
    gap: 10,
    paddingVertical: 8,
  },
  mealOptionCard: {
    width: 154,
    minHeight: 138,
    borderRadius: 22,
    padding: 12,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  mealOptionActive: {
    backgroundColor: 'rgba(56,189,248,0.22)',
    borderColor: '#38BDF8',
  },
  mealOptionTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  mealOptionIcon: {
    fontSize: 24,
  },
  mealOptionFavorite: {
    color: '#FBBF24',
    fontSize: 16,
    fontWeight: '900',
  },
  mealOptionArabic: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '900',
    textAlign: 'right',
    minHeight: 38,
  },
  mealOptionEnglish: {
    color: '#CBD5E1',
    fontSize: 11,
    textAlign: 'right',
    marginTop: 4,
  },
  mealOptionMeta: {
    color: '#93C5FD',
    fontSize: 11,
    textAlign: 'right',
    marginTop: 5,
    fontWeight: '800',
  },
  mealOptionCarbs: {
    color: '#BAE6FD',
    fontSize: 11,
    textAlign: 'right',
    marginTop: 5,
    fontWeight: '900',
  },
  mealSelectedBox: {
    backgroundColor: 'rgba(56,189,248,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.28)',
    borderRadius: 20,
    padding: 12,
    marginTop: 10,
    marginBottom: 8,
  },
  mealSelectedTitle: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '900',
    textAlign: 'right',
    marginBottom: 4,
  },
  mealSelectedSub: {
    color: '#CBD5E1',
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
  },
  emptyMealBox: {
    width: 240,
    minHeight: 90,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    padding: 14,
    justifyContent: 'center',
  },

  commandCenterCard: {
    borderWidth: 1,
    borderRadius: 30,
    padding: 16,
    marginBottom: 14,
    shadowColor: '#000',
    shadowOpacity: 0.34,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 16 },
    elevation: 12,
  },
  commandHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 14,
  },
  commandOverline: {
    fontSize: 10,
    letterSpacing: 1.1,
    fontWeight: '900',
    marginBottom: 5,
  },
  commandTitle: {
    color: '#F8FAFC',
    fontSize: 24,
    fontWeight: '900',
    textAlign: 'left',
  },
  commandSub: {
    color: '#CBD5E1',
    fontSize: 11,
    marginTop: 4,
  },
  commandStatusBadge: {
    minWidth: 82,
    borderWidth: 1,
    borderRadius: 22,
    paddingVertical: 9,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  commandStatusIcon: {
    fontSize: 22,
    marginBottom: 2,
  },
  commandStatusText: {
    fontSize: 12,
    fontWeight: '900',
  },
  commandMainRow: {
    flexDirection: 'row',
    gap: 14,
    alignItems: 'center',
    marginBottom: 14,
  },
  glucoseDial: {
    width: 126,
    height: 126,
    borderRadius: 999,
    backgroundColor: 'rgba(2,6,23,0.70)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  glucoseDialGlow: {
    position: 'absolute',
    width: 84,
    height: 84,
    borderRadius: 999,
  },
  glucoseDialValue: {
    fontSize: 36,
    fontWeight: '900',
    zIndex: 2,
  },
  glucoseDialUnit: {
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '900',
    zIndex: 2,
  },
  commandInfoStack: {
    flex: 1,
    gap: 8,
  },
  commandMiniStat: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: 18,
    padding: 10,
  },
  commandMiniLabel: {
    color: '#94A3B8',
    fontSize: 10,
    fontWeight: '900',
    marginBottom: 3,
    textAlign: 'right',
  },
  commandMiniValue: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '900',
    textAlign: 'right',
  },
  miniTrendChart: {
    height: 92,
    borderRadius: 22,
    backgroundColor: 'rgba(2,6,23,0.45)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.10)',
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 8,
    marginBottom: 12,
  },
  miniTrendColumn: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    minWidth: 14,
    flex: 1,
  },
  miniTrendBar: {
    width: 8,
    borderRadius: 999,
    marginBottom: 4,
  },
  miniTrendLabel: {
    color: '#CBD5E1',
    fontSize: 8,
    fontWeight: '900',
  },
  commandFooterGrid: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  commandFooterItem: {
    flexGrow: 1,
    flexBasis: '30%',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: 18,
    padding: 10,
  },
  commandFooterLabel: {
    color: '#94A3B8',
    fontSize: 10,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 4,
  },
  commandFooterValue: {
    color: '#F8FAFC',
    fontSize: 11,
    fontWeight: '900',
    textAlign: 'center',
  },
  deviceVisualRow: {
    flexDirection: 'row',
    gap: 14,
    alignItems: 'center',
  },
  devicePod: {
    width: 116,
    height: 156,
    borderRadius: 44,
    backgroundColor: 'rgba(248,250,252,0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#38BDF8',
    shadowOpacity: 0.26,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 9,
  },
  devicePodScreen: {
    width: 72,
    height: 48,
    borderRadius: 18,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  devicePodValue: {
    color: '#F8FAFC',
    fontSize: 20,
    fontWeight: '900',
    lineHeight: 22,
  },
  devicePodUnit: {
    color: '#BAE6FD',
    fontSize: 8,
    fontWeight: '900',
  },
  deviceLedRow: {
    flexDirection: 'row',
    gap: 7,
    marginTop: 12,
  },
  deviceLed: {
    width: 10,
    height: 10,
    borderRadius: 999,
  },
  deviceNeedle: {
    width: 5,
    height: 28,
    borderRadius: 999,
    backgroundColor: '#94A3B8',
    marginTop: 12,
  },
  deviceDataStack: {
    flex: 1,
  },
  deviceDataTitle: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '900',
    marginBottom: 8,
    textAlign: 'right',
  },

}));
