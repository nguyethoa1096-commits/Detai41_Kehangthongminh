# HƯỚNG DẪN CHẠY MÔ PHỎNG & VẬN HÀNH HỆ THỐNG SMART SHELF

Tài liệu này hướng dẫn chi tiết trình tự khởi động và kiểm thử đồng bộ giữa **Wokwi ESP32**, **Middleware Python (`subscriber_logger_v3.py`)**, **Telegram Bot**, và **Giao diện Web Demo 2D (`smart_shelf.html`)**.

---

## 1. Chuẩn bị môi trường trước khi chạy

1. **Cài đặt thư viện Python (chỉ làm 1 lần đầu tiên):**
   Mở Terminal trong VS Code tại thư mục chứa tệp `subscriber_logger_v3.py` và chạy lệnh:
   ```powershell
   pip install paho-mqtt requests
   ```
2. **Đóng các tiến trình chạy trùng (tránh lặp lệnh MQTT):**
   - Kiểm tra danh sách Terminal ở góc dưới bên phải VS Code, đảm bảo **không có** tiến trình `python` cũ nào đang chạy ngầm (nếu có, bấm biểu tượng thùng rác để tắt hết trước khi chạy mới).
   - Kiểm tra tệp `src/main.cpp` đảm bảo tab **Problems** báo `0` lỗi đỏ.

---

## 2. Trình tự khởi động 3 thành phần hệ thống

### Bước 1: Biên dịch Firmware & Mở mô phỏng Wokwi (ESP32)
1. Mở tệp `src/main.cpp` trong VS Code.
2. Biên dịch mã nguồn bằng cách bấm vào biểu tượng **dấu tích (✓ Build)** của PlatformIO ở thanh trạng thái dưới cùng VS Code (hoặc mở Terminal tại thư mục chứa `platformio.ini` và gõ `pio run`).
   - *Kết quả đạt yêu cầu:* Terminal báo **`SUCCESS`** màu xanh lá.
3. Chuyển sang tab **Wokwi Simulator** trong VS Code:
   - Nếu mạch đang chạy cũ, bấm nút **Stop** (ô vuông màu đỏ) rồi bấm **Start** (hình tam giác màu xanh).
   - Quan sát cửa sổ **Serial Monitor**: ESP32 sẽ kết nối Wi-Fi `Wokwi-GUEST`, kết nối tới `broker.hivemq.com` và in dữ liệu cảm biến mỗi 2 giây:
     ```text
     Trang thai ke: BINH THUONG
     Nhiet do: 24.00 C | Do am: 40.00% | Khoi luong: 5.00 kg | So luong: 25 sp
     -> MQTT Published: {"device_id":"ESP32_SHELF_01",...}
     ```

---

### Bước 2: Chạy Middleware Python (`subscriber_logger_v3.py`)
1. Mở **1 cửa sổ Terminal duy nhất** trong VS Code và di chuyển đến đúng thư mục chứa tệp `subscriber_logger_v3.py`:
   ```powershell
   cd "C:\Users\lapchinh\Downloads\DeTai41_KeHangThongMinh\DeTai41_KeHangThongMinh\DeTai41_KeHangThongMinh"
   python subscriber_logger_v3.py
   ```
2. Quan sát màn hình Terminal:
   - Hệ thống thông báo kết nối thành công tới HiveMQ và tự động tạo 2 tệp lưu trữ ngay tại thư mục đó:
     - `smart_shelf.db`: Cơ sở dữ liệu SQLite lưu bảng `Sensor_Data` và `Alert_Logs`.
     - `telemetry_log.txt`: Tệp nhật ký dữ liệu thô nhận được từ ESP32.
   - Mỗi khi Wokwi gửi gói tin, Terminal sẽ hiển thị:
     ```text
     [2026-12-11 17:50:00] Nhan du lieu: {"device_id":"ESP32_SHELF_01",...}
        -> Luu SQLite xong | Packet Loss: 0.00%
     ```

---

### Bước 3: Mở giao diện Web Demo 2D (`smart_shelf.html`)
1. Nhấp đúp chuột vào tệp `smart_shelf.html` trong thư mục dự án để mở bằng trình duyệt (Chrome / Edge).
2. Trang Web sẽ tự động kết nối tới `wss://broker.hivemq.com:8884/mqtt`.
   - *Kết quả đạt yêu cầu:* Nhãn ở góc trên bên phải chuyển sang màu xanh **`MQTT Live (2-Way Sync)`**, các thông số tồn kho, khối lượng, nhiệt độ và độ ẩm tự động nhảy khớp với Wokwi.

