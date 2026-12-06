# 私人衣櫃與 AI 穿搭網站｜使用者流程圖 v1.5

2026-12-06

綠色代表使用者操作，灰色代表系統或 AI，橘色代表需要確認或處理。

## F01 日常使用總流程

登入後可管理私人衣櫃、拍照找衣或收藏靈感。入庫與收藏都會自動存檔。

```mermaid
flowchart TD
    N1["預選 Frank，輸入密碼（F08）"]:::user
    N2["私人衣櫃<br/>新增單品 F02／按類別選衣"]:::user
    N3["拍照找衣服 F02<br/>看候選 → 本人確認"]:::user
    N4["靈感收藏 F05<br/>新增靈感／選已有參考圖"]:::user
    N5["今日搭配工作台 F03<br/>問一次，同頁顯示兩組"]:::user
    N6["AI 讀取完整圖片庫<br/>提出 OOTD，可續聊與回饋 F07"]:::system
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

## F03 問一次，同頁看兩組 OOTD

兩組搭配直接出現在同一個結果頁。選你喜歡的一套即可。

```mermaid
flowchart TD
    N1["問「今天怎麼穿？」<br/>場合與必穿單品可選填"]:::user
    N2["依同一次提問準備兩組搭配<br/>帶入當前衣櫃、偏好與完整圖片"]:::system
    N3["AI 最佳 OOTD｜3-5 套<br/>依場合與風格推薦理想搭法<br/>可含衣櫃外單品"]:::user
    N4["依我的衣櫃｜3 套<br/>使用已入庫、目前可穿的單品<br/>可查看實拍衣物"]:::user
    N5["你自己挑一套<br/>想儲存或調整時再操作（F07）"]:::user
    N1 --> N2
    N2 --> N3
    N2 --> N4
    N3 --> N5
    N4 --> N5
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

衣櫃不足 3 套時，顯示實際套數和原因。挑選後想用未入庫衣物，可參考 F03A。

## F03A 有衣服但還沒入庫，怎麼補進 OOTD

看完兩組搭配後，有需要再從方案卡處理待確認單品。

```mermaid
flowchart TD
    N1["你選了想穿的方案<br/>點開待確認的深棕樂福鞋"]:::system
    N2{"你有這件<br/>或可替代的嗎？"}:::decision
    N3["有，選衣櫃的相近單品<br/>用該單品卡替換"]:::user
    N4["有，還沒入庫<br/>說款式與顏色，可附照片"]:::user
    N5["沒有或先略過<br/>請 AI 找已有的替代品"]:::user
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

「Outfit 私人衣櫃」內放原圖與一份原生 Google 試算表，存檔與查回均用固定編號。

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
    N9["依登入者權限讀取 Drive<br/>取得圖檔與對應的內容"]:::system
    N10["寫入失敗或資料未能核對<br/>顯示待同步，從失敗階段重試"]:::warn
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
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

原檔已存、表格未寫入時，只補寫 Sheets。重試沿用同一組編號，避免重複資料。

## F07 穿搭對話、改版與回饋

生成或重配時帶入完整圖片集合。簡單點評、實穿紀錄與存偏好使用對應資料。

```mermaid
flowchart TD
    N1["開始或重開穿搭主題<br/>說場合，選必穿或靈感"]:::user
    N2["取得條件與所選版本<br/>帶入衣櫃、適用的偏好"]:::system
    N3["Agent 提案與解釋<br/>網站核對單品與限制"]:::system
    N4["查看兩組並挑選搭配卡<br/>可點原單品或確認待補件"]:::user
    N5{"你接下來<br/>想怎麼做？"}:::decision
    N6["續聊並調整這套<br/>例如「只換鞋」"]:::user
    N7["點喜歡或不適合<br/>可以補充原因"]:::user
    N8["儲存搭配或回報實穿<br/>選擇這版，留下心得"]:::user
    N9["選「記為我的偏好」<br/>確認規則與適用場合"]:::user
    N10["以這版為基礎重配<br/>可回看原版"]:::system
    N11["評價連到該版本<br/>回看時顯示原因"]:::system
    N12["保存搭配或實穿<br/>保留單品與心得"]:::system
    N13["下次符合情境時<br/>帶入已確認偏好"]:::system
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 --> N5
    N5 --> N6
    N6 --> N10
    N5 --> N7
    N7 --> N11
    N5 --> N8
    N8 --> N12
    N5 --> N9
    N9 --> N13
    N10 -.-> N1
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

可以回看之前的搭配版本。當次意見跟著這段對話，跨次使用的偏好由你確認。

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
    N9["已送出的 AI 任務留在原衣櫃<br/>查詢、圖片快取、回覆與回寫皆按使用者分開"]:::system
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 -->|驗證成功| N5
    N4 -->|驗證失敗| N8
    N5 --> N6
    N6 --> N7
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

Frank 目前是預選帳號。若 Google 授權失效，保留原綁定並提示重新授權。

## F09 Drive 位置、格式與 Sheets 欄位表

每位使用者固定綁定指定的 Drive 資料夾與自動建立的一份原生 Google 試算表。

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
| ChatSessions／Messages／Runs | 一段對話／一則訊息／一次生成 | 主題、訊息、方案版本、所選單品與查證來源 |
| Feedback／Preferences | 一次回饋／一條偏好 | 對應搭配與原因、已確認偏好及適用情境 |

**查回範例**　單品 ITM-0001 → Photos 的 PH-0001 → 用 drive_file_id 取得原圖。

**格式規格**　原圖保留上傳格式。預覽與 AI 使用另產生的 JPEG／WebP，手機 HEIC 轉檔列入實測。Sheets 的 ID 欄用文字格式，實穿日期用 YYYY-MM-DD。

## F10 新增使用者和自動建立 Google 資料

管理者設定每人的 Drive 目的地。網站帳號與 Google 資料權限各自驗證。

```mermaid
flowchart TD
    N1["管理者新增使用者<br/>填名稱與登入帳號"]:::user
    N2["貼上 Drive 資料夾<br/>Google 編輯分享連結"]:::user
    N3["確認授權的 Google 身分<br/>驗證連結指向的資料夾"]:::system
    N4{"網站能在這裡<br/>建立檔案嗎？"}:::decision
    N5["自動建三個原圖子資料夾<br/>以及含分頁的 Google Sheet"]:::system
    N6["固定綁定帳號和檔案 ID<br/>可查看 Sheet 編輯連結"]:::system
    N7["保留待設定<br/>調整分享或重新授權"]:::warn
    N8["由本人設定網站密碼<br/>一次性設定流程"]:::user
    N9["Google 資料與密碼都就緒<br/>啟用帳號，可登入（F08）"]:::system
    N10["建立中斷時，保留已產生的 ID，重試接續未完成的項目。"]:::warn
    N1 --> N2
    N2 --> N3
    N3 --> N4
    N4 -->|有編輯權| N5
    N4 -->|權限不足| N7
    N5 --> N6
    N6 --> N8
    N8 --> N9
    classDef user fill:#E8F2EB,stroke:#246A60,color:#193A35
    classDef system fill:#EFF2F2,stroke:#D7E1DB,color:#193A35
    classDef warn fill:#FFF1D8,stroke:#D8B87B,color:#193A35
    classDef decision fill:#FFF1D8,stroke:#D8B87B,color:#193A35
```

Frank 原圖與試算表放在你提供的 Drive 連結指向的資料夾內。
