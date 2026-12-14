# 台北選票地圖

2026 年臺北市長選舉的全市里級地圖。首頁同時顯示 12 區、456 里。可搜尋行政區或里、切換票數差／得票率差，並在各里的明細展開投開票所和六位候選人的逐所票數。

## 啟動

需要 Python 3.10 以上。網站使用靜態 HTML、CSS、JavaScript 和本機資料檔，可用任何靜態網站服務。

```sh
python3 scripts/package_source.py
python3 -m http.server 8000 --directory dist
```

開啟 http://localhost:8000 。第一個指令產生站內的原始碼下載檔。

## 放上 GitHub

把專案內容推到 GitHub 儲存庫的 `main` 分支。在 **Settings → Pages → Build and deployment** 將 **Source** 設為 **GitHub Actions**。若第一次推送時尚未啟用 Pages，在 **Actions** 手動執行 **Validate and deploy GitHub Pages**。之後推送到 `main` 會驗證並部署，Pull Request 會先驗證。

## 更新與檢查

```sh
python3 scripts/update_data.py
python3 scripts/verify_data.py
node --check dist/app.js
```

- 更新程式下載中選會全市、行政區與逐所開票表，使用區級投開票所清單列出所有逐所網址。更新需要網路，逐所抓取通常需幾分鐘。
- 用 `--cache-dir .cache/cec` 保留來源檔，可接續中斷的下載。中選會更正票數時，使用預設指令或新的快取目錄重抓整批資料。
- 用 `--refresh-boundaries` 重抓臺北市民政局的里界圖，需要安裝 GDAL（Ubuntu 套件 `gdal-bin`）。程式將 TWD97 / TM2 轉為 WGS84，兩筆包含零面積線段的圖形只保留多邊形面。
- 資料檢核完成後才替換網站檔案。提交前可檢查各城市、區、里的票數及 CSV 是否同步。程式已鎖定 2026 年臺北市長選舉。

## 對接方式

使用中選會開票所的四碼編號對接選務專區的一般選舉人所屬村里，並以原住民選舉人所屬村里核對；註明僅因原住民議員選舉調整的投票所異動不改變市長選票的歸屬。站址屬於其他里時，以選民所屬里為準。本次 1,790 所皆可各自歸入一里。若日後資料出現跨里投開票所，程式會在產出前停止，待官方可拆分的資料確認。中選會與里界透過行政區及里名對接，再以 `CPTVID` 里代碼供地圖查詢。萬華區「糖廍里」對應里界圖中的「糖蔀里」。

每里先加總六位候選人票數，再以第一名的政黨決定顏色。深淺取第一名與第二名的票差。得票率差以兩人的票差除以全里有效票，乘以 100 後為百分點。藍綠候選人以外的領先使用棕色，同票使用灰色。

## 資料來源

- 選舉票數由中央選舉委員會提供。逐所原始開票網址保留於 CSV 與站內明細。[2026 計票查詢](https://vote.cec.gov.tw/2026-local/zh-TW/indexP.html)
- 投開票所所屬里與設置地點由中央選舉委員會提供。[中選會選務專區](https://info.cec.gov.tw/vote2026/voteSearch/?mode=vote&prvCityCode=63000)
- 里界由臺北市政府民政局提供。圖資資料集更新時間為 2026-09-21。[臺北市里界圖](https://data.taipei/dataset/detail?id=6b17b31d-4e16-495e-95b1-9fd1f47c80d8)
- 資料依政府資料開放授權條款第 1 版使用。[授權條款](https://data.gov.tw/license)

`dist/data/villages.csv` 是各里票數，`dist/data/stations.csv` 是逐所票數。兩份 CSV 採 UTF-8 BOM，方便試算表直接開啟。
