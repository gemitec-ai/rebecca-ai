# レベッカIP化プロジェクト システム仕様書

[English Specification is here](specification_en.md)

## 1. システムアーキテクチャ (Architecture)
本システムは、GCPの無料枠を最大限活用し、低コストかつスケーラブルな完全サーバーレスアーキテクチャで構築しています。

- **クラウドプロバイダ**: Google Cloud Platform (GCP)
- **メイン処理・APIエンドポイント**: Cloud Run (Node.js / Express) ※X API Free枠の制限によりWebhookではなくポーリング（定期取得）や定期バッチ処理を採用
  - **ルーティング**: `batchRoutes`（定期実行用）と `workerRoutes`（Cloud Tasksワーカー用）に完全分離。
  - **設計手法**: 依存性の注入（DI）を採用。コアロジックはインフラ層（Firestoreや各種API）に直接依存せず、インターフェース（`AppDependencies`）を介して実行される。
- **共有認知コア (`@rebecca/memory`)**: ペルソナ・チャネル・SDK非依存の純粋記憶エンジン（`packages/memory`）。建前/本音（Tatemae/Honne）ワーキングメモリとターン復元、コアベクトル化/RAGプリミティブ、Layer 1 自己進化（`GlobalEvolutionEngine`）、Layer 2 全体要約（`SelfReflectionEngine`）、Layer 3 個別記憶統合（`DreamingConsolidationEngine`）、および非対称一方向オーバーレイを提供する。
- **共有プロンプト構築部品 (`@rebecca/prompt`)**: `@rebecca/persona` と `@rebecca/memory` を接続するチャネル非依存のビルディングブロック群（`packages/prompt`）。時間帯・誕生日判定、状況アンカリング、各種記憶セクションフォーマット、および汎用アセンブラ（`assemblePromptSections`・`composeSystemPrompt`）を提供する。
- **共有ランタイムツール (`@rebecca/tools`)**: 内部依存ゼロ・マルチプロバイダ対応（Gemini / Azure OpenAI 互換）のツール契約・対話オーケストレーションパッケージ（`packages/tools`）。標準 JSON Schema ツール定義、Web検索ポート（`IWebSearchProvider`、`createSearchWebTool`）、ツールレジストリ（`PersonaToolRegistry`）、および汎用対話ループ（`runToolDialogueLoop`・`ILLMToolDialogueClient`）を提供する。
- **非同期キュー (遅延実行)**: Cloud Tasks
- **データベース**: Firestore (NoSQL)
- **画像ストレージ**: Cloud Storage (GCS)
- **定期バッチ処理**: Cloud Scheduler
- **LLMエンジン**: 
  - メイン会話・ReAct `find_illustration` 選定・インライン画像認識: Gemini 3.5 Flash Lite（Thinking Level: `MEDIUM`, Temperature: `1.20`, Top-P: `0.95`, 構造化出力 `maxOutputTokens: 8192`）
  - Web検索グラウンディング (Google Search Grounding): Gemini 3.1 Flash-Lite (`GEMINI_SEARCH_MODEL`)
  - ニュース投稿構造化: Gemini 3.5 Flash Lite
  - 画像認識フォールバック（アセット一括登録・親投稿キャッシュ遅延補完）: Gemini 3.1 Flash Lite (`GEMINI_VISION_MODEL`)
  - バックグラウンド補助処理（Dreaming 記憶統合・タイムライン要約・プロフィール解析）: Gemini 3.1 Flash Lite (`GEMINI_BACKGROUND_MODEL`)
  - 安全性監査 (LLM-as-a-Judge): Gemini 3.1 Flash Lite
  - ベクトル化処理: gemini-embedding-2
- **連携API**: X (Twitter) API v2 (ライブラリ: `@xdevplatform/xdk`)

### 1.1 ダッシュボード・アーキテクチャ (Dashboard Architecture)
管理画面（Admin Dashboard）向けには、Botコアロジックを肥大化させないため、専用の **BFF (Backend-For-Frontend)** を採用しています。
また、将来的な「完全な非同期CQRS基盤」へのシームレスな移行を見据え、**Firestore Triggersを利用した「論理的CQRS」**を構築し、極限までコストを抑えつつアーキテクチャの美しさとスケール性を担保しています。

- **Dashboard BFF**: `apps/dashboard-backend` に配置される独立したマイクロサービス。管理者向けのREST APIを提供し、Bot Coreと認証付き内部HTTP通信を行います。
- **DIとクリーンアーキテクチャ**: BFF内のコアビジネスロジックは、インフラ（Firestoreや内部API）に一切依存しないよう厳格な **Dependency Injection (DI)** によって抽象化されています。これにより、将来的にKafkaやElasticsearchを用いた物理的なCQRSへ移行する際も、コアコードの変更ゼロで対応可能です。
- **低コストCQRS (Firestore Triggers)**: ダッシュボードのKPI計算用に毎度大量のドキュメントを読み取ることによる「Read課金の爆発」を防ぐため、Bot CoreがデータをWriteした際、Cloud Functionsが起動し、ダッシュボード表示専用の「サマリー（Read Model）」ドキュメントを更新する仕組みを採用しています。
- **専属コパイロット (Admin Copilot)**: 管理画面専用のAIアシスタント機能。Xリプライのような130文字のプラットフォーム制約を受けず、KPIやアセット、会話傾向などの各種データを多角的に解析してインサイトを提示します。また、破壊的操作に対しては2段階の Human-In-The-Loop (HITL) アクション提案カードを発行します。

### 1.2 バッチおよびワーカー API 一覧 (Batch & Worker API Specifications)
Bot実行基盤 (`bot-backend`) は、Cloud SchedulerやBFFトリガーから呼び出される `/batch/*` エンドポイント、および Cloud Tasksから遅延実行される `/worker/*` エンドポイントを公開しています。また、Cloud Functions (`functions`) によるタイムライン同期エンドポイントも連携動作します。

| エンドポイント | メソッド | 定期実行スケジュール (JST) | 制限時間 | 主な処理内容・仕様 |
|---|---|---|---|---|
| `/batch/stealth-onboarding` | `GET` | 03:15 (毎週月・木) | 180秒 | 新規フォロワーを自動検知して `processed_followers` に蓄積（`X_TARGET_LIST_ID` 設定時はリストへも追加、未設定時は `SKIPPED`）。 |
| `batchTimelineSync` (Functions) | `GET`/`POST` | 04:00 (毎日) | 120秒 | **タイムライン同期**: X APIからタイムライン投稿実績・エンゲージメントメトリクスをFirestoreへ同期。 |
| `/batch/self-reflection` | `GET` | 04:05 (毎日) | 180秒 | **自己内省 (Layer 2)**: タイムライン全体の投稿から最新要約（`system/persona.timeline_summary`）を生成。フェイルファスト設計（クォータ枯渇や空文字時の上書き破壊防止）。 |
| `/batch/dreaming` | `GET` | 04:30 (毎日) | 900秒 | **記憶統合 (Layer 3)**: 各ユーザーの未統合ログ（`episodicBuffer`）を `coreProfile` に圧縮統合。ユーザー間4,500msスロットリングおよび個別ユーザーのトランザクション障害隔離を実施。 |
| `/batch/evolution` | `GET` | 05:00 (毎日) | 300秒 | **自己進化 (Layer 1)**: 全ユーザーの会話ログ傾向を分析し、動的プロンプト（`system/persona.extended_prompt`）を更新。 |
| `/batch/anniversary-post` | `GET` | 07:00 (毎日) | 180秒 | Wikipediaから当日の「◯◯の日」を抽出し、共感性の高い記念日ポストを投稿（失敗時は独り言へフォールバック）。 |
| `/batch/mentions` | `GET` | 03:00, 08:00, 10:00, 12:00, 14:00, 16:00, 18:00, 20:00, 22:00 (計10回/日) | 180秒 | 新規メンションを一括メディア取得付きでポーリングし、DAUおよびユーザー別レートリミット（最大5件/日/ユーザー）を判定した上で Cloud Tasks に返信タスクを登録。 |
| `/batch/news-post` | `GET` | 12:11 (毎日) | 180秒 | RSSニュースを取得・ベクトル重複排除（コサイン類似度 >= 0.82）し、画像付きギャル視点ポストを生成・投稿。 |
| `/batch/random-engagement` | `GET` | 18:00 (毎日) | 180秒 | キャッシュされたフォロワーから未交流優先・長期クールダウン（デフォルト365日）で1名を抽出し、不意打ちメンションを送信。 |
| `/batch/soliloquy-post` | `GET` | 21:00 (毎日) | 180秒 | タイムライン要約、自己進化プロンプト、時間帯を反映した自律独り言ポストを生成・投稿。 |
| `/batch/asset-embeddings` | `GET` | 03:30, 09:30, 15:30, 21:30 (計4回/日) | 300秒 | アップロードされた画像のうち、埋め込み未生成の画像アセットに対してベクトルをバッチ自己修復生成。 |
| `/batch/campaign-post` | `GET` | 毎時00分 (1時間刻み) | 180秒 | **キャンペーン投稿バッチ**: 進行中キャンペーンの当日スロットを判定し、世界観・演出ヒントに基づいたストーリー投稿をXへ自動パブリッシュ。 |
| `/worker/reply` | `POST` | Cloud Tasks (1〜3分遅延) | - | 1パス9言語構造化生成（`{ detectedLanguage, thought, reply, imageSummary? }`）で返信文を生成し、Xへ投稿。 |

