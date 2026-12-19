HƯỚNG DẪN CHẠY VÀ NỐI DASHBOARD SV3
Nhóm 18 — Đề tài 41: Kệ hàng thông minh báo tồn kho

1. BỘ NÀY LÀ GÌ?
Đây là phần SV3: giao diện kệ động, số liệu tồn kho, nhiệt độ/độ ẩm,
điều khiển, lịch sử, sự kiện và xuất CSV.
Firmware/Wokwi do SV1 phụ trách; MQTT, database và Telegram do SV2 phụ trách.
Bộ này không kèm firmware hoặc database thật của nhóm.

2. CÁCH CHẠY
- Giải nén toàn bộ ZIP, giữ nguyên cấu trúc thư mục.
- Máy cần Node.js, Node-RED và node-red-dashboard 3.6.6.
  Máy hiện tại của SV3 đã có; máy khác cần cài các thành phần này trước.
  Nếu dùng adapter SQLite có sẵn, dùng Node.js 24 như máy SV3.
- Mở CHAY_SV3.bat; giữ cửa sổ đó chạy.
- Đợi dòng “Started flows”, rồi mở http://127.0.0.1:1881/ui/.
- Editor Node-RED riêng ở http://127.0.0.1:1881/.
- Nhấn Ctrl+C trong cửa sổ chạy để dừng.
Launcher dùng thư mục .runtime riêng, không ghi đè flow Node-RED mặc định.
Mỗi lần mở launcher sẽ sinh lại flow từ source. Nếu sửa bằng editor,
hãy Export ra file riêng trước khi chạy lại để không mất bản sửa.

3. CÁCH DÙNG GIAO DIỆN
- Giám sát & điều khiển: xem kệ, số lượng, kg/gram, mức tồn và các gauges.
- Lịch sử & phân tích: chọn thời gian, xem biểu đồ, sự kiện và xuất CSV.
- Cài đặt: đặt sức chứa tham chiếu, xem thông tin thiết bị/kết nối.
- “Điều khiển thêm” chứa thử còi, tắt LED và reset cảnh báo.
- “Thử giao diện” dùng dữ liệu mẫu, không gửi lệnh đến ESP32 thật.
  Chọn “Trực tiếp” khi kiểm thử tích hợp với Wokwi/ESP32.

4. SV1 VÀ SV2 CẦN THỐNG NHẤT
Sửa node-red/config.json rồi chạy lại CHAY_SV3.bat.
Mặc định:
  Broker: test.mosquitto.org, MQTT TCP port 1883
  device_id: ESP32_SHELF_01
  Khối lượng một sản phẩm: 0,2 kg
  Sức chứa: chưa đặt, cần nhập ở Cài đặt hoặc gửi từ thiết bị
Nếu nhóm dùng HiveMQ/broker khác, đổi đồng thời ESP32, SV2 và Dashboard.
Không dùng cổng WebSocket thay cổng MQTT TCP của firmware.

Uplink: smart-shelf/telemetry
Payload tối thiểu:
{"device_id":"ESP32_SHELF_01","weight_kg":0.4,"stock_qty":2,"temperature":27,"humidity":62}

Nên bổ sung:
  capacity_weight_kg: khối lượng hàng khi đầy kệ
  led_state, buzzer_state: boolean trạng thái thực tế
  control_mode: "AUTO" hoặc "MANUAL"
  sensor_ok: boolean; anomaly: boolean
  uptime_s, rssi: thông tin thiết bị
Cũng nhận led_status/buzzer_status dạng boolean hoặc 0/1;
uptime và RSSI là tên thay thế được hỗ trợ.

% tồn = khối lượng hàng / khối lượng đầy kệ ×100.
Số lượng là ước lượng theo khối lượng một sản phẩm.
≥30% bình thường; 15–<30% lưu ý; <15% cần bổ sung; 0% hết hàng.
Đã cảnh báo thấp thì giữ đến khi bổ sung lên ≥20% để tránh chập chờn.
Tham chiếu 5kg trong báo cáo cũ cần nhóm xác nhận, không tự coi là cấu hình thật.

5. SV1: NHẬN LỆNH VÀ TRẢ TRẠNG THÁI
Subscribe smart-shelf/command; mặc định payload là chuỗi:
  OFF_BUZZER / ON_BUZZER / RESET_ALERT
  ON_LED / OFF_LED / SET_AUTO / SET_MANUAL
Các lệnh LED và mode cần được firmware hỗ trợ trước khi demo.
Đăng ký lại topic sau reconnect. Tắt còi không được sửa số lượng tồn kho.
“Kiểm kê LED” gửi ON_LED; sau khi tìm/kiểm tra kệ dùng OFF_LED.

Sau khi thực thi, gửi trạng thái LED/còi/mode thật trong telemetry.
Dashboard không tự coi bấm nút là thiết bị đã thực thi.
Nếu không có phản hồi, sau 8 giây sẽ báo chưa xác nhận.

