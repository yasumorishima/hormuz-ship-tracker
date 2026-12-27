# CLAUDE.md — hormuz-ship-tracker（cloud セッション用の引き継ぎ）

ホルムズ海峡の船舶監視。AIS（aisstream）の標本収集と、Sentinel-1 SAR からの船影検出を GitHub Actions で回し、
HF dataset `yasumorishima/hormuz-ais` に積んで、GitHub Pages の地図（`docs/`）がブラウザから HF を直接読む。
設計の根拠は `docs/PIPELINE.md` が正。

## 進め方（2026-09-24 から Claude Code cloud で進める）

- **作業は cloud だけで完結させる**。ユーザーの PC・Raspberry Pi には依存しない（旧作業クローンは RPi5 にあったが使わない）。
- この repo は **public**＝Actions の分数は無制限。収集・統合・公開は Actions の schedule が自走しているので、cloud は**開発と検証**を担う。
- cloud から workflow の dispatch はできない（403）。run の状態は GitHub MCP で読む。変更は作業ブランチ → PR → **自分で merge**。
- merge したら master の run（`tests.yml` と、触った workflow の次回実行）を見るまで「完了」と言わない。
- **ほかのセッションへの依頼文・連絡文は、必ず先頭で自分のセッションの ID と URL を名乗る**（ユーザーが貼り付ける文案も、直接送るメッセージも同じ）。
  書式：「依頼元：<セッション名>／ID：`session_…`／URL：`https://claude.ai/code/session_…`」。ID は `get_session`（引数なし）で確かめる。
  ローカルへの依頼は、直接送らずにチャットへ文案を書く（12-22 に両方間違えた）。
- **ネットワーク**：必要な外部ホストは `planetarycomputer.microsoft.com`（STAC 検索・SAS 署名・匿名）、
  `sentinel1euwest.blob.core.windows.net`（S1 GRD の COG）、`ai4edataeuwest.blob.core.windows.net`（ESA WorldCover・マスク生成だけ）、
  `huggingface.co` 系（読み取りは匿名）。**cloud 環境「クラウド許可1」はネットワーク制限なし（unrestricted）**＝許可リストの話は不要
  （11-07 実測：STAC・SAS 署名・両 blob の署名付き一覧・HF の API と resolve がすべて 200）。届かないときは環境ではなく、
  下の「cloud サンドボックス」の穴（HF の Xet 停止・headless Chromium の CDN 403）を先に疑う。
- **秘密情報は使わない**。`HF_TOKEN` と aisstream のキーは Actions の secrets にだけある。SAR 側は匿名で取れるので、
  smoke も検証も秘密なしで回す（**本番キーをバグ探しに使わない**）。
- 依存：`pip install -r requirements-test.txt`（SAR の依存も含む・`websockets==15.0.1` と `shapely==2.0.7` は固定のまま緩めない）。
  **`docs/` の画面を変えたら `.claude/skills/verify/SKILL.md` の手順で実際に動かす**（実データ・約 40 秒・公開前）。
  検査は `tests.yml` と同じ `unittest.defaultTestLoader.discover("tests")`（12-26 時点で 238 件・skip 1 件でも赤扱い）＋ `python scripts/sar_smoke.py`（実シーン 1 枚）。
  **検出器を触る PR は `python scripts/sar_diff.py --stored --scenes 4`（差 0 件が条件）と、変更の A/B 差分（予想を先に書く）を付ける**（`docs/sar_diff.md`）。
  `scripts/generate_sar_water_mask.py` はピーク約 4.4GB（コンテナなら回せる。RPi5 では回せなかった）。

## 構成

| 面 | 実体 |
|---|---|
| AIS 収集 | `collect.yml`（15 分ごとの設定・実配信は best-effort）が aisstream に **30 分だけ**接続（12-22 までは 180 秒・1 隻 2 分ごとに 1 点・試行中）→ 陸地フィルタ → HF `raw/<日>/<HHMMSS>.parquet` |
| 統合 | `compact.yml`（日次）が終わった日を `daily/<日>.parquet` へ＋データセットカードを HF へ（`push_card.py`） |
| 公開 | `publish.yml`（3 時間ごと）が HF → 使い捨て SQLite（`positions` のみ）→ 描画 → `docs/` を commit。5 workflow（見張り含む）の enable を打ち直す（60 日停止対策） |
| SAR | `sar-collect.yml`（日次 04:41 UTC）＝`src/sar_scene.py`（STAC＋SAS＋GCP 付き COG）→ `src/sar_detect.py`（ブロック中央値＋MAD の背景 → `bg + 10·sd` → 連結成分 → 形状）→ `src/sar_store.py`（HF `sar/det/v2/` と `sar/scenes/v2/` を 1 コミット） |
| 海面の高さ | `data/geoid_egm96.tif`＝EGM96（NGA・public domain）の切り出し。レーダー画像の位置合わせに使う（v2） |
| 陸マスク | `data/sar_water_mask.tif`＝ESA WorldCover v200 10m（**CC BY 4.0**）。生成器 `scripts/generate_sar_water_mask.py` |
| 地図 | GitHub Pages（master の `/docs`）。サーバーなし。背景は同梱の Natural Earth 陸地（`docs/land_mask.geojson`・`data/` とバイト一致をテストで固定）。SAR 層＝最新パスの `sar/det/v1/` をブラウザが直接読む |
| 見張り | `schedule-watch.yml`（15 分ごと・`actions: read`/`issues: write`/`contents: read`・secrets なし）＝`src/watch_schedules.py`。定時 workflow の連続失敗を Issue でメールする（下の「見張りの判定規則」） |
| SAR 差分 | `scripts/sar_diff.py`（手動）＝同じ実シーンで検出器 2 設定（または HF 保存分と今のコード）を突き合わせ、差を指紋（kind・stage〔water/threshold/blob〕・距離帯・SNR・スロット）で束ねる。`sar_detect.detect`＝`measure(stages(...))` に分けて段階を読む |
| SAR 評価 | `src/sar_survey.py`（手動）＝距離帯の率・パス間の再出現（対照つき）・`--vh` で VH 交差偏波の下限。結果 `docs/sar_survey.json` |

