// SMART CARE - ESP32 -> RENDER, LABORATORY PROTOTYPE
// TDS/conductivity signal = RAW ADC, NOT blood glucose.
// MOSFET/pump may only be used with WATER, under supervision.
// No automatic dosing and no remote pump commands.

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Preferences.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

const char* WIFI_SSID = "YOUR_WIFI";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
// Put YOUR actual Render URL, NOT the Github /settings URL.
const char* RENDER_URL = "https://YOUR-SERVICE.onrender.com";
// Same value as DEVICE_INGEST_KEY in Render Environment (20+ characters).
const char* DEVICE_KEY = "PUT_YOUR_DEVICE_KEY_HERE";

// WARNING: setInsecure() below bypasses server certificate validation.
// For laboratory demo only. Before non-demo use, install and verify
// the trusted CA certificate for the actual Render endpoint.

#define PUMP_PIN 23
#define RED_LED 18
#define YELLOW_LED 26
#define GREEN_LED 25
#define BUZZER_PIN 27
#define SENSOR_PIN 34
#define OLED_SDA 21
#define OLED_SCL 22

Adafruit_SSD1306 display(128, 64, &Wire, -1);
Preferences prefs;
bool oledOK = false;
int rawADC = 0;
float filteredADC = 0;
int shownADC = 0;
int calibration[3] = {-1, -1, -1};
bool stable = false;
bool firstSample = true;
bool waterTest = false;
unsigned long lastSensorMs = 0, lastChangeMs = 0, lastSendMs = 0, lastOledMs = 0, pumpStartMs = 0;
const unsigned long PUMP_MAX_MS = 1000;
const int SIMILARITY_TOLERANCE = 30;

void pumpOff() {
  digitalWrite(PUMP_PIN, LOW);
  waterTest = false;
}

int readMedian() {
  int x[7];
  for(int i=0;i<7;i++) {x[i]=analogRead(SENSOR_PIN);delay(2);}
  for(int i=1;i<7;i++) {
    int v=x[i],j=i-1;
    while(j>=0&&x[j]>v) {x[j+1]=x[j];j--;}
    x[j+1]=v;
  }
  return x[3];
}

void updateSensor() {
  unsigned long now=millis();
  if(now-lastSensorMs<250) return;
  lastSensorMs=now;
  rawADC=readMedian();
  if(firstSample) {
    filteredADC=rawADC;shownADC=rawADC;
    lastChangeMs=now;firstSample=false;
    return;
  }
  float prev=filteredADC;
  filteredADC=filteredADC*0.85f+rawADC*0.15f;
  if(fabsf(filteredADC-prev)>3.0f || abs(rawADC-int(filteredADC))>18) {
    stable=false;
    lastChangeMs=now;
  }
  if(now-lastChangeMs>2500) {
    stable=true;
    shownADC=int(roundf(filteredADC/5.0f)*5);
  }
}

int solutionSlot() {
  if(!stable) return 0;
  int best=10000,second=10000,slot=0;
  for(int i=0;i<3;i++) {
    if(calibration[i]<0) continue;
    int diff=abs(shownADC-calibration[i]);
    if(diff<best) {second=best;best=diff;slot=i+1;}
    else if(diff<second) second=diff;
  }
  if(best>SIMILARITY_TOLERANCE || second-best<15) return 0;
  return slot;
}

void sendTelemetry() {
  if(WiFi.status()!=WL_CONNECTED || String(RENDER_URL).startsWith("https://YOUR-")) return;
  WiFiClientSecure client;
  client.setInsecure(); // TEST ONLY, see warning at top.
  client.setTimeout(5);
  HTTPClient http;
  String url=String(RENDER_URL)+"/device/ingest";
  if(!http.begin(client,url)) return;
  http.setTimeout(5000);
  http.addHeader("Content-Type","application/json");
  http.addHeader("X-Device-Key",DEVICE_KEY);
  String json="{\"raw_adc\":"+String(rawADC);
  json+=",\"stable_adc\":"+(stable?String(shownADC):String("null"));
  json+=",\"stable\":"+String(stable?"true":"false");
  json+=",\"solution_slot\":"+String(solutionSlot());
  json+=",\"pump_active\":"+String(waterTest?"true":"false")+"}";
  int response=http.POST(json);
  Serial.printf("Render telemetry HTTP: %d | ADC: %d | stable: %d\n",response,rawADC,stable);
  http.end();
}

