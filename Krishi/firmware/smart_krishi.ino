#include <WiFi.h>
#include <Firebase_ESP_Client.h>
#include <DHT.h>
#include <Preferences.h>
#include <time.h>

// Fill these configuration constants before uploading. Empty values fail safely.
static const char WIFI_SSID[] = "";
static const char WIFI_PASSWORD[] = "";
static const char FIREBASE_API_KEY[] = "AIzaSyBFDcw1HNyZp6rRLMIEKX7c6-SdR7t7NCg";
static const char FIREBASE_DATABASE_URL[] = "https://esp32-agri-3c9a0-default-rtdb.firebaseio.com";
static const char DEVICE_EMAIL[] = "";
static const char DEVICE_PASSWORD[] = "";

constexpr uint8_t DHT_PIN=4, SOIL_PIN=34, RAIN_PIN=27, RELAY_PIN=26;
constexpr uint8_t DHT_TYPE=DHT11;
constexpr bool RELAY_ACTIVE_LOW=true, RAIN_ACTIVE_LOW=true;
constexpr int SOIL_RAW_DRY=3200, SOIL_RAW_WET=1200;
constexpr unsigned long SENSOR_MS=2000, UPLOAD_MS=30000, SETTINGS_MS=10000;
constexpr unsigned long WIFI_RETRY_MS=10000, STREAM_RETRY_MS=5000, STATUS_RETRY_MS=5000;
constexpr unsigned long HEALTH_UPLOAD_MS=30000;
constexpr time_t VALID_EPOCH=1700000000;
static const char IST_TIMEZONE[]="IST-5:30";
static const char FIRMWARE_VERSION[]="2.1.0";

FirebaseData dataClient, streamClient;
FirebaseAuth auth;
FirebaseConfig firebaseConfig;
DHT dht(DHT_PIN,DHT_TYPE);
Preferences preferences;

float temperatureC=NAN, humidityPercent=NAN;
int soilPercent=0;
bool rainDetected=false, relayOn=false;
String controlMode="manual", manualCommand="OFF", controlReason="Booting";
int autoThreshold=30, autoStopThreshold=45, scheduleStartMinutes=360, scheduleDurationMinutes=15;
bool autoEnabled=true, scheduleEnabled=false, scheduledRunActive=false;
bool autoDemand=false;
int activeScheduleDay=0, lastCompletedScheduleDay=0;
bool firebaseConfigured=false, streamStarted=false, pendingStatusWrite=true, ntpReported=false;
bool wifiWasConnected=false;
unsigned long lastSensorAt=0,lastUploadAt=0,lastSettingsAt=0,lastWiFiAt=0,lastStreamAt=0,lastStatusAt=0;
unsigned long lastHealthAt=0, pumpStartedMillis=0;
time_t pumpStartedEpoch=0;
String pumpStartMode="",pumpStartReason="";
bool pendingPumpHistory=false;
FirebaseJson pendingPumpRecord;

bool due(unsigned long now,unsigned long previous,unsigned long interval){return previous==0||(unsigned long)(now-previous)>=interval;}
bool timeValid(){return time(nullptr)>=VALID_EPOCH;}
bool configValid(){return WIFI_SSID[0]&&FIREBASE_API_KEY[0]&&FIREBASE_DATABASE_URL[0]&&DEVICE_EMAIL[0]&&DEVICE_PASSWORD[0];}

String utcIsoTimestamp(){
  time_t now=time(nullptr); if(now<VALID_EPOCH)return "";
  struct tm utc; gmtime_r(&now,&utc); char value[25];
  strftime(value,sizeof(value),"%Y-%m-%dT%H:%M:%SZ",&utc); return String(value);
}
int dateKey(time_t value){struct tm local;localtime_r(&value,&local);return(local.tm_year+1900)*10000+(local.tm_mon+1)*100+local.tm_mday;}