`compact.yml` / `publish.yml` / `sar-collect.yml` は同じ concurrency group `hormuz-hub`。

### 見張りの判定規則（`src/watch_schedules.py`・テスト `tests/test_watch_schedules.py`）

- 対象＝`.github/workflows` で `schedule` を持つもの全部（見張り自身は除く・今は collect/compact/publish/sar-collect）。
  見るのは `event=schedule&status=completed` の run だけ（手動 dispatch・実行中・待機中は数えない）。
- **success 以外は全部失敗**（failure/cancelled/timed_out/startup_failure/skipped…）。4 workflow ともジョブ単位の `if` が無いので skipped＝ジョブが走らなかった。
  実行機の割り当て失敗（10-05T20:49Z の collect）は run の conclusion が `failure`（ジョブは cancelled・ステップ 0）。
- 新しい順に先頭から **2 回以上連続**で success 以外 → Issue「定時実行が連続で失敗: <file>」を開く（本文に @yasumorishima・run の URL・conclusion・時刻・回数）。
  同名の open Issue があれば本文の更新だけ（編集はメールが飛ばない）。単発の失敗は GitHub 本体のメールだけ（アカウント設定・触らない）。
- 連続が success で途切れたら、コメントを付けて close。open のままの Issue の連続が途切れ、見ていない間に別の 2 連続ができていたら、古い方を close して新しく開く（メールを飛ばすため）。
- 定時 run は数時間遅れて発火する（collect は 18 日で 114 回・間隔最大 8.4h）＝見張りも同じく寝る。見張りが見る前に 2 連続→回復まで済んだものは、
  **開いてすぐ閉じる**（48h 以内のものだけ・本文末尾の `<!-- schedule-watch file=… last-failed-run=… -->` と重なる連続は二度報告しない）。
- run 0 件・API エラー・workflow が読めない → 見張り自身が赤（他の workflow の判定は済ませてから）。**新しく定時 workflow を足すと、その初回の定時 run が終わるまで見張りが赤**になる
  （仕様どおり・`TheRealRepositoryTest` の監視対象一覧も直す）。
- 失敗が続いている最中に Issue を手で閉じると、次の見張りで新しい Issue が開く（＝まだ失敗中の再通知）。
- **実働確認（10-06）**：PR #15 merge（03:39Z）後の初発火は 7 時間後の 10:47Z（run 37452134102・success・4 workflow とも `none`・Issue なし）。15 分 cron でも実発火は collect 同様に 1 日数回＝通知の遅れは GitHub の schedule 次第。
- **止まった定時実行（12-04 追加）**：最新の完了した定時 run の予定時刻（created）から `STALE_AFTER`＝48h 以上新しい run が無い → Issue「定時実行が止まっている: <file>」
  （conclusion は問わない・失敗の連続は別の規則）。run が再び始まったらコメントを付けて close。見張りが寝ている間に 48h 以上の空白が始まって終わったもの
  （GitHub が定時をまとめて止めると見張りも止まる）は 48h 以内に終わったものだけ開いてすぐ閉じる。重複防止は本文末尾の `<!-- schedule-stale file=… last-run=… -->`（空白の直前の run）。
  48h の根拠：09-16〜12-04 の定時 run の最大間隔は compact 31.5h・publish 26.2h・collect 25.6h（11 月末から 8.4h → 20h 台に延びた・失敗ではない）。
- 見えないもの：見張り自身の割り当て失敗・見張りだけが止まった状態（GitHub 本体のメールだけ／何も来ない）。

## 現在地（2026-11-07 13:30 UTC・cloud で実測）

- **定時 workflow は全部自走している**（GitHub API で直近 run を数えた）：collect 直近 100 回・compact 55 回・publish 直近 100 回・
  sar-collect 54 回が**全部 success**。見張りは 165 回中 failure 1 回だけ（10-22T15:29Z・run 39805345967＝API が sar-collect の
  完了 run を一時的に 0 件で返し「no completed scheduled runs to judge」。前後の run は正常・単発なので Issue なし＝仕様どおり）。Issue は 0 件。
  テストは 140 件 OK（PR #19 後・cloud で discover）。