Nếu nhóm muốn dùng ACK theo mã:
- Đổi command_format trong config.json thành "json" và sửa firmware tương ứng.
- Command sẽ có device_id, command_id và command.
- Publish smart-shelf/ack:
{"device_id":"ESP32_SHELF_01","command_id":"mã nhận trong command","status":"applied"}
Hoặc status="rejected". Chỉ trả applied sau khi đã thực thi.
Các lệnh điều khiển không được retained.

6. SV2: TRẠNG THÁI VÀ SỰ KIỆN
- smart-shelf/status: chuỗi online/offline hoặc JSON có status/device_id.
- smart-shelf/events: sự kiện Telegram, bất thường hoặc cảnh báo.
Ví dụ:
{"device_id":"ESP32_SHELF_01","kind":"MUTE","detail":"Đã tắt còi","actor":"Admin","source":"Telegram"}
Có thể gửi cùng payload qua link-in “SV2 → sự kiện realtime: sv3/events”,
với msg.topic="sv3/events".
ANOMALY báo bất thường; ANOMALY_CLEARED hoặc telemetry anomaly:false để xóa.
SYSTEM_OFFLINE/SYSTEM_ONLINE báo tình trạng thiết bị từ watchdog SV2.
Quá 15 giây chưa có telemetry là dữ liệu cũ; Watchdog 30 giây là offline.
Kết nối broker không đồng nghĩa ESP32 còn hoạt động.

7. SV2: NỐI DATABASE
Nếu dùng SQLite:
- Sửa node-red/database.json: path tới file DB và ánh xạ tên cột đúng schema.
  Ví dụ path dùng dấu /: C:/Du_an/smart_shelf.sqlite
- Hai bảng mặc định: Sensor_Data và Alert_Logs.
- timestamp_scale=1 cho epoch milliseconds; =1000 cho epoch seconds.
- Khi database.path có giá trị, launcher tự nạp và nối adapter read-only.
- Adapter không tự tạo DB, không sửa DB của SV2. Khi thiếu file/cột sẽ báo lỗi.

Nếu dùng MySQL hoặc flow truy vấn riêng, nối hai link trong main flow:
- Link ra “SV2 ← Yêu cầu lịch sử DB”: nhận msg.topic="sv3/history/request".
  payload gồm request_id, device_id, from, to, limit; thời gian là epoch ms.
- Link vào “SV2 → sv3/history/response”: trả msg.topic="sv3/history/response".
  payload gồm request_id giống yêu cầu, samples và events.
Mẫu một phần tử samples:
{"timestamp":1800000000000,"device_id":"ESP32_SHELF_01","weight_kg":0.4,"stock_qty":2,"capacity_weight_kg":5,"temperature":27,"humidity":62}
Mẫu một phần tử events:
{"timestamp":1800000000000,"kind":"MUTE","detail":"Admin tắt còi từ Telegram"}
Trả mảng rỗng nếu không có dữ liệu; chỉ trả trong khoảng đã yêu cầu.
Tối đa 10000 mẫu và 2000 sự kiện; nếu vượt thì báo truncated:true.
Chưa nối DB thì UI chỉ có dữ liệu trong phiên. JSONL là log bổ trợ,
không tự nạp lại vào giao diện sau khi khởi động lại.

8. KIỂM TRA CHUNG TRƯỚC KHI NỘP
1) Wokwi thay đổi cân → MQTT → Dashboard đổi kg/số lượng/% đúng.
2) Giảm dưới15%, rồi về0% → cảnh báo; bổ sung → phục hồi đúng mức.
3) Dashboard gửi tắt còi/LED/mode → ESP32 thực thi → trả trạng thái/ACK.
4) Dừng telemetry → dữ liệu cũ/offline; nối lại → cập nhật trở lại.
5) Telegram/Anomaly → nhật ký; truy vấn DB → lọc → CSV đúng dữ liệu.
6) Quay video cả Wokwi và Dashboard; ghi kết quả/độ trễ thật.
Các kiểm thử trước của SV3 là cục bộ và DB mẫu, chưa thay kiểm thử tích hợp.

9. NẾU KHÔNG CHẠY/CHƯA CÓ DỮ LIỆU
- Báo thiếu module: kiểm tra Node-RED và node-red-dashboard đã cài chưa.
- Port1881 đang dùng: đóng phiên SV3 đang chạy trước rồi mở lại.
- UI chưa có số liệu: kiểm tra broker, topic, device_id và ESP32 có publish không.
- UI chưa có %: đặt sức chứa kg trong Cài đặt.
- Dữ liệu cân lỗi: kiểm tra đơn vị kg và stock_qty có khớp 0,2kg/sp đã cấu hình.
- Có nút nhưng thiết bị không đổi: kiểm tra subscribe, tên lệnh và firmware.
- Nếu import vào instance chung: dùng SmartShelf_SV3_Final.json.
  Adapter SQLite tùy chỉnh cần nạp thư mục node-red/nodes rồi mới import adapter.