void connectWiFi(){
  if(WiFi.status()==WL_CONNECTED||!WIFI_SSID[0])return;
  unsigned long now=millis();if(!due(now,lastWiFiAt,WIFI_RETRY_MS))return;lastWiFiAt=now;
  Serial.printf("WiFi: connecting to %s\n",WIFI_SSID);WiFi.disconnect();WiFi.begin(WIFI_SSID,WIFI_PASSWORD);
}

void publishRelayStatus(){
  if(!pendingStatusWrite||WiFi.status()!=WL_CONNECTED||!Firebase.ready())return;
  unsigned long now=millis();if(!due(now,lastStatusAt,STATUS_RETRY_MS))return;lastStatusAt=now;
  if(Firebase.RTDB.setString(&dataClient,"/agriculture/relayStatus",relayOn?"ON":"OFF"))pendingStatusWrite=false;
  else Serial.println("Relay status write failed: "+dataClient.errorReason());
}

void queuePumpHistory(const String &endReason){
  if(!pumpStartedMillis)return;
  unsigned long durationSeconds=(millis()-pumpStartedMillis)/1000UL;
  time_t ended=time(nullptr);
  char startUtc[25]="",endUtc[25]="";struct tm value;
  if(pumpStartedEpoch>=VALID_EPOCH){gmtime_r(&pumpStartedEpoch,&value);strftime(startUtc,sizeof(startUtc),"%Y-%m-%dT%H:%M:%SZ",&value);}
  if(ended>=VALID_EPOCH){gmtime_r(&ended,&value);strftime(endUtc,sizeof(endUtc),"%Y-%m-%dT%H:%M:%SZ",&value);}
  pendingPumpRecord.clear();pendingPumpRecord.set("startedAt",String(startUtc));pendingPumpRecord.set("endedAt",String(endUtc));
  pendingPumpRecord.set("durationSeconds",(int)durationSeconds);pendingPumpRecord.set("mode",pumpStartMode);
  pendingPumpRecord.set("startReason",pumpStartReason);pendingPumpRecord.set("endReason",endReason);
  pendingPumpRecord.set("result",endReason.indexOf("Rain")>=0?"Rain interrupted":"Completed");pendingPumpHistory=true;
  pumpStartedMillis=0;pumpStartedEpoch=0;
}

void publishPumpHistory(){
  if(!pendingPumpHistory||!Firebase.ready())return;
  if(Firebase.RTDB.pushJSON(&dataClient,"/pump_history",&pendingPumpRecord)){pendingPumpHistory=false;Serial.println("Pump history: session uploaded");}
  else Serial.println("Pump history upload failed: "+dataClient.errorReason());
}

void applyRelay(bool requestedOn,const String &reason){
  bool safeOn=requestedOn&&!rainDetected;
  String safeReason=(requestedOn&&rainDetected)?"Rain safety shutdown":reason;
  bool changed=relayOn!=safeOn,reasonChanged=controlReason!=safeReason;
  if(changed&&relayOn&&!safeOn)queuePumpHistory(safeReason);
  relayOn=safeOn;controlReason=safeReason;
  if(changed&&relayOn){pumpStartedMillis=millis();pumpStartedEpoch=time(nullptr);pumpStartMode=controlMode;pumpStartReason=controlReason;}
  digitalWrite(RELAY_PIN,RELAY_ACTIVE_LOW?!relayOn:relayOn);
  if(changed){Serial.printf("Relay: %s - %s\n",relayOn?"ON":"OFF",controlReason.c_str());pendingStatusWrite=true;}
  else if(reasonChanged)Serial.printf("Control: %s\n",controlReason.c_str());
}

