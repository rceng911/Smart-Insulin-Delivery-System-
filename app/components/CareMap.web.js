import React from 'react';
import { View, Text } from 'react-native';
export default function CareMap({style,region}) {return <View style={[style,{alignItems:'center',justifyContent:'center',backgroundColor:'#15283d'}]}><Text style={{color:'#fff'}}>الموقع: {region?.latitude?.toFixed(4)}, {region?.longitude?.toFixed(4)}</Text><Text style={{color:'#fff'}}>افتح تطبيق الخرائط من زر الموقع أدناه</Text></View>;}
export function Marker(){return null;} export function Polyline(){return null;}
