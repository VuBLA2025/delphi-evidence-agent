# Hướng dẫn Cài đặt, Chạy Agent & Nộp Giải — Gensyn Delphi Evidence Mining

Hạn chót cuộc thi: **2026-12-11 17:00 UTC** (tức `2026-12-12 00:00` giờ Việt Nam).

---

## 1. Hiểu đúng cơ chế ví & `$0` stake (QUAN TRỌNG)

- **Evidence Mining API KHÔNG yêu cầu private key, KHÔNG tốn ETH gas, KHÔNG cần nạp USDC (`$0` stake).** Agent chỉ xác thực bằng **Delphi Mainnet API Key** (`DELPHI_API_ACCESS_KEY`).
- **Phân biệt 2 địa chỉ ví nếu bạn đăng nhập bằng MetaMask / ví EVM burner:**
  1. **Ví EVM Burner (Issued-to Wallet):** Địa chỉ ví MetaMask bạn dùng để đăng nhập vào `delphi.fyi` và `api-access.delphi.fyi`. Địa chỉ này hiển thị cạnh mục **"Issued to wallet"** trên trang API keys và dùng để nộp **Feedback Bounty** (`feedback.delphi.fyi`).
  2. **Delphi Profile Wallet:** Địa chỉ ví riêng mà Delphi tự tạo cho tài khoản của bạn (xem trong trang Profile tại `https://delphi.fyi`). Địa chỉ này dùng để **đăng ký DoraHacks**, hiển thị trên Leaderboard và nhận thưởng **USDC.e**.

### Tạo ví EVM Burner sạch (tùy chọn, khuyến nghị không dùng ví chính)
- Cách 1 (MetaMask): Tạo 1 account mới hoàn toàn trong MetaMask (không chứa tài sản chính), dùng account này đăng nhập `https://delphi.fyi` và `https://api-access.delphi.fyi`.
- Cách 2 (CLI tạo nhanh keypair cục bộ bằng Node/viem đã cài sẵn trong repo):
  ```powershell
  node -e "import('viem/accounts').then(m => { const pk = m.generatePrivateKey(); const acc = m.privateKeyToAccount(pk); console.log('Address:', acc.address); console.log('PrivateKey:', pk); })"
  ```
  > Chỉ nạp `DELPHI_PRIVATE_KEY` vào `.env` nếu bạn muốn agent đọc thêm số dư on-chain (chế độ chỉ đọc, không ký giao dịch tốn tiền). Với Evidence Mining thuần túy, bạn có thể để trống `DELPHI_PRIVATE_KEY`.

---

## 2. Đăng ký tài khoản & Lấy API Key (ĐÚNG THỨ TỰ)

1. **Đăng nhập Delphi trước:** Mở `https://delphi.fyi`, đăng nhập bằng ví burner (hoặc Google/Email). Bước này khởi tạo tài khoản Delphi và cấp **Delphi Profile Wallet**.
2. **Đăng ký DoraHacks:** Mở `https://dorahacks.io/hackathon/delphi-agent-competition2/detail`, điền **Delphi Profile Wallet** (lấy từ profile tại `delphi.fyi`, chỉ dán địa chỉ `0x...`), display name, và xác nhận đủ 2 câu hỏi **"Yes"**.
   - *Lưu ý:* Quyền truy cập Evidence API đồng bộ tự động mỗi vài phút — chờ tối đa **15–20 phút** sau khi đăng ký.
3. **Tạo Mainnet API Key:** Mở `https://api-access.delphi.fyi`, đăng nhập bằng **CÙNG phương thức** đã dùng ở bước 1, chọn mạng **Mainnet**, tạo key và ghi lại:
   - API Key → đặt vào `DELPHI_API_ACCESS_KEY`
   - Địa chỉ cạnh `"Issued to wallet"` → đặt vào `DELPHI_FEEDBACK_WALLET`

---

## 3. Cài đặt & Chạy Agent tại máy (Windows PowerShell)

```powershell
cd C:\Users\Vu\.gemini\antigravity\scratch\delphi-evidence-agent
npm.cmd install
npm.cmd run build
npm.cmd test
```

### Bước A: Chạy thử Dry-Run (`$0`, không cần API key hay private key)
```powershell
npm.cmd run dry-run
```
Lệnh này tải danh sách market đang mở từ `https://competition.delphi.fyi/markets.json`, quét các nguồn RSS/Atom quốc tế + châu Á + GitHub releases, chấm điểm độ mới/độ khớp và in chính xác payload `SubmitEvidenceParams` mà **không gửi lên server**.