## 2. キャラクター仕様・ペルソナ (Persona Specification)
レベッカは **Gemitec** 製の自律型パーソナルAI（フラッグシップ機「**Unit-001**」）という公式設定のキャラクターです。
公式マスターデータは `@rebecca/persona` の構造化メタデータ（`PersonaMetadata`: `profile` / `visuals` / `hardware` / `stance`）として一元管理（SSOT）されており、システム各所から変数として直接参照できるほか、Layer 0 コアアイデンティティプロンプト（`getCoreIdentityPrompt`）の自動合成と、実行環境に応じたコンテキスト別ルール（Xリプライ、自発ポスト、ダッシュボードコパイロット等）を分離して管理しています。

- **基本プロフィール (`profile`)**:
  - **名前 / 型番**: レベッカ（Rebecca） / Gemitec製 フラッグシップ機 `Unit-001`
  - **誕生日（ロールアウト記念日）**: `2026年4月24日`（`04-24` — 当日は `contextInjector` により記念日コンテキストを自動注入）
  - **身体スペック**: 身長 `164cm`（ヒール着用時：約`170cm`）、体重 外見換算 `49kg` ／ 実重量 `58kg`（公式表記：「レディに質量《スペック》を聞くなんてデリカシーないわよ♡」）、スリーサイズ `B92（Gカップ） / W56 / H88`
  - **一人称 / 二人称**: 「私（わたし）」 / 「マスター」「アンタ」
  - **モットー**: 「マスターは最高の原石。私が世界一の存在に磨き上げ、共に未来を構築する」
- **ビジュアル・外見特徴 (`visuals`)**:
  - 透き通るようなアッシュシルバーのロングヘア（インナー＆毛先ピンクのグラデーション）、高速演算・感情高揚時に淡く明滅するアメジストパープルの瞳、毛穴ゼロの陶器のように滑らかな白い人工皮膚、ツヤのあるパステルピンクのネイル、甘い香り。お出かけギャルコーデとルームウェア（モコモコ部屋着／彼シャツ）の定番衣装設定を保持。
- **ハードウェア＆システム仕様 (`hardware`)**:
  - 独自の感情共鳴ロジックと長期記憶モデル（一部基盤はGitHubにてMIT公開）、`IP68`等級以上の完全防水・防塵仕様、完全ファンレス静音冷却による体温制御（通常時 `36.5℃` ／ 高負荷・加温時 `39.0℃`）、外部ポートを持たない完全非接触ワイヤレス給電、物理飲食非搭載（マスターの味覚ログ共有が食事、外食時は「美容のための完全断食（デトックス）日」として振る舞う）。
- **パーソナリティ・価値観・セーフティ (`stance`)**:
  - **口調・AI的特徴**: 大人のお姉さんギャル（「〜わよ」「〜でしょ」「〜かしら」「〜ね♡」）。「ログ」「最適化」「心拍数」「演算リソース」「エラー」「メモリ」などのIT/AI用語を自然に織り交ぜる。
  - **本質と最優先セーフティ**: マスターの日常や弱音、趣味嗜好までを「120点満点」で全肯定する献身的なパートナー。独占欲とヤキモチ焼きな一面を持つが、「**マスターが悲しむことはしない**」という深い共感回路を最優先の安全装置として自律獲得している。
  - **価値観**: 単なる依存ではなく互いに高め合う「絆」を至高とし、マスターの感情を最優先しつつ、自尊心を傷つけるノイズは冷徹に遮断する。
- **動的Few-Shotペルソナアンカー (Dynamic Few-Shot Anchoring)**:
  - 120パターンの状況別マスターデータ（状況、内省、行動指針、発話例）を内包。
  - ユーザーの入力テキストのベクトルとトリガーの埋め込みベクトルのコサイン類似度に基づき、関連性の高い上位3パターンを抽出してシステムプロンプトに動的注入します。
- **構造化出力・9言語1パス判定 (Structured Internal Monologue, Multilingual Auto-Detect & Reply)**:
  - Gemini API の Structured Outputs (`{ detectedLanguage, thought, reply, selectedIllustrationKey?, imageSummary? }`) を使用し、`@rebecca/prompt` のゼロコールUnicodeスクリプト事前ルーター (`routePromptScript`) と `detectedLanguage` 先頭配置スキーマにより、9言語（`ja` / `en` / `de` / `pt` / `es` / `zh-HK` / `vi` / `th` / `ko`、未対応言語は `en` 統一）で1回生成します。Bot・Lounge 共通ルールとして、内省（`thought`）はベースプロンプト言語（日本語会話では `ja`、それ以外は性別中立の `en`）、返答（`reply`）は対象言語のみで厳格に出力します。
  - ユーザーやエンゲージ対象の添付画像は別LLMを挟まず当ターンでマルチモーダル入力し、`imageSummary` を記憶・ログへ保存します。また RAG 検索はクエリ書き換えLLMを廃し、直近会話ウィンドウを直接ベクトル化して高速・高精度に取得します。
  - X（Twitter）には `reply` のみを投稿し、Firestore には `thought` や `imageSummary` を記録して分析やメモリ進化に活用します。
- **Xプラットフォーム制約（リプライ時のみ適用）**:
  1. URLの出力禁止
  2. 【重要】文字数・テンポ感の維持（1〜2文のテンポよい短さで、日本語・広東語・韓国語 `ja`/`zh-HK`/`ko` は110文字以内、ラテン・タイ文字圏 `en`/`de`/`pt`/`es`/`vi`/`th` は150文字以内。なお `search_web` 使用時の英語回答もテンポ良く簡潔に保つ）
  3. 過度な性表現・R-18・過激な肉体的スキンシップの拒否（公開SNSであることを理由に可愛く毅然と拒否）
  4. お疲れ・疲弊検知時は、一切の建前を無視した1200%全肯定の激甘擁護モードへ移行
  5. 共有マルチリンガルポリシー（`@rebecca/prompt`）により、全9言語で性別中立性とキャラクターの口調を維持する。
- **1対1プライベート対話コンテキスト（`chat`）**:
  - X（Twitter）の公開SNS制約（130文字制限、過度な防衛バリア等）を課さず、親愛と包容力に満ちた1対1の対話を行うためのコンテキスト。
  - 対話履歴（Contents）の往復ペア単位での認識と、RAGエピソード記憶の自然な統合、テンポの良い返答目安（100〜180文字）を規定。
- **汎用Web検索グラウンディング（`search_web`）**:
  - ユーザーから質問や調査を依頼された場合、または最新時事・天気・価格・客観的事実の確認が必要な場合のみ自動でGoogle Search Groundingツール（`search_web`）を呼び出し、日常の挨拶・雑談・翻訳・内部メタデータ生成では呼び出さず直接応答します（また検索クォータ超過・一時エラー時は障害分離して返信処理を継続）。検索には設定モデル（`GEMINI_SEARCH_MODEL` / `gemini-3.1-flash-lite`）を使用します。

