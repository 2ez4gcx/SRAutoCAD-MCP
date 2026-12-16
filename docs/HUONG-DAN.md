# Hướng dẫn chi tiết SRAutoCAD MCP

SRAutoCAD MCP là **AutoCAD MCP 1.4.0** có thêm **SwarmRebuild** ngay trong bridge. Mọi công cụ vẽ, kiểm tra, bóc khối lượng của AutoCAD MCP vẫn còn nguyên; phần thêm là màn trình diễn SwarmRebuild: tối đa 30 con trỏ màu dựng lại một bản vẽ có sẵn vào bản vẽ đang mở, từng nét một, theo đúng số giây bạn đặt, để quay video giới thiệu.

> SwarmRebuild là **hoạt hình dựng lại một bản vẽ đã có**. Nó không thiết kế, không vẽ ra bản vẽ mới, và không phải nhiều AI đang làm việc. Khi giới thiệu clip, hãy mô tả đúng như vậy.

Mục lục:

1. [Yêu cầu](#1-yêu-cầu)
2. [Tải file cài đặt](#2-tải-file-cài-đặt)
3. [Cài extension vào Claude Desktop](#3-cài-extension-vào-claude-desktop)
4. [Cài bridge vào AutoCAD](#4-cài-bridge-vào-autocad)
5. [Kiểm tra kết nối](#5-kiểm-tra-kết-nối)
6. [Dùng SwarmRebuild qua Claude](#6-dùng-swarmrebuild-qua-claude)
7. [Dùng SwarmRebuild bằng lệnh trong AutoCAD](#7-dùng-swarmrebuild-bằng-lệnh-trong-autocad)
8. [Quay video đẹp](#8-quay-video-đẹp)
9. [Cài song song với AutoCAD MCP gốc](#9-cài-song-song-với-autocad-mcp-gốc)
10. [Lệnh AutoCAD và cấu hình](#10-lệnh-autocad-và-cấu-hình)
11. [Xử lý sự cố](#11-xử-lý-sự-cố)
12. [Gỡ cài đặt](#12-gỡ-cài-đặt)
13. [Build từ mã nguồn](#13-build-từ-mã-nguồn)
14. [Phát hành bản mới](#14-phát-hành-bản-mới)
15. [Cập nhật theo AutoCAD MCP gốc](#15-cập-nhật-theo-autocad-mcp-gốc)

---

## 1. Yêu cầu

| Thứ cần có | Ghi chú |
|---|---|
| Windows 10 hoặc 11 (64-bit) | |
| **AutoCAD 2021, 2022, 2023 hoặc 2024 bản đầy đủ** | Không dùng được AutoCAD LT (LT không nạp add-in .NET). AutoCAD 2025 trở đi chạy .NET 8, bridge này chưa hỗ trợ. |
| Claude Desktop | Extension chạy trên Node.js có sẵn trong Claude Desktop. |

**Không cần cài .NET, Node.js hay Python.** AutoCAD 2021-2024 chạy trên .NET Framework 4.8 có sẵn trong Windows; bridge dùng đúng runtime đó.

## 2. Tải file cài đặt

Repo công khai, ai cũng tải được, không cần đăng nhập GitHub.

1. Mở trang bản phát hành mới nhất: <https://github.com/2ez4gcx/SRAutoCAD-MCP/releases/latest>
2. Tải hai file trong mục *Assets*:
   - `srautocad-mcp-1.0.0.mcpb`: extension cho Claude Desktop (bắt buộc).
   - `SRAcadMcpBridge-1.0.0.bundle.zip`: bridge cho AutoCAD, chỉ cần khi cài tay (xem mục 4, cách B).

## 3. Cài extension vào Claude Desktop

1. Mở Claude Desktop, vào **Settings > Extensions**.
2. Kéo thả file `srautocad-mcp-1.0.0.mcpb` vào cửa sổ (hoặc **Advanced settings > Install Extension...** rồi chọn file).
3. Bấm **Install**. Bản build chưa ký số nên Claude Desktop có thể cảnh báo; đây là file bạn tự build, cứ cài. Extension hiện với tên **SRAutoCAD MCP**.
4. (Tùy chọn) Bấm **Configure** để đổi:
   - **AutoCAD bridge port**: mặc định **9878**. Chỉ đổi khi cổng này bị chương trình khác chiếm, và nhớ đổi cả trong AutoCAD (lệnh `SRMCPPORT`).
   - **Timeout per command (s)**: mặc định 120 giây; tăng lên nếu bóc khối lượng bản vẽ rất lớn.
5. Bật extension (công tắc **Enabled**).

## 4. Cài bridge vào AutoCAD

Bridge là một add-in .NET nhỏ chạy bên trong AutoCAD (**SRAutoCAD MCP Bridge**). Claude nói chuyện với AutoCAD qua nó, trên cổng 127.0.0.1:9878, chỉ trong máy.

### Cách A: nhờ Claude cài (khuyên dùng)

1. Mở một cuộc trò chuyện mới trong Claude Desktop.
2. Gõ: *"Cài SRAutoCAD MCP Bridge vào AutoCAD"*. Claude gọi tool `install_autocad_bridge` của SRAutoCAD MCP, chép thư mục `SRAcadMcpBridge.bundle` vào:
   ```
   %APPDATA%\Autodesk\ApplicationPlugins\SRAcadMcpBridge.bundle
   ```
3. **Thoát hẳn AutoCAD rồi mở lại.**
4. Lần đầu, AutoCAD hỏi về file chưa ký số `SRAcadMcpBridge-1.0.0-<mã>.dll`: chọn **Always Load**. Mỗi bản bridge mới là một file mới, nên sau mỗi lần cập nhật AutoCAD sẽ hỏi lại một lần.

### Cách B: cài tay

1. Đóng AutoCAD.
2. Giải nén `SRAcadMcpBridge-1.0.0.bundle.zip` vào `%APPDATA%\Autodesk\ApplicationPlugins\`. Kết quả phải là:
   ```
   %APPDATA%\Autodesk\ApplicationPlugins\SRAcadMcpBridge.bundle\PackageContents.xml
   %APPDATA%\Autodesk\ApplicationPlugins\SRAcadMcpBridge.bundle\Contents\Win64\SRAcadMcpBridge-1.0.0-<mã>.dll
   %APPDATA%\Autodesk\ApplicationPlugins\SRAcadMcpBridge.bundle\Contents\Win64\sounds\click.wav
   %APPDATA%\Autodesk\ApplicationPlugins\SRAcadMcpBridge.bundle\Contents\Win64\sounds\key.wav
   ```
   (Gõ `%APPDATA%\Autodesk\ApplicationPlugins` vào thanh địa chỉ của File Explorer để mở thư mục này.)
3. Mở AutoCAD, chọn **Always Load** khi được hỏi.

Bridge tự nạp mỗi khi AutoCAD khởi động. Không cần `NETLOAD`.

## 5. Kiểm tra kết nối

1. Mở AutoCAD và một bản vẽ bất kỳ (hoặc bản vẽ trống).
2. Gõ `SRMCPSTATUS` ở dòng lệnh AutoCAD. Phải thấy:
   ```
   SRAutoCAD MCP Bridge v1.0.0: RUNNING on 127.0.0.1:9878
   ```
3. Trong Claude, gõ: *"Kiểm tra kết nối AutoCAD"* (tool `ping`). Kết quả có `"bridge": "1.0.0"` và `"port": 9878`.

Nếu không được, xem [mục 11](#11-xử-lý-sự-cố).

## 6. Dùng SwarmRebuild qua Claude

### Các bước

1. Mở AutoCAD.
2. Nói với Claude, ví dụ:
   - *"Tạo bản vẽ mới, rồi dùng SwarmRebuild dựng lại `D:\Ban ve\Nha-6x15.dwg` trong 45 giây với 20 con trỏ."*
   - *"Dựng lại `D:\Ban ve\Nha-10x15-KC.dwg`, chỉ vùng từ (-1350, -4500) đến (104000, 24620), 60 giây, 20 con trỏ, có âm thanh."*
   - *"SwarmRebuild đang tới đâu rồi?"*
   - *"Dừng SwarmRebuild."*
3. Claude gọi `new_drawing`, rồi `swarm_rebuild`. Lệnh trả về ngay; hoạt hình chạy tiếp trong AutoCAD theo bộ đếm giờ.

### Ba tool

| Tool | Làm gì |
|---|---|
| `swarm_rebuild` | Bắt đầu một lượt dựng. |
| `swarm_status` | Tiến độ: giai đoạn (`grids` trục, `main` phần chính, `annotation` kích thước và chữ), số đối tượng đã vẽ / tổng, số giây đã chạy / mục tiêu. Sau khi xong: kết thúc thế nào (`finished`, `stopped`, `error`, `drawing closed`). |
| `swarm_stop` | Dừng ngay. Phần chưa vẽ được thêm đủ cùng lúc, nên bản vẽ vẫn hoàn chỉnh. |

### Tham số của `swarm_rebuild`

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `path` | (bắt buộc) | Đường dẫn đầy đủ tới file `.dwg` nguồn. File này **chỉ được đọc**, không bị sửa. |
| `seconds` | 45 | Thời lượng lượt dựng (3 đến 1800 giây). |
| `agents` | 8 | Số con trỏ (1 đến 30). |
| `window` | (không) | Chỉ dựng các đối tượng nằm trong (hoặc cắt qua) vùng `[[x1,y1],[x2,y2]]`, tọa độ của bản vẽ nguồn. |
| `sound` | false | Phát tiếng click và tiếng gõ phím trong AutoCAD. |
| `allow_existing` | false | Cho dựng vào bản vẽ đang có đối tượng. Mặc định phải là bản vẽ trống. |

### Diễn ra thế nào

- Lượt dựng chia ba giai đoạn theo tên layer: **trục** (layer có chữ AXIS, GRID, TRUC), rồi **phần chính**, cuối cùng **kích thước và chữ** (DIM, TEXT, ANNO, KICHTHUOC, GHICHU).
- Đường, cung, polyline được kéo dài dần. Chữ được gõ từng ký tự, đúng font của bản gốc (có dấu tiếng Việt).
- Block, kích thước, bảng, multileader, MText được tách thành từng nét rồi vẽ lần lượt, nét trước chữ sau. Hatch được đi viền rồi mới tô.
- Vẽ xong nét nào, đối tượng thật được chép sang ngay (đúng layer, block, kiểu chữ, kiểu kích thước). Khi xong, bản vẽ đích giống bản nguồn.
- Đối tượng phức tạp (block nhiều nét, bảng, ghi chú dài) được vẽ lâu hơn một đường thẳng.

### Trong lúc đang dựng

- Các tool **sửa bản vẽ** của SRAutoCAD MCP bị từ chối, kèm lời nhắc dùng `swarm_status` hoặc `swarm_stop`. Các tool chỉ đọc (xem thông tin, chụp ảnh) vẫn chạy.
- Sửa bằng **AutoCAD MCP gốc** hoặc **sửa tay** trong AutoCAD thì không bị chặn: thay đổi được giữ lại, lượt dựng vẫn chạy tiếp.
- Chuyển sang bản vẽ khác thì lượt dựng tạm dừng; quay lại thì chạy tiếp. Đóng bản vẽ đích thì lượt dựng bị hủy.

### Sau khi dựng

- Bản vẽ sửa bình thường bằng mọi tool.
- **Undo**: mỗi đối tượng chép sang là một bước Undo riêng, nên Undo không gỡ được cả lượt dựng. Muốn làm lại thì tạo bản vẽ mới (hoặc đóng bản vẽ không lưu).

## 7. Dùng SwarmRebuild bằng lệnh trong AutoCAD

Không cần Claude:

1. Tạo bản vẽ mới (`NEW`).
2. Gõ `SRSWARM`, rồi trả lời lần lượt:
   - chọn file DWG nguồn (hộp thoại, hoặc gõ đường dẫn nếu `FILEDIA` = 0);
   - thời lượng (giây), mặc định 45;
   - số con trỏ tối đa (1-30), mặc định 8;
   - phát âm thanh (`Co` / `Khong`).

   Nếu bản vẽ hiện tại không trống, lệnh hỏi có dựng vào đây không.
3. Gõ `SRSWARMSTOP` để dừng; phần còn lại hiện ngay.

Lệnh gõ tay không có tham số `window`. Muốn dựng một vùng, dùng Claude (mục 6) hoặc chép vùng đó sang một file riêng trước.

## 8. Quay video đẹp

1. **Chọn bản vẽ một hai tờ.** Model có nhiều tờ rải xa nhau thì khung nhìn phải lùi rất xa, nét rất nhỏ. Dùng `window` để chỉ dựng vùng cần quay.
   - Lấy tọa độ vùng: trong bản vẽ nguồn, gõ `ID` rồi bấm vào góc dưới trái và góc trên phải của vùng; hoặc nhờ Claude *"đọc bản vẽ này và cho tôi tọa độ khung từng tờ"* (tool `describe_drawing`).
2. **Dọn màn hình** trong bản vẽ mới trước khi dựng:
   ```
   GRIDMODE 0          (tắt lưới)
   UCSICON OFF         (tắt biểu tượng trục tọa độ)
   FILLMODE 1          (mũi tên con trỏ hiện đặc)
   NAVVCUBEDISPLAY 0   (ẩn ViewCube)
   NAVBARDISPLAY 0     (ẩn thanh điều hướng)
   VPCONTROL 0         (ẩn nhãn [-][Top][2D Wireframe])
   ```
   Ghi lại giá trị cũ của ba biến cuối để trả lại sau khi quay (thường là 3, 1, 1).
3. **Phóng to cửa sổ AutoCAD**, rồi quay bằng OBS hoặc phần mềm quay màn hình. Bắt đầu quay vài giây trước khi gọi `swarm_rebuild`, dừng quay vài giây sau khi xong.
4. **Thời lượng gợi ý**: 30-60 giây; 15-20 con trỏ trông đông vui mà vẫn nhìn rõ.
5. **Con trỏ** giữ cỡ cố định trên màn hình; zoom giữa chừng cũng không phình to. Nhãn trên con trỏ là tên layer đã bỏ dấu.
6. **Âm thanh**: `sound: true` phát tiếng click/gõ phím trong AutoCAD (cần phần mềm quay thu được âm thanh hệ thống). Cũng có thể lồng tiếng và nhạc sau khi quay.

## 9. Cài song song với AutoCAD MCP gốc

SRAutoCAD MCP dùng tên, cổng, lệnh và thư mục riêng, nên cài chung với AutoCAD MCP được:

| | AutoCAD MCP | SRAutoCAD MCP |
|---|---|---|
| Extension trong Claude | `autocad-mcp` | `srautocad-mcp` |
| Add-in trong AutoCAD | `AcadMcpBridge.bundle` | `SRAcadMcpBridge.bundle` |
| Cổng | 9877 | 9878 |
| Lệnh AutoCAD | `MCPSTATUS`, `MCPSTART`, `MCPSTOP`, `MCPPORT`, `MCPLOG` | `SRMCPSTATUS`, `SRMCPSTART`, `SRMCPSTOP`, `SRMCPPORT`, `SRMCPLOG`, `SRSWARM`, `SRSWARMSTOP` |
| Cấu hình và log | `%APPDATA%\AcadMcp` | `%APPDATA%\SRAcadMcp` |

- Bản vẽ do bản nào tạo cũng giữ cùng dữ liệu view (`ACADMCP_VIEW`, `ACADMCP_STORE`), nên bản này sửa được bản vẽ của bản kia.
- Khi bật cả hai extension, Claude thấy mỗi tool vẽ hai lần. Nên **tắt extension không dùng** trong *Settings > Extensions* cho gọn; bridge trong AutoCAD cứ để cả hai.

## 10. Lệnh AutoCAD và cấu hình

| Lệnh | Tác dụng |
|---|---|
| `SRMCPSTATUS` | Trạng thái bridge và đường dẫn file log. |
| `SRMCPSTART` | Bật bridge (khi bị tắt hoặc cổng vừa được giải phóng). |
| `SRMCPSTOP` | Tắt bridge. |
| `SRMCPPORT` | Đổi cổng (1024-65535). Sau đó đổi cùng số cổng trong Claude: *Settings > Extensions > SRAutoCAD MCP > Configure*. |
| `SRMCPLOG` | Mở file log bằng Notepad. |
| `SRSWARM` / `SRSWARMSTOP` | SwarmRebuild gõ tay (mục 7). |

Cấu hình (cổng, tự bật) nằm trong `%APPDATA%\SRAcadMcp\settings.json`; log ở `%APPDATA%\SRAcadMcp\bridge.log`.

## 11. Xử lý sự cố

| Hiện tượng | Cách xử lý |
|---|---|
| Claude báo *Cannot connect to AutoCAD at 127.0.0.1:9878* | Mở AutoCAD và đợi nó tải xong (1-2 phút với bản vẽ lớn). Gõ `SRMCPSTATUS`. Nếu báo STOPPED, gõ `SRMCPSTART`. |
| AutoCAD báo *Unknown command "SRMCPSTATUS"* | Bridge chưa được cài hoặc chưa nạp: kiểm tra thư mục ở mục 4, thoát hẳn và mở lại AutoCAD, chọn **Always Load** khi được hỏi (nếu lần trước lỡ chọn *Do Not Load*, mở lại AutoCAD để được hỏi lại). |
| `SRMCPSTART` báo không mở được cổng | Có chương trình khác dùng cổng 9878. Đổi cổng bằng `SRMCPPORT` và đổi cùng số trong Configure của extension. |
| Tool báo *SwarmRebuild is rebuilding the drawing...* | Đang có lượt dựng. Đợi xong (`swarm_status`) hoặc `swarm_stop`. |
| `swarm_rebuild` báo *The open drawing is not empty* | Tạo bản vẽ mới trước, hoặc truyền `allow_existing: true`. |
| `swarm_rebuild` báo *No visible object ... lies in the window* | Vùng `window` không trúng đối tượng nào, hoặc tọa độ không phải của bản vẽ nguồn. Kiểm tra lại bằng lệnh `ID` trong bản vẽ nguồn. |
| Nét vẽ quá nhỏ trên màn hình | Bản vẽ nguồn có nhiều tờ rải xa: dùng `window` (mục 8). |
| Mũi tên con trỏ rỗng | `FILLMODE` đang là 0: gõ `FILLMODE 1`. |
| Sau khi cập nhật, AutoCAD lại hỏi có nạp DLL không | Bình thường: mỗi bản bridge là một file mới. Chọn **Always Load**. |
| Công cụ báo bridge cũ hơn server | Chạy lại `install_autocad_bridge` (mục 4) rồi khởi động lại AutoCAD. |
| Có AutoCAD 2025 trở lên | Chưa hỗ trợ (cần bản bridge cho .NET 8). |

Khi cần tìm nguyên nhân, mở log bằng `SRMCPLOG`.

## 12. Gỡ cài đặt

1. Claude Desktop: *Settings > Extensions*, chọn **SRAutoCAD MCP**, **Uninstall**.
2. Đóng AutoCAD, xóa thư mục `%APPDATA%\Autodesk\ApplicationPlugins\SRAcadMcpBridge.bundle`.
3. (Tùy chọn) Xóa `%APPDATA%\SRAcadMcp` (cấu hình và log).

AutoCAD MCP gốc (nếu có) không bị ảnh hưởng.

## 13. Build từ mã nguồn

Chỉ cần khi sửa mã.

**Cần có:** Node.js 18 trở lên; trình biên dịch C# Roslyn của Visual Studio hoặc *Visual Studio Build Tools* (workload C#); AutoCAD 2021-2024 trên máy để lấy các DLL tham chiếu (`accoremgd.dll`, `acdbmgd.dll`, `acmgd.dll`).

```
git clone https://github.com/2ez4gcx/SRAutoCAD-MCP.git
cd SRAutoCAD-MCP\mcpb
npm ci
npm run build
npm test
```

Kết quả trong `mcpb\dist\`:

- `srautocad-mcp-<phiên bản>.mcpb`: extension cho Claude Desktop.
- `SRAcadMcpBridge-<phiên bản>.bundle.zip`: bridge để cài tay.

Biến môi trường khi build:

| Biến | Dùng khi |
|---|---|
| `ACAD_DIR` | AutoCAD không nằm ở `C:\Program Files\Autodesk\AutoCAD 2024` (hoặc 2023/2022/2021). |
| `CSC` | Muốn chỉ định `csc.exe` khác. |
| `SKIP_BRIDGE=1` | Máy không có AutoCAD: chỉ build server và kiểm tra manifest (CI dùng chế độ này). |

Lưu ý: AutoCAD giữ khóa file DLL đã nạp. Nếu bạn đã `NETLOAD` file trong `bridge\dist` để thử, phải đóng AutoCAD trước khi build lại.

Mã SwarmRebuild nằm trong `bridge/src/Swarm*.cs`; ba tool phía Claude nằm cuối `mcpb/src/index.mjs` (phần `SwarmRebuild`).

## 14. Phát hành bản mới

1. Đổi số phiên bản ở **cả bốn chỗ** (build sẽ báo lỗi nếu ba chỗ đầu lệch nhau):
   - `mcpb/package.json` (`version`)
   - `mcpb/manifest.json` (`version`)
   - `bridge/src/Bridge.cs` (`VERSION = "..."`)
   - `server.json` (`version`, `packages[0].version`, đường dẫn tải trong `packages[0].identifier`, thẻ phiên bản trong `icons[0].src`)
2. `npm run build` và `npm test` trong `mcpb`.
3. Cập nhật `packages[0].fileSha256` trong `server.json` bằng mã SHA-256 của file `.mcpb` vừa build:
   ```powershell
   (Get-FileHash mcpb\dist\srautocad-mcp-<phiên bản>.mcpb -Algorithm SHA256).Hash.ToLower()
   ```
4. Commit, đẩy lên, rồi tạo release kèm hai file:
   ```
   gh release create v<phiên bản> mcpb/dist/srautocad-mcp-<phiên bản>.mcpb mcpb/dist/SRAcadMcpBridge-<phiên bản>.bundle.zip --title "SRAutoCAD MCP <phiên bản>"
   ```

Workflow `publish-mcp-registry` (chạy tay: *Actions > publish-mcp-registry > Run workflow*) đăng phiên bản ghi trong `server.json` lên MCP Registry với tên `io.github.2ez4gcx/srautocad-mcp`. Chỉ chạy sau khi release của phiên bản đó đã có file `.mcpb` (registry tải file về và so mã SHA-256). Một phiên bản đã đăng thì không sửa được nữa: sửa gì cũng phải ra phiên bản mới.

## 15. Cập nhật theo AutoCAD MCP gốc

Repo này giữ nguyên lịch sử của AutoCAD MCP; remote `upstream` trỏ về `https://github.com/2ez4gcx/autocad-mcp.git`.

```
git fetch upstream
git merge upstream/main
```

Khi gộp, giữ các tên riêng của bản SR (đừng để bản gốc ghi đè):

- `Bridge.cs`: cổng mặc định 9878, thư mục `SRAcadMcp`, tên luồng `SRAcadMcpBridge`, lệnh `SRMCP*`, hàm LISP `srmcp-return`, `VERSION` của bản SR.
- `Lisp.cs`: `srmcp-return`, `srmcp:code`, `srmcp:r`, `srmcp:echo`.
- `build.mjs`: `SRAcadMcpBridge`, mã `ProductCode`/`UpgradeCode` riêng, phần chép thư mục `sounds`.
- `index.mjs`: tên server `srautocad`, cổng mặc định 9878, tên bundle `SRAcadMcpBridge.bundle`, chữ `SRMCPSTATUS`/`SRMCPSTART`, phần `SwarmRebuild`.
- `manifest.json`, `package.json`, `server.json`: tên `srautocad-mcp`, tên hiển thị *SRAutoCAD MCP*, cổng 9878, ba tool `swarm_*`.
- `unit-test.mjs`: số tool (bản gốc + 3).

Sau khi gộp: `npm run build`, `npm test`, chạy thử một lượt `swarm_rebuild` trong AutoCAD.