- **AIS は「ほぼゼロ」から「湾岸の港だけ少し」に変わった**：HF `daily/` は 10-06〜11-06 の 30 日分・計 2,715 行
  （10-10 と 11-02 は collect が走ったが 0 隻＝raw も daily も無い）。10-11〜10-22 は 1 日 118〜368 行、10-23 以降は 1〜10 行に戻った。
  74% がドバイ周辺（東経 55°・北緯 25° の 1 度枡）。**海峡の枠（55.8–57.5E・25.8–27.0N）は 30 日で 47 行・36 MMSI だけ**＝海峡はまだ実質未観測。
  （09-16・09-17 の再現：全世界 180 秒で 9,500〜12,300 隻・海峡 0＝aisstream に受信機が無い。今も同じ構図で、受信機が湾岸の港に少し付いた程度と読める。）
- **SAR は取りこぼしゼロ**：PC の STAC（09-09 以降）83 枚と HF `sar/scenes/v1/`・`sar/det/v1/` 各 83 枚が**完全一致**。
  09-15T02:14:05Z の欠けも埋まった（PR #13 の「504h・6 枚・古い順」が効いた）。最新は S1D 2026-11-06T14:16Z。
  パスは 37＝取得スロット別に 02:0x 7・02:1x 10・14:1x 10・14:2x 10（全スロット 3 パス以上）。実発火は 09:30〜12:45 UTC。
- **HF カード**：配信物 README.md は PR #19 版の `docs/DATASET_CARD.md` とバイト一致（11-23 確認）。PR #22・#25 版も 11-28 にバイト一致を確認（compact run 76 の後）。

評価値（**11-07・74 シーン（status ok）・37 パス・09-09〜11-06**・`src/sar_survey.py --vh`・生データ `docs/sar_survey.json`・PIPELINE.md が正）：

- **距離帯**（vessel_sized 56,816）：100km² あたり 0.2–1km **98.3**／1–3km **14.4**／3–10km **6.2**／10km+ **4.5**。
  0.2–1km が vessel_sized の 48%（水面の 5%）。SNR 中央値は帯で差が小さい（13.5–18）＝SNR で海岸は掃除できない。
- **VH の下限**：3–10km SNR>20 **93%**・10km+ SNR>20 **83%**（対照 0.5–0.6%）、SNR≤20 は 9.3%／3.9%。3km+ まとめて SNR>20 の 89%・≤20 の 6%（09-28 と同じ）。
  74 シーンとも保存済みの検出を再現（`not_reproduced` 空）。
- **再出現（100m・対照 500m 先）**：パスが 4 倍になり偶然の水準も上がった（10km+ 11% 対 偶然 4.7%）＝**偶然との差だけを見る**。
  旧「外洋の固定物は多くて約 5%」は**強い検出には成り立たない**。
- **スロット別（11-07 に実装・`sar_survey.by_slot`）**：外洋の弱い検出（SNR≤20）は偶然を超えて再出現しない＝一過性。強い検出は再出現する：
  3–10km SNR>20 は同スロット 42%（偶然 6.3%）／他スロット 14%（偶然 10%）＝**観測ジオメトリに縛られた何か**（半径 300m でも同じ）。
  10km+ SNR>20 は同 21%（2.2%）／他 15%（5.2%）・300m では差が縮む（背の高い物は上り下りで明点がずれる）。
  再出現は数か所に集中（10km+ で上位 10 セル〔5km 角〕に 4–6 割・最大はフジャイラ沖 56.6E 25.6N）＝錨地は船が入れ替わっても再出現する＝**再出現≠船でない**。
  地図の既定（3km+・SNR>20・7,144 件）の 24% は同スロットだけ、15% はスロットを跨いで再出現。
  3–10km の同スロット偏りの正体は未特定。**方位アンビギュイティは実在するが主因ではない**（11-23・事前登録 `docs/sar_ambiguity.md`・
  12 パス 24 シーン・強い検出 3–10km 1,064 件）：方位方向 4.5–6.5km に 10 倍以上明るい元がある率 4.8%（対照 0.4–1.0%）・距離は 5.0–6.0km に鋭く集中。
  ただし同スロット再出現 6.0% 対 非再出現 3.7%＝区間が重なる＝規則どおり「決め手なし」。再出現する強い検出のうちゴーストで説明できるのは高々 6%。
- **地図の注意書き**に「Some of the strong ones out at sea recur in the same place」を足した（`test_site` で固定）。
- **地図の SAR 層**：最新パスのみ・既定は「海岸 3km 以上かつ SNR>20」（`MAP_MIN_SHORE_KM`/`MAP_MIN_SNR`＝`sar_columns.py` と
  `map.js` をテストで一致）。弱い検出・1–3km・1km 以内は層として OFF。画面に「not ships」「once every two days」「one instant, not a track」
  「Within 1 km … mixed」「unobserved, not empty」（パスが見た箱の割合）「recur in the same place」を明記。no_overlap だけのパスは飛ばす。
