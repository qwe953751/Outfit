# 私人衣櫃與 AI 穿搭網站｜使用者流程圖 v1.14

2026-12-21

本版更新 F03 的派工：GPT 與 Gemini 都先派給私人 Mac，Mac 30 秒內沒領、逾時或失敗時由 24 小時開機的公司 Windows 接手。v1.12 的 Gemini 單獨列出與「新對話」不變。現行驗收進度見 [TODO #2](../TODO.md#2-視覺-ai-模型全圖推薦與拍照找衣實測串接)。

綠色代表使用者操作，灰色代表系統或 AI，橘色代表需要確認或處理。

## F01 日常使用總流程

登入後可管理私人衣櫃、拍照找衣或收藏靈感。入庫與收藏都會自動存檔。

```mermaid
flowchart TD
    N1["預選 Frank，輸入密碼（F08）"]:::user
    N2["私人衣櫃<br/>新增單品 F02／按類別選衣"]:::user
    N3["拍照找衣服 F02<br/>看候選 → 本人確認"]:::user
    N4["靈感收藏 F05<br/>新增靈感／選已有參考圖"]:::user
    N5["今日搭配工作台 F03<br/>從左側聊天問「今天怎麼穿」"]:::user
    N6["同頁看 GPT 今日首選、風格候選與共識<br/>選卡後可從聊天續聊 F07"]:::system
    N7["儲存我的搭配<br/>保留單品、靈感與條件"]:::user
    N8["穿著後補實穿照<br/>確認所穿單品、記下心得<br/>回饋下次推薦"]:::user
    N1 --> N2
    N1 --> N3
    N1 --> N4
    N2 --> N5
    N3 --> N5
    N4 --> N5
    N5 --> N6
    N6 --> N7
    N7 --> N8
    N8 -.->|之後重開搭配| N7
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

原圖存入 Drive，資料寫入 Sheets。兩個入口的共用存檔與查回方式見 F06。

F03 與 F07 描述訂閱 Worker 啟用後，搭配 v1.14 規格的流程。

## F02 私人衣櫃・單品入庫與辨認

上傳你已擁有的上衣、褲子、外套等。可以一次入庫多件，也可以為同一件衣服補照片。

```mermaid
flowchart TD
    N1["我的衣櫃 → 新增單品<br/>手機拍照／選取原檔"]:::user
    N2["單件多照或批次多件<br/>調整分組與主圖"]:::user
    N3["AI 建議分類並比對<br/>只列本人衣櫃候選"]:::system
    N4{"你能確認<br/>是同一件嗎？"}:::decision
    N5["選擇既有單品卡<br/>沿用原編號補照片"]:::user
    N6["確認名稱、上衣／褲子等類別<br/>選填顏色、尺寸、位置"]:::user
    N7["按「確認入庫」<br/>新增單品或補照"]:::user
    N8["自動儲存原圖至 Drive<br/>寫入 Items 與 Photos（F06）"]:::system
    N9["顯示已入庫<br/>可按類別找到或加入搭配"]:::user
    N10["保留待確認<br/>可補拍或手動搜尋"]:::warn
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 -->|是| N5
    N4 -->|都不是| N6
    N4 -->|不確定| N10
    N5 --> N7
    N6 --> N7
    N7 --> N8
    N8 --> N9
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

從「拍照找衣」確認同件後也可直接選衣。確認補照或新增時，才執行存檔。

## F03 問一次，同頁看 GPT 首選與雙模型共識

桌面在左側問、右側挑搭配卡。手機在同一頁上下瀏覽。可以直接問「我要去 BABYMONSTER 台灣演唱會，怎麼穿？」或選填衣物、靈感、場合與天氣。

```mermaid
flowchart TD
    Ask["左側直接提問<br/>可選衣物、靈感或指定用自己的衣櫃"]:::user
    Prompt["本輪帶入必讀的共用 AI prompt<br/>先理解場合與穿搭需求"]:::system
    Enabled{"Worker 已啟用<br/>並登入、已連結 Google？"}:::decision
    Rules["顯示規則引擎的搭配"]:::system
    Event{"有提到具體活動？"}:::decision
    Lookup["自動查場次、場地及 dress code<br/>區分主辦規定與粉絲應援"]:::system
    Photos{"這輪需要照片？"}:::decision
    Check{"本輪所需照片已同步？"}:::decision
    Fix["提示補圖或改用文字條件"]:::warn
    Job["以同一份問題、條件及查證結果<br/>建立 GPT 與 Gemini 任務"]:::system
    Drive["憑本輪租約經 Outfit 後端取圖<br/>只取清單內的預覽圖並核對雜湊"]:::system
    Models["兩個模型各自推薦<br/>GPT 與 Gemini 都先派私人 Mac<br/>公司 Windows 接手沒完成的任務"]:::system
    First["各自顯示回覆與搭配卡<br/>GPT 的首選與候選排在前面"]:::system
    Shared["有符合門檻的重疊才補上共識<br/>保留兩邊的搭配與目前選擇"]:::system
    Choose["看搭配、儲存或挑一套續聊 F07"]:::user
    Ask --> Prompt --> Enabled
    Enabled -->|否| Rules
    Enabled -->|是| Event
    Event -->|是| Lookup --> Photos
    Event -->|否| Photos
    Photos -->|否，文字即可| Job
    Photos -->|是| Check
    Check -->|否| Fix
    Fix -.-> Ask
    Check -->|是| Job
    Job -->|有照片| Drive --> Models
    Job -->|沒有照片| Models
    Models -->|任一模型完成| First --> Choose
    Models -->|兩者都完成| Shared --> Choose
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

### 可複製的流程文字

1. 在「筆記 → 穿搭 Prompt」編輯並儲存。每次送出 Worker 任務，從目前衣櫃讀取已儲存版本作為本輪參考，派送給參與該輪的模型。Agent 以你這輪的問題和限制為準。
2. 提到活動時先查場次和 dress code，再給穿搭。各場不同就分場次列出。查無可信規則時明說，依已知條件推薦。
3. 沒選衣或圖可直接文字推薦。選單品附所選單品圖，帶靈感附所選靈感圖，兩者同時選就一起附。指定用自己的衣櫃才讀取完整的可穿衣櫃。
4. GPT 先給首選及風格候選。Gemini 用同一份已查證的場次與服裝條件，另外給自己的回覆與搭配。兩邊符合門檻時再補上共識。

有照片時，Worker 憑有效租約經 Outfit 後端唯讀取得本輪清單內的預覽圖。文字推薦可直接送出，也不需要照片授權。送出前，輸入欄上方會列出這輪要附的單品和照片。

| 左側聊天出現的狀況 | 你可以怎麼做 |
| --- | --- |
| 派工或處理中 | 程式顯示正在確認裝置，或由哪台處理 GPT。可繼續瀏覽既有卡片。 |
| GPT 已回覆，等 Gemini | 先看今日首選、各候選名稱與穿法。送出訂閱任務期間，下一則訊息等本輪結束再送。 |
| 共識已補上 | 可另外選共識卡。原本選中的卡與兩個模型的回覆都保留。 |
| 兩個模型完成，沒有高度重疊 | 繼續從 GPT 與 Gemini 的搭配挑。 |
| Gemini 無法完成 | 畫面提示共識暫缺。GPT 已完成的結果可使用。 |
| GPT 無法完成，Gemini 已回覆 | 可先用 Gemini 的搭配，或重試這輪。 |
| 兩台都無法完成 GPT 或輸入核對失敗 | 畫面提示失敗原因，可重新送出。 |

共識只比對同一場次的候選。實際衣櫃單品依編號判斷，一般穿搭依部位的服裝類型及配色判斷，再檢查上衣、下身及其他部位是否重疊。至少兩個由模型自行選的部位相同，且相同部位占可比較部位至少三分之二，才顯示為共識。門檻、模型及派工細節見 [專案計劃 05](Outfit_專案計劃與驗收_v1.14.md#05-ai-推薦的行為約定)。

## F03A 有衣服但還沒入庫，怎麼補進 OOTD

若規則引擎的理想搭配或既有草稿有待補部位，可從卡片處理。想讓補件出現在後續 Worker 推薦，先正式入庫並同步。

```mermaid
flowchart TD
    N1["你選了想穿的方案<br/>點開待確認的深棕樂福鞋"]:::system
    N2{"你有這件<br/>或可替代的嗎？"}:::decision
    N3["有，選衣櫃的相近單品<br/>用該單品卡替換"]:::user
    N4["有，還沒入庫<br/>說款式與顏色，可附照片"]:::user
    N5["沒有或先略過<br/>從衣櫃找替代品"]:::user
    N6["沿用已入庫單品<br/>讀取原卡和照片"]:::system
    N7["確認已擁有並本次暫用<br/>想正式建檔可進 F02"]:::system
    N8["有合用替代就換入<br/>仍缺件就保留草稿"]:::system
    N9["補齊後存搭配｜仍缺可存靈感"]:::user
    N1 --> N2
    N2 --> N3
    N3 --> N6
    N2 --> N4
    N4 --> N7
    N2 --> N5
    N5 --> N8
    N6 --> N9
    N7 --> N9
    N8 --> N9
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

## F04 從已收藏靈感到實穿回饋

新增靈感並儲存原圖與資料後（F05），可用參考圖帶入工作台，搭配後留下實穿照片。

```mermaid
flowchart TD
    N1["開啟已收藏的靈感<br/>從 Sheets 和 Drive 查回"]:::user
    N2["記下喜歡的元素<br/>配色、輪廓、層次"]:::user
    N3["用這張靈感搭配<br/>帶入工作台 F03"]:::user
    N4["儲存我的搭配<br/>連結靈感與單品"]:::user
    N5["也可直接補登<br/>過去的實穿照片"]:::user
    N6["穿著後上傳實穿照<br/>可連到已儲存搭配"]:::user
    N7["提出可能的單品關聯<br/>由本人確認"]:::system
    N8["記錄日期、場合、心得<br/>保存實際穿的單品"]:::user
    N9["回看實穿日記<br/>從照片反查單品與靈感"]:::user
    N10["相似場合參考實穿心得<br/>確認後也可存為偏好 F07"]:::system
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 --> N6
    N6 --> N7
    N7 --> N8
    N5 --> N7
    N8 --> N9
    N9 --> N10
    N10 -.->|下次搭配| N3
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

一件衣服可參與多套搭配；同一套搭配可穿很多次。新實穿照片不自動新增衣服。

## F05 新增靈感、儲存與查回

靈感圖片與資料有自己的入口。儲存後可直接在收藏列表或搭配工作台開啟。

```mermaid
flowchart TD
    N1["靈感收藏 → 新增靈感<br/>上傳 AI 穿搭圖或參考截圖"]:::user
    N2["選主圖、確認標題<br/>選填來源、標籤、喜歡的元素"]:::user
    N3["按「儲存靈感」<br/>可在同一筆附多張圖"]:::user
    N4["Drive 保存原圖<br/>放到「靈感原圖」資料夾"]:::system
    N5["Sheets 寫入靈感資料<br/>Inspirations ＋ Photos"]:::system
    N6["核對完成後顯示已收藏<br/>可在收藏列表看見"]:::system
    N7["稍後從收藏開啟<br/>依名稱或風格找到靈感"]:::user
    N8["依靈感編號找到照片列<br/>用 Drive ID 取回圖片"]:::system
    N9["用這張靈感搭配<br/>帶入照片與備註（F03）"]:::user
    N10["Drive 上傳或 Sheets 登錄中斷時<br/>從失敗的階段接續（F06）"]:::warn
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 --> N5
    N5 --> N6
    N6 --> N7
    N7 --> N8
    N8 --> N9
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

靈感備註可修改，也可在同一筆收藏補圖。AI 以靈感指引整體搭配。

## F06 Drive 與 Sheets 自動存檔及查回

每位使用者自己的「Outfit 私人衣櫃」資料夾內放原圖與一份原生 Google 試算表，存檔與查回均用固定編號。網站使用限時檔案票據，透過 Google Apps Script 將照片傳到本人的雲端硬碟。

```mermaid
flowchart TD
    N1["網站按下儲存<br/>入庫或新增靈感"]:::user
    N2["記錄任務與穩定編號<br/>同件補照沿用原編號"]:::system
    N3["依用途存至私人 Drive<br/>保留原圖格式與檔案 ID"]:::system
    N4["批次寫入 Sheets<br/>主資料列與 Photos 對應"]:::system
    N5["讀回核對主資料與照片<br/>檢查 Drive ID 對應"]:::system
    N6["核對通過後發布<br/>顯示已入庫／已收藏"]:::system
    N7["稍後開卡或請 Agent 查找<br/>單品或靈感"]:::user
    N8["找 Sheets 主資料編號<br/>對應 Photos 的檔案 ID"]:::system
    N9["依登入者權限取得限時票據<br/>透過 Apps Script 取回 Drive 圖片"]:::system
    N10["寫入失敗或資料未能核對<br/>顯示待同步，從失敗階段重試"]:::warn
    N11["雲端硬碟空間不足<br/>跳提醒，原圖先留在裝置<br/>清出空間後自動補傳"]:::warn
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 --> N5
    N5 --> N6
    N6 --> N7
    N7 --> N8
    N8 --> N9
    N3 -.->|上傳出錯| N10
    N4 -.->|寫入出錯| N10
    N3 -.->|空間不足| N11
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

原檔已存、表格未寫入時，只補寫 Sheets。重試沿用同一組編號，避免重複資料。刪除單品、靈感或實穿時，雲端硬碟的原圖與預覽圖移到垃圾桶，不永久刪除。

## F07 穿搭對話、改版與回饋

左側聊天上方會顯示目前選中的搭配和版本。欄內保留這個對話的問題、兩個模型的回覆及共識摘要。選好卡片後，可直接針對它問或調整。

```mermaid
flowchart TD
    Pick["從首選、候選、Gemini 或共識選一張卡<br/>左側聊天顯示卡片與目前版本"]:::user
    Action{"下一步要做什麼？"}:::decision
    Ask["問「這套下雨能穿嗎？」<br/>或「只換鞋」"]:::user
    Context["帶入共用 prompt、所選版本與本輪條件<br/>按追問附對應照片，交給 GPT"]:::system
    Result{"GPT 有回傳<br/>通過核對的單品改動？"}:::decision
    Reply["顯示回覆<br/>保留原版"]:::system
    Version["「只換鞋」只變更鞋履<br/>原版本仍有效才建立新版"]:::system
    New["改問新場合或按重配<br/>啟動新一輪 F03"]:::user
    Rate["對目前版本評價或儲存<br/>也可記錄實穿"]:::user
    Preference["需要沿用時確認為偏好<br/>之後推薦可帶入"]:::user
    Pick --> Action
    Action --> Ask
    Action --> New
    Action --> Rate
    Ask --> Context
    Context --> Result
    Result -->|僅回答或無可套用改動| Reply
    Result -->|有| Version
    Version --> Pick
    Rate --> Preference
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

1. **只問看法。** GPT 在左側答覆，卡片保留原版本。模型無法滿足固定限制時，保留回覆供你決定下一步。
2. **只換鞋。** 網站先核對鞋款與其他部位，再更新同一套的版本。等待回覆時若原目標已變，回覆仍可查看，改動不套到另一版。
3. **等候中離開分頁。** Worker 繼續處理。用同一分頁與登入狀態返回或重整，可接續看本輪進度。
4. **儲存、評價或記錄實穿。** 直接更新對應資料。需要跨次沿用的偏好由你確認。
5. **新對話。** 按左上方的「新對話」並確認，清掉訊息與還沒儲存的搭配，下一題不帶舊對話。衣櫃、必穿單品與已存搭配保留。

Outfit 使用本機衣櫃的站內對話續聊，一次一個對話。保留多個聊天主題與跨裝置對話同步列為後續項目。[專案計劃 05A–05C](Outfit_專案計劃與驗收_v1.14.md#05a-圍繞一套穿搭來回聊)

## F08 密碼登入與使用者切換

預選 Frank。每位使用者用自己的網站密碼，載入固定綁定的 Drive 與 Sheet。

```mermaid
flowchart TD
    N1["預選 Frank<br/>輸入自己的網站密碼"]:::user
    N2["開啟 Frank 的衣櫃<br/>右上角可切換使用者"]:::user
    N3["選擇另一個帳號<br/>輸入目標帳號的網站密碼"]:::user
    N4{"後端驗證<br/>密碼正確？"}:::decision
    N5["切換帳號<br/>載入固定的 Drive 與 Sheet"]:::system
    N6["查看新衣櫃與個人資料<br/>靈感、搭配、對話和偏好"]:::user
    N7["新的搭配與儲存<br/>歸到目前使用者"]:::user
    N8["顯示無法開啟<br/>保留目前衣櫃"]:::warn
    N9["已送出的 Worker 任務與結果歸原帳號<br/>新帳號只查看自己的工作台"]:::system
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 -->|驗證成功| N5
    N4 -->|驗證失敗| N8
    N5 --> N6
    N5 -.-> N9
    N6 --> N7
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

Frank 目前是預選帳號。若 Google 授權失效，保留原綁定並提示重新授權。

## F09 Drive 位置、格式與 Sheets 欄位表

每位使用者綁定自己雲端硬碟裡指定的 Drive 資料夾與自動建立的一份原生 Google 試算表，檔案佔本人的空間。連結中固定不變，解除連結後可改綁（F10）。預覽圖放本人雲端硬碟的 App 專屬空間，不在下表資料夾內。

Frank 範例｜編輯分享連結指定的 Drive 資料夾，作為自動建立的根目錄

| 目錄內的項目 | 存放內容 | 格式與範例 |
| --- | --- | --- |
| 單品原圖／ | 衣物、鞋、包、配件原檔 | PH-0001.jpg、PH-0002.heic |
| 靈感原圖／ | 穿搭參考圖原檔 | PH-0003.png |
| 實穿原圖／ | 實穿紀錄的原始照片 | PH-0004.jpg |
| Outfit 衣櫃資料 | 衣櫃與紀錄，和三個資料夾放同一層 | 原生 Google 試算表，分頁見下表 |

Google Sheets 分頁與主要欄位

| 分頁 | 一列代表 | 欄位與用途 |
| --- | --- | --- |
| Items | 一件已入庫單品 | item_id、名稱、類別、規格、擁有與可穿狀態、main_photo_id |
| Inspirations | 一筆穿搭靈感 | inspiration_id、標題、來源、備註、main_photo_id |
| Photos | 一張原始照片 | photo_id、entity_type、entity_id、原檔名、mime_type、drive_file_id |
| Outfits／OutfitItems／WearLogs | 一套搭配／一個部位／一次實穿 | 搭配與單品 ID、未入庫單品的文字快照、日期與實穿心得 |
| ChatSessions／Messages／Runs（後續規劃） | 一段對話／一則訊息／一次生成 | 主題、訊息、方案版本、所選單品與查證來源 |
| Feedback／Preferences | 一次回饋／一條偏好 | 對應搭配與原因、已確認偏好及適用情境 |

**查回範例**　單品 ITM-0001 → Photos 的 PH-0001 → 用 drive_file_id 取得原圖。

**格式規格**　原圖保留上傳格式。預覽與 AI 使用另產生的 JPEG／WebP，手機 HEIC 轉檔列入實測。Sheets 的 ID 欄用文字格式，實穿日期用 YYYY-MM-DD。

## F10 新增使用者和自動建立 Google 資料

這張圖描述「授權 Google」的建檔流程。使用者指定本人的 Google 雲端硬碟資料夾，網站帳號與 Google 資料權限各自驗證。也可用「只用連結」同步試算表，原圖保留在拍照裝置。[Google 雲端設定](../Google雲端設定.md)

```mermaid
flowchart TD
    N1["新增使用者<br/>填名稱與登入帳號"]:::user
    N2["貼上自己能編輯的 Drive 資料夾網址<br/>建立帳號時或之後皆可"]:::user
    N3["本人按「連結 Google」<br/>用自己的 Google 帳號授權一次"]:::user
    N4{"網站能在這個資料夾<br/>建立檔案嗎？"}:::decision
    N5["自動建三個原圖子資料夾<br/>以及含分頁的 Google Sheet"]:::system
    N6["綁定帳號和檔案 ID<br/>連結中不能換資料夾"]:::system
    N7["跳出原因與排查方式<br/>只能檢視、在垃圾桶、帳號不對、不是資料夾"]:::warn
    N8["使用者自行排查後<br/>按「重新檢查」同一個資料夾"]:::user
    N9["由本人設定網站密碼"]:::user
    N10["Google 資料與密碼都就緒<br/>啟用帳號，可登入（F08）"]:::system
    N11["解除連結<br/>停止同步，雲端硬碟檔案不刪"]:::user
    N12["可沿用或改貼任意資料夾<br/>新資料夾重建 Sheet 與原圖資料夾"]:::system
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 -->|有編輯權| N5
    N4 -->|有問題| N7
    N7 --> N8
    N8 --> N4
    N5 --> N6
    N6 --> N9
    N9 --> N10
    N6 -.->|想換資料夾| N11
    N11 --> N12
    N12 --> N3
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

建立中斷時，保留已產生的 ID，重試接續未完成的項目。Google 授權先保存，排查資料夾後「重新檢查」不必再授權。

Frank 原圖與試算表放在你提供的 Drive 連結指向的資料夾內。改綁別的資料夾時，舊資料夾的檔案不搬也不刪；改回原本的資料夾會接上那裡原本的試算表。