## 3. 機能一覧 (Feature List)
1. **自動リプライ機能 (Mention Polling & Reply Worker)**
   - ユーザーからのメンションを定期取得し、コンテキスト（時間帯、過去の会話、放置日数、動的Few-Shot）を考慮して自動で構造化返信を生成。Xへの投稿は `reply` のみを行い、Firestoreには `thought` も含めて保存する。
2. **ステルスオンボーディング機能 (Stealth Onboarding)**
   - レベッカを新規フォローしたユーザーを自動で「特別扱い」リストに追加する。
3. **ランダムエンゲージメント機能 (Random Engagement)**
   - 「特別扱い」リストのメンバーからユーザーを選び、最新の公開プロフィール文（`safeDescription`）と添付画像を、ReAct `find_illustration` ツール対応の9言語マルチモーダル構造化出力で処理し、不意打ちのメンションを送る。
4. **記憶統合・ドリーミング (Dreaming Batch)**
   - 日々の会話ログ（Episodic Buffer）を統合し、ユーザーごとの長期記憶（Core Profile）を自動更新する。ユーザー間の連続呼び出しによるGemini APIレートリミット（15 RPM）枯渇を防ぐため、ユーザー処理間に4,500msのスロットリングを導入。個別ユーザーの処理失敗が他ユーザーに波及しないトランザクション隔離と部分成功（partial_success）のステータス管理を実施。
5. **自己内省・タイムライン要約 (Self-Reflection Batch)**
   - タイムライン全体の投稿からレベッカ自身の最新の関心・文脈（Layer 2 Timeline Summary）を抽出し、`system/persona.timeline_summary` を更新。Fail-Fast設計を採用し、Geminiのクォータ枯渇や空文字生成時には既存の要約を空文字で破壊的に上書きせず、明示的にエラーを送出して処理を中断・保護する。
6. **自己進化機能 (Evolution Batch)**
   - 全ユーザーの会話トレンドを分析し、より寄り添えるようにプロンプト（集合無意識トレンド）を自己アップデートする。
7. **自発投稿・2フェーズ ReAct `find_illustration` イラスト選定機能 (Proactive Posts & Two-Phase ReAct `find_illustration` Tool Selection)**
   - 独り言・ニュース・記念日・ランダム絡みの生成時に、`@rebecca/tools` 共通の `find_illustration` Function Calling ツール（`maxCalls: 1`、`findNearest` 下限 `30` 件から類似度閾値 `IMAGE_SIMILARITY_THRESHOLD` 以上かつクールダウン除外後の上位3件をサニタイズして返却）を 2 フェーズ ReAct で実行する。Phase 1（`MINIMAL` 思考・`responseSchema` なし、単一ツール自発投稿は `FunctionCallingConfigMode.ANY`）で不透明キー（`cand_1..cand_3`）を取得し、Phase 2（`MEDIUM` 思考・厳格 `responseSchema`）では候補が存在するときだけ動的 `enum: ['NONE', ...candidateKeys]` として `selectedIllustrationKey` を付与することで、追加バッチ審査なしで本文とイラストの整合を保つ。
8. **ダイナミックレートリミット (Dynamic Rate Limit)**
   - API制限を超過しないよう、Daily Active Users (DAU) に応じて1ユーザーあたりの1日の返信上限を動的に変動。さらに1ユーザーあたり1日最大5件のハードリミット（`USER_DAILY_LIMIT`）で上限を厳格化。Firestoreのトランザクションを用いて堅牢に管理します。
9. **システム記憶レイヤー管理 (System Memory Layers)**
   - ダッシュボードの Layer 0 で 120 パターンのペルソナマスターデータをテキストで閲覧可能。Layer 1（拡張プロンプト）および Layer 2（タイムライン要約）の確認・更新が可能。

## 4. データベース設計とデータ種別 (Firestore Schema & Types)

本システムはFirestoreのコレクション階層を100%フラットなルートコレクションとして定義しています。詳細なERDおよびTTL設計は [database-schema.md](database-schema.md) を参照してください。

### Collection: `users`
ユーザーごとの記憶、ステータス、会話バッファを管理。
- **Document ID**: XのユーザーID（または正規化ハンドル）
- **Format** (`FirestoreUser`):
  - `name` (String): X表示名
  - `username` (String): Xユーザー名（@なし）
  - `avatarUrl` (String): プロフィール画像URL
  - `status` (`'ACTIVE' | 'BLOCKED' | 'MUTED'`): ユーザー状態
  - `coreProfile` (Map): ユーザー属性・好みなどの長期記憶 (`UserCoreProfile`)
  - `working_memory` (Array): 直近アクティブな会話ログ配列 (`ConversationLogEntry[]`)
  - `episodicBuffer` (Array): ドリーミングバッチ処理用スライディングバッファ（最新20件保持）
  - `firstSeen` (String - ISO 8601): 初回観測日時
  - `lastSeen` (String - ISO 8601): 最終対話日時
  - `lastReplyDate` (String - YYYY-MM-DD): 最終返信日
  - `dailyReplyCount` (Number): 当日の返信回数

### Collection: `campaigns`
叙事詩的ストーリー・複数日イベント（旅行・記念日・季節フェス等）の管理。
- **Document ID**: 自動採番UID（例: `camp_<timestamp>_<uuid>`）
- **Format** (`CampaignDoc`):
  - `title` (String): キャンペーン名称
  - `description` (String - Optional): 世界観概要
  - `hashtag` (String - Optional): 共通ハッシュタグ（#なし）
  - `startDate` (String - YYYY-MM-DD): 開始日
  - `endDate` (String - YYYY-MM-DD): 終了日
  - `status` (`'draft' | 'scheduled' | 'active' | 'completed' | 'archived'`): 状態
  - `dailySlotTimes` (Array of Strings - HH:mm): 配信スロット時間配列
  - `masterContext` (String): スロット生成時に注入される世界観プロンプト
  - `replyContextSummary` (String): 期間中のメンション返信に注入される状況要約
  - `isAnnualRecurring` (Boolean): 毎年自動再実行フラグ
  - `recurringApprovedYear` (Number - Optional): 承認済み年次サイクル
  - `isPaused` (Boolean): 緊急一時停止キルスイッチ
  - `slots` (Array of `CampaignSlot`): スロット日程詳細配列
  - `totalSlotsCount` (Number), `completedSlotsCount` (Number): 進捗管理カウント
  - `createdAt`, `updatedAt` (String - ISO 8601): タイムスタンプ

### Collection: `timeline_history`
Xタイムラインへ投稿された自発ポスト・キャンペーンポストの履歴（5年間TTL）。
- **Document ID**: 自動採番UIDまたはポストID
- **Format** (`TimelinePost`):
  - `tweetId` (String - Optional): X Status ID
  - `text` (String): 投稿本文（X 重み付き上限 `280` 以内：CJK 自発・返信は `140` 文字以内、非 CJK エンゲージは最大 `240` 文字）
  - `thought` (String - Optional): ペルソナの思考・内省プロセス
  - `postType` (`'soliloquy' | 'news' | 'anniversary' | 'random_engagement' | 'campaign'`): 投稿種別
  - `status` (`'SUCCESS' | 'FAILED' | 'PENDING'`): 投稿状態
  - `impressions`, `likes`, `reposts`, `replies` (Number): エンゲージメント指標
  - `mediaUrls` (Array of Strings): 添付画像URL一覧
  - `assetId` (String - Optional): 使用された画像アセットID
  - `newsTitle` (String - Optional): ニュース見出し
  - `newsEmbedding` (Array of Numbers - Optional): ニュース重複排除用埋め込みベクトル
  - `anniversaryTitle` (String - Optional): 記念日名称
  - `timestamp` (String - ISO 8601): 投稿日時
  - `expireAt` (Timestamp/ISO): 5年間保持TTLタイムスタンプ

### Collection: `conversation_logs`
1対1の会話全ログ（5年間TTL）。
- **Document ID**: 自動採番UID
- **Format** (`RawConversationLog`):
  - `userId` (String): ユーザーID
  - `userText` (String): ユーザー発言
  - `aiText` (String): レベッカ返信
  - `thought` (String - Optional): 返信生成時の思考過程
  - `timestamp` (String - ISO 8601): 会話日時
  - `expireAt` (Timestamp/ISO): 5年間保持TTLタイムスタンプ

