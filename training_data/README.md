# Thư mục nạp dữ liệu mẫu chuẩn (`training_data`)

Đặt các cặp **ảnh gốc + file thêu chuẩn** vào đây để hệ thống phân tích thông số (mật độ mũi, độ dài mũi, góc thêu, tỷ lệ jump/trim, độ phủ) và đối chiếu/hiệu chỉnh bộ sinh mũi thêu.

## Cách đặt tên file (chọn 1 trong 2 cách)

### Cách 1: Mỗi mẫu 1 thư mục con (Khuyên dùng)
```text
training_data/
  hello_kitty/
    input.png        # Ảnh gốc (PNG, JPG, SVG)
    target.dst       # File thêu chuẩn (.dst hoặc .emb)
  logo_cong_ty/
    input.jpg
    target.emb
```

### Cách 2: Đặt cùng tên file trực tiếp trong `training_data/`
```text
training_data/
  hello_kitty.png
  hello_kitty.dst
  logo_cong_ty.jpg
  logo_cong_ty.emb
```

## Lưu ý
- Mỗi cặp nên có **1 ảnh gốc** (`.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`) và **1 file thêu chuẩn** (`.dst` hoặc `.emb`).
- Nếu có ghi chú riêng cho mẫu (loại vải, kích thước khung mong muốn, kiểu mũi), có thể thêm file `meta.json` hoặc `note.txt` trong thư mục mẫu đó.
