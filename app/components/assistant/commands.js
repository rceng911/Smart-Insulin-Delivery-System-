import { mealDraft, movementDraft } from './logic.js';
export const commandRegistry = Object.freeze({meal:mealDraft,movement:movementDraft});
export function authorizeEvent(actor, patientId, event) {
 if(actor?.role!=='patient'||actor.patientId!==patientId) throw new Error('لا تملك صلاحية تعديل سجل هذا المريض.');
 if(!event || !commandRegistry[event.kind] || !event.confirmed || typeof event.id!=='string' || event.id.length>160 || !Number.isFinite(event.timestamp)) throw new Error('أمر غير صالح أو غير مؤكد.');
 const validated=commandRegistry[event.kind](event,event.timestamp);
 if(event.kind==='meal' && event.carbs!==validated.carbs) throw new Error('قيمة الكربوهيدرات لا تطابق المدخلات.');
 return validated;
}