---

## 3. Kịch bản kiểm thử đồng bộ toàn hệ thống

| STT | Thao tác kiểm thử | Vị trí thực hiện | Kết quả mong đợi trên toàn hệ thống |
| :--- | :--- | :--- | :--- |
| **1** | **Đồng bộ chiều Wokwi $\rightarrow$ Web** | Kéo thanh trượt **HX710 Load Sensor** trên Wokwi (ví dụ giảm từ `5.0 kg` xuống `3.8 kg`) | - Web tự chạy hoạt họa khách hàng lấy sản phẩm ra quầy thanh toán.<br>- Số lượng sản phẩm và biểu đồ trên Web tự động cập nhật theo Wokwi. |
| **2** | **Đồng bộ chiều Web $\rightarrow$ Wokwi** | Kéo thanh trượt **Tải trọng Loadcell** trên Web hoặc bấm **Khách mua 2 sp** | - Serial Monitor trên Wokwi in dòng `[WEB SYNC] Cap nhat tu Web` và đồng bộ ngay khối lượng, số lượng sản phẩm theo Web. |
| **3** | **Cảnh báo Môi trường (`> 40°C` / `> 40%`)** | Kéo nhiệt độ hoặc độ ẩm trên DHT22 (Wokwi) vượt `40` **HOẶC** bấm nút **Nhiệt độ > 40°C** trên Web | - LED đỏ sáng, còi Buzzer hú.<br>- Middleware gửi cảnh báo về Telegram Bot.<br>- Web hiển thị banner cảnh báo môi trường. |
| **4** | **Báo động Chống trộm / Giảm đột ngột** | Bấm nút nhấn nối chân **GPIO 19** trên Wokwi **HOẶC** bấm **Giật trộm 3 sp** trên Web | - Ngắt phần cứng (ISR) kích hoạt còi & LED ngay lập tức (`< 1 ms`).<br>- Telegram nhận thông báo kèm độ trễ phản ứng (`us`). |
| **5** | **Tắt còi & Reset đồng bộ 3 nơi** | Bấm nút **`Tat coi Buzzer` / `Reset canh bao`** trên Telegram **HOẶC** bấm **`OFF_BUZZER` / `RESET_ALERT`** trên Web | - Còi Buzzer trên Wokwi tắt ngay lập tức.<br>- Trạng thái trên Web và Telegram đồng thời chuyển về bình thường. |
| **6** | **Xem báo cáo tổng kết ngày** | Mở khung chat Telegram Bot và gửi lệnh `/report` | - Bot trả về bảng thống kê tổng số gói tin, tỷ lệ `Packet Loss (%)`, nhiệt độ/độ ẩm trung bình và tổng số lần cảnh báo. |
| **7** | **Kiểm tra Watchdog Offline (`> 30s`)** | Bấm nút **Stop** tạm dừng mô phỏng trên Wokwi và chờ 30 giây | - Terminal Python in `[WATCHDOG] Mat ket noi du lieu tu Wokwi ESP32 (OFFLINE)`.<br>- Web tự chuyển sang trạng thái `OFFLINE (>30s)`. |

---

## 4. Xử lý nhanh các lỗi thường gặp

- **Lệnh MQTT hoặc tin nhắn Telegram bị gửi lặp 2 lần:** Do bạn mở nhiều cửa sổ Terminal chạy `subscriber_logger_v3.py` cùng lúc. Hãy nhấn `Ctrl + C` ở tất cả các terminal và chỉ giữ lại **1 tiến trình duy nhất**.
- **Web không kết nối được `MQTT Live`:** Kiểm tra kết nối Internet hoặc nhấn `F12` trên trình duyệt xem tab Console có bị tường lửa chặn cổng `8884` hay không; sau đó bấm lại nút **Kết nối MQTT Live** trên thanh tiêu đề Web.
- **Wokwi không nhận thay đổi từ Web:** Đảm bảo bạn đã biên dịch lại `src/main.cpp` mới (`SUCCESS`) và bấm **Stop $\rightarrow$ Start** lại tab Wokwi Simulator.