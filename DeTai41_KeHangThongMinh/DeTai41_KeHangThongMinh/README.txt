=========================================================
 HƯỚNG DẪN CHẠY MÔ PHỎNG DỰ ÁN KỆ HÀNG THÔNG MINH
=========================================================

1. YÊU CẦU PHẦN MỀM (BẮT BUỘC):
- Máy tính phải cài sẵn Visual Studio Code (VS Code).
- Mở VS Code, vào mục Extensions cài 2 tiện ích sau:
  + PlatformIO IDE
  + Wokwi Simulator (Cần đăng nhập tài khoản Google/GitHub để lấy bản quyền miễn phí).
- Cần có kết nối Internet ở lần chạy đầu tiên để tải thư viện.

2. CÁCH MỞ PROJECT:
- Trong VS Code, chọn File -> Open Folder... -> Chọn thư mục "IoT_Project_ESP32".
- Đợi khoảng 1-2 phút để PlatformIO tự động quét và tải thư viện (DHT, HX711).

3. CÁCH BIÊN DỊCH (BUILD) CODE:
- Nhìn xuống thanh công cụ màu xanh dương ở đáy màn hình.
- Bấm vào biểu tượng Dấu tích (✓) - "PlatformIO: Build" để biên dịch code.
- Chờ đến khi bảng Terminal hiện chữ [SUCCESS] màu xanh lá.

4. CÁCH CHẠY MÔ PHỎNG WOKWI:
- Nhìn sang cột Explorer bên trái, nhấp đúp mở file "diagram.json".
- Bấm phím F1 (hoặc Ctrl + Shift + P) trên bàn phím.
- Gõ chữ "Wokwi" -> Chọn dòng "Wokwi: Start Simulator".
- Giao diện mạch điện sẽ hiện ra. Chờ khoảng 10-15 giây để ESP32 khởi động, dữ liệu sẽ tự động in ra bảng Terminal bên dưới.

5. CÁCH TEST LOGIC CẢNH BÁO:
- Trong lúc mạch đang chạy, nhấp chuột vào board cảm biến Loadcell (màu xanh lá) hoặc DHT22.
- Kéo thanh trượt để thay đổi thông số.
- Kéo khối lượng xuống dưới 0.75kg (< 15% tồn kho) -> Quan sát đèn LED đỏ sẽ tự động bật sáng và còi kêu.