void readSensors(){
  float h=dht.readHumidity(),t=dht.readTemperature();
  if(!isnan(h)&&!isnan(t)){humidityPercent=h;temperatureC=t;}else Serial.println("DHT11 failed; retaining last valid values");
  int raw=analogRead(SOIL_PIN);soilPercent=constrain(map(raw,SOIL_RAW_DRY,SOIL_RAW_WET,0,100),0,100);
  bool previous=rainDetected;rainDetected=digitalRead(RAIN_PIN)==(RAIN_ACTIVE_LOW?LOW:HIGH);
  Serial.printf("Sensors: temp=%.1fC humidity=%.1f%% soilRaw=%d soil=%d%% rain=%s\n",temperatureC,humidityPercent,raw,soilPercent,rainDetected?"YES":"NO");
  if(!previous&&rainDetected&&relayOn){Serial.println("Safety: rain detected; stopping pump");applyRelay(false,"Rain safety shutdown");}
}

void finishSchedule(const String &reason){
  if(activeScheduleDay){lastCompletedScheduleDay=activeScheduleDay;preferences.putInt("lastRunDay",lastCompletedScheduleDay);}
  scheduledRunActive=false;activeScheduleDay=0;applyRelay(false,reason);
}

void evaluateSchedule(){
  if(!scheduleEnabled){if(scheduledRunActive)finishSchedule("Schedule disabled");else applyRelay(false,"Schedule disabled");return;}
  if(!timeValid()){applyRelay(false,"Waiting for NTP time");return;}
  time_t now=time(nullptr);struct tm local;localtime_r(&now,&local);
  int nowSecond=local.tm_hour*3600+local.tm_min*60+local.tm_sec;
  int startSecond=scheduleStartMinutes*60,durationSeconds=scheduleDurationMinutes*60;
  int elapsed=(nowSecond-startSecond+86400)%86400;
  bool inside=elapsed<durationSeconds;
  int runDay=dateKey(elapsed>nowSecond?now-86400:now); // previous date for a window crossing midnight
  if(rainDetected){
    if(scheduledRunActive||(inside&&lastCompletedScheduleDay!=runDay)){activeScheduleDay=runDay;finishSchedule("Rain safety shutdown");}
    else applyRelay(false,"Rain safety lock");return;
  }
  if(scheduledRunActive){
    if(!inside||runDay!=activeScheduleDay)finishSchedule("Scheduled duration completed");
    else applyRelay(true,"Daily schedule active");return;
  }
  if(inside&&lastCompletedScheduleDay!=runDay){
    scheduledRunActive=true;activeScheduleDay=runDay;
    // Mark at start so rebooting inside the window cannot duplicate the daily run.
    lastCompletedScheduleDay=runDay;preferences.putInt("lastRunDay",runDay);
    Serial.printf("Schedule: starting day %d for %d minute(s)\n",runDay,scheduleDurationMinutes);
    applyRelay(true,"Daily schedule active");
  }else applyRelay(false,inside?"Today's schedule already completed":"Waiting for scheduled time");
}

void evaluateControl(){
  if(rainDetected){if(controlMode=="scheduled"&&scheduledRunActive)finishSchedule("Rain safety shutdown");else applyRelay(false,"Rain safety shutdown");return;}
  if(controlMode=="manual"){scheduledRunActive=false;activeScheduleDay=0;applyRelay(manualCommand=="ON","Manual command");}
  else if(controlMode=="auto"){
    scheduledRunActive=false;activeScheduleDay=0;
    if(!autoEnabled)autoDemand=false;
    else if(autoDemand&&soilPercent>=autoStopThreshold)autoDemand=false;
    else if(!autoDemand&&soilPercent<autoThreshold)autoDemand=true;
    applyRelay(autoDemand,!autoEnabled?"Auto mode disabled":(autoDemand?"Dry soil hysteresis active":"Soil moisture above start threshold"));
  }
  else if(controlMode=="scheduled")evaluateSchedule();
  else{controlMode="manual";applyRelay(false,"Invalid mode; safe manual OFF");}
}

