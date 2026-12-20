/*
 * ЭКГ-регистратор: ESP32 + AD8232 -> CSV на microSD -> загрузка в SA-EKG (ветка dev1) по Wi-Fi
 *
 * Как это работает:
 *  - sampler: читает АЦП ровно раз в 4 мс (250 Гц), переводит в микровольты и кладёт отсчёты в очередь;
 *  - writer:  после синхронизации времени по NTP пишет очередь на SD в формате сервера,
 *             раз в FILE_ROTATE_MS закрывает файл и начинает новый;
 *  - upload:  входит как пациент, первый файл сеанса отправляет новой записью (POST /api/v1/ecg-records),
 *             следующие дописывает к ней (POST /api/v1/ecg-records/{id}/append). Отправленные файлы
 *             переносятся в /ecg/sent, отклонённые проверкой CSV - в /ecg/bad. Без Wi-Fi файлы копятся
 *             на карте и уходят позже по порядку.
 *
 * Формат CSV (проверки сервера, CsvValidator):
 *   value,timestamp,errors
 *   -123,2026-11-23 15:37:00.004,NoError
 *   value     - микровольты, целое от -5000 до 5000
 *   timestamp - местное время yyyy-MM-dd HH:mm:ss.fff, шаг 4 мс
 *   errors    - Error, если электрод отошёл или сигнал упёрся в предел; иначе NoError
 *   Файл: UTF-8 без BOM, без пустых строк, длительность от 10 с, непригодных данных не более 30 %.
 *
 * Анализ запускает врач в веб-интерфейсе: после каждой дозагрузки запись возвращается в статус Uploaded.
 */

#include <Arduino.h>
#include <algorithm>
#include <WiFi.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <SD.h>
#include <time.h>
#include <sys/time.h>
#include <Preferences.h>

// ======================= НАСТРОЙКИ =======================
const char* WIFI_SSID        = "YOUR_SSID";
const char* WIFI_PASS        = "YOUR_PASSWORD";
const char* SERVER_BASE      = "http://192.168.1.50:8080";               // API напрямую; через nginx - :4200
const char* PATIENT_EMAIL    = "patient@saekg.local";                    // учётная запись пациента
const char* PATIENT_PASSWORD = "Password1";
const char* DEVICE_ID        = "44444444-4444-4444-8444-444444444444";   // Guid устройства из раздела «Устройства»

const int PIN_ECG      = 34;  // OUTPUT AD8232 (АЦП1, работает вместе с Wi-Fi)
const int PIN_LO_PLUS  = 32;
const int PIN_LO_MINUS = 33;
const int PIN_SD_CS    = 5;   // SCK=18, MISO=19, MOSI=23 (VSPI по умолчанию)

const uint32_t SAMPLE_MS        = 4;        // сервер требует медианный шаг ровно 4 мс
const float    ECG_GAIN         = 1100.0f;  // полное усиление модуля AD8232 (плата SparkFun)
const int      VALUE_LIMIT_UV   = 5000;     // допустимый диапазон value на сервере
const uint32_t FILE_ROTATE_MS   = 300000;   // длина одного файла, 5 минут
const uint32_t FLUSH_PERIOD_MS  = 1000;     // как часто сбрасывать буфер на карту
const uint32_t UPLOAD_PERIOD_MS = 15000;    // как часто проверять, есть ли что отправлять
const uint32_t TOKEN_TTL_MS     = 13UL * 60 * 1000;  // access-токен сервера живёт 15 минут
const bool     DELETE_AFTER_UPLOAD = false; // true - удалять, false - переносить в /ecg/sent

const char* TZ_INFO  = "<+03>-3";  // часовой пояс меток времени (поменяй под себя)
const char* BOUNDARY = "----saekgEcgBoundary7d1f";
// =========================================================

static_assert(configTICK_RATE_HZ == 1000, "нужен тик FreeRTOS 1 мс");

struct Sample {
  uint32_t seq;
  int16_t  uv;
  uint8_t  err;
};

