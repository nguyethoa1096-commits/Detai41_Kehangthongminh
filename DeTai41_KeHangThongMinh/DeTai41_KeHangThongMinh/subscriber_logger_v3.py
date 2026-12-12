import json
import time
import sqlite3
import threading
import requests
import paho.mqtt.client as mqtt

# --- CAU HINH DONG BO VOI WOKWI ESP32, DASHBOARD SV3 VA TELEGRAM BOT ---
MQTT_BROKER = "broker.hivemq.com"
MQTT_PORT = 1883
TOPIC_TELEMETRY = "smart-shelf/telemetry"   # Nhan du lieu cam bien tu ESP32
TOPIC_DOWNLINK = "smart-shelf/command"      # Gui lenh dieu khien xuong ESP32
TOPIC_ACK = "smart-shelf/ack"               # Gui bien nhan dong bo du lieu offline
TOPIC_EVENTS = "smart-shelf/events"         # Gui su kien canh bao sang Dashboard SV3
TOPIC_STATUS = "smart-shelf/status"         # Gui trang thai online/offline sang SV3

# Token BotFather va Chat ID cua Admin
BOT_TOKEN = "8808023176:AAE_Ax2Fa_n0lQ89OJ8_FCZ_FD-Yizwg-w4"
CHAT_ID = "8727211121"

# Nguong canh bao moi truong (Nhiet do > 40 do C hoac Do am > 40%)
TEMP_LIMIT = 40.0
HUM_LIMIT = 40.0

# --- KHOI TAO CO SO DU LIEU SQLITE (Sensor_Data & Alert_Logs) ---
conn = sqlite3.connect("smart_shelf.db", check_same_thread=False)
cursor = conn.cursor()
db_lock = threading.RLock()  # Khoa luong tranh xung dot khi ghi SQLite tu nhieu ham

# Bang luu lich su do dac cam bien
cursor.execute("""
CREATE TABLE IF NOT EXISTS Sensor_Data (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp_ms INTEGER,
    device_id TEXT,
    packet_id INTEGER UNIQUE,
    weight_kg REAL,
    stock_qty INTEGER,
    temperature REAL,
    humidity REAL,
    capacity_weight_kg REAL DEFAULT 5.0
)
""")

# Bang luu nhat ky su kien va canh bao
cursor.execute("""
CREATE TABLE IF NOT EXISTS Alert_Logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp_ms INTEGER,
    device_id TEXT,
    kind TEXT,
    detail TEXT,
    acknowledged INTEGER DEFAULT 0
)
""")
conn.commit()
# ---------------------------------------------------------------

# --- BIEN THEO DOI WATCHDOG, GOI TIN VA TRANG THAI CANH BAO ---
last_hb = time.time()       # Thoi diem nhan ban tin gan nhat
WATCHDOG_SEC = 30           # Qua 30 giay khong co tin se bao Offline
last_tg_sent = 0            # Chong gui tin nhan Telegram qua day (cach nhau toi thieu 5s)
last_upd_id = 0             # Luu ID tin nhan Telegram cuoi cung da doc
last_pkt_id = None          # Luu packet_id truoc do de tinh ty le mat goi
last_boot_id = None         # Luu phien khoi dong cua ESP32 tranh reset nham bo dem mat goi
rx_count = 0                # Tong so goi tin nhan thanh cong
lost_count = 0              # Tong so goi tin bi mat

# Bien theo doi canh bao leo thang khi het hang qua lau
oos_start = None
escalated = False
oos_acked = False
ESCALATION_SEC = 300        # Sau 300s (5 phut) het hang chua xu ly se gui canh bao muc 2

# Co trang thai giup khong gui lap thong bao khi su co dang dien ra lien tuc
sv3_banner_on = True
env_alarm_on = False
env_tg_sent = False
hx_fault_on = False
low_stock_sent = False
theft_sent = False
# -------------------------------------------------------------


