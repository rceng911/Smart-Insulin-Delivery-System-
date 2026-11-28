import React from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { LanguageToggle, LocalizedText as Text, translate, useLocale } from '../i18n';

const sections = {
  home: ['⌂','الرئيسية'], chat: ['✦','المساعد'], meal: ['◉','الوجبات'],
  movement: ['↗','النشاط'], trend: ['⌁','الاتجاه'], alerts: ['!','التنبيهات'], review: ['▤','الملخص'],
};
export function roleSections(role) {
  if (role === 'patient') return ['home','chat','meal','movement','trend','alerts'];
  if (role === 'doctor') return ['home','review','chat','trend','alerts'];
  if (role === 'ai') return ['home','chat'];
  if (role === 'family' || role === 'emergency') return ['home','chat','alerts','trend'];
  return ['home'];
}
export function CareNavigation({ role, active, onNavigate, alertCount=0 }) {
  const { language } = useLocale();
  return <View style={[s.nav,language==='en'&&{flexDirection:'row'}]}>{roleSections(role).map(key=><Pressable key={key} accessibilityRole="tab" accessibilityState={{selected:active===key}} accessibilityLabel={translate(sections[key][1],language)} onPress={()=>onNavigate(key)} style={[s.navItem,active===key&&s.navActive]}><Text style={[s.icon,active===key&&s.activeText]}>{sections[key][0]}{key==='alerts'&&alertCount>0?' •':''}</Text><Text numberOfLines={1} adjustsFontSizeToFit style={[s.navLabel,active===key&&s.activeText]}>{sections[key][1]}</Text></Pressable>)}</View>;
}
export function WorkspaceHeader({ title, patientName, syncState, onLogout }) {
  const { language } = useLocale();
  return <View style={[s.header,language==='en'&&{flexDirection:'row'}]}><View style={{flex:1}}><Text style={s.overline}>SMART DIABETES CARE</Text><Text style={s.title}>{title}</Text><Text style={s.subtitle}>{patientName} · {syncState==='online'?'متصل':syncState==='offline'?'غير متصل':'جارٍ الاتصال'}</Text></View><LanguageToggle style={[s.exit,s.exitText]} /><Pressable accessibilityRole="button" accessibilityLabel={translate('تسجيل الخروج',language)} onPress={onLogout} style={s.exit}><Text style={s.exitText}>خروج</Text></Pressable></View>;
}
export function AssistantLaunchCard({role,onNavigate}) {
  const target='chat';
  return <Pressable accessibilityRole="button" onPress={()=>onNavigate(target)} style={s.launch}><View style={s.orb}><Text style={{fontSize:27,color:'#67e8f9'}}>✦</Text></View><View style={{flex:1}}><Text style={s.launchTitle}>{'مساعد Smart Care الذكي'}</Text><Text style={s.subtitle}>{'اسأل المساعد عن ملخص السجل والتنبيهات مباشرةً عبر Render بدون إعدادات يدوية'}</Text></View><Text style={{color:'#67e8f9',fontSize:24}}>‹</Text></Pressable>;
}
const s=StyleSheet.create({
  nav:{flexDirection:'row-reverse',backgroundColor:'#0c192c',borderTopWidth:1,borderTopColor:'#263c54',paddingHorizontal:5,paddingTop:7,paddingBottom:7,gap:3},
  navItem:{flex:1,alignItems:'center',justifyContent:'center',minHeight:56,borderRadius:15,paddingHorizontal:3},navActive:{backgroundColor:'#123d50'},icon:{color:'#8ea4bd',fontSize:23,fontWeight:'700'},navLabel:{color:'#a8b9cf',fontSize:11,marginTop:3},activeText:{color:'#67e8f9'},
  header:{flexDirection:'row-reverse',alignItems:'center',gap:12,paddingVertical:16},overline:{color:'#67e8f9',fontSize:10,letterSpacing:1.5,textAlign:'right'},title:{color:'#f8fafc',fontSize:22,fontWeight:'800',textAlign:'right',marginTop:4},subtitle:{color:'#a3b7ce',fontSize:12,lineHeight:21,textAlign:'right',marginTop:5},exit:{padding:12,borderRadius:14,backgroundColor:'#15283e'},exitText:{color:'#cbd5e1'},
  launch:{flexDirection:'row-reverse',gap:12,alignItems:'center',backgroundColor:'#102f44',borderWidth:1,borderColor:'#1d5870',borderRadius:24,padding:18,marginBottom:16},orb:{width:48,height:48,alignItems:'center',justifyContent:'center',borderRadius:16,backgroundColor:'#16465b'},launchTitle:{color:'#e0f2fe',fontSize:18,fontWeight:'800',textAlign:'right'},
});
