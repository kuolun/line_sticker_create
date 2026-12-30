# LINE 貼圖製作工具

## 快速上手

| 情境 | 做法 |
|---|---|
| 本機開發 | 執行 `npm install` 安裝依賴，再執行 `npm run dev` 啟動開發伺服器 |
| 部署到 Cloudflare Pages | 到 GitHub repo 的 Settings → Secrets and variables → Actions 設定兩個 secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`。設好後把程式碼 push 到 `main` 分支，`.github/workflows/deploy.yml` 會自動建置並部署，第一次 push 時會自動建立 Cloudflare Pages 專案。本機用 wrangler 部署時，帳號改由 `CLOUDFLARE_ACCOUNT_ID` 環境變數或 `wrangler login` 提供，不要寫進 `wrangler.toml`（Pages 不支援 `account_id`）。 |
| 改網域 | 到 Cloudflare Dashboard 的 Pages 專案設定（Custom domains）新增自訂網域，依提示設定 DNS 即可 |

一個使用 React 開發的 LINE 貼圖工具，有兩個模式，在網頁最上面切換：

| 模式 | 做什麼 | 需要 API Key 嗎 |
|---|---|---|
| 靜態貼圖 | 用 Gemini API 生成角色和 8 宮格貼圖，去背、裁切、打包 | 需要，用自己的 Key |
| 動態貼圖 | 把會動的 GIF 轉成 LINE 動態貼圖（APNG） | 不需要，檔案也不會上傳 |

## 功能特色

### 動態貼圖

- 🎞️ **GIF 轉 LINE 動態貼圖**：自動調整尺寸、幀數、秒數、循環次數和檔案大小
- 🔒 **不用 API Key、不上傳**：全部在瀏覽器裡完成，網頁打開後斷網也能用
- ✅ **逐項檢查**：轉完會讀回檔案，列出每一項和 LINE 規定的比對

### 靜態貼圖

- 🔑 **API Key 管理**：安全輸入 Gemini API Key，可直接點擊按鈕前往申請
- 📊 **靈活選擇**：支援 1、8、16、24、32、40 張貼圖生成（預設 1 張，適合測試 API Key 和單張重生成）
- 🎨 **角色生成**：根據主題生成角色，或上傳自己的角色圖片
- ✏️ **文字描述生成**：AI 自動生成每張貼圖的描述和文字，可手動編輯
- 🖼️ **8宮格生成**：自動生成 2×4 布局的 8 宮格圖片
- 🎭 **自動去背**：使用智能算法自動去除背景
- ✂️ **自動裁切**：將 8 宮格自動裁切為單張貼圖
- 👀 **即時預覽**：每個步驟都可預覽結果
- 📦 **一鍵下載**：打包成 ZIP 檔案，一鍵下載全部圖檔

## 使用流程

### 動態貼圖

1. **切到「動態貼圖」**，選一個 GIF，或直接拖進來
2. **看檢查表**：五項都是 ✓ 才會出現下載按鈕
3. **下載貼圖**：檔名結尾是 `.png`，內容是會動的 APNG

目前一次只能轉一個 GIF，還不能去背，送審前請用背景透明的 GIF。

### 靜態貼圖

1. **填入 Gemini API Key**（可點擊「申請 API Key」按鈕前往 Google AI Studio 申請）
2. **選擇創作張數**（1、8、16、24、32 或 40 張，預設為 1 張）
3. **填入主題描述或上傳角色圖片**
4. **生成角色**（白色背景，用於確認角色是否符合要求）
5. **生成文字描述**（AI 自動生成，可手動編輯）
6. **生成 8 宮格貼圖**（自動生成、去背、裁切）
7. **預覽結果**
8. **打包下載**

## 技術棧

- **React 18** - 前端框架
- **Vite** - 構建工具
- **Google Gemini API** - AI 圖片生成和文字生成
  - **gemini-3.1-pro-preview** - 用於生成文字描述
  - **gemini-nano-banana-3** (Nano Banana 3) - 用於生成實際圖片
- **Canvas API** - 圖片處理（8宮格組合、裁切、去背）
- **JSZip** - ZIP 檔案打包
- **Web Worker + pako** - 動態貼圖轉檔（GIF 解碼、縮放、減色、APNG 編碼），不依賴 Canvas，同一份程式可以在 Node 裡測試

## 安裝與使用

### 1. 安裝依賴

```bash
npm install
```

### 2. 啟動開發伺服器

```bash
npm run dev
```

### 3. 取得 Gemini API Key

1. 在工具中點擊「申請 API Key」按鈕，或直接前往 [Google AI Studio](https://aistudio.google.com/)
2. 登入您的 Google 帳號
3. 創建新的 API Key
4. 複製 API Key 備用

### 4. 使用工具

按照步驟提示操作：
1. 輸入 Gemini API Key（可點擊「申請 API Key」按鈕前往申請）
2. 選擇要生成的貼圖張數（預設為 1 張，適合測試）
3. 輸入主題描述或上傳角色圖片
4. 生成並確認角色
5. 生成並編輯文字描述
6. 生成 8 宮格貼圖
7. 預覽並下載

## 專案結構

```
├── src/
│   ├── main.jsx                   # 應用入口
│   ├── Root.jsx / Root.css        # 切換靜態和動態模式
│   ├── App.jsx / App.css          # 靜態貼圖模式
│   ├── AnimatedMode.jsx / .css    # 動態貼圖模式
│   ├── index.css                  # 全局樣式
│   ├── animated/                  # 動態貼圖轉檔
│   │   ├── lineSpec.js                  # LINE 規格數字和合規檢查（官方改規格時改這裡）
│   │   ├── convertGif.js                # 轉檔流程，把下面幾個檔案串起來
│   │   ├── gifDecoder.js                # 讀 GIF
│   │   ├── timeline.js                  # 決定秒數、幀數、循環次數
│   │   ├── resize.js                    # 縮放
│   │   ├── palette.js                   # 減色
│   │   ├── apng.js                      # 寫出和讀回 APNG
│   │   ├── describeChanges.js           # 用白話說明轉檔時調整了什麼
│   │   ├── convertError.js              # 要顯示給使用者看的錯誤
│   │   ├── convertInBackground.js       # 網頁呼叫轉檔的入口
│   │   └── convert.worker.js            # 在背景執行轉檔
│   └── utils/
│       ├── gemini.js                    # Gemini API 文字生成
│       ├── characterGenerator.js        # 角色和貼圖生成
│       ├── imageUtils.js                # 圖片處理工具（8宮格、去背、裁切）
│       └── zipDownloader.js             # ZIP 打包下載工具
├── tests/                         # 動態貼圖轉檔的自動測試
├── index.html                     # HTML 模板
├── package.json                   # 專案配置
├── vite.config.js                 # Vite 配置
└── README.md                      # 說明文件
```

## 功能說明

### 動態貼圖轉檔

- 規格依據 LINE 官方的[動態貼圖準則](https://creator.line.me/ja/guideline/animationsticker/)，數字集中在 `src/animated/lineSpec.js`
- **尺寸**：先裁掉四周的透明空白（LINE 動態貼圖不要留白），再放大或縮小到 320×270 以內，至少一邊 270 以上
- **秒數**：LINE 只收 1、2、3、4 秒，會把播放速度調到最接近的整數秒。太短的動作會先重複幾次
- **幀數**：超過 20 幀會平均抽掉，第一幀和最後一幀一定保留。不足 5 幀會多重複幾次，時間不夠重複時才把停留最久的畫面拆開補足
- **循環次數**：在總長 4 秒以內盡量多播幾次
- **檔案大小**：超過 1MB 才會減少顏色，依序試 256、128、64 色。還是太大就縮到 LINE 允許的最小尺寸（長邊 270）再試一次

### 8 宮格生成

- 每張 8 宮格包含 2 列 × 4 行 = 8 格
- 每格尺寸：370×320px（符合 LINE 貼圖規範）
- 如果選擇的張數不是 8 的倍數，最後一張 8 宮格會用白色背景填充多餘的格子
- 裁切時只會裁切實際生成的貼圖，不會包含填充的白色背景

### 去背功能

- 使用基於顏色閾值的簡單去背算法
- 將接近白色的像素設為透明
- 可調整閾值參數（預設 240）

### 文字描述生成

- AI 自動生成每張貼圖的描述和要添加的文字
- 所有文字內容保證不重複
- 生成後可手動編輯每個描述和文字

### 張數選擇

- **1 張**：適合測試 API Key 是否有效，或僅需重新生成單張貼圖時使用
- **8、16、24、32、40 張**：正式製作 LINE 貼圖時使用（LINE 官方要求至少 8 張）

## 注意事項

### API 限制

- **必須開通付費**：使用的文字與圖片模型都沒有免費額度，免費版 API Key 會出現 429 錯誤
- **開通方式**：到 [Google AI Studio 專案頁面](https://aistudio.google.com/projects) 替 Key 所屬的專案設定付費

### 圖片生成

- 使用 **Nano Banana 3** 模型生成圖片
- 生成的圖片為白色背景（非透明）
- 使用內建去背功能將白色背景轉為透明

### 角色一致性

- 如果上傳角色圖片，後續生成的貼圖會以此為依據
- 如果使用 AI 生成角色，建議先確認角色是否符合要求再繼續

## 開發指令

```bash
# 開發模式
npm run dev

# 動態貼圖轉檔的自動測試
npm test

# 建置生產版本
npm run build

# 預覽生產版本
npm run preview
```

## 授權

MIT License

## 貢獻

歡迎提交 Issue 和 Pull Request！