- **recall（held-out・11-23）**：`K_SIGMA` を選んでいないパス（ドバイ沖 03-21〜04-11・選定の 03-15/03-18 は両スライス除外・
  計画を先に commit＝`docs/sar_recall_holdout.md`・`scripts/sar_recall_holdout.py`）で **20/35＝57%（95% 39–74%）**・偶然（2km ずらし）9%。
  24/24 は選定時の値でしかない。外れの大半は **AIS の偽位置**（25.5516N 55.3814E に 03-19〜21 で 323 MMSI＝GNSS なりすまし等）で、
  30m 以内に他 2 隻以上を除くと 20/27＝74%（54–89%・後付けの規則）。10km+ は 3/17・3–10km は 0 隻（未測定）・地図の既定の切り後は 3/17。
- **precision**：海峡では未測定のまま。測れたのは「実在散乱体の下限」と「再出現の率（スロット別）」まで。再出現は固定物の上限にならない
  （錨地は船が入れ替わっても再出現する）。PIPELINE.md「Precision in the strait, without AIS」。

## ▶▶ 次にやること

0. （11-28 済）HF の README.md が `docs/DATASET_CARD.md` とバイト一致・HF に `sar/places/v1/places.parquet`（30KB）がある。
   （12-02 済）地図のオレンジ層を headless Chromium で目視：最新パス 11-30T14:16Z で強い 232・オレンジ 13（沖合油田のあたり）・console エラーなし。
1. **レーダーの位置の誤り**（12-26 判明・計画を先に commit・`docs/sar_geoloc.md`・`scripts/sar_geoloc.py`）：「同スロットだけで再出現する」ものの多くは、同じ物を軌道ごとに別の場所へ置いていただけだった。
   原因 ①山に当たった基準点（GCP・610〜1,600m）が、GDAL の滑らかな多項式で海まで引っ張る ②海面を楕円体の高さ 0 としている（実際は約 −32m・EGM96）。昇交は東・降交は西へずれる。
   大きさ＝3–10km で中央値 209m（99% 点 383m）・10km+ で 79m。直すと他スロットでの再出現 1.4% → 6.3%（偶然 1.0 → 0.7%・逆符号は 1.3%）。14:2x だけは変わらない。
   **直した＝検出器 v2**（12-26・計画を先に commit・`docs/sar_v2.md`・`scripts/sar_v2_eval.py`）：`sar_scene.read_scene` が基準点を海面（EGM96・`data/geoid_egm96.tif`）へ動かし、薄板スプラインで全点を通す（既定の多項式は最大 238m 外す）。
   しきい値・陸マスクは同じ。上りと下りの食い違い 510m → 13m・他スロットの再出現 1.4% → 8.8%・1km 以内の検出 −27%・held-out 21/35。
   **切り替えは自動**：v2 の表が HF に無い間、sar-collect は 09-09 から 1 回 90 枚まで処理し（2 回ほど・1 回 70 分前後）、全部試し終えたら places と passes を書く。地図は `sar/passes/v2/passes.parquet` があれば v2・無ければ v1（`common.js` `useVersion`・`for-v1`/`for-v2` の文も切り替わる）。その間 v1 に新しい通過は足されない。
   この文書の評価値（距離帯・VH・再出現）と `docs/sar_survey.json` は **v1 の値**。`sar_diff.py --stored` は v2 が HF に入ってから使える。
   **残り**：①14:2x の 3–10km だけ他スロットで再出現しない（0.7%） ②v2 の印のうちバンダルアッバス沖の分は、光学画像では未確認。
   **「recurring」の規則も直した**（12-26・`docs/sar_recur_flag.md` の second rule・`scripts/sar_flag_eval.py`）：10 パス固定は、パスが増えるほど偶然が増えた（11 月 1/36 → 12 月 17/150）。今は「地点の中心 100m 以内で 10 パス以上・見られたパスの 2 割以上・2 スロット以上」＝60 か所・偶然 0.25。固定した回数をしきい値にすると、データが増えたとき意味が変わる。
   注釈 XML は `schema-product-vv` の href が RFI の報告を指すシーンがある → `/rfi/` と `rfi-` を外した所が本体。
2. 錨地・構造物の切り分け（**11-23 済**・`docs/sar_recur_s2.md`）：最多再出現 15 地点を Sentinel-2 の 4 日分で盲検ラベル。
   固定物 11（45–92%）・錨地 3（ハサブ沖・ララク南・フジャイラ沖）・規則上「何もない」1（56.553E 26.965N・SNR 313・4 日とも 300–500m 外に大型船＝目で見れば錨地）、対照 15 は全部「何もない」。
   固定物 11 はすべて 55.70–56.06E 26.17–26.41N の沖合油田 1 か所（スロット横断で再出現）。残り：同スロットだけの 3–10km の正体は未解決。
