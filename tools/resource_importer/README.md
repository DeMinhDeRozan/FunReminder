# Resource Importer (FunReminder)

Tool chạy trên máy để đưa nền GIF và comment bóng rổ (.wav) vào project, sửa link giữa các comment trên một bảng node, rồi ghi mọi file game cần. Lưu xong chỉ còn việc `git add -A`, commit và push.

## Chạy

- Bấm đúp `ImportResources.bat` ở thư mục gốc project (file này chỉ có trên laptop, không commit; ở máy khác chạy `python tools\resource_importer\server.py`). Trình duyệt tự mở `http://127.0.0.1:8765`.
- Hoặc trong PowerShell, đứng ở thư mục project: `python tools\resource_importer\server.py`
- Tắt: nhấn Ctrl+C trong cửa sổ dòng lệnh.

Cần Python 3.8 trở lên. Không cần cài thêm gì. Nếu có Pillow (`pip install pillow`) thì ảnh tĩnh của GIF giống hệt `tools/gif_thumbs.py`; không có thì trình duyệt tự tạo ảnh tĩnh.

## Tab "Comment bóng rổ"

Mỗi ô là một câu bình luận (một file .wav). Màu viền trên đầu ô cho biết khi nào câu đó được nói:

| Màu | Khi nào nói |
|---|---|
| Xanh dương | Khi ném (bóng rời tay) |
| Xanh lá | Vào rổ |
| Vàng | Air ball (không chạm vành, bảng, lưới) |
| Đỏ | Trượt |

- **Thêm comment:** bấm "+ Thêm comment (.wav)" hoặc kéo thả file .wav vào bảng. Tool đoán loại từ tên file (`when_throw_three_2.wav` là câu Khi ném cho cú 3 điểm). Xem lại ở khung bên phải.
- **Link:** kéo từ chấm tròn bên phải của ô "Khi ném" sang ô kết quả. Hoặc chọn ô rồi dùng ô "+ Link tới…" ở khung bên phải.
- **Xoá link:** bấm vào đường nối rồi nhấn Delete.
- **Copy, dán, nhân bản:** chọn ô, Ctrl+C rồi Ctrl+V, hoặc Ctrl+D. Bản copy có đuôi `_copy`, link đi theo.
- **Xoá comment:** chọn ô rồi nhấn Delete. Shift + bấm để chọn nhiều ô.
- **Đổi tên:** sửa ô "Tên" bên phải. Tên cũng là tên file .wav, file được đổi tên khi lưu.
- **Thay âm thanh:** "Thay file .wav…". **Tắt tạm:** bỏ chọn "Đang bật".
- Ctrl+Z hoàn tác, Ctrl+Y làm lại, Ctrl+S lưu. Cuộn chuột để phóng to, kéo nền để di chuyển.

### Game dùng link thế nào

Mỗi lần ném, game nói tối đa 2 câu: một câu "Khi ném" và một câu kết quả.

- Câu "Khi ném" đã nói có link: câu kết quả được chọn trong các câu được link mà hợp với cú ném (đúng kết quả, đúng loại cú, đang bật).
- Không câu link nào hợp, hoặc chưa có link: game chọn ngẫu nhiên như trước. Link không bao giờ làm một cú ném bị im lặng.
- Đường nét đứt mờ là các cặp game có thể tự ghép. Bật "Hiện mọi cặp tự động" để xem hết.
- Đường cam nét đứt là link không bao giờ dùng được (hai câu không chung loại cú nào).

## Tab "Nền GIF (ASCII)"

- Thêm bằng nút "+ Thêm nền GIF" hoặc kéo thả. Ảnh tĩnh (`web/ASCII/thumbs/`) được tạo tự động.
- Sửa tên, mô tả, âm nền. Thứ tự ở đây là thứ tự trong bảng chọn nền của app (nút Lên, Xuống).
- Id của nền đã có thì giữ nguyên, vì app lưu lựa chọn nền của người dùng theo id.
- GIF đã nằm trong `web/ASCII/` mà chưa có trong danh sách hiện ở khung vàng, bấm "Thêm vào danh sách".

## Thư mục inbox (không cần mở giao diện)

Lần chạy đầu tool tạo thư mục `resource-inbox/`:

- Bỏ `.gif` vào `resource-inbox/ascii/`, bỏ `.wav` vào `resource-inbox/commentary/`.
- Chạy `ImportResources.bat --auto` (hoặc `python tools\resource_importer\server.py --auto`). Tool nhập hết với thiết lập đoán từ tên file rồi in danh sách file đã đổi.
- Mở giao diện thì các file trong inbox cũng hiện thành ô mới, chờ bấm Lưu.
- File đã nhập được chuyển sang `resource-inbox/_done/`.

## Lưu ghi vào đâu

| File | Nội dung |
|---|---|
| `web/assets/audio/commentary/<tên>.wav` | file âm thanh |
| `web/assets/audio/audio-manifest.json` | danh sách file, bảng comment, link (`next`), pool trượt |
| `web/js/basketball/audio/manifestFallback.js` | bản sao manifest (test Node kiểm tra hai file giống nhau) |
| `web/ASCII/<tên>.gif`, `web/ASCII/thumbs/<tên>.png` | nền GIF và ảnh tĩnh |
| `web/js/features/sceneGifs.js` | bảng `FILES` các nền |
| `tools/resource_importer/layout.json` | vị trí các ô trên bảng node |

- Không có gì bị xoá hẳn. File bị xoá hoặc bị thay được chuyển vào `.resource-trash/<thời gian>/`.
- `.resource-trash/`, `resource-inbox/`, `tools/resource_importer/.staging/` được tool tự thêm vào `.gitignore`.
- Lưu xong, hộp thoại liệt kê các file đã đổi. Chạy `git add -A`, commit rồi push.

## Kiểm tra và test

- Nút "Kiểm tra" hoặc `ImportResources.bat --check`: báo file game cần mà bị thiếu, link hỏng, manifest lệch.
- Nút "Chạy test" (cần Node 22+): chạy test âm thanh của game.
- Test của tool: `python tools\resource_importer\test_project.py` và `node --test tools/resource_importer/model.test.mjs`.

## Lưu ý service worker

`web/sw.js` precache `sceneGifs.js` và `manifestFallback.js`. Sau khi bản hiện tại đã lên mạng, lần nhập sau muốn app đã cài (PWA) thấy nền hoặc comment mới thì cần tăng `VERSION` trong `web/sw.js` (ví dụ `fr-v2.13.0` lên `fr-v2.14.0`) và sửa các chỗ ghi version trong `tools/test_sw09.py`. Tool không tự đổi việc này.