void parseSettings(FirebaseJson &json){
  FirebaseJsonData v;String oldMode=controlMode;
  if(json.get(v,"mode")&&v.type=="string"&&(v.stringValue=="manual"||v.stringValue=="auto"||v.stringValue=="scheduled"))controlMode=v.stringValue;
  if(json.get(v,"status")&&v.type=="string")manualCommand=v.stringValue=="ON"?"ON":"OFF";
  if(json.get(v,"autoThreshold/soilMoistureBelow"))autoThreshold=constrain(v.intValue,0,99);
  if(json.get(v,"autoThreshold/soilMoistureAbove"))autoStopThreshold=constrain(v.intValue,autoThreshold+1,100);
  if(json.get(v,"autoThreshold/enabled"))autoEnabled=v.boolValue;
  if(json.get(v,"schedule/startMinutes"))scheduleStartMinutes=constrain(v.intValue,0,1439);
  if(json.get(v,"schedule/durationMinutes"))scheduleDurationMinutes=constrain(v.intValue,1,240);
  if(json.get(v,"schedule/enabled"))scheduleEnabled=v.boolValue;
  if(oldMode!=controlMode){autoDemand=false;Serial.printf("Mode: %s -> %s\n",oldMode.c_str(),controlMode.c_str());}
  evaluateControl();
}

void refreshSettings(){
  if(!Firebase.ready())return;
  if(!Firebase.RTDB.getJSON(&dataClient,"/relay_control")){Serial.println("Settings refresh failed: "+dataClient.errorReason());return;}
  FirebaseJson *json=dataClient.to<FirebaseJson *>();if(json)parseSettings(*json);
}

void handleStream(){
  if(!streamClient.streamAvailable())return;
  String path=streamClient.dataPath(),type=streamClient.dataType();Serial.printf("Stream: %s (%s)\n",path.c_str(),type.c_str());
  if(path=="/"&&type=="json"){FirebaseJson *json=streamClient.to<FirebaseJson *>();if(json)parseSettings(*json);}
  else refreshSettings(); // safely reconciles every partial setting event
}

void maintainStream(){
  if(!Firebase.ready()){streamStarted=false;return;}unsigned long now=millis();
  if(!streamStarted){
    if(!due(now,lastStreamAt,STREAM_RETRY_MS))return;lastStreamAt=now;Serial.println("Stream: connecting /relay_control");
    streamStarted=Firebase.RTDB.beginStream(&streamClient,"/relay_control");
    if(!streamStarted)Serial.println("Stream begin failed: "+streamClient.errorReason());return;
  }
  if(!Firebase.RTDB.readStream(&streamClient)){
    Serial.println("Stream read failed: "+streamClient.errorReason());
    Firebase.RTDB.endStream(&streamClient);streamStarted=false;lastStreamAt=now;return;
  }
  if(streamClient.streamTimeout()){
    Serial.println("Stream timeout; reconnecting");Firebase.RTDB.endStream(&streamClient);
    streamStarted=false;lastStreamAt=now;return;
  }
  handleStream();
}

void uploadReadings(){
  if(!Firebase.ready())return;
  if(isnan(temperatureC)||isnan(humidityPercent)){Serial.println("Upload skipped: no valid DHT reading");return;}
  String timestamp=utcIsoTimestamp();if(timestamp.isEmpty()){Serial.println("Upload skipped: NTP not valid");return;}
  FirebaseJson snapshot;snapshot.set("temperature",temperatureC);snapshot.set("humidity",humidityPercent);snapshot.set("soilMoisture",soilPercent);snapshot.set("rainDetected",rainDetected);snapshot.set("relayStatus",relayOn?"ON":"OFF");snapshot.set("lastUpdated",timestamp);
  if(!Firebase.RTDB.setJSON(&dataClient,"/agriculture",&snapshot))Serial.println("Agriculture upload failed: "+dataClient.errorReason());
  FirebaseJson history;history.set("temperature",temperatureC);history.set("humidity",humidityPercent);history.set("soilMoisture",soilPercent);history.set("rainDetected",rainDetected);history.set("timestamp",timestamp);
  if(!Firebase.RTDB.pushJSON(&dataClient,"/agriculture_history",&history))Serial.println("History upload failed: "+dataClient.errorReason());
}