enum class UploadResult { Ok, Retry, Rejected };

static QueueHandle_t     g_q;
static SemaphoreHandle_t g_sd;          // SD-карта не потокобезопасна, все обращения под мьютексом
static volatile uint32_t g_dropped = 0;
static String            g_curPath;     // текущий пишущийся файл (читать только под мьютексом)
static uint32_t          g_bootNo = 0;
static String            g_token;
static uint32_t          g_tokenAt = 0;

struct SdLock {
  SdLock()  { xSemaphoreTake(g_sd, portMAX_DELAY); }
  ~SdLock() { xSemaphoreGive(g_sd); }
};

// ---------- Тело multipart/form-data: заголовок части + файл с SD + завершение ----------
class MultipartStream : public Stream {
 public:
  MultipartStream(const String& head, File& f, size_t fileSize, const String& tail)
      : _head(head), _f(f), _size(fileSize), _tail(tail) {}

  size_t total() const { return _head.length() + _size + _tail.length(); }

  int available() override { return (int)(total() - _pos); }
  int peek() override      { return -1; }
  int read() override {
    char c;
    return readBytes(&c, 1) == 1 ? (uint8_t)c : -1;
  }
  size_t readBytes(char* buf, size_t len) override {
    size_t done = 0;
    const size_t headEnd = _head.length();
    const size_t fileEnd = headEnd + _size;
    while (done < len && _pos < total()) {
      if (_pos < headEnd) {
        size_t k = std::min(len - done, headEnd - _pos);
        memcpy(buf + done, _head.c_str() + _pos, k);
        done += k; _pos += k;
      } else if (_pos < fileEnd) {
        size_t k = std::min(len - done, fileEnd - _pos);
        size_t r;
        { SdLock l; r = _f.read((uint8_t*)buf + done, k); }
        if (r == 0) break;
        done += r; _pos += r;
      } else {
        size_t off = _pos - fileEnd;
        size_t k = std::min(len - done, _tail.length() - off);
        memcpy(buf + done, _tail.c_str() + off, k);
        done += k; _pos += k;
      }
    }
    return done;
  }
  size_t write(uint8_t) override { return 0; }
  void flush() override {}

 private:
  const String& _head;
  File&         _f;
  size_t        _size;
  const String& _tail;
  size_t        _pos = 0;
};

// ---------- Время ----------
static bool timeSynced() { return time(nullptr) > 1700000000; }

static int64_t nowEpochMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

// ---------- Имя нового файла: номер загрузки и номер файла, чтобы сортировка совпадала с порядком записи ----------
static String makeFileName(uint32_t idx) {
  char buf[48];
  snprintf(buf, sizeof(buf), "/ecg/ecg_b%05lu_%05lu.csv", (unsigned long)g_bootNo, (unsigned long)idx);
  return String(buf);
}

static uint32_t bootOf(const String& name) { return (uint32_t)name.substring(5, 10).toInt(); }

// ---------- Задача: опрос АЦП ----------
static void samplerTask(void*) {
  const TickType_t period = pdMS_TO_TICKS(SAMPLE_MS);
  TickType_t last = xTaskGetTickCount();
  uint32_t seq = 0;
  float baseline = -1.0f;
  for (;;) {
    vTaskDelayUntil(&last, period);
    Sample s;
    s.seq = seq++;
    bool off = digitalRead(PIN_LO_PLUS) || digitalRead(PIN_LO_MINUS);
    int mv = analogReadMilliVolts(PIN_ECG);
    if (baseline < 0) baseline = mv;
    baseline += (mv - baseline) / 512.0f;                        // дрейф изолинии, ~2 с
    long uv = lroundf((mv - baseline) * 1000.0f / ECG_GAIN);    // мВ на выходе -> мкВ на электродах
    bool clipped = mv < 50 || mv > 3050 || uv < -VALUE_LIMIT_UV || uv > VALUE_LIMIT_UV;
    s.err = (off || clipped) ? 1 : 0;
    s.uv  = s.err ? 0 : (int16_t)uv;
    if (xQueueSend(g_q, &s, 0) != pdTRUE) g_dropped++;           // пропуск станет разрывом по timestamp
  }
}