void showOLED() {
  if(!oledOK || millis()-lastOledMs<500) return;
  lastOledMs=millis();
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);display.setTextSize(1);
  display.setCursor(0,0);display.print("SMART CARE - LAB");
  display.setCursor(0,14);display.printf("RAW ADC: %d",rawADC);
  display.setCursor(0,26);display.print("STABLE: ");
  if(stable) display.print(shownADC); else display.print("WAIT");
  display.setCursor(0,38);display.printf("SOLUTION: %d",solutionSlot());
  display.setCursor(0,50);display.printf("WiFi:%s P:%s",WiFi.status()==WL_CONNECTED?"OK":"OFF",waterTest?"ON":"OFF");
  display.display();
}

void setup() {
  Serial.begin(115200);
  digitalWrite(PUMP_PIN,LOW); pinMode(PUMP_PIN,OUTPUT);
  digitalWrite(BUZZER_PIN,LOW);pinMode(BUZZER_PIN,OUTPUT);
  pinMode(RED_LED,OUTPUT);pinMode(YELLOW_LED,OUTPUT);pinMode(GREEN_LED,OUTPUT);
  pinMode(SENSOR_PIN,INPUT);
  digitalWrite(RED_LED,LOW);digitalWrite(YELLOW_LED,LOW);digitalWrite(GREEN_LED,LOW);
  analogReadResolution(12);
  analogSetPinAttenuation(SENSOR_PIN,ADC_11db);
  Wire.begin(OLED_SDA,OLED_SCL);
  oledOK=display.begin(SSD1306_SWITCHCAPVCC,0x3C);
  prefs.begin("sc-lab",false);
  for(int i=0;i<3;i++) {
    String key="sol"+String(i+1);
    calibration[i]=prefs.getInt(key.c_str(),-1);
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID,WIFI_PASSWORD);
  Serial.println("SMART CARE ESP32 LAB TELEMETRY");
  Serial.println("For each stable solution: serial command 1, 2 or 3 to save reference.");
  Serial.println("Type W to test the pump for ONE second WITH WATER ONLY.");
  Serial.println("Type S to stop the pump immediately.");
}

void loop() {
  unsigned long now=millis();
  // Stop pump on timeout or WiFi loss regardless of blocked network operations.
  if(waterTest && (now-pumpStartMs>=PUMP_MAX_MS || WiFi.status()!=WL_CONNECTED))pumpOff();
  if(Serial.available()) {
    char c=Serial.read();
    if(c=='S'||c=='s')pumpOff();
    if(c>='1'&&c<='3') {
      if(stable) {
        int idx=c-'1';calibration[idx]=shownADC;
        String key="sol"+String(idx+1);prefs.putInt(key.c_str(),shownADC);
        Serial.printf("Saved solution %d ADC %d\n",idx+1,shownADC);
      } else Serial.println("Wait until reading stabilizes");
    }
    if(c=='W'||c=='w') {
      // Demonstration only. Never connect medication, syringe, or cannula.
      if(!waterTest && WiFi.status()==WL_CONNECTED) {
        waterTest=true;pumpStartMs=millis();digitalWrite(PUMP_PIN,HIGH);
      }
    }
  }
  // Do not overlap networking with a pump test; stop pump before HTTP call.
  if(!waterTest && now-lastSendMs>=5000) {lastSendMs=now;sendTelemetry();}
  updateSensor();showOLED();
  digitalWrite(GREEN_LED,WiFi.status()==WL_CONNECTED && stable);
  digitalWrite(YELLOW_LED,!stable);
  digitalWrite(RED_LED,WiFi.status()!=WL_CONNECTED);
  delay(5);
}
