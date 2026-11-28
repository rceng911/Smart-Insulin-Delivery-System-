const fs=require('node:fs');
fs.copyFileSync('assets/icon.png','dist/app-icon.png');
fs.writeFileSync('dist/manifest.webmanifest',JSON.stringify({id:'/',name:'مساعد مشروع التخرج',short_name:'مساعدي',lang:'ar',dir:'rtl',start_url:'/',display:'standalone',background_color:'#101f32',theme_color:'#101f32',icons:[{src:'/app-icon.png',sizes:'1024x1024',type:'image/png',purpose:'any'}]}));
let html=fs.readFileSync('dist/index.html','utf8');
html=html.replace('<html lang="en">','<html lang="ar" dir="rtl">').replace('</head>','<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/app-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="مساعدي"><meta name="theme-color" content="#101f32"></head>');
fs.writeFileSync('dist/index.html',html);