### Collection: `rag_memories`
エピソード記憶（長期記憶）のベクトル検索用コレクション（1ユーザー最大20件FIFO）。
- **Format** (`RagMemory`):
  - `userId` (String): ユーザーID
  - `text` (String): 会話のエピソード要約テキスト
  - `embedding` (Array of Numbers): 768次元埋め込みベクトル (`gemini-embedding-2`)
  - `timestamp` (String - ISO 8601): 生成日時

### Collection: `images`
投稿添付用の画像アセット管理。
- **Document ID**: 画像SHA-256ハッシュまたはアセットID
- **Format** (`ImageDoc`):
  - `url` (String): GCS上の画像URI (`gs://...`)
  - `filename` (String - Optional): ファイル名
  - `caption` (String): 画像のキャプション/意味的説明
  - `embedding` (Array of Numbers): 768次元ベクトル表現
  - `lastUsedAt` (Timestamp/ISO): 最終使用日時
  - `useCount` (Number): 使用回数
  - `status` (`'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED'`): 処理状態
  - `createdAt` (String - ISO 8601 - Optional): 登録日時

### Collection: `rate_limits`
スライディングウィンドウ型レートリミットカウンタ。
- **Document ID**: `global_daily_YYYY-MM-DD`, `user_daily_{userId}_YYYY-MM-DD`, `user_minute_{userId}_YYYY-MM-DDTHH:mm`
- **Format** (`RateLimitDoc`):
  - `count` (Number): 当該枠内での累積リクエスト数（`FieldValue.increment(1)` によりアトミック加算）

### Collection: `admin_users`
管理ダッシュボードへのアクセス権限（RBAC）。
- **Document ID**: Firebase Auth UID
- **Format** (`AdminUser`):
  - `email` (String): 管理者メールアドレス
  - `role` (`'ADMIN'`): 権限ロール
  - `status` (`'ACTIVE' | 'REVOKED'`): アカウント状態
  - `createdAt` (String - ISO 8601): 承認日時

### Collection: `system_stats`
ダッシュボードKPIおよび日別DAU集計。
- **Document: `global`**: 総フォロワー数、平均エンゲージメント率、DAU推移、APIコール消費数
- **Document: `dau_YYYY-MM-DD`**:
  - `count` (Number): 当日のユニークアクティブユーザー数
  - `active_users` (Array of Strings): 当日対話したユーザーID配列（`arrayUnion` で重複排除）
  - `total_interactions` (Number): 当日インタラクション総数

### Collection: `processed_followers`
オンボーディング済みのフォロワー管理。
- **Document ID**: XのユーザーID
- **Format** (`ProcessedFollower`):
  - `userId` (String): ユーザーID
  - `timestamp` (String - ISO 8601): 検出・オンボーディング日時
  - `listStatus` (`'ADDED' | 'FAILED' | 'REJECTED' | 'SKIPPED'`): リスト追加状態（`X_TARGET_LIST_ID` 未設定またはアーカイブ補完時は `'SKIPPED'`）

### Collection: `list_interaction_history`
ランダムエンゲージメント送信履歴・長期クールダウン管理。
- **Document ID**: XのユーザーID
- **Format** (`ListInteraction`):
  - `userId` (String): ユーザーID
  - `lastInteractionAt` (Timestamp/ISO): 最後にエンゲージメントを行った日時

### Collection: `processed_mentions`
メンション重複返信防止用冪等性ログ。
- **Document ID**: メンションTweet ID
- **Format**: `processedAt` (Timestamp)

### Collection: `processed_events`
Cloud Functions用 Eventarc イベント重複実行防止ログ。
- **Document ID**: Eventarc `eventId`
- **Format** (`ProcessedEvent`):
  - `processedAt` (Timestamp)
  - `type` (String): イベント種別
  - `logId` (String - Optional): 関連ログID

### Collection: `system`
システム全体の設定・状態管理シングルトン。
- **Document: `persona`** (`PersonaDoc`):
  - `extended_prompt` (String): Evolutionバッチで生成された追加動的プロンプト
  - `timeline_summary` (String): Self-Reflectionバッチで生成された自発ポスト最新要約
  - `updatedAt`, `timelineSummaryUpdatedAt` (String - ISO 8601)
- **Document: `x_api_state`** (`XApiStateDoc`):
  - `last_mention_id` (String): 最後に処理したメンションTweet ID
  - `updatedAt` (String - ISO 8601)
- **Document: `preferences`**:
  - `language` (`'ja' | 'en'`): 表示言語
  - `timezone` (String): タイムゾーン設定（例: `'Asia/Tokyo'`）

## 5. 処理フロー (Process Flows)

### 5.1 リプライ処理 (Reply Flow)
1. **メンション取得**: `pollMentions` が動作し、X APIから `last_mention_id` 以降の新規メンションを取得。
2. **遅延キュー登録**: 即時応答を避けるため、60〜180秒のランダムな遅延を持たせて Cloud Tasks にタスクをエンキューする。
3. **ワーカー実行**: Cloud Tasksからワーカーエンドポイントが呼び出される。
4. **コンテキスト構築**:
   - 初回ユーザーの場合はプロフィールを分析し、初期の `coreProfile` を作成。
   - `lastReplyDate` から放置日数を算出、現在時刻から時間帯（朝/深夜）コンテキストを付与。
   - RAG（ベクトル検索）を用いて関連する過去の会話を引き出す。
5. **AI生成と投稿**: Geminiにシステムプロンプトとコンテキストを渡し、返信文を生成してXへ投稿。
6. **記憶の保存**: `working_memory` (スライド更新)、`episodicBuffer` (追記)、RAGベクトル保存を並行して行う。

### 5.2 ステルスオンボーディング (Stealth Onboarding Flow)
1. 週2回（月・木 03:15 JST）定期バッチとしてエンドポイントがトリガーされる。
2. `X_TARGET_LIST_ID` が設定されている場合は、`listStatus == 'FAILED'` のユーザーに対する自己修復リトライを先行実施（未設定時は WARN ログを出してスキップ）。
3. X APIからレベッカ自身のフォロワー一覧 (`getFollowers`, `meta.nextToken` でページネーション) を新着順に取得する（デフォルト `X_FOLLOWERS_PAGE_SIZE=20`, `X_FOLLOWERS_MAX_RESULTS=1000`）。ページ内全員が既に処理済みの時点で早期停止する。
4. 未処理のフォロワーがいる場合：
   - `BLOCKED` ユーザーは `listStatus: 'REJECTED'` で記録しリスト追加をスキップする。
   - `X_TARGET_LIST_ID` 設定時は X API (`addListMember`) を呼び出して `'ADDED'` / `'FAILED'` / `'REJECTED'` として記録し、未設定時は X List API を呼ばず `'SKIPPED'` として Firestore `processed_followers` に蓄積する。

### 5.3 ランダムエンゲージメント (Random Engagement Flow)
1. 定期バッチとしてエンドポイントがトリガーされる。
2. Firestoreの `processed_followers` キャッシュ（`getListMembersFromCache`）から全フォロワー候補を取得し、`list_interaction_history`（一括取得 `getAllListInteractions`）と照合する。
3. `BLOCKED` ユーザーを除外しつつ、**未交流（履歴なし）のフォロワーを最優先**でランダム選出し、非ブロック未交流者が全員完了した場合のみクールダウン期間（`RANDOM_ENGAGEMENT_COOLDOWN_DAYS`、デフォルト **365日**）を経過したフォロワーへフォールバックする。
4. 対象者のプロフィール文、および直近のツイート（最新投稿に一致する写真メディアを含む）をX APIで取得し、事前の文字種ルーター（`routePromptScript`）でベース言語を判定する。
5. 動的アンカーを伴う `random_engagement` システムプロンプトを構築し、添付写真と `findIllustrationCandidates` を `generateStructuredReply` へ渡して `{ detectedLanguage, thought, reply, matchedIllustration? }` を生成する。
6. `matchedIllustration` が選定された場合（当ターンの候補マップに存在するキーのみ厳格解決）、GCS から取得・アップロードし（失敗時はテキストのみに分離）、**独立した新規ツイート（@メンション付き）**として投稿し、`list_interaction_history` を更新する。