// ---------- Задача: запись на SD ----------
static void writerTask(void*) {
  File     f;
  char     buf[4096];
  size_t   n = 0;
  uint32_t openedAt = 0, lastFlush = 0, lastTry = 0, lastWait = 0, fileIdx = 0;
  int64_t  anchorMs = -1;   // время (мс от эпохи) отсчёта с seq = 0

  auto writeOut = [&]() {
    if (f && n > 0) {
      SdLock l;
      f.write((const uint8_t*)buf, n);
    }
    n = 0;
  };

  for (;;) {
    Sample s;
    bool got = xQueueReceive(g_q, &s, pdMS_TO_TICKS(200)) == pdTRUE;

    if (anchorMs < 0) {
      if (got && timeSynced()) {
        anchorMs = nowEpochMs() - (int64_t)s.seq * SAMPLE_MS;
        Serial.println("[TIME] время получено, запись начата");
      } else {
        if (millis() - lastWait > 5000) {
          lastWait = millis();
          Serial.println("[TIME] ждём NTP, без точного времени сервер не примет файл");
        }
        continue;
      }
    }

    if (!f && millis() - lastTry > 2000) {   // открыть новый файл
      lastTry = millis();
      String path = makeFileName(++fileIdx);
      SdLock l;
      f = SD.open(path, FILE_WRITE);
      if (f) {
        f.print("value,timestamp,errors\n");
        g_curPath = path;
        openedAt = lastFlush = millis();
        Serial.printf("[SD] новый файл %s\n", path.c_str());
      } else {
        Serial.println("[SD] не удалось открыть файл");
      }
    }

    if (got && f) {
      int64_t ms = anchorMs + (int64_t)s.seq * SAMPLE_MS;
      time_t sec = (time_t)(ms / 1000);
      struct tm tm;
      localtime_r(&sec, &tm);
      n += snprintf(buf + n, sizeof(buf) - n, "%d,%04d-%02d-%02d %02d:%02d:%02d.%03d,%s\n",
                    s.uv, tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday,
                    tm.tm_hour, tm.tm_min, tm.tm_sec, (int)(ms % 1000),
                    s.err ? "Error" : "NoError");
      if (n > sizeof(buf) - 64) writeOut();
    }

    if (f && millis() - lastFlush >= FLUSH_PERIOD_MS) {
      writeOut();
      SdLock l;
      f.flush();
      lastFlush = millis();
    }

    if (f && millis() - openedAt >= FILE_ROTATE_MS) {   // закрыть файл, он станет доступен для отправки
      writeOut();
      SdLock l;
      f.close();
      g_curPath = "";
      Serial.printf("[SD] файл закрыт, потеряно отсчётов: %lu\n", (unsigned long)g_dropped);
    }
  }
}

// ---------- Самые ранние файлы, готовые к отправке, по возрастанию имени ----------
static int listPending(String* out, int maxN) {
  SdLock l;
  int n = 0;
  File dir = SD.open("/ecg");
  if (!dir) return 0;
  for (;;) {
    File e = dir.openNextFile();
    if (!e) break;
    if (!e.isDirectory()) {
      String nm = e.name();
      nm = nm.substring(nm.lastIndexOf('/') + 1);
      String p = "/ecg/" + nm;
      if (nm.startsWith("ecg_b") && nm.endsWith(".csv") && p != g_curPath) {
        int pos = n;
        while (pos > 0 && out[pos - 1] > p) pos--;
        if (pos < maxN) {
          int lastIdx = n < maxN ? n : maxN - 1;
          for (int i = lastIdx; i > pos; i--) out[i] = out[i - 1];
          out[pos] = p;
          if (n < maxN) n++;
        }
      }
    }
    e.close();
  }
  dir.close();
  return n;
}