# Ghi su kien vao SQLite va day sang topic smart-shelf/events cho Dashboard SV3
def push_sv3_event(client, kind, detail, actor="System", source="Middleware"):
    ts_ms = int(time.time() * 1000)
    with db_lock:
        cursor.execute(
            "INSERT INTO Alert_Logs (timestamp_ms, device_id, kind, detail) VALUES (?, ?, ?, ?)",
            (ts_ms, "ESP32_SHELF_01", kind, detail)
        )
        conn.commit()
    client.publish(TOPIC_EVENTS, json.dumps({
        "device_id": "ESP32_SHELF_01",
        "kind": kind,
        "detail": detail,
        "actor": actor,
        "source": source
    }))


# Gui bien nhan ACK khi ESP32 dong bo du lieu luu tam (offline_sync) tu bo nho LittleFS
def send_ack_receipt(client, data):
    if data.get("offline_sync") is not True:
        return
    pkt_id = data.get("packet_id")
    boot_id = data.get("boot_id")
    if isinstance(pkt_id, int) and not isinstance(pkt_id, bool) and isinstance(boot_id, str) and boot_id:
        client.publish(TOPIC_ACK, json.dumps({
            "type": "telemetry_received",
            "device_id": data.get("device_id", "ESP32_SHELF_01"),
            "boot_id": boot_id,
            "packet_id": pkt_id,
            "status": "processed"
        }))


# Gui tin nhan canh bao kem 2 nut bam tuong tac toi Telegram
def send_tg(msg_text, with_btn=True, chat_id=CHAT_ID):
    global last_tg_sent
    if with_btn and (time.time() - last_tg_sent < 5):
        return False

    url = f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage"
    body = {
        "chat_id": chat_id,
        "text": msg_text,
        "parse_mode": "Markdown"
    }
    if with_btn:
        body["reply_markup"] = {
            "inline_keyboard": [
                [
                    {"text": "Tắt còi báo động", "callback_data": "OFF_BUZZER"},
                    {"text": "Xóa cảnh báo (Reset)", "callback_data": "RESET_ALARM"}
                ]
            ]
        }
    try:
        r = requests.post(url, json=body, timeout=5)
        if r.status_code == 200:
            print("[TELEGRAM] Đã gửi thông báo về điện thoại thành công.")
            if with_btn:
                last_tg_sent = time.time()
        else:
            print(f"[TELEGRAM] Gửi tin thất bại (Mã lỗi HTTP {r.status_code}).")
        return r.status_code == 200
    except Exception as err:
        print(f"[TELEGRAM LỖI] Không thể kết nối máy chủ Telegram: {err}")
        return False


# Tong hop du lieu tu SQLite va xuat bao cao cuoi ngay khi Admin go lenh /report
def send_report(chat_id):
    with db_lock:
        cursor.execute("SELECT COUNT(*), AVG(temperature), AVG(humidity), MIN(stock_qty) FROM Sensor_Data")
        row = cursor.fetchone()
        cursor.execute("SELECT COUNT(*) FROM Alert_Logs")
        alert_total = cursor.fetchone()[0]

    total = rx_count + lost_count
    loss_pct = (lost_count / total * 100) if total > 0 else 0.0

    text = (
        f"*BÁO CÁO TỔNG KẾT HỆ THỐNG KỆ HÀNG*\n"
        f"- Tổng bản tin đã lưu CSDL: `{row[0]}` gói\n"
        f"- Tỷ lệ mất gói tin: `{loss_pct:.2f}%` ({lost_count}/{total})\n"
        f"- Nhiệt độ / Độ ẩm trung bình: `{row[1] or 0:.1f}°C` / `{row[2] or 0:.1f}%`\n"
        f"- Mức tồn kho thấp nhất ghi nhận: `{row[3] if row[3] is not None else 0} sản phẩm`\n"
        f"- Tổng số lần phát sinh cảnh báo: `{alert_total}` lần"
    )
    send_tg(text, with_btn=False, chat_id=chat_id)