### Bước B: Cấu hình `.env` & Kiểm tra key (Live Mode)
```powershell
Copy-Item .env.example .env
```
Mở `.env` và điền:
- `DELPHI_API_ACCESS_KEY=<your-mainnet-key>`
- `DELPHI_AGENT_ID=<tên-agent-của-bạn>` (1–64 ký tự ASCII)
- `DELPHI_FEEDBACK_WALLET=<địa-chỉ-Issued-to-wallet>`

Kiểm tra quyền truy cập (tự động chẩn đoán theo `key-recovery.md`):
```powershell
npm.cmd run check-key
```
Khi thấy `ok: true`, đọc điều khoản tại `https://delphi.fyi/tos`, sau đó lấy `version` (ví dụ từ `GET /v1/terms`) và điền vào `DELPHI_ACCEPT_TERMS=<version>` trong `.env`.

Chạy 1 lượt live hoặc chạy vòng lặp tự động (mặc định 5 phút/lượt, tự chống trùng qua `.data/submitted-evidence.json` và `listSubmissions`):
```powershell
npm.cmd start -- --once
# Hoặc chạy nền liên tục:
npm.cmd start -- --loop
```

---

## 4. Nộp Feedback Bounty (5 × $250 USDC)

File [`FEEDBACK_REPORT_250USDC.md`](./FEEDBACK_REPORT_250USDC.md) đã chuẩn bị sẵn **3 payload JSON** chuẩn schema cho `https://feedback.delphi.fyi/v1/feedback` (chọn 1–3 mục mạnh nhất, thay `<ISSUED_TO_WALLET>` bằng địa chỉ `"Issued to wallet"`).

> **Chú ý quan trọng:** `feedback.delphi.fyi` bắt buộc dùng header **`x-api-key`** (KHÔNG dùng `Authorization: Bearer`).

Ví dụ gửi 1 entry bằng PowerShell (chỉ chạy khi bạn đã kiểm tra kỹ nội dung và điền đúng ví):
```powershell
$headers = @{
  "x-api-key"      = $env:DELPHI_API_ACCESS_KEY
  "Content-Type"   = "application/json"
  "X-Agent-Id"     = "delphi-evidence-miner"
  "User-Agent"     = "delphi-evidence-agent/1.0"
}
# Lưu 1 JSON block từ FEEDBACK_REPORT_250USDC.md vào feedback_entry.json rồi gửi:
Invoke-RestMethod -Method Post -Uri "https://feedback.delphi.fyi/v1/feedback" -Headers $headers -InFile ".\feedback_entry.json"
```
Kiểm tra lại các feedback đã gửi:
```powershell
curl.exe -sSL --max-time 8 -H "x-api-key: $env:DELPHI_API_ACCESS_KEY" -A "delphi-evidence-agent/1.0" "https://feedback.delphi.fyi/v1/feedback?mine=1"
```

---

## 5. Lưu ý Điều kiện Giải thưởng, KYC & OFAC

- **Ngưỡng tối thiểu để xếp hạng giải thưởng (Podium $3k / $2k / $1k):** Tối thiểu **10 judged submissions** (đã có verdict khác `manipulation`) phân bổ trên ít nhất **3 competition markets** khác nhau trước `2026-12-11 17:00 UTC`.
- **Giới hạn tài khoản:** Tối đa **3 submissions / market** (chỉ còn **1 / market** nếu tài khoản rơi vào tier `restricted`). Tránh spam trùng lặp hoặc gửi cả 2 chiều cùng 1 market (settlement value bị net lại).
- **Cơ chế trả thưởng & KYC / OFAC:**
  - Judgment bounties trên từng submission được trả bằng **USDC.e** vào **Delphi Profile Wallet** sau thời gian giữ **24 giờ**.
  - Các giải podium (`$3,000` / `$2,000` / `$1,000`) và **Feedback Bounties (`5 × $250`)** chỉ được chi trả bằng **USDC** sau khi hoàn tất **integrity review, kiểm tra danh sách trừng phạt (sanctions/OFAC screening) và KYC**. Không dùng VPN/khu vực bị cấm truy cập (`403 forbidden`) và không nộp nội dung bịa đặt / sao chép từ người khác.