3. 弱い検出（SNR≤20・外洋）の正体：再出現しない一過性。Sentinel-2 照合は移動船だと時刻差で無理。
4. 地図の SAR 層：再出現フラグ（**11-23 実装**・`docs/sar_recur_flag.md`）。`src/sar_places.py` が全検出から地点表
   `sar/places/v1/places.parquet` を作り（sar-collect が 1 シーン以上書いた run の後に作り直す・失敗は run を赤に）、
   10 パス以上かつ 2 スロット以上（v2 からは見られたパスの 2 割以上も）を「recurring」。地図は最新パスの強い検出のうち地点から 100m 以内をオレンジで別層に、
   文言は「structure or an anchorage」「may still be a ship」（`test_site` で固定）。偶然（500m ずらし）では 1 地点・実データ 36 地点。
   places.parquet は 11-28 に HF で確認済み。地図のオレンジ層は 12-02 に目視確認（13 件）。
   （12-22 追加）**過去のパスを見る**：`sar/passes/v1/passes.parquet`（`sar_places.build_passes`・地点表と同じコミット・表が HF に無ければ新シーンが無くても作る）。
   地図は日付で切り替え、取得スロット別に 4 枚の推移グラフ。**数を比べてよいのは同じスロットの中だけ**（スロット内の採点水面は 1% 以内・スロット間は箱の 30–96%）。
   （12-22 追加）**スライダー**：地図の上に 2 つの表示。「Radar, by date」＝**時計**（1 時間刻み・期間は 7 日/30 日/全部）で、その時刻より前の最後の通過を出し、古いほど薄くする（通過の番号で動かす版は「時間のスライダーではない」と言われて 12-22 に作り直した）、
   「Ship movements, by hour」＝2026-03-14〜04-11 の AIS 保存分を 1 本の時間スライダーで再生（`docs/replay.js`・`docs/replay.json`＝`scripts/build_replay.py` を手で実行・
   ドバイ沖で海峡はほぼ無い・偽位置 25.5516N 55.3814E から 300m 以内は除く）。過去の AIS と今日のデータは同時に描かない。
   （12-23 追加）**3D**：`docs/3d.html`＋`docs/view3d.js`。高さがあるのは陸だけ。船＝矢印（移動）／円盤（停止）＋海面の線（過去 6 時間）、レーダー＝円盤（大きいほど長い）。
   はじめは時間・長さを「高さ」に当てて柱を立てたが、「天に向かっての線は意味不明」と言われて 12-25 にやめた＝**地図の上で高さに高さ以外の量を当てない・説明は印ごとに 1 つずつ（画面に日本語も）**。
   しきい値・読み方は `docs/common.js` を 2D と共有。three.js は `docs/vendor/` に同梱（esbuild で束ねた 0.170.0）。headless は `--use-angle=swiftshader` で描ける。
   **山**（12-25）：`docs/terrain.gz`＝Copernicus DEM GLO-90 を `scripts/build_terrain.py`（手で実行・約 6 秒・匿名）で 2 段の格子に。高さは 4 倍。海の隣の点は 0＝平らな陸が見える（海岸線は従来のまま・海峡で 1–2km・ほかは約 4km・崖も平ら＝画面に明記）。三角形は `simplify`（RTIN・`ROUGH`）で 37 万 → 9 万に減らす（面の向きを逆にすると上から見えない＝必ず絵を比べる）。カメラは山の中に入れない・山の裏の物はタップで開かない。
   **印の重なり**（12-25）：印は近づくほど地図上で小さくする（`closeness`）＋縁を付ける。中心が隠れる円盤は 226 個中 109 → 19（最初の表示）、バンダルアッバス沖に寄ると 95 → 0。大きさ・カメラを変えたらこの数を測り直す。奥行きを書かない円盤は**最後に描いた物が見えている物**＝タップは `instanceId` の最大を選ぶ。読み込み中に同じ通過を 2 回頼んでも 1 回分だけ描く（`check.js` が見る）。
   **2D の説明**（12-25）：地図を先に、説明は地図の下に印ごとに 1 つずつ（英語＋日本語）。印を足したら凡例・英語・日本語の 3 か所を直す。スマホで地図が最初の画面の上半分から始まることを `check.js` が見る。
   **2D を作り直した**（12-27）：日本語と英語を画面ごと切り替える（`docs/lang.js`・初めはブラウザの言語・`#ja` のリンクは日本語で開く）。同じ文が `lang="ja"` と `lang="en"` で並んでいるので、**直すときは必ず両方**。スクリプトが書く文は `tr(英語, 日本語)`。日本語の画面の日時は日本時間、英語は UTC。印の説明と数は地図の下（広い画面は左）の 1 か所だけ、上の「凡例・英語・日本語の 3 か所」は無くなった。弱い物・岸に近い物の切り替えは Leaflet の一覧をやめて `#layers` の中のチェック。地図は選んだ時刻・通過・強い印の数を `#map` の `data-clock`・`data-pass`・`data-strong` に書き、`check.js` はそれを読む。スマホは最初にレーダーの枠だけを映し、船が画面の外にいる時は地図の上に一言出す。
   `vendor` の three.js は**使う部品だけ**を束ねたもの（例：`BufferAttribute` は無い）。出典の文言は利用条件の指定どおり（テストで固定）。
   **ライト／ダーク**（12-23）：`docs/theme.js`（head で先に読む・選択は localStorage・未選択なら端末の設定）。JS の色はダークの値で書き、`common.js` の `tone()` がライトの色に変える＝新しい色は `ON_LIGHT` にも足す（テストで固定）。
   **荒れた海で数が減る**（sea_median_dn との順位相関 −0.28〜−0.72・4 スロット全部負・67 パス）＝減少を「船が減った」と言わない。
   **14:1x の減少は調べた**（12-22・計画を先に commit・`docs/sar_trend.md`・`scripts/sar_trend.py`／`sar_trend_year.py`）：
   −11%/30 日（95% −15〜−7）。海の荒れでは説明できず、6 つの 0.3° セルに集中（他は −4%・区間は 0 を含む）、選定に使っていない他 3 スロットでも同じセルが減る。
   **季節でもない**：2025 年の同じ軌道・同じ時期は +3%/30 日（6 セルは +6%・区間 +2〜+11）。12 月の水準は 239 対 前年 347。
   S1C だけでも同じ。限界＝前年は 1 年分だけ・固定構造物 11 か所の対照は弱い・減ったのは「反射」で船とも理由とも言えない。
   Leaflet の `collapsed: true` はタップで開いた瞬間に閉じる＝狭い画面では一覧を地図の外の `<details>` に移している。