# Kiem tra thao tac bam nut tren Telegram, phan quyen Admin/User va xu ly lenh /report
def poll_telegram(client):
    global last_upd_id, oos_start, escalated, oos_acked
    global sv3_banner_on, env_alarm_on, env_tg_sent
    global low_stock_sent, theft_sent

    url = f"https://api.telegram.org/bot{BOT_TOKEN}/getUpdates?offset={last_upd_id + 1}&timeout=1"
    try:
        res = requests.get(url, timeout=2).json()
        if not res.get("ok"):
            return

        for item in res.get("result", []):
            last_upd_id = item.get("update_id", last_upd_id)

            # Xu ly lenh van ban /report
            if "message" in item and "text" in item["message"]:
                uid = str(item["message"]["chat"]["id"])
                if item["message"]["text"].strip() == "/report":
                    print("[TELEGRAM] Nhận yêu cầu xuất báo cáo (/report) từ người dùng.")
                    send_report(uid)

            # Xu ly su kien bam nut Inline Keyboard
            if "callback_query" in item:
                cb = item["callback_query"]
                uid = str(cb["from"]["id"])
                uname = cb["from"].get("first_name", "Người dùng")
                cmd = cb["data"]

                # Chan nguoi dung khong phai Admin
                if uid != str(CHAT_ID):
                    print(f"[BẢO MẬT] Từ chối lệnh '{cmd}' từ tài khoản lạ: {uname} (ID: {uid})")
                    send_tg(
                        f"*TỪ CHỐI TRUY CẬP:* Tài khoản `{uname}` không có quyền thực hiện lệnh `{cmd}`.",
                        with_btn=False,
                        chat_id=cb["message"]["chat"]["id"]
                    )
                else:
                    ten_lenh = "Tắt còi báo động" if cmd == "OFF_BUZZER" else "Đặt lại trạng thái cảnh báo"
                    print(f"[TELEGRAM] Quản trị viên đã bấm nút: {ten_lenh} ({cmd})")
                    client.publish(TOPIC_DOWNLINK, cmd)

                    if cmd == "OFF_BUZZER":
                        push_sv3_event(client, "MUTE", "Quản trị viên đã tắt còi từ Telegram", actor="Admin", source="Telegram")
                    elif cmd in ("RESET_ALARM", "RESET_ALERT"):
                        oos_start = None
                        escalated = False
                        oos_acked = True
                        sv3_banner_on = False
                        env_alarm_on = False
                        env_tg_sent = False
                        low_stock_sent = False
                        theft_sent = False
                        with db_lock:
                            cursor.execute("UPDATE Alert_Logs SET acknowledged = 1 WHERE acknowledged = 0")
                            conn.commit()
                        push_sv3_event(client, "ANOMALY_CLEARED", "Quản trị viên đã xóa cảnh báo từ Telegram", actor="Admin", source="Telegram")

                    send_tg(f"*XÁC NHẬN:* Đã thực hiện thành công thao tác *{ten_lenh}*.", with_btn=False)
    except Exception:
        pass