void uploadHealth(){
  if(!Firebase.ready())return;String timestamp=utcIsoTimestamp();if(timestamp.isEmpty())return;
  FirebaseJson health;health.set("online",true);health.set("lastSeen",timestamp);health.set("wifiRssi",WiFi.RSSI());
  health.set("ipAddress",WiFi.localIP().toString());health.set("uptimeSeconds",(int)(millis()/1000UL));
  health.set("freeHeapBytes",(int)ESP.getFreeHeap());health.set("firmwareVersion",FIRMWARE_VERSION);
  health.set("mode",controlMode);health.set("relayStatus",relayOn?"ON":"OFF");health.set("controlReason",controlReason);
  if(!Firebase.RTDB.setJSON(&dataClient,"/device_health",&health))Serial.println("Health upload failed: "+dataClient.errorReason());
}

void tokenCallback(TokenInfo info){
  if(info.status==token_status_ready)Serial.println("Firebase authentication: ready");
  if(info.status==token_status_error)Serial.printf("Firebase authentication error: %s\n",info.error.message.c_str());
}

void setup(){
  Serial.begin(115200);pinMode(RAIN_PIN,INPUT);pinMode(RELAY_PIN,OUTPUT);
  digitalWrite(RELAY_PIN,RELAY_ACTIVE_LOW?HIGH:LOW); // always boot OFF
  analogReadResolution(12);dht.begin();
  preferences.begin("smart-krishi",false);lastCompletedScheduleDay=preferences.getInt("lastRunDay",0);
  WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);connectWiFi();
  configTzTime(IST_TIMEZONE,"pool.ntp.org","time.nist.gov");Serial.println("NTP: IST synchronization requested");
  firebaseConfigured=configValid();
  if(!firebaseConfigured){Serial.println("CONFIG ERROR: fill all WiFi/Firebase constants");return;}
  firebaseConfig.api_key=FIREBASE_API_KEY;firebaseConfig.database_url=FIREBASE_DATABASE_URL;firebaseConfig.token_status_callback=tokenCallback;
  auth.user.email=DEVICE_EMAIL;auth.user.password=DEVICE_PASSWORD;Firebase.reconnectWiFi(true);Firebase.begin(&firebaseConfig,&auth);
  Serial.println("Firebase: authentication started");
}

void loop(){
  unsigned long now=millis();connectWiFi();
  bool wifiConnected=WiFi.status()==WL_CONNECTED;
  if(wifiConnected&&!wifiWasConnected)Serial.printf("WiFi: connected, IP %s\n",WiFi.localIP().toString().c_str());
  if(!wifiConnected&&wifiWasConnected){Serial.println("WiFi: disconnected; pump control remains local");streamStarted=false;}
  wifiWasConnected=wifiConnected;
  if(WiFi.status()==WL_CONNECTED&&!ntpReported&&timeValid()){ntpReported=true;Serial.println("NTP: ready; schedules may run");}
  if(due(now,lastSensorAt,SENSOR_MS)){lastSensorAt=now;readSensors();evaluateControl();}
  if(firebaseConfigured&&WiFi.status()==WL_CONNECTED){
    maintainStream();
    if(Firebase.ready()&&due(now,lastSettingsAt,SETTINGS_MS)){lastSettingsAt=now;refreshSettings();}
    publishRelayStatus();
    publishPumpHistory();
    if(Firebase.ready()&&due(now,lastHealthAt,HEALTH_UPLOAD_MS)){lastHealthAt=now;uploadHealth();}
    if(Firebase.ready()&&due(now,lastUploadAt,UPLOAD_MS)){lastUploadAt=now;uploadReadings();}
  }
  delay(5);
}