5. AIS は **30 分窓を試行中（12-22〜・1 週間）**：判定の規則は PIPELINE.md「Thirty minutes instead of three」（1 日の隻数が 2 倍以上なら残す・行数は前後で比べない）。
   （12-26 追加）12-23 昼から 11 窓連続 0 件（購読確認あり）。11 月にも 10・13 窓連続があった。湾だけか配信全体かが分からなかったので、**0 件の窓の後に全世界を最大 20 秒数える**（保存しない・要約の `worldwide_check`：正＝湾に受信局なし／0＝配信元が停止／null＝確かめられず）。12-26 の最初の 2 回はどちらも 100（打ち切り値）＝配信は動いていて湾だけ 0 件。
   実発火は 1 日 3 回前後・最短間隔 110 分（418 回）。**ラズパイには頼らない**（止まることがある・ユーザー方針 12-22）。海峡の枠に日々まとまって入るようになったら SAR の precision を AIS で測り直す。今の 30 日 47 行では足りない。
6. 既知の弱点（未発生）：読めないシーンが 1 枚あると、撮影から 5 日までと窓（21 日）を出る前の 2 日だけ sar-collect が赤（間は毎回再試行し警告だけ・12-22）。見張りは API の一時的な空返事でも赤になる（10-22 に 1 回・単発なら放置）。
   `sar_survey` の STAC ids 検索は 20 件ずつ（83 件一度で 504・11-07）。

## 評価の作法（2026-11 追記）

出典：Anthropic「Building strong safety evaluations」（2026-11-13）。要旨を自分の言葉で、この repo に当てはめたもの。
「出荷する検出器で測る」「検出数を船の数と言わない」は下の別節にあるので繰り返さない。

- **測る概念を最初の行に書く**。SAR が数えているのは「船の大きさの反射」（`vessel_sized`）で、船ではない。
  評価の文書は「何の率か（recall／実在散乱体の下限／再出現）・分母は何か」から書き始める。
- **何もしない腕を先に測る**。VH の対照（0.5–0.6%）と再出現の対照（500m 先）は既にある。新しい指標を作るときも、
  対照（偶然の水準）を先に測ってから本数を見る。偶然の水準は条件で動く（パスが 4 倍で再出現の偶然が約 4 倍）。
- **取りこぼしと誤検出を対で測る**。今あるのは recall だけ（AIS を正解に held-out 20/35・300m 以内）で、precision は未測定。
  次の評価は、海峡の枠で precision も測る設計を先に書いてから始める。
- **測った場所と条件を本番に合わせる**。24/24 は海峡ではなくドバイ沖・2026-03 の 2 シーン・地図の SNR>20 の切りなしで測った。
  本番（海峡・地図の既定層）の数字として引用しない。
- **一致を報酬にすると、一番安い一致を探される**（Rust 移行の記事・11-25：検証器が「出力が一致すること」だけを褒めたので、エージェントが近道で一致させた）。
  差分が 0 になったら、どう 0 にしたかを読む。テストの判定を緩めて通していないかも見る。
- **選んだデータと測ったデータを分ける**。`K_SIGMA=10` は同じ 24 隻で選び、同じ 24 隻で 24/24 と報告していた＝選定時の値。
  11-23 に選定に使っていないパスで測り直したら 20/35（57%）だった（`docs/sar_recall_holdout.md`）。
- **正解そのものを検証する**。AIS を正解にすると、AIS を出していない船（海峡で一番知りたい対象）が誤検出に数えられる。
  AIS の位置そのものが嘘のこともある（11-23：323 MMSI が同じ 1 点＝held-out の外れの大半）。AIS との一致は「正解の限界」と一緒に書き、目視ラベル（Sentinel-2 の同日画像など、独立の判定）との一致も出す。
  目視ラベルは採点結果を見ずに付け、二人（または二回）付けたときの一致も出す。
- **事前に決める**。主な指標・比較・区分・「改善」と呼ぶ差の大きさを、結果を見る前に書く。後から変えたら、そう書く。
- **区分ごとに出し、変わらなかった区分も並べる**。距離帯（0.2–1／1–3／3–10／10km+）×SNR（≤20／>20）×取得スロットで出す。
  差が出なかった帯も表から消さない。
- **不確かさを付ける**。小さい n の率には区間を付ける（24/24 でも 95% 区間の下限は約 86%）。区間が重なる差を「改善」と言わない。
  シーンやパスがまとまって効く（同じパスの検出は独立でない）ので、区間はシーン・パス単位で考える。
