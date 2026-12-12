#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include "DHT.h"
#include "HX711.h"
#include <WiFiManager.h>
#include <LittleFS.h>

#define USE_WOKWI 1

// ===================== CHAN KET NOI =====================
#define DHTPIN 26
#define DHTTYPE DHT22
#define HX711_DT 14
#define HX711_SCK 27
#define LED_PIN 4
#define BUZZER_PIN 18
#define THEFT_PIN 19

// ===================== MANG & MQTT =====================
const char* ssid = "Wokwi-GUEST";
const char* password = "";
const char* mqtt_server = "broker.hivemq.com";
const int mqtt_port = 1883;
const char* topic_telemetry = "smart-shelf/telemetry";
const char* topic_command = "smart-shelf/command";

DHT dht(DHTPIN, DHTTYPE);
HX711 scale;
WiFiClient espClient;
PubSubClient client(espClient);

// ===================== LOC TRUNG BINH TRUOT =====================
const int numReadings = 5;
float readings[numReadings];
int readIndex = 0;
float total = 0;
float averageWeight = 0;

const float WEIGHT_PER_ITEM = 0.2;
bool is_muted = false;
bool env_alert_remote = false;
bool manual_led_mode = false;
bool manual_led_state = false;

// ===================== DONG BO 2 CHIEU VOI WEB DEMO =====================
bool remote_override = false;
float remote_weight_kg = 5.0;
float remote_temp = 26.0;
float remote_hum = 38.0;
float baseline_hw_weight = -1.0;
float baseline_hw_temp = -999.0;
float baseline_hw_hum = -999.0;

// ===================== RECONNECT & DA NHIEM =====================
unsigned long lastReconnectAttempt = 0;
unsigned long reconnectInterval = 2000;
const unsigned long MAX_RECONNECT_INTERVAL = 32000;
unsigned long lastBlinkTime = 0;
bool errorLedState = false;
unsigned long lastSensorRead = 0;
const unsigned long SENSOR_INTERVAL = 2000;
unsigned long lastFastSample = 0;
const unsigned long FAST_SAMPLE_MS = 200;

// ===================== TRANG THAI CHUNG =====================
bool shelf_alert = false;
bool simulate_offline = false;
float last_temp = 26.0, last_hum = 38.0;
int last_stock = 25;

// ===================== NGAT PHAN CUNG (ISR) =====================
volatile bool buzzer_state = false;
volatile bool buzzer_level = false;
volatile bool intr_flag = false;
volatile bool intr_active = false;
volatile uint8_t intr_reason = 0;
volatile uint32_t isr_latency_us = 0;
volatile uint32_t lastTheftISR_us = 0;

volatile int32_t isr_weight_now_g = 0;
volatile int32_t isr_weight_ref_g = 0;
const int32_t ANOMALY_DROP_G = 400;

bool intr_latched = false;
unsigned long intr_time = 0;
unsigned long intr_count = 0;
const unsigned long INTR_HOLD_MS = 5000;

hw_timer_t* alarm_timer = NULL;

void IRAM_ATTR onTheftISR() {
  uint32_t t0 = micros();
  if (t0 - lastTheftISR_us < 200000UL) return;
  lastTheftISR_us = t0;

  digitalWrite(LED_PIN, HIGH);
  buzzer_state = true;
  intr_reason = 1;
  intr_active = true;
  intr_flag = true;
  isr_latency_us = micros() - t0;
}

void IRAM_ATTR onAlarmTimer() {
  if (buzzer_state) {
    buzzer_level = !buzzer_level;
    digitalWrite(BUZZER_PIN, buzzer_level);
  }

  if (!intr_active && (isr_weight_ref_g - isr_weight_now_g) > ANOMALY_DROP_G) {
    uint32_t t0 = micros();
    digitalWrite(LED_PIN, HIGH);
    buzzer_state = true;
    intr_reason = 2;
    intr_active = true;
    intr_flag = true;
    isr_latency_us = micros() - t0;
  }
}