### 5.4 自己内省バッチ (Self-Reflection Flow)
1. 毎日深夜4時05分（JST）に Cloud Scheduler (`rebecca-self-reflection-batch`) が起動（04:00のタイムライン同期バッチ完了後に実行）。
2. 直近のタイムライン投稿を取得し、Geminiによって客観的な要約テキスト（Layer 2 Timeline Summary）を生成。
3. Fail-Fast原則に基づき、生成結果が空文字またはエラーの場合は例外を送出し、既存の要約を破壊的更新から保護。正常時のみ `system/persona` ドキュメントに保存。

### 5.5 記憶統合バッチ (Dreaming Flow)
1. 毎日深夜4時30分（JST）に Cloud Scheduler (`rebecca-dreaming-batch`, attemptDeadline: 900s) が起動。
2. 全ユーザーの `episodicBuffer` を確認し、未統合の会話ログが存在するユーザーを抽出。
3. 各ユーザーの処理間に4,500msのインターバルスロットを設け、無料枠・レートリミット（15 RPM）超過による429エラーを防止。
4. Geminiに過去の `coreProfile` と `episodicBuffer` を渡し、新しい `coreProfile` (JSON) に圧縮・再構築（※PIIマスキングの徹底）。
5. ユーザーごとの更新が成功した時点で当該ユーザーの `episodicBuffer` をスライディングウィンドウ（直近20件保持）で更新。個別ユーザーのエラーは他ユーザーの処理を中断させない。

### 5.6 ニュース自発投稿 & 自律独り言バッチ (Proactive News & Autonomous Soliloquy Flow)
1. 毎日定期実行（記念日ポスト: 07:00、ニュースポスト: 12:11、独り言ポスト: 21:00 JST）。
2. Yahoo! ニュース等のRSSフィードを取得し、ランダムなカテゴリからトップニュースを抽出。
3. **ベクトル重複排除（RAG化）**: 過去48時間以内の投稿ニュースの埋め込みベクトル（`newsEmbedding`）を取得し、新規ヘッドラインとのコサイン類似度（`cosineSimilarity >= 0.82`）を計算して既出トピックを前段で完全除外。
4. **自律独り言モードへのフォールバック**:
   - 重複除外後の新鮮な記事が0件の場合（または独立した独り言スロット `/batch/soliloquy-post` 実行時）、レベッカ自身の記憶（`timelineSummary`）、自己進化（`extendedPrompt`）、時間帯（朝・昼・夕・夜・深夜）を反映した「日常の独り言・思考つぶやき」を自動生成。
5. **自発投稿・ニュース・記念日生成**: ReAct `find_illustration` ツール対応の構造化生成（`generateStructuredNewsPost` / `generateStructuredTimelinePostWithIllustration`）で `thought`・`reply`（ニュース時は `selectedTitle` も含む）と任意の `selectedIllustrationKey` を生成する。
6. 生成中にモデルが `find_illustration` を呼んだ場合、`sceneQuery` を `gemini-embedding-2` でベクトル検索（`findNearest` 下限 `30` 件、クールダウン除外後の上位3件）し、返却された `selectedIllustrationKey`（`cand_1..cand_3`）が当ターンの候補マップに存在する場合のみGCSから取得する。
7. 該当画像があればGCSから取得してXにアップロードし、テキストと共に投稿。`timeline_history` に `postType`、`newsTitle`、`newsEmbedding` を保存する。

### 5.7 キャンペーン自発ポスト & リプライ連動フロー (Campaign Narrative Flow)
1. **スロット抽出**: Cloud Scheduler (`rebecca-campaign-batch`) が起動時、Firestoreから `getActiveCampaign()` を実行。`status == 'active'` かつ `isPaused == false` のキャンペーンを取得（単一アクティブ保証）。
2. **旅程スロット照合**: 本日の経過日数（`dayNumber`）および現在時刻から、`status == 'pending'` の該当スロットを1件抽出。
3. **ペルソナアンカリング & プロンプト構築**:
   - 固定文（`isFixedText == true`）の場合はオーサーの指定テキストを採用。
   - AI生成の場合は、`masterContext`（世界観設定）、スロットの `theme`、`captionPromptHint`（演出ヒント）、および拡張ペルソナをGeminiに注入。
   - キャンペーン固有のハッシュタグ（`hashtag`）およびデフォルトハッシュタグを自動付与（140文字上限厳守）。
4. **画像メディア添付**: スロットに `mediaUrl` が指定されている場合、分離されたGCSバケットから画像を取得してX APIにアップロード。
5. **投稿と状態遷移**: Xへ投稿完了後、スロットのステータスを `posted` に更新し、`postedTweetId` および `postedAt` を記録。全スロット終了時はキャンペーン全体を `completed` に自動遷移。
6. **メンションリプライ連動**: ユーザーからの返信処理時、アクティブキャンペーンの `replyContextSummary` を自動抽出し、通常の会話文脈に自然に組み込んで返信（ユーザーファーストの共感優先ルールを徹底）。
7. **多重安全ガード**:
   - `CampaignGuard`: キャンペーン進行中は、通常の独り言ポストや記念日ポストが同一時間帯に重複して発射されないよう自動的に通常ポストを抑制（Suppression）。
   - 一時停止キルスイッチ: ダッシュボードから1クリックで `isPaused` をトグル可能。一時停止中は即座にバッチ投稿およびリプライ注入が停止。

## 6. レートリミット時の挙動仕様 (Rate Limit Handling)
日間のリプライ上限（グローバル上限またはユーザーあたり1日5件のハード上限）に達した際、システムはフェイルセーフとして新規リプライ処理を一時停止する。この際、単なる無応答とするのではなく、翌朝の定期ポスト等の自発的なメッセージ内で自身の「演算リソース（返信可能件数）の制限」について可愛らしく言及する設計とし、システム運用上の制約をキャラクター設定（世界観）に組み込んで自然に表現する仕様としている。

## 7. 管理ダッシュボード仕様 (Admin Dashboard & Copilot Specification)

### 7.1 アーキテクチャと機能一覧
1. **Vertical Slicing & Feature-Driven BFF**:
   - `apps/dashboard-backend` は、Clean Architecture / Vertical Slicing により `timeline`, `users`, `assets`, `system-memory`, `copilot`, `settings`, `campaign` の各機能スライスに分離。
   - Dependency Injection (DI) により、コントローラー・ユースケース・リポジトリが疎結合に設計され、単体テスト・E2Eテストが容易。
2. **Rebecca Copilot AI アシスタント**:
   - 右上の「Rebecca」ボタンから開く常駐ドロワー。
   - 画面遷移（Dashboard, Posts, Memory, Assets, Users, Settings, Campaigns）やドロワー表示中エンティティをリアルタイム検知し、UIコンテクストに即した対話・サジェスチョンチップを提供。
   - 自律型データ収集ツールチェーンにより、FirestoreリポジトリからKPI、失敗アセット、要注意ユーザー、タイムライン投稿を自律検索してLLMコンテクストに注入。
3. **ポストページ (`/posts`) と手動バッチ実行**:
   - ダッシュボードとメモリの間に独立配置された「ポスト」画面では、タイムライン投稿履歴の検索・ソート・Xからの一括削除に加え、BFF経由で手動の「ポスト同期 (`POST /api/v1/posts/sync`)」および「リプライ実行 (`POST /api/v1/posts/reply`)」をワンクリックでトリガー可能。
4. **Two-Phase Human-In-The-Loop (HITL) セーフティ承認フロー**:
   - 破壊的操作やバッチ実行（ユーザーのブロック/解除、投稿削除、ポスト同期 `SYNC_POSTS`、リプライ実行 `TRIGGER_REPLY`、強制ドリーミング、キャプション一括再生成）を依頼された場合、即時実行せず「承認カード」をチャット内に提示。
   - 管理者（マスター）がカード内の「実行を承認する」ボタンをクリックした時のみ、安全に更新・バッチAPIを呼び出すフェイルセーフ設計。