// ---------- JSON: строковое поле верхнего уровня ----------
static String jsonString(const String& json, const char* key) {
  String k = String("\"") + key + "\":\"";
  int i = json.indexOf(k);
  if (i < 0) return "";
  i += k.length();
  int j = json.indexOf('"', i);
  return j < 0 ? "" : json.substring(i, j);
}

// ---------- Вход пациента ----------
static bool login() {
  WiFiClient client;
  HTTPClient http;
  http.begin(client, String(SERVER_BASE) + "/api/v1/auth/login");
  http.setTimeout(15000);
  http.addHeader("Content-Type", "application/json");
  String body = String("{\"email\":\"") + PATIENT_EMAIL + "\",\"password\":\"" + PATIENT_PASSWORD + "\"}";
  int code = http.POST(body);
  String resp = code > 0 ? http.getString() : "";
  http.end();
  g_token = code == 200 ? jsonString(resp, "accessToken") : "";
  g_tokenAt = millis();
  Serial.printf("[AUTH] вход -> HTTP %d\n", code);
  return g_token.length() > 0;
}

static bool ensureToken() {
  if (g_token.length() > 0 && millis() - g_tokenAt < TOKEN_TTL_MS) return true;
  return login();
}

// ---------- Запись сеанса на сервере: одна запись на одну загрузку устройства ----------
static String recordFor(uint32_t boot) {
  Preferences p;
  p.begin("ecg", true);
  String id = p.getUInt("rb", 0) == boot ? p.getString("rid", "") : "";
  p.end();
  return id;
}

static void saveRecord(uint32_t boot, const String& id) {
  Preferences p;
  p.begin("ecg", false);
  p.putUInt("rb", boot);
  p.putString("rid", id);
  p.end();
}

// ---------- Один POST: новая запись (с deviceId) или дозагрузка в существующую ----------
static int postCsv(const String& path, const String& name, const String& recordId, String& resp) {
  File f;
  size_t size;
  {
    SdLock l;
    f = SD.open(path, FILE_READ);
    if (!f) return -1;
    size = f.size();
  }

  String head;
  if (recordId.length() == 0) {
    head += String("--") + BOUNDARY + "\r\n";
    head += "Content-Disposition: form-data; name=\"deviceId\"\r\n\r\n";
    head += String(DEVICE_ID) + "\r\n";
  }
  head += String("--") + BOUNDARY + "\r\n";
  head += "Content-Disposition: form-data; name=\"file\"; filename=\"" + name + "\"\r\n";
  head += "Content-Type: text/csv\r\n\r\n";
  String tail = String("\r\n--") + BOUNDARY + "--\r\n";
  MultipartStream body(head, f, size, tail);

  String url = String(SERVER_BASE) + "/api/v1/ecg-records";
  if (recordId.length() > 0) url += "/" + recordId + "/append";

  WiFiClient client;             // для HTTPS: WiFiClientSecure + setCACert()/setInsecure()
  HTTPClient http;
  http.begin(client, url);
  http.setTimeout(60000);        // дозагрузка длинной записи на сервере занимает несколько секунд
  http.addHeader("Content-Type", String("multipart/form-data; boundary=") + BOUNDARY);
  http.addHeader("Authorization", "Bearer " + g_token);
  int code = http.sendRequest("POST", &body, body.total());
  resp = code > 0 ? http.getString() : "";
  http.end();

  SdLock l;
  f.close();
  return code;
}

static void archive(const String& path, const String& name, const char* dir) {
  SdLock l;
  if (DELETE_AFTER_UPLOAD && strcmp(dir, "/ecg/sent") == 0) SD.remove(path);
  else                                                      SD.rename(path, String(dir) + "/" + name);
}