void setupAlarmTimer() {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  alarm_timer = timerBegin(1000000);
  timerAttachInterrupt(alarm_timer, &onAlarmTimer);
  timerAlarm(alarm_timer, 250, true, 0);
#else
  alarm_timer = timerBegin(0, 80, true);
  timerAttachInterrupt(alarm_timer, &onAlarmTimer, true);
  timerAlarmWrite(alarm_timer, 250, true);
  timerAlarmEnable(alarm_timer);
#endif
}

void buzzerOn() {
  buzzer_state = true;
}

void buzzerOff() {
  buzzer_state = false;
  buzzer_level = false;
  digitalWrite(BUZZER_PIN, LOW);
}

void applyLedState(bool autoState) {
  if (manual_led_mode) {
    digitalWrite(LED_PIN, manual_led_state ? HIGH : LOW);
  } else {
    digitalWrite(LED_PIN, autoState ? HIGH : LOW);
  }
}

void clear_intr_alarm() {
  intr_latched = false;
  intr_reason = 0;
  isr_weight_ref_g = isr_weight_now_g;
  intr_active = false;
}

bool network_ok() {
  return !simulate_offline && WiFi.status() == WL_CONNECTED && client.connected();
}

// ===================== LUU TRU OFFLINE (LITTLEFS) =====================
const char* OFFLINE_FILE = "/offline_log.txt";
const size_t MAX_OFFLINE_BYTES = 100 * 1024;

void save_data_offline(const String& payload) {
  if (LittleFS.exists(OFFLINE_FILE)) {
    File check = LittleFS.open(OFFLINE_FILE, "r");
    if (check) {
      size_t sz = check.size();
      check.close();
      if (sz > MAX_OFFLINE_BYTES) {
        Serial.println("[BO NHO DEM] Bo nho offline da day, bo qua goi tin nay.");
        return;
      }
    }
  }
  File file = LittleFS.open(OFFLINE_FILE, "a");
  if (!file) return;
  file.println(payload);
  file.close();
  Serial.println("[MAT MANG] Da luu tam du lieu vao bo nho ESP32.");
}

void sync_offline_data() {
  if (!LittleFS.exists(OFFLINE_FILE)) return;
  File file = LittleFS.open(OFFLINE_FILE, "r");
  if (!file) return;
  if (file.size() == 0) {
    file.close();
    return;
  }
  Serial.println("[DONG BO] Dang gui bu du lieu luc mat mang len may chu...");
  int count = 0;
  while (file.available()) {
    String payload = file.readStringUntil('\n');
    payload.trim();
    if (payload.length() > 0) {
      client.publish(topic_telemetry, payload.c_str());
      client.loop();
      count++;
      delay(30);
    }
  }
  file.close();
  LittleFS.remove(OFFLINE_FILE);
  Serial.println("[DONG BO] Da gui bu thanh cong " + String(count) + " ban tin.");
}