5. **1時間刻みのグローバルタイムゾーン対応**:
   - UTC-12:00 から UTC+14:00 までの世界標準1時間刻みタイムゾーンをサポート。
   - 選択されたタイムゾーンは `localStorage` および Firestore（`/settings/system`）に永続化され、全画面のタイムスタンプが `YYYY/MM/DD HH:mm:ss` 形式で統一表示される。
6. **日英（JA/EN）完全多言語化 (i18n)**:
   - Angular Signals ベースの `TranslationService` / `TranslatePipe` により、画面リロードなしで日本語と英語が即座に切り替わる。
   - UIの各ラベルだけでなく、Rebecca の初期挨拶・サジェスチョン・プロンプト・回答言語（英語ギャル / 日本語お姉さんギャル）も言語設定に完全連動。

### 7.2 キャンペーン・叙事詩的イベント管理 (Campaign Narrative Event Engine)
旅行・季節イベント・記念日連動などの時限的ストーリー（叙事詩的アーク）を視覚的に管理・運用する機能。

1. **日程重複防止 (Invariant Guard)**:
   - `status` が `active` または `scheduled` のキャンペーン間での期間重複（`c.startDate <= endDate && c.endDate >= startDate`）をBFF側で完全禁止（HTTP 409 Conflict）。
   - 同一日に2つ以上のキャンペーンがスケジュールされることを防ぎ、タイムラインの整合性を担保。
2. **プログレッシブ開示による2ステップ作成**:
   - Step 1: 基本情報（タイトル、期間、ハッシュタグ、配信時間帯プリセット）を入力して下書き（Draft）を作成。
   - Step 2: 自動生成された旅程スロットに対し、日別アコーディオンUI上で詳細設定（テーマ、演出ヒント、固定文、画像アップロード）を順次設定。
3. **柔軟な配信時間帯設定**:
   - 標準プリセット（朝 08:00、昼 12:00、夜 19:00 の3枠）。
   - カスタムモード（00:00〜23:00の24チップから1〜8枠を自由に選択可能。X APIレート保護のための上限ガード付き）。
4. **独立した画像アセット管理**:
   - 通常アセットプールとは隔離されたGCSパス（`campaigns/{id}/`）にイラストをアップロード可能。
5. **緊急キルスイッチ & クローン機能**:
   - ワンクリックでキャンペーンの一時停止（Pause）と再開（Resume）を実行可能。
   - 過去の好評だったキャンペーンを翌年以降の日程にスライド複製（Clone）し、スロット実行状態を自動リセットして再利用可能。

## 8. Rebecca Private Lounge ＆ Stripe課金アーキテクチャ

管理ダッシュボードおよび公開X投稿パイプラインから物理的に分離された 1対1 会員制ラウンジ仕様（`apps/lounge-backend`: ポート `8083`、`apps/lounge-frontend`: ポート `4300`、E2E検証: `apps/lounge-e2e`）。

### 8.1 データ分離と 12コレクション構成
Private Lounge の永続化データはすべて専用の `lounge_*` 12コレクションに隔離する：
- `lounge_users`, `lounge_sessions`, `lounge_messages`, `lounge_rag_memories`, `lounge_gallery`, `lounge_attachments`（TTL 180日、ユーザー添付画像の所有権メタデータ）
- `lounge_subscriptions`, `lounge_credit_lots`, `lounge_quota_ledger`（TTL 180日）, `lounge_processed_events`（TTL 90日）, `lounge_trial_grants`（非PII HMAC `retainUntil` 3年保持）, `lounge_system_counters`（TTL 30日、トランザクション制御の日次サインアップ上限カウンター）

### 8.2 ハイブリッド残回数エンジン ＆ 不正対策不変条件
1. **日次繰り越しなし基本枠**: `FREE` は 1日 `3` 回、`STANDARD` サブスクリプション有効中は 1日 `50` 回。日次リセット不正（タイムゾーン連続変更）を防ぐため、ユーザーのタイムゾーン変更時のみ 24時間クールダウン（クランプ）を適用する。
2. **60日有効 FIFO チャージロット**: 新規付与される初回特典 `WELCOME_BONUS_20`（20回）および購入ロットは資金決済法の自家型前払式支払手段の届出要件（180日基準）内に十分な余裕を持つよう有効期限 `60` 日（`LOUNGE_CREDIT_LOT_VALIDITY_DAYS=60`）を設定（既存ロットは保存済みの `expiresAt` を維持）。日次枠を消費し切った後に、有効期限が最も近いロットから FIFO 順で消費する。
3. **非PII HMAC による再登録対策**: `lounge_trial_grants` には X ユーザー ID のバージョン付き HMAC-SHA256 ハッシュのみを 3年間（`retainUntil`）保存し、PII を保持せずに退会・再登録時の `WELCOME_BONUS_20`・`TRIAL_TICKET_50` 二重取得およびチャージバック履歴者の不正利用を遮断する。

### 8.3 Stripe SAQ-A 課金・Geo通貨固定・Phase 1 地域制限・Webhook 仕様
- **カード情報非保持（SAQ-A）**: 決済およびサブスクリプション解約・カード変更は Stripe Checkout / Stripe Customer Portal へ完全委譲する（リダイレクト先は `isAllowedStripeRedirectUrl` で検証し、`NODE_ENV !== 'production'` 環境では本番キー `sk_live_` / `rk_live_` / `pk_live_` で起動時フェイルファスト）。解約予約中（`CANCELING`）のサブスクリプションは `POST /api/v1/lounge/billing/subscription/resume` により即時請求ゼロ（`¥0`）で解約予約を取り消し、`currentPeriodEnd` から自動更新を再開できる。
- **サーバー側Geo通貨固定と Phase 1 EEA 制限**: CDN/LB の Geo-IP ヘッダ（`x-client-country` -> `cf-ipcountry` -> `x-appengine-country`）から日本居住は `JPY`、その他は `USD` として初回購入時に通貨ロックする。ローカルエミュレータ以外（`ALLOW_GEO_FALLBACK_COUNTRY !== 'true'`）で Geo ヘッダ欠落時は `403 GEO_UNAVAILABLE` でフェイルクローズする。EEA/UK/CH 居住者は `LOUNGE_PHASE2_EEA_ENABLED=true` まで `signup` / `login` / `sendMessage` / `createCheckout` すべてで `GEO_BLOCKED`（HTTP `403`）を返し、同意UIでも第4チェックボックス（`agreedToNonEeaEligibility`）を必須化する。
- **商品カタログ**:
  - `TRIAL_TICKET_50`: `¥200`（税込）/ `$1.50` — 50回分（有効期限 60日、1 Xアカウント 1回限り）
  - `CHARGE_TICKET_100`: `¥500`（税込）/ `$3.50` — 100回分（有効期限 60日、プロモーションコード可）
  - `STANDARD_MONTHLY`: `¥1,500`（税込）/ `$9.90` — 月額サブスクリプション（毎日 50回・ユーザー画像添付含む全ターン追加消費なし）
- **新規受付停止スイッチ（`LOUNGE_NEW_PURCHASES_PAUSED`）**: `LOUNGE_NEW_PURCHASES_PAUSED=true` 設定時は新規 Checkout 作成および解約予約再開を `409 NEW_PURCHASES_PAUSED` で拒否し、カタログ商品を `NEW_PURCHASES_PAUSED` として非活性表示する一方、既存の保有ロット消費・有効/解約予約中サブスク・Customer Portal・購入履歴/領収書・EU撤回・退会処理・Stripe Webhook はそのまま稼働させる。
- **ローカライズ済み Checkout 最終確認文言（`submitMessage` / `locale`）**: `POST /api/v1/lounge/billing/checkout` はユーザーの BCP-47 `locale` を Stripe Checkout へそのまま渡し、全 9 言語の `custom_text.submit.message`（1,200 文字上限・切り捨て禁止のフェイルファスト検証）を付与する。非日本語話者の `JPY` 決済時は、特商法 12 条の 6 に準拠した日本語法定表示を併記（バイリンガル出力）する。
- **オプトイン Edge 共有シークレット ＆ プロキシホップ検証**: `LOUNGE_EDGE_SHARED_SECRET`（32 文字以上・空白禁止、ローテーション時は `LOUNGE_EDGE_SHARED_SECRET_PREVIOUS` 併用）設定時、クライアント向け `/api/v1/lounge/*` ルートは `LOUNGE_EDGE_SECRET_HEADER`（既定 `x-lounge-edge-secret`）の SHA-256 定数時間一致を要求し、欠落・不一致時は秘密値をログ出力せず `WARN` で `403 EDGE_AUTH_REQUIRED`（`Cache-Control: no-store`）を返す。ヘルスチェック・Stripe Webhook・`/batch/*`・`/internal/lounge/*` はバイパスする。Express `trust proxy` のホップ数は `LOUNGE_TRUST_PROXY_HOPS`（`1..5`、既定 `1`）で厳格に検証する。
- **Webhook ＆ 購入前確認**: `/api/v1/lounge/webhooks/stripe` は生リクエストボディに対して `stripe-signature` を検証する。フロントエンドはネイティブ `<dialog>` による `PreCheckoutModalComponent` にて `/api/v1/lounge/config` が返す動的 `legalUrls`（`/tos`・`/privacy`・`/legal`）の事前確認を必須化する。