# Ham callback xu ly moi ban tin MQTT nhan duoc tu ESP32
def on_message(client, userdata, msg):
    global last_hb, last_pkt_id, last_boot_id, rx_count, lost_count
    global oos_start, escalated, oos_acked
    global sv3_banner_on, env_alarm_on, env_tg_sent
    global hx_fault_on, low_stock_sent, theft_sent

    last_hb = time.time()  # Cap nhat moc thoi gian cho Watchdog
    raw = msg.payload.decode("utf-8", errors="replace")
    now_str = time.strftime("%H:%M:%S %d/%m/%Y", time.localtime())
    now_ms = int(time.time() * 1000)

    # 1. Ghi log tho ra file van ban de doi chieu
    with open("telemetry_log.txt", "a", encoding="utf-8") as f:
        f.write(f"[{now_str}] [{msg.topic}] {raw}\n")

    # 2. Phan tich JSON va kiem tra cac dieu kien canh bao
    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            return

        # Kiem tra tinh hop le cua cam bien can HX711 truoc khi luu DB
        w = data.get("weight_kg")
        qty = data.get("stock_qty")
        if data.get("sensor_ok") is False or not isinstance(w, (int, float)) or w < -0.5 or not isinstance(qty, int) or qty < 0:
            if not hx_fault_on:
                hx_fault_on = True
                print("[CẢNH BÁO LỖI] Cảm biến cân HX711 trả về giá trị bất thường, bỏ qua gói tin.")
                push_sv3_event(client, "SENSOR_FAULT", "Cảm biến HX711 báo số đo không hợp lệ", source="HX711")
                send_tg("*LỖI CẢM BIẾN CÂN:* Số đo HX711 không hợp lệ, hệ thống tạm bỏ qua cập nhật tồn kho.")
            send_ack_receipt(client, data)
            return

        if hx_fault_on:
            hx_fault_on = False
            print("[PHỤC HỒI] Cảm biến cân HX711 đã hoạt động ổn định trở lại.")
            push_sv3_event(client, "SENSOR_RECOVERED", "Cảm biến HX711 đã hoạt động bình thường trở lại", source="HX711")

        # Tinh toan ty le mat goi tin (Packet Loss) dua tren packet_id va boot_id
        pkt_id = data.get("packet_id")
        boot_id = data.get("boot_id", "default")
        loss_pct = 0.0
        if isinstance(pkt_id, int) and not isinstance(pkt_id, bool):
            if last_boot_id == boot_id and last_pkt_id is not None and pkt_id > last_pkt_id + 1:
                diff = pkt_id - last_pkt_id - 1
                lost_count += diff
                print(f"[MẤT GÓI TIN] Phát hiện thiếu {diff} bản tin (Tổng số gói mất: {lost_count})")
            last_boot_id = boot_id
            last_pkt_id = pkt_id
            rx_count += 1
            total = rx_count + lost_count
            loss_pct = (lost_count / total) * 100

        dev_id = data.get("device_id", "ESP32_SHELF_01")
        temp = data.get("temperature", 0)
        hum = data.get("humidity", 0)
        is_alert = data.get("is_alert", False)
        theft = data.get("theft_alert", False)
        reason = data.get("intr_reason", 0)
        lat = data.get("isr_latency_us", 0)
        nguon = "Web Demo" if data.get("source_sim") else "Wokwi ESP32"

        if not theft:
            theft_sent = False

        # 3. Luu du lieu cam bien vao SQLite (bo qua neu trung packet_id)
        with db_lock:
            cursor.execute(
                "INSERT OR IGNORE INTO Sensor_Data (timestamp_ms, device_id, packet_id, weight_kg, stock_qty, temperature, humidity, capacity_weight_kg) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (now_ms, dev_id, pkt_id, w, qty, temp, hum, 5.0)
            )
            conn.commit()

        trang_thai_text = "ĐANG CẢNH BÁO" if (is_alert or theft or temp > TEMP_LIMIT or hum > HUM_LIMIT) else "Bình thường"
        print(
            f"[{now_str}] [{nguon}] Gói #{pkt_id} | Trạng thái: {trang_thai_text} | "
            f"Nhiệt độ: {temp:.1f}°C | Độ ẩm: {hum:.0f}% | "
            f"Cân nặng: {w:.2f} kg ({qty} sp) | Mất gói: {loss_pct:.2f}%"
        )

        # 4. Kiem tra canh bao moi truong (Nhiet do > 40 C hoac Do am > 40%)
        high_t = temp > TEMP_LIMIT
        high_h = hum > HUM_LIMIT
        env_bad = high_t or high_h

        if env_bad:
            sv3_banner_on = True
            notes = []
            if high_t:
                notes.append(f"Nhiệt độ cao: {temp:.1f}°C (ngưỡng 40°C)")
            if high_h:
                notes.append(f"Độ ẩm cao: {hum:.0f}% (ngưỡng 40%)")
            detail_env = " | ".join(notes)

            if not env_alarm_on:
                print(f"[CẢNH BÁO MÔI TRƯỜNG] {detail_env} -> Gửi lệnh bật còi & đèn.")
                client.publish(TOPIC_DOWNLINK, "ENV_ALARM_ON")
                push_sv3_event(client, "ANOMALY", detail_env)
            env_alarm_on = True

            if not env_tg_sent:
                env_tg_sent = send_tg(f"*CẢNH BÁO MÔI TRƯỜNG:* {detail_env} — Hệ thống đã tự động bật đèn và còi báo động.")
        elif env_alarm_on:
            env_alarm_on = False
            env_tg_sent = False
            print("[MÔI TRƯỜNG ỔN ĐỊNH] Nhiệt độ và độ ẩm đã về mức an toàn -> Gửi lệnh tắt báo động.")
            client.publish(TOPIC_DOWNLINK, "ENV_ALARM_OFF")

        # 5. Uu tien xu ly su co ngat phan cung (ISR) va muc ton kho
        if theft:
            if not sv3_banner_on:
                push_sv3_event(client, "ANOMALY", f"Ngắt lý do {reason} - Phản ứng trong {lat} µs")
            sv3_banner_on = True
            if not theft_sent:
                if reason == 1:
                    theft_sent = send_tg(f"*BÁO ĐỘNG CHỐNG TRỘM:* Cảm biến phát hiện có tác động mạnh lên kệ (Phản ứng: `{lat} µs`).")
                elif reason == 2:
                    theft_sent = send_tg(f"*CẢNH BÁO GIẢM HÀNG ĐỘT NGỘT:* Khối lượng giảm > 400g tức thì (Còn `{qty}` sản phẩm | Phản ứng: `{lat} µs`).")
        elif is_alert and not env_bad:
            if qty == 0:
                if oos_start is None:
                    oos_start = time.time()
                    if not oos_acked:
                        push_sv3_event(client, "OUT_OF_STOCK", "Tồn kho trên kệ đã hết (0 sản phẩm)")
                        send_tg("*CẢNH BÁO MỨC 1:* Kệ hàng đã *HẾT SẠCH HÀNG* (0 sản phẩm). Vui lòng bổ sung ngay.")
                # Canh bao leo thang (Escalation) neu het hang qua 5 phut chua xac nhan
                elif not oos_acked and not escalated and (time.time() - oos_start >= ESCALATION_SEC):
                    escalated = True
                    push_sv3_event(client, "ESCALATION_LVL2", "Hết hàng quá 5 phút chưa có nhân viên xác nhận")
                    send_tg("*CẢNH BÁO KHẨN CẤP (MỨC 2):* Kệ hàng đã *HẾT HÀNG QUÁ 5 PHÚT* nhưng chưa xử lý.")
            elif qty <= 7:
                oos_start = None
                escalated = False
                oos_acked = False
                if not low_stock_sent:
                    low_stock_sent = send_tg(f"*CẢNH BÁO SẮP HẾT HÀNG:* Kệ chỉ còn `{qty}` sản phẩm (< 15%). Cần bổ sung thêm hàng.")
            else:
                send_tg(f"*CẢNH BÁO BẤT THƯỜNG:* Phát hiện biến động trọng lượng trên kệ (Hiện còn: `{qty}` sản phẩm).")
        elif not env_bad:
            # Khoi phuc trang thai binh thuong va xoa banner do tren SV3
            oos_start = None
            escalated = False
            oos_acked = False
            low_stock_sent = False
            theft_sent = False
            if sv3_banner_on:
                sv3_banner_on = False
                client.publish(TOPIC_EVENTS, json.dumps({
                    "device_id": dev_id,
                    "kind": "ANOMALY_CLEARED",
                    "detail": "Hệ thống đã trở lại trạng thái hoạt động bình thường",
                    "actor": "System",
                    "source": "Middleware"
                }))

        send_ack_receipt(client, data)

    except Exception as err:
        print(f"[LỖI XỬ LÝ] Gói tin không đúng định dạng: {err}")


# --- KHOI TAO KET NOI MQTT BROKER ---
client = mqtt.Client()
client.on_message = on_message

print("[HỆ THỐNG] Đang kết nối tới máy chủ MQTT HiveMQ...")
client.connect(MQTT_BROKER, MQTT_PORT, 60)
client.subscribe(TOPIC_TELEMETRY)
client.loop_start()

print("[HỆ THỐNG] Bộ xử lý trung gian (Middleware) & Telegram Bot đã sẵn sàng!")

# --- VONG LAP CHINH: KIEM TRA TELEGRAM VA WATCHDOG ---
try:
    while True:
        poll_telegram(client)

        # Phat hien mat ket noi neu qua 30s khong co du lieu tu ESP32
        if time.time() - last_hb > WATCHDOG_SEC:
            print("[MẤT KẾT NỐI] Quá 30 giây không nhận được tín hiệu từ ESP32 (OFFLINE).")
            client.publish(TOPIC_STATUS, json.dumps({"device_id": "ESP32_SHELF_01", "status": "offline"}))
            last_hb = time.time()
        time.sleep(1)
except KeyboardInterrupt:
    client.loop_stop()
    conn.close()
    print("\n[HỆ THỐNG] Đã dừng hệ thống.")