// ===================== MQTT CALLBACK =====================
void callback(char* topic, byte* payload, unsigned int length) {
  String topicStr = String(topic);
  String message = "";
  for (unsigned int i = 0; i < length; i++) {
    message += (char)payload[i];
  }
  message.trim();

  if (topicStr == String(topic_telemetry)) {
    JsonDocument simDoc;
    if (deserializeJson(simDoc, message) == DeserializationError::Ok) {
      if (simDoc["source_sim"] == true) {
        remote_override = true;
        baseline_hw_weight = -1.0;
        baseline_hw_temp = -999.0;
        baseline_hw_hum = -999.0;

        if (!simDoc["weight_kg"].isNull()) remote_weight_kg = simDoc["weight_kg"].as<float>();
        if (!simDoc["temperature"].isNull()) remote_temp = simDoc["temperature"].as<float>();
        if (!simDoc["humidity"].isNull()) remote_hum = simDoc["humidity"].as<float>();

        for (int i = 0; i < numReadings; i++) readings[i] = remote_weight_kg;
        total = remote_weight_kg * numReadings;
        averageWeight = remote_weight_kg;
        isr_weight_now_g = (int32_t)(remote_weight_kg * 1000.0f);

        bool webTheft = simDoc["theft_alert"] | false;
        if (webTheft && !intr_latched) {
          intr_latched = true;
          intr_reason = simDoc["intr_reason"] | 2;
          intr_time = millis();
          is_muted = false;
          buzzerOn();
          applyLedState(true);
        } else if (!webTheft && intr_latched) {
          clear_intr_alarm();
          buzzerOff();
        }

        Serial.print("[DONG BO WEB] Nhan du lieu tu Web: ");
        Serial.print(remote_weight_kg); Serial.print(" kg | Nhiet: ");
        Serial.print(remote_temp); Serial.print(" C | Am: ");
        Serial.print(remote_hum); Serial.println("%");
      }
    }
    return;
  }

  if (message.startsWith("{")) {
    JsonDocument cmdDoc;
    if (deserializeJson(cmdDoc, message) == DeserializationError::Ok) {
      const char* cmdVal = cmdDoc["command"];
      if (cmdVal) message = String(cmdVal);
    }
  }

  Serial.print("[LENH TU XA] Nhan lenh dieu khien: ");
  Serial.println(message);

  if (message == "OFF_BUZZER" || message == "MUTE_ALARM") {
    buzzerOff();
    is_muted = true;
    clear_intr_alarm();
    Serial.println("-> Da TAT coi bao dong.");
  }
  else if (message == "ON_BUZZER") {
    buzzerOn();
    is_muted = false;
    Serial.println("-> Da BAT coi bao dong.");
  }
  else if (message == "RESET_ALARM" || message == "RESET_ALERT") {
    is_muted = false;
    env_alert_remote = false;
    manual_led_mode = false;
    if (remote_override) {
      if (remote_temp > 40.0) remote_temp = 27.0;
      if (remote_hum > 40.0) remote_hum = 38.0;
    }
    clear_intr_alarm();
    buzzerOff();
    applyLedState(false);
    Serial.println("-> Da DAT LAI (Reset) toan bo canh bao.");
  }
  else if (message == "ENV_ALARM_ON") {
    env_alert_remote = true;
    Serial.println("-> Bat canh bao nhiet do / do am cao.");
  }
  else if (message == "ENV_ALARM_OFF") {
    env_alert_remote = false;
    Serial.println("-> Tat canh bao moi truong.");
  }
  else if (message == "ON_LED") {
    manual_led_mode = true;
    manual_led_state = true;
    digitalWrite(LED_PIN, HIGH);
    Serial.println("-> Da BAT den LED thu cong.");
  }
  else if (message == "OFF_LED") {
    manual_led_mode = true;
    manual_led_state = false;
    digitalWrite(LED_PIN, LOW);
    Serial.println("-> Da TAT den LED thu cong.");
  }
  else if (message == "SET_AUTO") {
    manual_led_mode = false;
    Serial.println("-> Chuyen he thong sang che do TU DONG (AUTO).");
  }
  else if (message == "SET_MANUAL") {
    manual_led_mode = true;
    manual_led_state = (digitalRead(LED_PIN) == HIGH);
    Serial.println("-> Chuyen he thong sang che do THU CONG (MANUAL).");
  }
}

void setup_wifi() {
  Serial.println("\n[MANG] Dang ket noi Wi-Fi...");
  if (USE_WOKWI) {
    WiFi.begin(ssid, password);
    while (WiFi.status() != WL_CONNECTED) {
      delay(500);
      Serial.print(".");
    }
  } else {
    WiFiManager wm;
    if (!wm.autoConnect("ESP32_SmartShelf")) {
      delay(3000);
      ESP.restart();
    }
  }
  Serial.println("\n[MANG] Da ket noi Wi-Fi thanh cong! IP: " + WiFi.localIP().toString());
}

bool reconnect_mqtt() {
  Serial.print("[MQTT] Dang ket noi may chu Broker... ");
  String clientId = "ESP32Shelf-" + String(random(0xffff), HEX);

  if (client.connect(clientId.c_str())) {
    Serial.println("Thanh cong!");
    client.subscribe(topic_command);
    client.subscribe(topic_telemetry);

    reconnectInterval = 2000;
    applyLedState(shelf_alert || intr_latched || env_alert_remote);
    sync_offline_data();
    return true;
  } else {
    Serial.print("That bai, ma loi = ");
    Serial.println(client.state());
    if (reconnectInterval < MAX_RECONNECT_INTERVAL) reconnectInterval *= 2;
    return false;
  }
}