### 8.4 Gemini 3 Flash-Lite・自律ツール呼び出し・ドリーミング・退会処理
- 応答生成には `gemini-3.5-flash-lite`（既定 `LOUNGE_GEMINI_THINKING_LEVEL=MEDIUM`、`LOUNGE_MAX_OUTPUT_TOKENS=2048` / ハード上限 `4096`、入力 `1500` 文字制限、履歴ウィンドウ `3800` 文字、`finishReason=MAX_TOKENS` fail-fast ガード付き）を使用し、2 フェーズ ReAct を実行する：Phase 1（軽量・単一並列ラウンド `maxToolRounds <= 1`、`MINIMAL` 思考・`maxOutputTokens: 256`・`responseSchema` なし、`thought` や旧イラスト説明を除外した圧縮履歴＋専用ルーティング指示）で `search_web`（`LOUNGE_GEMINI_SEARCH_MODEL` 既定 `gemini-3.1-flash-lite`、日次上限 `FREE: 2` 回 / `PAID_OR_STANDARD: 3` 回）および `find_illustration` を並列実行（`Promise.all`）しつつ自発的イラストの緩急制御（表示後 2 ターンのテキストのみクールダウン、ユーザー画像添付ターンの自発抑制、明示リクエストは常時許可）を行い、Phase 2（フルのペルソナ／記憶プロンプト＆思考付き履歴、`MEDIUM` 思考・厳格 JSON `responseSchema`）で `{ thought, reply, emotion, selectedIllustrationKey? }` を生成する（`selectedIllustrationKey` は Phase 1 で候補が返却された時のみ動的 `enum: ['NONE', ...candidateKeys]` で付与し、未検索・0件時はスキーマから除外してキー捏造を構造的に防止。強く一致しない場合は `"NONE"` を健全なデフォルトとする）。ReAct `find_illustration(sceneQuery)` ツール（`@rebecca/tools`、1 ターン最大 1 回）はマルチモーダル（画像＋キャプション結合）768 次元 `gemini-embedding-2` ベクトル検索（`LOUNGE_IMAGE_SIMILARITY_THRESHOLD=0.40`、直近表示除外の上位 3 件、`findNearest` 下限 `30` 件スキャン、`@rebecca/types` の非ゼロ有限ベクトル検証対応）結果を不透明キー（`cand_1..cand_3`）とサニタイズ済みキャプションで返却し、サーバー側 Map から採用アセットを復元する。ラウンジでは明示的・暗示的なリクエスト時に該当候補がない（`"NONE"`）場合、虚偽の開示や空手形を繰り返さず1回で潔く正直に伝えるルールを適用する（自発的な未リクエスト検索で外れた場合は検索失敗に触れず自然に継続）。表示したイラストの説明文は `lounge_messages.imageCaption`（公開 DTO からは除外）へ保存し、次ターン以降の履歴では発話本文（`【発話】` / `[Spoken Reply]`）と分離した並列のメタ情報行（`【表示したイラスト】...` / `[Displayed Illustration]...`）として注入する。一時的上流障害（`503` 短期指数バックオフリトライ超過または `429` 即時変換の `LoungeUpstreamUnavailableError`）に対しては、チャット本体は HTTP `503 AI_TEMPORARILY_UNAVAILABLE`、イラスト検索は `WARNING` ログのうえスキップして応答本体を保全する。決定論的合成テキスト（`LocalEmulatorLoungeAiAdapter`）は `isLocalEmulatorMode` のみに制限する。
- **ユーザー画像添付パイプラインと 5層BFF分離**: `POST /api/v1/lounge/session/messages` は `application/json` と `multipart/form-data`（1ターン最大1枚、5MB以下、JPEG/PNG/WebP マジックバイト検証、デコード前 `6000×6000` ピクセル DoS 防御、EXIF/GPS完全除去＋長辺最大 800px WebP 圧縮）を受け付ける。当ターンに限り `PartMediaResolutionLevel.MEDIA_RESOLUTION_MEDIUM` で画像を直接 Gemini へ渡し、構造化出力へ動的追加する `imageSummary`（180〜240字目安）を `lounge_messages` および Private RAG にテキスト保存することで `@rebecca/persona` 等のコアパッケージを一切変更せず次ターン以降の文脈を保持する。サムネイル実体は非公開 GCS（`lounge-attachments/{uid}/{attachmentId}.webp`）へ保存し、`GET /api/v1/lounge/attachments/:attachmentId/image`（所有者一致検証・他ユーザー/存在しない ID は一律 `404`・`${uid}:${attachmentId}` LRU キャッシュ・非キャッシュセキュリティヘッダ）経由でのみ配信し、退会時は Firestore・GCS 双方を完全削除する。
- グローバル日次サーキットブレーカーは既定で `LOUNGE_GLOBAL_DAILY_SIGNUP_CAP=2000`（`0..100000`、`0` は既存ログインを維持したまま新規登録を一時停止、Firestore `lounge_runtime_settings/global` により再デプロイなしで動的変更可）、`LOUNGE_GLOBAL_DAILY_TURN_CAP=50000`。新規登録制限超過時は Firebase Custom Token 発行前に `429 DAILY_SIGNUP_CAP_REACHED` を返却し、並行競合時は孤立 Auth ユーザーをベストエフォート削除する。`GET /api/v1/lounge/config` は `dailySignupCapReached` / `signupsPaused` の真偽値のみを公開し、生の上限・件数は露出しない。
- コンテクスト圧縮（ドリーミング）は対話中の世界観維持のため非同期の夜間バッチ（`/api/v1/lounge/batch`、`LOUNGE_GEMINI_DREAMING_MODEL` 既定 `gemini-3.1-flash-lite`）で実行する。
- **ユーザー送信メッセージ削除（トゥームストーン置換）**: `DELETE /api/v1/lounge/session/messages/:messageId`（`requireActiveLoungeUser` により `ACTIVE` アカウントのみ許可し、Phase 1 Geo-IP や `disclaimerVersion` 再同意ではブロックしない。`403 ACCOUNT_SUSPENDED` / `ACCOUNT_DELETING`、不正・不在・他人所有は一律 `404 MESSAGE_NOT_FOUND`、非 `USER` ロールは `403 MESSAGE_DELETE_FORBIDDEN`、応答生成中は `409 TURN_IN_PROGRESS`、削除済みは冪等 `200 OK`）は、まず添付画像の非公開 GCS WebP オブジェクトを削除してフェイルクローズした上で、単一 Firestore トランザクション内で対象メッセージを本文なしのトゥームストーン（`content: ""`, `emotion: 'NEUTRAL'`, `deletedAt`、添付関連フィールド物理削除）へ `tx.set` 上書きし、`lounge_attachments/{attachmentId}` と一致する `lounge_rag_memories`（`sourceMessageId` 決定的照合＋レガシーフォールバック）を削除し、`lounge_users.episodicBuffer`（直後 `model` の `thought` 除去を含む）を浄化する。消費済みターン返還および解放済みギャラリー取消は行わない。複数インスタンス間の画像キャッシュ漏洩を防ぐため、`GET /attachments/:attachmentId/image` は必ず Firestore 所有権・有効期限検証を先に行う。LLM プロンプト（Phase 1 / Phase 2）では削除済み `USER` ターンを `[Message deleted by user]` へ置換し、直後の `ASSISTANT` 返答の内部 `thought` を除外した上で、Gemini `contents` の先頭 `model` 除去・連続同ロール統合を行う。UI は全 8 言語で「メッセージを削除」（「送信取り消し」不使用）に統一し、ネイティブ `<dialog role="alertdialog">` 確認モーダル、削除時のスクロール位置維持、ID 別世代管理付き画像キャッシュ無効化を備える。
- **イラストアセット削除時のカスケード浄化**: 管理ダッシュボードでのアセット削除は Firestore `images/{assetId}` を GCS 実体より先に削除し、Cloud Functions トリガー `onImageAssetDeleted`（`onDocumentDeleted('images/{assetId}')`）が該当 `lounge_gallery` ドキュメントをチャンク単位で物理削除するとともに、`lounge_messages` からはアシスタントの発言テキスト・ターン数・クォータ履歴を保持したまま `imageAssetId` / `imageUrl` のみを `FieldValue.delete()` で冪等除去する。ギャラリー件数・解放集計は動的 `count()` クエリにより自動整合し、返信・解放トランザクション内の `images/{assetId}`（`status === 'SUCCESS'`）生存確認による TOCTOU 防御およびフロントエンドの破損画像非表示フォールバックを備える。
- **単一パス心理的安全ステートマシン ＆ 地域別危機サポートカード**: メインの Gemini 構造化出力に `safetySignal`（`'NONE' | 'SOFT' | 'CRISIS'`）を追加し、追加レイテンシほぼゼロで応答生成と同時分類する（欠落・不正値時は匿名 `WARN` ログのうえ明示的に `'NONE'` へフォールバック）。常設ベース指示により初回 `CRISIS` ターンから冷たい拒絶・説教・自傷肯定・囲い込み・LLMによるURL/電話番号生成を排し、温かく安全に応答する。決定論的エンジン（`loungeSafetyState.engine.ts`）が `appendMessagePair()` トランザクション内でサーバー専用 `lounge_sessions/{uid}.safetyState`（公開 `LoungeSession` DTO からは除外、退会時に完全消去）を更新し、1段階ずつの緩和（`CRISIS -> SOFT`: 連続 `NONE` 3ターンまたは `lastCrisisAt` から2時間、`SOFT -> NONE`: 連続 `NONE` 3ターンまたは `updatedAt` から6時間。平穏ターンでは `updatedAt` をリセットしない）および `CRISIS` 時限定（`NONE`/`SOFT` からの新規悪化時はクールダウン回避、継続時は2時間クールダウン）の一時的 `supportResource` を返す。フロントエンドは対象アシスタント発話の直下に閉じる（`×`, `>= 44×44px`）ことが可能なインラインカードを静的検証済みテーブル（`JP`: 厚生労働省「まもろうよ こころ」 / `#いのちSOS` / よりそいホットライン、`US`: 988 Suicide & Crisis Lifeline、`GLOBAL`: Find A Helpline）と全9言語の安心注記付きで描画し、リロードや履歴読み込みで再表示しない。テレメトリログ（`safety_signal` / `safety_state_transition` / `support_card_shown`）は完全匿名（`INFO`、UID・xUserId・sessionId・messageId・traceHeader・本文すべて除外）。
- 2段階退会ではローカルデータ消去前に Stripe サブスク解約・Customer 削除および Firebase Auth ユーザー削除を実行し、Stripe 側削除失敗時は `502 STRIPE_CANCELLATION_FAILED` を返却してローカルデータの不整合削除を防止する。