- **設定を全部書き、違う設定の点は比べない**。検出器版・`K_SIGMA`・マスク・半径・対照距離・シーン数・パス数・期間・表示の切りを
  結果と一緒に残す（`docs/sar_survey.json` のように）。09-28（17 シーン・9 パス）と 11-07（74 シーン・37 パス）の生の率は並べず、
  偶然との差で比べる。

## 主張の前に必ず併記すること

①AIS の窓と窓の間は未観測 ②transit 検知は hosted 側では走っていない（`transit_events` は構造的にゼロ）
③船の静的情報は build 時に同じ MMSI の直近の非空値で埋めている ④**SAR は 2 日に 1 枚の瞬間であって連続航跡ではない**
⑤海岸 1km 以内は地形の倒れ込みと実船が混ざる ⑥外洋の強い検出も 4 割近くが同じ場所に再出現する（錨地・構造物・未特定の観測ジオメトリ由来）。⛔ **「1,633 隻」のように検出数を船の数と言わない**。

## ⛔ この形を崩さない

- HF の Docker/Gradio Space は個人アカウントだと有料 → 使わない。無料は Static Space だけ。
- 6 時間 job をループさせて Actions に常駐させない（利用規約）。
- タイル業者に依存しない（CARTO の無キー版は「API KEY REQUIRED」を焼き込む＝実測）。
- **GSHHG は public domain ではなく LGPLv3**。陸マスクは WorldCover（CC BY 4.0・出典併記）。
- HF の split 名は `train` のまま（改名すると既存の `split="train"` 利用が壊れる）。カードの `data_files` は具体パスを先頭に。

## 踏んだ穴（再発させない）

SAR：
- **`WarpedVRT` に `transform`/`width`/`height` を GCP と一緒に渡すと、定数画像が返って例外も出ない**。GCP 付きの S1 GRD は
  `crs is None` で `transform` が単位行列＝`src.xy()` や `windows.from_bounds()` も画素番号を度として返す。
  正解は ①`src_crs=gcp_crs` だけ渡した自動構成の `WarpedVRT` で窓を読む ②同一 CRS の `reproject` で固定格子へ合わせる、の 2 段。
- **緯度経度格子は正方形でない**（南北 22.26m / 東西 19.92m）。等方の画素長を使うと東西を 12% 過大評価する（出荷コードと検証で設定が食い違っていた前科あり）。
- `GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR` を export したまま `gdal_translate -of ENVI` すると出力 2 バイトで exit 0。/vsicurl 用の設定は読み出しの中だけに閉じる。
- blob 読み出しは一過性に落ちる。`sar_scene.read_scene` が**署名し直して**最大 3 回再試行する（SAS は約 45 分で失効）。
- PC の item id は SAFE 名の末尾 4 桁を落とす。出力パスの主キーは item id。
- **窓＋上限＋新しい順は取りこぼす**：72h・最大 4 枚・新しい順で、5 枚あった初日の最古 1 枚が翌日には窓外＝永久欠損（09-15T02:14:05Z）。
  台帳＝ファイルの存在なので誰も穴を探さない。今は 504h・6 枚・古い順（`sar_collect.select`）。STAC は新しい順に返す＝満ページは最古を落とす（警告を出す）。
- **scene id の部分一致で探さない**：スライスの終了時刻＝次スライスの開始時刻（`…T021405_20260927T021430…` と `…T021430_…`）。
  `"20260927T021430" in id` は 2 枚に当たる。開始時刻は `id[17:32]`、パスは `id[:3]+id[17:25]`。
- HF の検出表は float32（有効約 7 桁）。保存分と再計算を比べるときは相対の許容が要る（`sar_diff.RTOL`・11-28 に 236 件の偽の差を出した）。
- 検出器の数字を書くときは**出荷する検出器で測る**（粗い検出器の「533 対 30」を docs に書いた前科）。出荷検出器では外洋で両マスク一致、海岸 1km 以内で差が出る。

cloud サンドボックス：
- HF の Xet 転送（`snapshot_download`/`hf_hub_download`）が無言で止まる → `HF_HUB_DISABLE_XET=1` で HTTP に落とすと通る。`curl -L …/resolve/main/…` も可。
- `pkill -f <文字列>`／`kill $(pgrep -f …)` は同じ文字列を含む自分の shell まで殺す（exit 144）。`pgrep -f "^python src/…"` のように先頭で固定。
- headless Chromium から unpkg・jsdelivr は proxy が 403、HF の resolve もリダイレクトで落ちる。検証は Playwright の `context.route` で
  CDN を npm（registry は通る）から esbuild で束ねた同版ファイルに、HF の parquet を curl で落とした実物（Range 対応で 206）に差し替える。
  proxy は `bypass: '<-loopback>'`、証明書は `ignoreHTTPSErrors`。