// ---------- Отправка одного файла ----------
static UploadResult uploadFile(const String& path) {
  String name = path.substring(path.lastIndexOf('/') + 1);
  {
    SdLock l;
    File f = SD.open(path, FILE_READ);
    if (!f) return UploadResult::Retry;
    size_t size = f.size();
    f.close();
    if (size <= 64) {            // только заголовок, смысла нет
      SD.remove(path);
      return UploadResult::Ok;
    }
  }

  if (!ensureToken()) return UploadResult::Retry;

  uint32_t boot = bootOf(name);
  String recordId = recordFor(boot);
  String resp;
  int code = postCsv(path, name, recordId, resp);

  if (code == 401) {
    if (!login()) return UploadResult::Retry;
    code = postCsv(path, name, recordId, resp);
  }

  bool ok = code >= 200 && code < 300;
  bool clientError = code >= 400 && code < 500 && code != 401 && code != 429;
  if (!ok && clientError && recordId.length() > 0) {   // запись удалена, длиннее 24 ч или >30 % брака - начинаем новую
    Serial.printf("[UP] дозагрузка отклонена (HTTP %d): %s\n", code, resp.c_str());
    recordId = "";
    code = postCsv(path, name, recordId, resp);
    ok = code >= 200 && code < 300;
  }

  Serial.printf("[UP] %s -> HTTP %d\n", name.c_str(), code);

  if (ok) {
    if (recordId.length() == 0) {
      recordId = jsonString(resp, "recordId");
      saveRecord(boot, recordId);
      Serial.printf("[UP] новая запись %s\n", recordId.c_str());
    }
    archive(path, name, "/ecg/sent");
    return UploadResult::Ok;
  }

  if (resp.indexOf("CSV_CHECK_FAILED") >= 0) {   // файл не пройдёт проверку и при повторе
    Serial.printf("[UP] файл отклонён: %s\n", resp.c_str());
    archive(path, name, "/ecg/bad");
    return UploadResult::Rejected;
  }

  if (resp.length() > 0) Serial.printf("[UP] ответ сервера: %s\n", resp.c_str());
  return UploadResult::Retry;
}

// ---------- Задача: отправка на сервер ----------
static void uploadTask(void*) {
  uint32_t lastReconnect = 0;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(UPLOAD_PERIOD_MS));
    if (WiFi.status() != WL_CONNECTED) {
      if (millis() - lastReconnect > 30000) {
        lastReconnect = millis();
        WiFi.reconnect();
      }
      continue;
    }
    String list[8];
    int n = listPending(list, 8);
    for (int i = 0; i < n; i++) {
      if (WiFi.status() != WL_CONNECTED) break;
      if (uploadFile(list[i]) == UploadResult::Retry) break;   // сервер недоступен - повторим в следующий раз
    }
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);

  pinMode(PIN_LO_PLUS, INPUT);
  pinMode(PIN_LO_MINUS, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_ECG, ADC_11db);

  g_sd = xSemaphoreCreateMutex();
  g_q  = xQueueCreate(1500, sizeof(Sample));   // ~6 секунд запаса при 250 Гц

  Preferences p;
  p.begin("ecg", false);
  g_bootNo = p.getUInt("boot", 0) + 1;
  p.putUInt("boot", g_bootNo);
  p.end();

  while (!SD.begin(PIN_SD_CS, SPI, 20000000, "/sd", 8)) {
    Serial.println("[SD] карта не найдена, повтор через 2 с");
    delay(2000);
  }
  SD.mkdir("/ecg");
  SD.mkdir("/ecg/sent");
  SD.mkdir("/ecg/bad");

  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  configTzTime(TZ_INFO, "pool.ntp.org", "time.google.com");   // синхронизируется, когда появится сеть

  xTaskCreatePinnedToCore(writerTask,  "writer",  8192, nullptr, 2, nullptr, 1);
  xTaskCreatePinnedToCore(samplerTask, "sampler", 3072, nullptr, 3, nullptr, 1);
  xTaskCreatePinnedToCore(uploadTask,  "upload",  8192, nullptr, 1, nullptr, 0);
}

void loop() {
  vTaskDelay(pdMS_TO_TICKS(1000));
}