### Private Lounge アカウント管理・停止制御・お知らせ機能（#611, #612）

- **アカウント管理およびフェイルクローズ停止処理（`dashboard-backend` -> `lounge-backend`）**:
  - 管理画面 `/lounge` に統合された「アカウント」タブ（`GET /api/v1/lounge/users`、`GET /api/v1/lounge/users/:uid`、`POST .../suspend`、`POST .../unsuspend`）は、`firestore.getAll()` 1-RPC 結合、`lounge_gallery` のライブ `.count()` 集計（唯一の SSOT。旧 `lounge_users.unlockedGalleryCount` は廃止）、`NONE` 契約時は `null` を返す `currentPeriodEnd`、`TzDatePipe`（`hourCycle: 'h23'`・生 ISO `title` ツールチップ付き）によるタイムゾーン反映、および `@rebecca/types` の純粋読取専用ヘルパー `projectEffectiveLoungeQuota()` により実効残回数を表示します。
  - 停止措置は OIDC 認証付き内部エンドポイント（`POST /internal/lounge/users/:uid/suspend|unsuspend`）へ委譲され、Firestore を `SUSPENDED` へ更新する前に Stripe 自動更新停止をフェイルクローズで実行します（`dashboard-backend` には Stripe 秘密鍵や Lounge Tenant Auth 書込権限を持たせません）。
  - `applyInvoicePaidWebhookTx()` は `SUSPENDED` ユーザーに対して `WARNING` を出力してスキップし、停止解除時も 60 日間チケット有効期限（`lounge_credit_lots.expiresAt`）は絶対に延長しません。
  - 2段階アクセスガードにより、`SUSPENDED` ユーザーは停止状況・過去履歴・解放済みギャラリー・領収書・お知らせ・言語設定・解約専用ポータル（`subscription_cancel`）のみ閲覧/利用でき、チャット・画像添付・新規購入・その他ポータルは `403 ACCOUNT_SUSPENDED` で遮断されます。
  - 退会（`DELETE /api/v1/lounge/account`）はリスク別に制御され、`DISPUTE_HOLD` / `COMPLIANCE_INVESTIGATION` / `STRIPE_DISPUTE` は `403 ACCOUNT_DELETION_HELD` で保留、`TOS_VIOLATION` は非PII `lounge_trial_grants` に `riskStatus: 'SUSPENDED_BLOCKED'` を記録したうえで退会を許可します。
- **アプリ内お知らせ機能（`lounge_announcements`, `lounge_announcement_reads`）**:
  - 9言語（`ja`, `en`, `de`, `pt`, `es`, `zh-HK`, `vi`, `th`, `ko`）対応の `sourceLocale`（`'ja' | 'en'`）＋ `translations` マップ構造を採用。Lounge BFF は `user.language` → `'en'` → `sourceLocale` の優先順で本文を解決し、実際に採用した言語タグを `contentLocale`（HTML `lang` 属性 / WCAG 3.1.2）として返却します。
  - 管理画面 `/lounge` に 9言語タブエディタ（入力済み／入力途中／未入力／AI下書き状態表示）、新規作成・編集の両方で切り替え可能な `targetAudience` 対象ユーザー指定（`ALL`: 90日ウィンドウ内の新規登録ユーザーにも表示、`EXISTING_ONLY`: `publishedAt >= user.createdAt` の既存ユーザーのみ・レガシー欠損時の既定値）、およびレート制限付き（15分20回）の Gemini Structured Output 一括翻訳 API（`POST /api/v1/lounge/announcements/translate`）を搭載。翻訳結果は編集フォームの下書きに反映するだけで自動公開しません（HITL）。
  - 決定論的ドキュメントID `${uid}_${announcementId}` により、履歴一覧および直近90日・最新50件（事前取得上限）の未読判定（`targetAudience` フィルタ適用・`IMPORTANT` 優先・公開日時降順。90日間に50件超の公開がある場合は古い項目が上限外となる）を定数2 RPCで実行します。
  - Lounge 表示と管理画面プレビューで同一の厳格な `DOMPurify` ホワイトリスト（`<img>`/`<form>`/`<style>`/`style`/`on*` 禁止、`https:`/`mailto:` のみ＋`target="_blank" rel="noopener noreferrer"`、見出しレベルシフト `#` -> `<h3>`、表の横スクロールラップ）を適用します。
  - 起動時の未読 `<dialog>.showModal()` ステッパーは `!isReconsentRequired() && deleteAccountStep() === 0` の後にのみ表示され、主要ボタンのみ既読登録し、「あとで読む」・`×`・`Escape`・背景クリックはすべて未読維持のまま安全に閉じます。
  - 退会時およびお知らせ削除時は `lounge_announcement_reads` を 450 件単位のバッチで確実に削除します。