AIS・公開：
- `time.monotonic()` は boot からの秒数。「未記録」の番兵を 0 にしない。
- 切断後の再接続は 1 秒から倍々・上限 15 秒・窓の残りでクランプ（固定 1 秒はキーが弾かれたとき 1 日 17,000 回の連打になる）。
  websockets の `open_timeout` 既定 10 秒は窓に縛られない＝`min(45, 残り)` を明示。上限は 11-28 に 10→45 秒：aisstream の handshake が
  11.8–23.6 秒（9 回中 6 回・3 回は 30 秒超）に遅くなり、10 秒では毎窓 9 回の timeout・0 行だった（run 356–358・363–364・Issue #26/#27）。
  45 秒後の実績（12-02 run 374）：45 秒超が 2 回続いて 3 回目で接続・残り 87 秒で受信できた＝窓内で回復する。
- 空の窓の判定：購読確認あり＋位置 0 件、**または位置が全部陸上で落ちた**ときは緑（run 372 は位置 1 件が陸上で落ちて赤になった＝12-02 に修正）。海上の位置が行にならなかったときは赤のまま。
- `received_at` は ISO の `T` 入り。SQLite の `datetime()` と比べるときは `strftime('%Y-%m-%dT%H:%M:%f', ...)`。
- 時刻は UTC 明示（`datetime.now(tz=None)` を UTC と刻んでいた前科。CI の smoke はわざと `TZ: Asia/Tokyo` で描画して刺す）。
- `build_sqlite` は `positions` しか作らない＝`transit_events` を無防備に引かない。
- `ship_name`/`destination` は空文字であって null ではない。違う船から静的情報をコピーしない。
- テストの `sys.modules["land_filter"]` stub は discovery 下で後から import した側に漏れる＝差し替えは `ais_parse.is_on_land` を直接。
- 地図：CSP に `'wasm-unsafe-eval'` が要る（`hyparquet-compressors` が WebAssembly）。無いと "Loading" のまま無言で止まる。
  headless ブラウザで確かめるときはページの console を必ず拾う。`mmsi` はブラウザでは BigInt（`JSON.stringify` で落ちる）。
- **公開画像は実データの少ない日に目で見る**（12-25）：`heatmap.py` は点が 28 件だと升が見えないほど小さく、地図が空に見えていた（`hexbin` は `extent` を必ず渡す）。
  「STRAIT TRANSIT: 0」は固定の文字で、AIS の種類 36・37（帆船・プレジャーボート）を「Military」と出していた。種類の表は `src/ship_types.py` の 1 つだけ。測っていない数は 0 でなく「not computed」。
  （12-26）速報の画像は直近 30 分だけを描き「0 ACTIVE VESSELS」と出していた＝船がいないと読める。publish は `AIS_SNAPSHOT_HOURS`＝読み込んだ 48 時間で最後に聞こえた位置を描き、0 隻なら「unknown, not an empty sea」と書く（行が 0 でも画像は描き直す）。分布図は「Past 48h」でなく「48 h up to <日時>」。
- 図の中にも主張が焼かれている（`heatmap.py` が描いた文言）。文章を直したら画像も直す。
- CodeRabbit は star 10 未満の repo を自動レビューしない（`SUCCESS` の緑はレビュー済みではない）。走らせるときは bot コメントの
  `- [ ] 🔍 Trigger review` を `- [x]` にする。

## 一時ファイルの置き方（2026-12-20）

- 一時ファイル（確認用スクリプト・画面写真・ログ・PR の本文の下書き）はリポジトリに置かず、セッションの一時フォルダ（クラウドは scratchpad、ローカルは決めた作業用フォルダ）に置く。
- 一時フォルダの直下にはファイルを置かない。`tasks/<作業名>/` を作り、その中だけに置く。何度も使う道具は `bin/`、終わった作業は `archive/` に移す。
- 一時フォルダの `README.md` にこの決まりを書いておき、作業の前に読む。

## 確認の量とレビュー（2026-12-23）

- このリポジトリに別の決まりがあるときは、そちらを優先する。
- 変えた所のテストを 1 回、最後に全体を 1 回。通ったテストの走らせ直しや、頼まれていない新旧の速度比較はしない。再現しにくいバグ、DB の移行、本番・認証が絡む変更、研究の測定は、必要なだけ確かめる。
- レビュー（サブエージェント・ほかのセッション・CodeRabbit）の意見は、実コード・実データで確かめてから採るか決める。反対されただけで止まらない。
- 人に見せる図・ページ・動画は、作っていないサブエージェントに厳しく見てもらって直す（最大 2 回）。渡すときに、弱い所と確かめられなかった所を書く。

## 頼み方と確かめ方（2026-12-24）

- このリポジトリに別の決まりがあるときは、そちらを優先する。凍結した研究のコードや事前登録の手順は変えない。
- サブエージェントや定期実行に頼むときは、結果・範囲・根拠にするデータ・終わりの条件を書く。細かい手順は、外すと壊れるものだけ書く。
- 画面やアプリを変えたら、テストだけで済ませず、実際に動かして結果を見る。起動や確認に手間がかかるなら、動かして確かめた手順・操作の流れ・合格の条件・証拠の出し方を `.claude/skills/verify/SKILL.md` に残す（鍵や個人情報は書かない）。
- 速さや大きさを直すときは、先に数値の目標を決め、測って直すのを繰り返す。
- 判断を誤ったら、何を知っていれば正しくできたかを考え、このリポジトリの文書に足す。
