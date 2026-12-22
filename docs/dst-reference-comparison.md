# Đối chiếu DST với mẫu tham chiếu

## Mục tiêu

`output_can.DST` là mẫu hình học và đường chạy tham chiếu. Ưu tiên là vùng thêu đúng, đường mũi gọn và ít đường di chuyển lộ; không tối ưu để khớp tổng số mũi. DST không mang thông tin màu chỉ đáng tin cậy, vì vậy số thứ tự màu dưới đây chỉ là thứ tự lệnh đổi màu.

## Đo trên ba file

Đã giải mã từng record DST, tích lũy tọa độ tương đối theo đơn vị 0,1 mm và tách mũi khâu, nhảy, đổi màu. Bản mới được tạo từ `png_goc.png`, rộng 90 mm, tối đa bốn màu, bỏ vùng trắng lớn được nhận diện là vải.

| Chỉ số | `output_hientai.dst` | `output_can.DST` | `output_new.dst` |
|---|---:|---:|---:|
| Kích thước | 89 × 86,4 mm | 90 × 87,6 mm | 89,1 × 86,6 mm |
| Mũi khâu | 14.270 | 8.071 | 9.249 |
| Lệnh nhảy | 2.510 | 30 | 1.615 |
| Tổng chiều dài nhảy | 19.146,7 mm | 109,0 mm | 12.222,0 mm |
| Đoạn khâu dưới 0,3 mm | 129 | 20 | 248 |
| Độ dài mũi khâu trung vị | 2,062 mm | 2,309 mm | 0,800 mm |
| Độ dài mũi khâu p90 | 5,220 mm | 3,770 mm | 3,677 mm |

Số mũi khâu không phải mục tiêu. So với bản hiện tại, bản mới đã loại bỏ mảng trắng lớn và giảm lệnh nhảy 35,7%, chiều dài nhảy giảm 36,2%. Nhưng còn cách rất xa 30 lệnh nhảy của mẫu. Trung vị mũi ngắn và 248 đoạn dưới 0,3 mm cho thấy vẫn còn đường chạy vụn; đây chưa phải chất lượng tương đương mẫu.

## Những thay đổi đã áp dụng

- Khi nhập PNG, bỏ thành phần trắng kín chiếm ít nhất 20% ảnh như nền vải; thành phần trắng nhỏ vẫn được giữ để thêu. Đây là heuristic theo kích thước thành phần, nên ảnh có mảng trắng lớn thực sự cần thêu nên tắt tùy chọn tương ứng.
- Các hàng Tatami chỉ được nối khi vùng quét giữa hai hàng nằm chủ yếu trong cùng polygon. Kiểm tra corridor nội vùng tránh ghép hai đoạn hàng qua lỗ hoặc vùng rỗng.
- Đường nối ngầm giữa các hàng Tatami được chia thành mũi chạy ngắn và chỉ dùng khi cả đoạn nằm bên trong polygon; nếu không thì dùng trim/jump.
- Lấy mẫu đường running theo chiều dài cung, giữ góc gãy có ý nghĩa và bỏ penetrations trùng do làm tròn DST.

## Điều dữ liệu nói được và giới hạn

- Mẫu tham chiếu có đường chạy liên tục hơn nhiều. So sánh phân bố record cho thấy khác biệt lớn nằm ở phân đoạn/routing, ngoài việc bỏ mặt trắng.
- DST không chứa loại đối tượng, màu RGB, polygon nguồn, underlay, hay nhãn Satin/Tatami. Chỉ có thể suy luận kiểu fill từ hình học đường mũi; không thể khẳng định từng vùng của file tham chiếu được thiết kế bằng loại mũi nào.
- `occupiedGridCellsAt2mm` là phép đếm ô lưới mà đường khâu đi qua, không đo độ phủ vải, độ kín, hay mũi vượt biên. Không dùng nó làm điểm chất lượng.
- Ánh xạ màu trong `map-dst-colors.cjs` lấy pixel nguồn tại trung điểm đoạn mũi sau khi chuẩn hóa bounding box. Đây chỉ là suy luận gần đúng, nhất là ở viền, do DST và artwork có thể khác crop, pull compensation và thứ tự layer.
- Chưa có kiểm tra hình học từng penetration nằm trong mask màu đúng, cũng chưa mô phỏng chồng lớp/độ phủ theo stitch width. Do vậy không tuyên bố file mới đã đạt mẫu; cần coi đây là bước cải thiện có đo lường, không phải bản hoàn tất digitizing chuyên nghiệp.

## Tái lập và xem đường mũi

Chạy `node scripts/compare-dst.cjs <current.dst> <target.dst> <source.png>` để giải mã, tạo lại `artifacts/dst-compare/output_new.dst`, JSON đo lường và SVG ba cột. `node scripts/map-dst-colors.cjs <source.png> <file1.dst> <file2.dst>` tạo ánh xạ màu gần đúng. SVG dùng màu theo thứ tự đổi màu, không phải màu chỉ thực tế.

Các phép đo đầy đủ nằm trong [`comparison.json`](../artifacts/dst-compare/comparison.json). Đường mũi đặt cạnh nhau nằm trong [`stitch-paths.svg`](../artifacts/dst-compare/stitch-paths.svg).