void send_telemetry_json(float temp, float hum, float weight_kg, int stock_qty, bool is_alert) {
  JsonDocument doc;
  doc["device_id"] = "ESP32_SHELF_01";

  static unsigned long packet_id = 0;
  packet_id++;
  doc["packet_id"] = packet_id;

  doc["temperature"] = temp;
  doc["humidity"] = hum;
  doc["weight_kg"] = weight_kg;
  doc["stock_qty"] = stock_qty;
  doc["capacity_weight_kg"] = 5.0;
  doc["sensor_ok"] = true;
  doc["is_alert"] = is_alert;
  doc["theft_alert"] = intr_latched;
  doc["theft_count"] = intr_count;
  doc["intr_reason"] = (int)intr_reason;
  doc["isr_latency_us"] = (uint32_t)isr_latency_us;

  doc["uptime_s"] = millis() / 1000;
  doc["wifi_rssi"] = WiFi.RSSI();
  doc["led_status"] = digitalRead(LED_PIN);
  doc["buzzer_status"] = (bool)buzzer_state;

  char buffer[512];
  serializeJson(doc, buffer);

  if (network_ok()) {
    client.publish(topic_telemetry, buffer);
    Serial.print("-> [GUI DU LIEU] Goi #");
    Serial.print(packet_id);
    Serial.print(" | Den: ");
    Serial.print(digitalRead(LED_PIN) ? "BAT" : "TAT");
    Serial.print(" | Coi: ");
    Serial.println(buzzer_state ? "KEU" : "TAT");
  } else {
    save_data_offline(String(buffer));
  }
}

void setup() {
  Serial.begin(115200);
  LittleFS.begin(true);

  dht.begin();
  scale.begin(HX711_DT, HX711_SCK);
  scale.set_scale(420.0);

  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  digitalWrite(BUZZER_PIN, LOW);

  for (int i = 0; i < numReadings; i++) readings[i] = 0;

  pinMode(THEFT_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(THEFT_PIN), onTheftISR, FALLING);
  setupAlarmTimer();

  Serial.println("==========================================");
  Serial.println("HE THONG KE HANG THONG MINH DA KHOI DONG");
  Serial.println("Meo: Go 'o' vao o nhap ben duoi de gia lap mat mang.");
  Serial.println("==========================================");
  setup_wifi();
  client.setServer(mqtt_server, mqtt_port);
  client.setCallback(callback);
  client.setBufferSize(512);
}

void loop() {
  unsigned long currentMillis = millis();

  if (intr_flag) {
    intr_flag = false;
    intr_latched = true;
    intr_time = currentMillis;
    intr_count++;
    is_muted = false;

    Serial.print(intr_reason == 1 ? "[CANH BAO KHAN] Cam bien chong trom bi tac dong! "
                                  : "[CANH BAO KHAN] Khoi luong giam dot ngot (>400g)! ");
    Serial.print("Phan ung trong ");
    Serial.print((uint32_t)isr_latency_us);
    Serial.println(" micro-giay.");

    send_telemetry_json(last_temp, last_hum, averageWeight, last_stock, true);
  }

  if (intr_latched && (currentMillis - intr_time > INTR_HOLD_MS)) {
    clear_intr_alarm();
    Serial.println("[THONG BAO] Het 5 giay giu coi, tu dong tat bao dong ngat.");
  }

  while (Serial.available()) {
    char c = Serial.read();
    if (c == 'o' || c == 'O') {
      simulate_offline = !simulate_offline;
      if (simulate_offline) {
        Serial.println("\n[GIA LAP] BAT che do mat mang (du lieu luu vao bo nho may).");
        client.disconnect();
      } else {
        Serial.println("\n[GIA LAP] TAT che do mat mang (dang ket noi lai...).");
        lastReconnectAttempt = 0;
        reconnectInterval = 2000;
      }
    }
  }

  if (!network_ok()) {
    if (currentMillis - lastBlinkTime > 250) {
      lastBlinkTime = currentMillis;
      errorLedState = !errorLedState;
      if (!shelf_alert && !intr_latched && !manual_led_mode) {
        digitalWrite(LED_PIN, errorLedState);
      }
    }
    if (!simulate_offline && currentMillis - lastReconnectAttempt > reconnectInterval) {
      lastReconnectAttempt = currentMillis;
      if (WiFi.status() != WL_CONNECTED) {
        WiFi.disconnect();
        WiFi.begin(ssid, password);
      } else if (!client.connected()) {
        reconnect_mqtt();
      }
    }
  } else {
    client.loop();
  }

  if (currentMillis - lastFastSample >= FAST_SAMPLE_MS) {
    lastFastSample = currentMillis;

    float hwWeight = scale.get_units(1);
    if (hwWeight < 0) hwWeight = 0;

    if (remote_override) {
      if (baseline_hw_weight < 0) {
        baseline_hw_weight = hwWeight;
      } else if (fabs(hwWeight - baseline_hw_weight) > 0.15) {
        remote_override = false;
        Serial.println("[WOKWI] Ban vua keo thanh can tren Wokwi -> Chuyen sang du lieu Wokwi.");
      }
    }

    float activeWeight = remote_override ? remote_weight_kg : hwWeight;
    isr_weight_now_g = (int32_t)(activeWeight * 1000.0f);

    total = total - readings[readIndex];
    readings[readIndex] = activeWeight;
    total = total + readings[readIndex];
    readIndex = (readIndex + 1) % numReadings;
    averageWeight = total / numReadings;
  }

  if (currentMillis - lastSensorRead >= SENSOR_INTERVAL) {
    lastSensorRead = currentMillis;

    float hwH = dht.readHumidity();
    float hwT = dht.readTemperature();

    if (remote_override && !isnan(hwT) && !isnan(hwH)) {
      if (baseline_hw_temp < -100) {
        baseline_hw_temp = hwT;
        baseline_hw_hum = hwH;
      } else if (fabs(hwT - baseline_hw_temp) > 1.0 || fabs(hwH - baseline_hw_hum) > 2.0) {
        remote_override = false;
        Serial.println("[WOKWI] Ban vua chinh nhiet/am tren Wokwi -> Chuyen sang du lieu Wokwi.");
      }
    }

    float t = remote_override ? remote_temp : (isnan(hwT) ? last_temp : hwT);
    float h = remote_override ? remote_hum : (isnan(hwH) ? last_hum : hwH);

    int stockQty = round(averageWeight / WEIGHT_PER_ITEM);
    last_temp = t;
    last_hum = h;
    last_stock = stockQty;

    bool isAlert = false;
    String status_msg = "";
    bool envAlert = (t > 40.0) || (h > 40.0) || env_alert_remote;

    if (intr_latched) {
      status_msg = (intr_reason == 1) ? "BAO DONG CHONG TROM" : "CANH BAO GIAM HANG DOT NGOT";
      applyLedState(true);
      if (!is_muted) buzzerOn();
      isAlert = true;
    }
    else if (envAlert) {
      status_msg = "CANH BAO NHIET DO / DO AM CAO (>40)";
      applyLedState(true);
      if (!is_muted) buzzerOn();
      isAlert = true;
    }
    else if (stockQty == 0) {
      status_msg = "HET HANG TREN KE (0%)";
      applyLedState(true);
      if (!is_muted) buzzerOn();
      isAlert = true;
    }
    else if (stockQty > 0 && stockQty <= 7) {
      status_msg = "SAP HET HANG (<15%)";
      applyLedState(true);
      buzzerOff();
      isAlert = true;
      is_muted = false;
    }
    else {
      status_msg = "BINH THUONG";
      applyLedState(false);
      buzzerOff();
      isAlert = false;
      is_muted = false;
    }

    shelf_alert = isAlert;

    if (!intr_active) {
      isr_weight_ref_g = (int32_t)(averageWeight * 1000.0f);
    }

    Serial.println("------------------------------------------");
    Serial.print("Trang thai ke : "); Serial.println(status_msg);
    Serial.print("Nhiet do      : "); Serial.print(t, 1); Serial.println(" C");
    Serial.print("Do am         : "); Serial.print(h, 0); Serial.println(" %");
    Serial.print("Khoi luong    : "); Serial.print(averageWeight, 2); Serial.println(" kg");
    Serial.print("Ton kho       : "); Serial.print(stockQty); Serial.println(" san pham");

    send_telemetry_json(t, h, averageWeight, stockQty, isAlert);
  }
}