# Changelog

## [1.62.2](https://github.com/gemitec-ai/rebecca-ai/compare/v1.62.1...v1.62.2) (2027-01-02)


### Bug Fixes

* **lounge:** enforce server SSOT for new gallery unlock badge and count ([#699](https://github.com/gemitec-ai/rebecca-ai/issues/699)) ([802833d](https://github.com/gemitec-ai/rebecca-ai/commit/802833d7cfa78cd4bdc2901ff4c873924020c876))
* **lounge:** strip leaked internal metadata markers from Gemini replies ([#701](https://github.com/gemitec-ai/rebecca-ai/issues/701)) ([06e0666](https://github.com/gemitec-ai/rebecca-ai/commit/06e06668a68a861abb8b1d8508c7dc84dbaac025))

## [1.62.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.62.0...v1.62.1) (2027-01-01)


### Bug Fixes

* **lounge:** persist pending X OAuth intent across tabs for Android Chrome ([#695](https://github.com/gemitec-ai/rebecca-ai/issues/695)) ([3392a00](https://github.com/gemitec-ai/rebecca-ai/commit/3392a0012a5e61796c961b74f433a9274d43aac6))

## [1.62.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.61.0...v1.62.0) (2027-01-01)


### Features

* **lounge:** add single-pass psychological safety state machine and crisis support card ([#689](https://github.com/gemitec-ai/rebecca-ai/issues/689)) ([e422fff](https://github.com/gemitec-ai/rebecca-ai/commit/e422fff7b6fd9dcfb474e361a84e126a29bf2ccb))

## [1.61.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.60.1...v1.61.0) (2027-01-01)


### Features

* **lounge:** add Big-Tech official OGP banner and static meta injection ([#686](https://github.com/gemitec-ai/rebecca-ai/issues/686)) ([df4cf3b](https://github.com/gemitec-ai/rebecca-ai/commit/df4cf3b32344a0971e9a9102a16bb682902c2300))

## [1.60.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.60.0...v1.60.1) (2026-12-31)


### Bug Fixes

* **portal:** refine Japanese supporter thank-you copy ([#683](https://github.com/gemitec-ai/rebecca-ai/issues/683)) ([a7d7352](https://github.com/gemitec-ai/rebecca-ai/commit/a7d73529b2f28c3dabc766323e6844d034419405))

## [1.60.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.59.0...v1.60.0) (2026-12-31)


### Features

* **lounge:** add runtime signup cap, edge guard, and localized checkout copy ([#680](https://github.com/gemitec-ai/rebecca-ai/issues/680)) ([ee5b09b](https://github.com/gemitec-ai/rebecca-ai/commit/ee5b09b02a25616aebc52d1ab3a1d50c106cbb56))

## [1.59.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.58.0...v1.59.0) (2026-12-31)


### Features

* **lounge:** expand user-facing help FAQ, unify footer version label, and harden persona helpers ([#677](https://github.com/gemitec-ai/rebecca-ai/issues/677)) ([1c99d68](https://github.com/gemitec-ai/rebecca-ai/commit/1c99d68836a93da086b2deeb836f0f87bd7994d6))

## [1.58.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.57.2...v1.58.0) (2026-12-31)


### Features

* **i18n:** add Korean (ko) 9-language support and Asia/Seoul timezone ([#672](https://github.com/gemitec-ai/rebecca-ai/issues/672)) ([3194b63](https://github.com/gemitec-ai/rebecca-ai/commit/3194b63715d6f4400cdfebb4f6ab06dee4b5ba5f))
* **lounge:** add lookup_lounge_help ReAct tool with gemini-embedding-001 RAG ([#671](https://github.com/gemitec-ai/rebecca-ai/issues/671)) ([1b9a68e](https://github.com/gemitec-ai/rebecca-ai/commit/1b9a68edf003e01f20835f9dd133f09dfb6d05fe))


### Bug Fixes

* **gallery:** pre-generate thumbnails on upload and harden fallback generation ([#665](https://github.com/gemitec-ai/rebecca-ai/issues/665)) ([df6e7b1](https://github.com/gemitec-ai/rebecca-ai/commit/df6e7b17d217e164c08e8434c2654822b941ccd9))
* **i18n:** update bot-backend schemas, prompts, and READMEs for 9 languages ([#675](https://github.com/gemitec-ai/rebecca-ai/issues/675)) ([200e433](https://github.com/gemitec-ai/rebecca-ai/commit/200e433c5a9fc2e415957683c8745eb25f1e3344))
* **logger:** serialize sanitized error.cause/code and document tenant update IAM ([#664](https://github.com/gemitec-ai/rebecca-ai/issues/664)) ([5dc57b7](https://github.com/gemitec-ai/rebecca-ai/commit/5dc57b776cf1f6ec03d627a8f32e3168b7d782f8))
* **lounge:** improve 503 resilience, signup-first entrance, and turn-1 welcome ([#666](https://github.com/gemitec-ai/rebecca-ai/issues/666)) ([7bf6bbf](https://github.com/gemitec-ai/rebecca-ai/commit/7bf6bbfb5ccc20888a087d5a49ff3526ac0b82d3))

## [1.57.2](https://github.com/gemitec-ai/rebecca-ai/compare/v1.57.1...v1.57.2) (2026-12-30)


### Bug Fixes

* **lounge:** enforce gallery count SSOT, nullable currentPeriodEnd, and unified TzDatePipe ([#656](https://github.com/gemitec-ai/rebecca-ai/issues/656)) ([a243f46](https://github.com/gemitec-ai/rebecca-ai/commit/a243f4687c51629e21f93c167c08db21428c2a6e))

## [1.57.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.57.0...v1.57.1) (2026-12-30)


### Bug Fixes

* **lounge-frontend:** remove redundant loginCalloutBody copy and polish callout spacing ([#653](https://github.com/gemitec-ai/rebecca-ai/issues/653)) ([58f5740](https://github.com/gemitec-ai/rebecca-ai/commit/58f574076eea010ca3136b3bb41192e2bba04486))

## [1.57.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.56.1...v1.57.0) (2026-12-28)


### Features

* **lounge:** add targetAudience (ALL / EXISTING_ONLY) to announcements ([#643](https://github.com/gemitec-ai/rebecca-ai/issues/643)) ([164107c](https://github.com/gemitec-ai/rebecca-ai/commit/164107c219c499bd69d2dfad4dc6a90bb2830fe2))

## [1.56.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.56.0...v1.56.1) (2026-12-28)


### Bug Fixes

* **lounge:** add 3-stage Dreaming policy fallback (full -&gt; no-thought -&gt; model-only) ([77ff818](https://github.com/gemitec-ai/rebecca-ai/commit/77ff8189a6c0bbeae3286d476780e3f0ce0d7feb))
* **lounge:** extend Dreaming policy fallback to 3 stages (add model-content-only stage) ([6b18a30](https://github.com/gemitec-ai/rebecca-ai/commit/6b18a30e1500989469946715cf3fe4116c15587c))
* **lounge:** retry Dreaming once without assistant thoughts on policy block ([f3db695](https://github.com/gemitec-ai/rebecca-ai/commit/f3db695df5c6ae29d7bbee5d781847f7f52f7eeb))

## [1.56.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.55.2...v1.56.0) (2026-12-28)


### Features

* **lounge:** add Cloud Scheduler setup script for nightly dreaming batch ([0bbdf87](https://github.com/gemitec-ai/rebecca-ai/commit/0bbdf871a70c6a10c42c158a45bfa0652b2e5c46))


### Bug Fixes

* **lounge:** add safetySettings, raise maxOutputTokens, and log Dreaming diagnostics ([1b3bdf1](https://github.com/gemitec-ai/rebecca-ai/commit/1b3bdf16b29e32467a96f4e9447026bdf0a86242))
* **lounge:** address audit findings in scheduler script, Dreaming tests, and docs ([886e938](https://github.com/gemitec-ai/rebecca-ai/commit/886e9384b97a1d74fc3e802bcb05beea8f14b1b4))
* **lounge:** fix Dreaming safety config and add Cloud Scheduler setup script ([8f1047b](https://github.com/gemitec-ai/rebecca-ai/commit/8f1047b5f59c0f7f891ed7b3f4ab771beb42a8f9))

## [1.55.2](https://github.com/gemitec-ai/rebecca-ai/compare/v1.55.1...v1.55.2) (2026-12-28)


### Bug Fixes

* **dashboard:** polish dropdown, drawer header, Lounge labels, and credit lots ([#632](https://github.com/gemitec-ai/rebecca-ai/issues/632)) ([15f6a97](https://github.com/gemitec-ai/rebecca-ai/commit/15f6a97c259ee8bbd6ca0297bc34209eac6d4068))

## [1.55.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.55.0...v1.55.1) (2026-12-27)


### Bug Fixes

* **lounge:** polish announcement modal, deletion toast, prompt guardrail, and hosting caching ([#628](https://github.com/gemitec-ai/rebecca-ai/issues/628)) ([b1be644](https://github.com/gemitec-ai/rebecca-ai/commit/b1be644b55a1f9db9f07277f52f80cf835a1175f))
* **portal:** add Tokushoho seller disclosure proviso and fix APPI Art. 28 cross-border transfers ([#629](https://github.com/gemitec-ai/rebecca-ai/issues/629)) ([a22e0ff](https://github.com/gemitec-ai/rebecca-ai/commit/a22e0ff456d35ccad0d1a7f0264f3410d18b39d9))

## [1.55.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.54.0...v1.55.0) (2026-12-27)


### Features

* **lounge,dashboard:** add account management, suspension controls, and announcements ([#624](https://github.com/gemitec-ai/rebecca-ai/issues/624)) ([70094aa](https://github.com/gemitec-ai/rebecca-ai/commit/70094aa79e601843873039865b5e1c2014063318))
* **lounge:** add user-sent message deletion with tombstone placeholder ([#623](https://github.com/gemitec-ai/rebecca-ai/issues/623)) ([f7c064f](https://github.com/gemitec-ai/rebecca-ai/commit/f7c064fbb234c4af29dc3595f0ff46f426bde816))

## [1.54.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.53.1...v1.54.0) (2026-12-27)


### Features

* **infra:** assign dedicated least-privilege service accounts in Cloud Run deployments ([c3cac35](https://github.com/gemitec-ai/rebecca-ai/commit/c3cac3511a696e93c3b67a00cc02e10c3c72e61d))
* **infra:** isolate per-service least-privilege Cloud Run service accounts ([365a5f1](https://github.com/gemitec-ai/rebecca-ai/commit/365a5f11a3b582d13a61c15e0e05b52a251a6a4e))


### Bug Fixes

* **bot-backend:** resolve primary service account email for Cloud Tasks and scheduler OIDC ([edd9ce8](https://github.com/gemitec-ai/rebecca-ai/commit/edd9ce82f7767d8530827e731487c6ce14cad2eb))

## [1.53.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.53.0...v1.53.1) (2026-12-27)


### Bug Fixes

* **dashboard-frontend:** keep top header fixed across all routes via dedicated scroll viewport ([eb3ddd2](https://github.com/gemitec-ai/rebecca-ai/commit/eb3ddd2c8d09212b68fb63e6f1e8d2e43e0f62c9))
* **dashboard-frontend:** separate scroll viewport to keep top header fixed across all routes ([2cf4272](https://github.com/gemitec-ai/rebecca-ai/commit/2cf42729b2932fc7730d541d8b84a8a55af25668))

## [1.53.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.52.1...v1.53.0) (2026-12-26)


### Features

* **lounge-frontend:** update validity copy to 60 days and support purchase pause UI ([c8f39f5](https://github.com/gemitec-ai/rebecca-ai/commit/c8f39f5936fe17d2308c6a179294dfcc19acf9b9))
* **lounge:** set credit lot validity to 60 days and add new purchases pause mode ([894b7d7](https://github.com/gemitec-ai/rebecca-ai/commit/894b7d7d0e5453981f082043d8fb1f34c0ff07d4))
* **lounge:** set credit lot validity to 60 days and add new purchases pause mode ([c5da241](https://github.com/gemitec-ai/rebecca-ai/commit/c5da241632ed293cfe54d9790b37f912976e5a1f))


### Bug Fixes

* **lounge-frontend:** sync pause state on checkout return and guard stale catalog refreshes ([6b30749](https://github.com/gemitec-ai/rebecca-ai/commit/6b307497b5305e6e88756aadb05a4e163d2eac55))
* **lounge:** reflect mid-session purchase pause immediately across billing UI ([3ef0a27](https://github.com/gemitec-ai/rebecca-ai/commit/3ef0a27cec41b6e848241850cea8b905387b4b54))

## [1.52.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.52.0...v1.52.1) (2026-12-26)


### Bug Fixes

* **security,logger:** sanitize log context on emit, harden OIDC/admin auth, and sync docs/scripts ([#606](https://github.com/gemitec-ai/rebecca-ai/issues/606)) ([7967241](https://github.com/gemitec-ai/rebecca-ai/commit/79672414eea8d53d1b430dd36f541a89e176b5d5))

## [1.52.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.51.0...v1.52.0) (2026-12-26)


### Features

* **lounge:** enforce daily signup cap via transactional Firestore counter ([#599](https://github.com/gemitec-ai/rebecca-ai/issues/599)) ([c99ab5f](https://github.com/gemitec-ai/rebecca-ai/commit/c99ab5f0f8bd063ba82377b4b7842d9d48d0febc))


### Bug Fixes

* **lounge,backend:** guard attachment thumb errors and switch rate-limit to named import ([#603](https://github.com/gemitec-ai/rebecca-ai/issues/603)) ([deec4f4](https://github.com/gemitec-ai/rebecca-ai/commit/deec4f4338aef28372e599df8f1baa3cb833de37))
* **security:** hash support transactionId and unify cloud auth guards ([#598](https://github.com/gemitec-ai/rebecca-ai/issues/598)) ([dd0a0ff](https://github.com/gemitec-ai/rebecca-ai/commit/dd0a0ffdff3d891a9677cd8f5e6142a6be435a77))

## [1.51.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.50.0...v1.51.0) (2026-12-25)


### Features

* **deps:** upgrade @google/genai to v3.12.0 with explicit v1beta apiVersion ([54d3a02](https://github.com/gemitec-ai/rebecca-ai/commit/54d3a02ef4c1dd16bf5748fb95e6c352c4095a55))
* **deps:** upgrade @google/genai to v3.12.0 with explicit v1beta apiVersion ([4270e0c](https://github.com/gemitec-ai/rebecca-ai/commit/4270e0c3e42ea10d4f9294d27f352fcdf2333279))


### Bug Fixes

* **deps:** align Angular 22.3.4 lockstep versions and dedupe lockfile ([5b36d42](https://github.com/gemitec-ai/rebecca-ai/commit/5b36d42483243f6745f921254a89527b927173ae))

## [1.50.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.49.0...v1.50.0) (2026-12-25)


### Features

* **security:** add pre-commit and pre-push secretlint git hooks ([368fb5d](https://github.com/gemitec-ai/rebecca-ai/commit/368fb5d6af83fca1f9c14dacb0f3f0294d9bf291))


### Bug Fixes

* **build:** guard root prepare hook for Docker builds and run hook tests in CI ([3e19b6d](https://github.com/gemitec-ai/rebecca-ai/commit/3e19b6d31a7a1e755b876adde193276732b02dcc))
* **build:** guard root prepare hook for Docker builds and run hook tests in CI ([77a4570](https://github.com/gemitec-ai/rebecca-ai/commit/77a4570644b32182ebe2c8a9de3cf8d127b399ee))
* **security:** harden secret-guard polyglot, encoding, and hook setup ([c2c8b26](https://github.com/gemitec-ai/rebecca-ai/commit/c2c8b263383343b6da72408d34c60fa9da3c0d3e))

## [1.49.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.48.1...v1.49.0) (2026-12-20)


### Features

* **assets:** use multimodal image+caption embeddings with 768-dim validation ([14d7ee9](https://github.com/gemitec-ai/rebecca-ai/commit/14d7ee98a2cd5260119b390a4b47b64d330721ad))
* **lounge:** raise illustration similarity threshold to 0.40 and add honest-NONE rule ([f078ed9](https://github.com/gemitec-ai/rebecca-ai/commit/f078ed9affa5288a5d389884e08bae8ef9d17650))
* switch image assets to multimodal embeddings, raise threshold to 0.40, and add Lounge honest-NONE rule ([df91ef2](https://github.com/gemitec-ai/rebecca-ai/commit/df91ef21c0faea1c0d45fd93e75b7303752fc078))
* **types:** add shared raster MIME magic-byte detector and 768-dim embedding validator ([1ed78c4](https://github.com/gemitec-ai/rebecca-ai/commit/1ed78c4e45e6076455180c41a62d30b83ce32bf3))


### Bug Fixes

* address Codex review findings on skipped lookup, GIF MIME, and data-URI backfill ([e861d0f](https://github.com/gemitec-ai/rebecca-ai/commit/e861d0f733b158a6d27ab3d62055bb9551b01f48))

## [1.48.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.48.0...v1.48.1) (2026-12-20)


### Bug Fixes

* **lounge-frontend:** add unified image loading skeletons and spinners ([#574](https://github.com/gemitec-ai/rebecca-ai/issues/574)) ([681aba2](https://github.com/gemitec-ai/rebecca-ai/commit/681aba2d133f28114530878e89c55629ee17e221))

## [1.48.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.47.1...v1.48.0) (2026-12-20)


### Features

* **lounge,tools:** compact single-round parallel tool dispatch and selective illustration pacing ([7cb02bb](https://github.com/gemitec-ai/rebecca-ai/commit/7cb02bbaec567fce90bec7b41e0080454de30890))
* **lounge:** adopt single-round compact tool dispatch and selective illustration pacing ([272f17c](https://github.com/gemitec-ai/rebecca-ai/commit/272f17c0374043b6f3b4b7f45746b13cb21ea4a1))
* **tools:** add opt-in parallelToolExecution with Promise.allSettled and concurrency-safe find_illustration ([29834eb](https://github.com/gemitec-ai/rebecca-ai/commit/29834eb7ba02c43676084d29205d4fd1a064f3e5))


### Bug Fixes

* **lounge:** include resolved user local time in search_web tool-dispatch prompt ([033b342](https://github.com/gemitec-ai/rebecca-ai/commit/033b342571336a2c33c1d1b771cd5658ab001ea7))

## [1.47.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.47.0...v1.47.1) (2026-12-20)


### Bug Fixes

* **lounge:** separate displayed illustration metadata from spoken reply history ([#568](https://github.com/gemitec-ai/rebecca-ai/issues/568)) ([0dbb31b](https://github.com/gemitec-ai/rebecca-ai/commit/0dbb31b4906e903a7aedaee3ff4e2f83bd77a30a))

## [1.47.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.46.3...v1.47.0) (2026-12-20)


### Features

* **bot,lounge:** route search, vision, and background utilities to gemini-3.1-flash-lite ([898067e](https://github.com/gemitec-ai/rebecca-ai/commit/898067eba4adc8b9d57e05c9ca5db43777aeaa46))
* **bot,lounge:** route search, vision, and background utilities to gemini-3.1-flash-lite ([c45c642](https://github.com/gemitec-ai/rebecca-ai/commit/c45c6422fb13eb252449d51134d7fb91a469139e))
* **bot:** adopt ReAct find_illustration tool across proactive posts and remove legacy batch image judge ([aca22d0](https://github.com/gemitec-ai/rebecca-ai/commit/aca22d020432458214d528743844fce69ed0f1e5))
* **lounge,bot:** adopt ReAct find_illustration, persist imageCaption, and expand vector search pool ([5d22b6c](https://github.com/gemitec-ai/rebecca-ai/commit/5d22b6cf666c020ea9bd6653d7f8ecae8ba1666e))
* **lounge:** persist and inject assistant imageCaption in working memory ([2eed7c5](https://github.com/gemitec-ai/rebecca-ai/commit/2eed7c57aa8b556b726b6423ee9ab4130a9091ac))
* **lounge:** replace post-reply image verifier with ReAct find_illustration and MEDIUM thinking ([3237103](https://github.com/gemitec-ai/rebecca-ai/commit/3237103729fb909eee467eb53d0d6fce2855c2ad))


### Bug Fixes

* **bot:** focus imageQuery on scene details and expand vector candidate pool ([717f54f](https://github.com/gemitec-ai/rebecca-ai/commit/717f54f847cbc83d3f8c0abab2d61af58edcbcf7))
* **lounge,bot:** separate two-phase ReAct tool dispatch from enum-constrained JSON synthesis ([f937152](https://github.com/gemitec-ai/rebecca-ai/commit/f9371524203b9dbb670156790d899c3d48c22a32))

## [1.46.3](https://github.com/gemitec-ai/rebecca-ai/compare/v1.46.2...v1.46.3) (2026-12-19)


### Bug Fixes

* **deps:** remediate Dependabot alerts and migrate to license-checker-rseidelsohn ([f4542df](https://github.com/gemitec-ai/rebecca-ai/commit/f4542dfe55618042c24b1bd0eb81f40fce90bead))
* **lounge:** harden attachment blob cache lifecycle and Vary header ([73d8be2](https://github.com/gemitec-ai/rebecca-ai/commit/73d8be260605a24ae5357e85ced0d011739d1401))
* **security:** harden attachment cache, add Vary header, and remediate Dependabot alerts ([676b21e](https://github.com/gemitec-ai/rebecca-ai/commit/676b21eac2fe3e514778fdef00dfdbd29d7226a7))

## [1.46.2](https://github.com/gemitec-ai/rebecca-ai/compare/v1.46.1...v1.46.2) (2026-12-15)


### Bug Fixes

* **auth:** classify Firebase Auth infrastructure errors and enforce Lounge tenant ID ([1670879](https://github.com/gemitec-ai/rebecca-ai/commit/1670879622d5e5de28c3f05de5892ecc9fe99270))
* **lounge:** stream gallery illustrations via authenticated BFF proxy and harden auth boundaries ([f3cd2fb](https://github.com/gemitec-ai/rebecca-ai/commit/f3cd2fb7484bba1bb37857af50b6fa100fd5491b))
* **lounge:** stream unlocked gallery illustrations via authenticated BFF proxy ([eabd462](https://github.com/gemitec-ai/rebecca-ai/commit/eabd462b9e14f9cf7c4bd6ebe2123363c4841ca6))
* **security:** harden attachment path/TTL validation, portal template escaping, and storage rules deploy ([eb9d1db](https://github.com/gemitec-ai/rebecca-ai/commit/eb9d1db4a6006eeefae9b55e0f86077bc0f6d92f))

## [1.46.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.46.0...v1.46.1) (2026-12-14)


### Bug Fixes

* **portal:** align legal disclosures with Stripe seller name and UI copy ([#549](https://github.com/gemitec-ai/rebecca-ai/issues/549)) ([f62a13b](https://github.com/gemitec-ai/rebecca-ai/commit/f62a13b6eabc2579a0aa8dd11bfa78927e199e37))

## [1.46.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.45.2...v1.46.0) (2026-12-14)


### Features

* **apps:** align bot, copilot, and lounge prompts with weekday timestamps ([29aca77](https://github.com/gemitec-ai/rebecca-ai/commit/29aca7721f5c16bdc214683ebb5205d3e2b7fc25))
* **bot-backend:** consolidate Gemini reply/post pipelines and 2-way multilingual routing ([d53a89e](https://github.com/gemitec-ai/rebecca-ai/commit/d53a89e7c98cf69e1547cfbe13e4f18520e461e0))
* **bot-backend:** consolidate Gemini reply/post pipelines with single-pass multilingual output and batch image judge ([4f06ba9](https://github.com/gemitec-ai/rebecca-ai/commit/4f06ba964d9f09afb7650128938925579efd8ecb))
* **db,types:** add isolated lounge_* schema, converters, and shared contracts ([f8fb27b](https://github.com/gemitec-ai/rebecca-ai/commit/f8fb27b4a3530867240b965f757b929a8e1b4b50))
* **db,types:** enforce single-session lounge_* Dreaming memory, vector RAG, and 8-locale contracts ([3f8f74b](https://github.com/gemitec-ai/rebecca-ai/commit/3f8f74b6502072710d8834c904069149c9781f96))
* **db,types:** enforce tenant scoping, integer disclaimer versioning, and lounge_processed_events ([27b149b](https://github.com/gemitec-ai/rebecca-ai/commit/27b149b6b902408321f83f53ec92ae3d75e589ae))
* **functions,dashboard-backend,db:** add asset deletion cascade purge and lounge gallery indexes ([6c8f38b](https://github.com/gemitec-ai/rebecca-ai/commit/6c8f38bcb4b31410233590ee7309273a0f48c141))
* **lounge-backend:** add bounded Gemini 503 retry helper and 503 upstream error ([79e1c88](https://github.com/gemitec-ai/rebecca-ai/commit/79e1c882c108c2ae0c8b510323ffc6da0b82ff5b))
* **lounge-backend:** add image attachment pipeline, strict geo/storage checks, and Standard pricing update ([ddd0ec0](https://github.com/gemitec-ai/rebecca-ai/commit/ddd0ec0a8776db469bf6548aa7e47d5def2f3197))
* **lounge-backend:** add optional alpha X user ID allowlist guard ([2dcf3be](https://github.com/gemitec-ai/rebecca-ai/commit/2dcf3bec44d18d50f0147db91b33cf8617f8073f))
* **lounge-backend:** add per-language dialogue directives and language-lock prompt guards ([e6a7a74](https://github.com/gemitec-ai/rebecca-ai/commit/e6a7a7453d8fbf0976b454552fafd49220ac3523))
* **lounge-backend:** add tenant guards, onboarding persistence, and disclaimer re-consent gate ([79addb4](https://github.com/gemitec-ai/rebecca-ai/commit/79addb46ea0f7dfc2ee42e3d4b1b843bdf5525a0))
* **lounge-backend:** enforce 1:1 X accounts, single session, 2-layer memory, gallery, and withdrawal ([efdf873](https://github.com/gemitec-ai/rebecca-ai/commit/efdf873ca712c66910dbe00b7ecbaee2921891ae))
* **lounge-backend:** enforce X OAuth 2.0 PKCE, strict identity binding, and geo-compliance gates ([f3a9392](https://github.com/gemitec-ai/rebecca-ai/commit/f3a93921b0cfd1b30a9fd4fb59a66804eef2be5c))
* **lounge-backend:** implement Firestore persistence, hybrid quota engine, Gemini AI, and Stripe billing ([60b87a8](https://github.com/gemitec-ai/rebecca-ai/commit/60b87a888b5f3f6c02be31d04beeb4ba16dd1416))
* **lounge-backend:** scaffold isolated Private Lounge Express 5 BFF skeleton ([17c5126](https://github.com/gemitec-ai/rebecca-ai/commit/17c51262b6781a53d7fe978ce553cc08b431ee8c))
* **lounge-backend:** update Standard Monthly allowance to 50/day and ¥1,500 / $9.90 ([aa3f918](https://github.com/gemitec-ai/rebecca-ai/commit/aa3f9183c481a966d5023bb50ab1483e4bf25257))
* **lounge-frontend,lounge-e2e,scripts:** unify X OAuth 2.0 PKCE flow and polish chat/toast UI ([c74be3d](https://github.com/gemitec-ai/rebecca-ai/commit/c74be3df22fd965b8a980a03c63852897d97d0be))
* **lounge-frontend:** add attachment upload UI, spinner thumbnails, 8-locale consent, and updated pricing ([06d09a8](https://github.com/gemitec-ai/rebecca-ai/commit/06d09a840307e950ff011542abe5cd34410d61db))
* **lounge-frontend:** add Gallery numbered pagination and Chat upward lazy loading ([5c1c3b1](https://github.com/gemitec-ai/rebecca-ai/commit/5c1c3b1ddd406c303747055fa720ef5d05389fc3))
* **lounge-frontend:** auto-detect locale, default login entry, boot splash, unlock rewards, and re-consent UI ([9a3b3cb](https://github.com/gemitec-ai/rebecca-ai/commit/9a3b3cb8b2c88730f4085dcd35d094bbc92c1b8e))
* **lounge-frontend:** implement 4-step X onboarding, 8-locale UI, visual gallery, and withdrawal ([43820ac](https://github.com/gemitec-ai/rebecca-ai/commit/43820ac1877db43151b48dfe18cde195a2bb2783))
* **lounge-frontend:** isolate 3-choice re-consent popup modal and mid-session gate ([9541cef](https://github.com/gemitec-ai/rebecca-ai/commit/9541cef52c8a2d015db32d3a394a47758745e343))
* **lounge-frontend:** scaffold Gemitec Private Lounge Angular 22 Zoneless SPA skeleton ([68f0ea0](https://github.com/gemitec-ai/rebecca-ai/commit/68f0ea0c9b00bd6446b1d8473bf2bac5e996aeeb))
* **lounge-frontend:** sync quota on reset and improve low-quota banner ([8ebe9c2](https://github.com/gemitec-ai/rebecca-ai/commit/8ebe9c2dcd055891105c082bb448f9b1e4ce8bc6))
* **lounge-frontend:** update Standard Monthly copy to 50/day and remove search cap labels ([58e6cc4](https://github.com/gemitec-ai/rebecca-ai/commit/58e6cc4b9eb9d7ccc044f7c56ae31012a053be66))
* **lounge-frontend:** wire Firebase Auth, BFF HTTP adapter, 3-tab Stripe billing hub, and legal UX ([91c930b](https://github.com/gemitec-ai/rebecca-ai/commit/91c930b869babff90d7fe3c362e13799bd35b47a))
* **lounge:** add alpha access allowlist guard and GCP deploy foundation ([dd8fcae](https://github.com/gemitec-ai/rebecca-ai/commit/dd8fcae5efa721e8aff848a30db1f77df1a9fd71))
* **lounge:** implement Gemitec Private Lounge full-stack architecture and Stripe SAQ-A billing ([db8424e](https://github.com/gemitec-ai/rebecca-ai/commit/db8424e95bd52e8b80749780495c1c1b1b6d83b0))
* **lounge:** set free daily quota to 3 and trial ticket to 50 turns ([15bb8d7](https://github.com/gemitec-ai/rebecca-ai/commit/15bb8d77bbdaa9b51ef4c00bc0fbb8e5e635a8f3))
* **lounge:** unify bounded pagination DTOs and backend API contract ([d26f717](https://github.com/gemitec-ai/rebecca-ai/commit/d26f71739ed0da6c6ae4e8bdde8292a6cf5a5cd4))
* **memory:** include localized weekday in formatZonedDateTime and working memory ([cb69681](https://github.com/gemitec-ai/rebecca-ai/commit/cb696817bb0bc24390e6f29d0a369501a31c3697))
* **packages:** add 2-way multilingual prompt router, unified dialogue directives, and generic web search metadata ([8cafe86](https://github.com/gemitec-ai/rebecca-ai/commit/8cafe8663d16ca802d3855bdde8410859bff212c))
* **persona:** record 2026 rollout year in structured birthday profile ([0201b83](https://github.com/gemitec-ai/rebecca-ai/commit/0201b838c7aca1670fd115eab123bc584849dee4))
* **prompt:** unify temporal sections with weekday-aware formatZonedDateTime ([e488dbe](https://github.com/gemitec-ai/rebecca-ai/commit/e488dbe81302ad878549c0c254294e41328e45f0))
* **types,db:** add user attachment schema, limits, and scoped storage helpers ([7999787](https://github.com/gemitec-ai/rebecca-ai/commit/7999787a5a4bc4c0a4a919228a11293ab37c8158))
* **types,db:** expand Lounge schema to 10 collections with hybrid quota and billing models ([dae8851](https://github.com/gemitec-ai/rebecca-ai/commit/dae885119f5d74e1eb9e8869abea46b740119f21))
* **types,lounge-backend:** enforce zero-cache chat re-consent 403 contract ([5c41c25](https://github.com/gemitec-ai/rebecca-ai/commit/5c41c2577da562293a50d14ace5441d264efbe4b))


### Bug Fixes

* **bot-backend:** consolidate public SNS non-physical guardrail at end of reply prompt ([0d97695](https://github.com/gemitec-ai/rebecca-ai/commit/0d97695ae407a48ef06060f534ef1df9b4656fbd))
* **bot-backend:** consolidate public SNS non-physical guardrail at end of reply prompt ([507b757](https://github.com/gemitec-ai/rebecca-ai/commit/507b7571305cac8ae8080133009e453a2736d6c3))
* **bot-backend:** reinforce public SNS NSFW refusal guardrail after few-shot anchors ([18bb6f9](https://github.com/gemitec-ai/rebecca-ai/commit/18bb6f9ababe9e00d1512d2c44b52e3d565342b8))
* **bot-backend:** reinforce public SNS NSFW refusal guardrail after few-shot anchors ([3959ac3](https://github.com/gemitec-ai/rebecca-ai/commit/3959ac381fe1d4e832425c480e23c80b19cf7737))
* **lounge-backend:** allow Firebase Hosting x-country-code trusted geo header ([4932364](https://github.com/gemitec-ai/rebecca-ai/commit/4932364e254f008d30d235d45cf140be2f3248f2))
* **lounge-backend:** allow Firebase Hosting x-country-code trusted geo header ([ee1bc7f](https://github.com/gemitec-ai/rebecca-ai/commit/ee1bc7f17f5a70795f4e249e912bebced44a13af))
* **lounge-backend:** auto-rotate JPEG images by EXIF orientation before stripping metadata ([ab46e99](https://github.com/gemitec-ai/rebecca-ai/commit/ab46e99d973b853d74f8b03ebb1f64966a00e2d5))
* **lounge-backend:** enforce PG-13 adult boundary in lounge prompt ([a2d5cc0](https://github.com/gemitec-ai/rebecca-ai/commit/a2d5cc0b59b6ec0f46515e98f21207e6d3d0892d))
* **lounge-backend:** enforce read-before-write checkout transaction and align BFF rate limit ([a287238](https://github.com/gemitec-ai/rebecca-ai/commit/a28723862a188cb7e86c32db114c879015adb5f4))
* **lounge-backend:** extract auth payload and header parsers to resolve CodeQL user-controlled-bypass ([0c63de9](https://github.com/gemitec-ai/rebecca-ai/commit/0c63de9da255ef958743afae3af9e6385b1f788c))
* **lounge-backend:** use single-use opaque PKCE codes to clear CodeQL ([c95009f](https://github.com/gemitec-ai/rebecca-ai/commit/c95009f1dc8e9d6230b2df71ea5cd39e4df7aa65))
* **lounge-e2e:** await initial gallery hydration before opening gallery ([01e051a](https://github.com/gemitec-ai/rebecca-ai/commit/01e051a150f8ca11c186e09f6a5bfd3b2f4c86d2))
* **lounge-e2e:** switch language relative to current locale in options test ([f4f01d2](https://github.com/gemitec-ai/rebecca-ai/commit/f4f01d2f67188fead6350c5daa39eaafc0a1dd35))
* **lounge-frontend:** fix material-icons specificity and align gallery unlock toast icon ([0bf6aa7](https://github.com/gemitec-ai/rebecca-ai/commit/0bf6aa7578b271da8a7e115d95e68b2740647c99))
* **lounge-frontend:** keep constant brand title in header across views ([65e273a](https://github.com/gemitec-ai/rebecca-ai/commit/65e273a3b7aa2d959d9e6170b642fa9a730b18c4))
* **lounge-frontend:** reconcile interrupted mobile sends on sleep resume and hold Screen Wake Lock ([1f41efd](https://github.com/gemitec-ai/rebecca-ai/commit/1f41efd62a4170f8dfb0f6bbcfb8657f5bd81e96))
* **lounge:** seal X OAuth2 PKCE state in BFF HttpOnly cookie and resolve CodeQL findings ([1481b68](https://github.com/gemitec-ai/rebecca-ai/commit/1481b68431faa6699f9fa40c6a9f7215a66f3147))
* **packages:** harden types, firestore indexes, persona, prompt, and logger ([bfed1dc](https://github.com/gemitec-ai/rebecca-ai/commit/bfed1dc385db578ec39c9caf7ae12eacde26722c))
* **persona,portal-web:** align brand naming and legal disclosures with ASCT, CCA, and APPI ([6d45c47](https://github.com/gemitec-ai/rebecca-ai/commit/6d45c476d89d9f8d3a97d8cc6d3579f645c8ede9)), closes [#530](https://github.com/gemitec-ai/rebecca-ai/issues/530)
* **portal-web,scripts:** harden legal email, coverage, and proxy scripts ([15a609c](https://github.com/gemitec-ai/rebecca-ai/commit/15a609c3d473d422ac91a323c87de8074a88c63e))
* **prompt,bot-backend:** restore in-character thought monologue, English speech instruction, and concise X reply limits ([fe5533d](https://github.com/gemitec-ai/rebecca-ai/commit/fe5533d589c0c1a31d375242c9c50d71ff87ba2d))
* **types,lounge-frontend:** raise attachment pixel edge limit to 6000px ([b71f6d6](https://github.com/gemitec-ai/rebecca-ai/commit/b71f6d6b515282c87f62621e96a2b780a3d477c1))

## [1.45.2](https://github.com/gemitec-ai/rebecca-ai/compare/v1.45.1...v1.45.2) (2026-11-22)


### Bug Fixes

* **deps:** bump the minor-and-patch group across workspaces ([#522](https://github.com/gemitec-ai/rebecca-ai/issues/522)) ([f8e2a1f](https://github.com/gemitec-ai/rebecca-ai/commit/f8e2a1fcdb71cf5000181724e7e2ffdfea1908fd))
* **deps:** declare undici in bot-backend devDependencies for eval tests ([#527](https://github.com/gemitec-ai/rebecca-ai/issues/527)) ([1ec32ff](https://github.com/gemitec-ai/rebecca-ai/commit/1ec32ff1fa20ba093d207d91c508cd0a4bae4dee))

## [1.45.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.45.0...v1.45.1) (2026-11-22)


### Bug Fixes

* **dashboard-frontend:** pin user-drawer tabs and localize drawer headers/analyze button ([#523](https://github.com/gemitec-ai/rebecca-ai/issues/523)) ([213e9f7](https://github.com/gemitec-ai/rebecca-ai/commit/213e9f77e9ed7d2b8d9845c7ae2872d13aa55c35))

## [1.45.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.44.5...v1.45.0) (2026-11-22)


### Features

* **users:** paginate user conversations via dedicated endpoint and add 2-tab drawer UI ([#519](https://github.com/gemitec-ai/rebecca-ai/issues/519)) ([d20af72](https://github.com/gemitec-ai/rebecca-ai/commit/d20af728415872d6a765bb0df7a293e2c2693718))

## [1.44.5](https://github.com/gemitec-ai/rebecca-ai/compare/v1.44.4...v1.44.5) (2026-11-21)


### Bug Fixes

* **dashboard:** localize toast notifications (ja/en) and unify page header styles ([#514](https://github.com/gemitec-ai/rebecca-ai/issues/514)) ([edc4a0c](https://github.com/gemitec-ai/rebecca-ai/commit/edc4a0c6ce1cf2d22ea8df224ebc5e178efa8e46))

## [1.44.4](https://github.com/gemitec-ai/rebecca-ai/compare/v1.44.3...v1.44.4) (2026-11-21)


### Bug Fixes

* **copilot:** unify action card UI, add info styling, and guard premature card claims ([#512](https://github.com/gemitec-ai/rebecca-ai/issues/512)) ([c953279](https://github.com/gemitec-ai/rebecca-ai/commit/c9532790116514beb9c0017432badc46ee7f4a96))

## [1.44.3](https://github.com/gemitec-ai/rebecca-ai/compare/v1.44.2...v1.44.3) (2026-11-20)


### Bug Fixes

* **copilot:** scope anti-flattery rule to analysis mode and defer voice to persona ([#507](https://github.com/gemitec-ai/rebecca-ai/issues/507)) ([7a1f060](https://github.com/gemitec-ai/rebecca-ai/commit/7a1f0608427cf633255e05b081ccb96d7db87c9b))

## [1.44.2](https://github.com/gemitec-ai/rebecca-ai/compare/v1.44.1...v1.44.2) (2026-11-20)


### Bug Fixes

* **portal-web:** adjust favicon optical center to prevent circular mask clipping ([#503](https://github.com/gemitec-ai/rebecca-ai/issues/503)) ([c93a0a1](https://github.com/gemitec-ai/rebecca-ai/commit/c93a0a1c8307e8bfda7c3b6f8be9a77ca2368638))

## [1.44.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.44.0...v1.44.1) (2026-11-19)


### Bug Fixes

* **portal-web:** unify operator labels and align canonical URLs with cleanUrls ([#500](https://github.com/gemitec-ai/rebecca-ai/issues/500)) ([6479874](https://github.com/gemitec-ai/rebecca-ai/commit/6479874975969a4273af7949c4f6b588a0664175))

## [1.44.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.43.0...v1.44.0) (2026-11-19)


### Features

* **portal-web:** add Gemitec IP governance section and creative guidelines ([#496](https://github.com/gemitec-ai/rebecca-ai/issues/496)) ([ca23556](https://github.com/gemitec-ai/rebecca-ai/commit/ca235561e5c7c5dcb54adf00ce2e45d653421a4f))

## [1.43.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.42.1...v1.43.0) (2026-11-18)


### Features

* **bot:** optionalize X list curation, fix follower pagination, and add 365-day engagement cooldown ([#485](https://github.com/gemitec-ai/rebecca-ai/issues/485)) ([1daafb8](https://github.com/gemitec-ai/rebecca-ai/commit/1daafb8cc682afade3b9ad37d9e2586af4209bd0))
* **packages:** decouple @rebecca/memory, @rebecca/prompt, @rebecca/persona, and @rebecca/tools ([#489](https://github.com/gemitec-ai/rebecca-ai/issues/489)) ([df72894](https://github.com/gemitec-ai/rebecca-ai/commit/df72894166eec674607cb22e055db785b1185280))

## [1.42.1](https://github.com/gemitec-ai/rebecca-ai/compare/v1.42.0...v1.42.1) (2026-11-14)


### Bug Fixes

* **posts:** propagate 403 and upstream errors instead of swallowing as 200 ([#482](https://github.com/gemitec-ai/rebecca-ai/issues/482)) ([f960e72](https://github.com/gemitec-ai/rebecca-ai/commit/f960e72b9e464b525b807c8526ad0606abd639c8))

## [1.42.0](https://github.com/gemitec-ai/rebecca-ai/compare/v1.41.3...v1.42.0) (2026-11-14)


### Features

* **dashboard:** add posts management page and manual sync/reply batch triggers ([#479](https://github.com/gemitec-ai/rebecca-ai/issues/479)) ([#480](https://github.com/gemitec-ai/rebecca-ai/issues/480)) ([8d341aa](https://github.com/gemitec-ai/rebecca-ai/commit/8d341aaacfecfd66371b6410f329da051dd2f788))

## [1.41.3](https://github.com/akina-se/rebecca-ai/compare/v1.41.2...v1.41.3) (2026-11-12)


### Bug Fixes

* **auth,copilot:** safeguard google login against mobile lockup and enhance date range parsing ([#475](https://github.com/akina-se/rebecca-ai/issues/475)) ([b9cdc79](https://github.com/akina-se/rebecca-ai/commit/b9cdc79e0acb02f1b2cbdb1186e42582620dbc5e))
* **auth:** rollback v1.41.2 to restore login page stability ([#472](https://github.com/akina-se/rebecca-ai/issues/472)) ([90c64df](https://github.com/akina-se/rebecca-ai/commit/90c64dfa8a4276b892bcee6b47764916256eaa62))

## [1.41.2](https://github.com/akina-se/rebecca-ai/compare/v1.41.1...v1.41.2) (2026-11-11)


### Bug Fixes

* **auth,copilot:** support mobile safari redirect login and ground copilot relative date filtering ([#468](https://github.com/akina-se/rebecca-ai/issues/468)) ([c965a24](https://github.com/akina-se/rebecca-ai/commit/c965a24533c96595aa2c6a67ee31e4bc605e1c24))

## [1.41.1](https://github.com/akina-se/rebecca-ai/compare/v1.41.0...v1.41.1) (2026-11-11)


### Bug Fixes

* **copilot:** resolve candidate filtering, drawer deep-linking, handle display, and neon table styles ([#463](https://github.com/akina-se/rebecca-ai/issues/463)) ([#464](https://github.com/akina-se/rebecca-ai/issues/464)) ([647e829](https://github.com/akina-se/rebecca-ai/commit/647e82900252ea7e8cf1b00898a76ba552c7d4f6))

## [1.41.0](https://github.com/akina-se/rebecca-ai/compare/v1.40.0...v1.41.0) (2026-11-11)


### Features

* **copilot:** dynamic user resolution, real-time drawer sync, and robust markdown rendering ([974282f](https://github.com/akina-se/rebecca-ai/commit/974282f3dff24e27fe5933e9748e374950cc84a1))
* **copilot:** dynamic user resolution, real-time drawer sync, and robust markdown rendering ([4aba343](https://github.com/akina-se/rebecca-ai/commit/4aba3438e2f04b3730ef6c73d2d797c73cb315dd))
* **copilot:** implement 2-phase architecture with constrained output synthesis ([4b4dd00](https://github.com/akina-se/rebecca-ai/commit/4b4dd00d8cfaacba52fcdacd39a2e631b36a7a79))
* **copilot:** integrate marked parser for markdown tables and headings, and enforce numeric id resolution ([7975a37](https://github.com/akina-se/rebecca-ai/commit/7975a37c4111e084f5fe945a7d890c8f8b8ea40c))


### Bug Fixes

* **portal-web:** show loading spinner for donation tier buttons until plans are fetched ([d7f42d0](https://github.com/akina-se/rebecca-ai/commit/d7f42d0a7d1c777c0ccc4fe334f0f49dac5606c5))

## [1.40.0](https://github.com/akina-se/rebecca-ai/compare/v1.39.0...v1.40.0) (2026-11-10)


### Features

* **copilot:** redesign autonomous agent with tool registry and visual preview cards ([#456](https://github.com/akina-se/rebecca-ai/issues/456)) ([1472cae](https://github.com/akina-se/rebecca-ai/commit/1472caedd13489ca13577bcb6e5dcc02644e3ee0))

## [1.39.0](https://github.com/akina-se/rebecca-ai/compare/v1.38.6...v1.39.0) (2026-11-10)


### Features

* **assets:** support real http upload progress and spinner state for asset uploads ([#452](https://github.com/akina-se/rebecca-ai/issues/452)) ([f516935](https://github.com/akina-se/rebecca-ai/commit/f51693502577f6f422f8217bdcdd6314939ef212))


### Bug Fixes

* **dashboard:** use signals for post delete state and handle drawer postDeleted event ([#451](https://github.com/akina-se/rebecca-ai/issues/451)) ([cf6ec80](https://github.com/akina-se/rebecca-ai/commit/cf6ec80cf91537c5db5e2e084375d9023d9546a4))

## [1.38.6](https://github.com/akina-se/rebecca-ai/compare/v1.38.5...v1.38.6) (2026-11-09)


### Bug Fixes

* **portal:** preserve word boundaries for supporter names with overflow wrap fallback ([56a5956](https://github.com/akina-se/rebecca-ai/commit/56a5956417e9ead0b68859d8cf34e4af9e281d1b))
* **portal:** preserve word boundaries for supporter names with overflow wrap fallback ([e51f360](https://github.com/akina-se/rebecca-ai/commit/e51f3605c286c5c4153b50d72294d243be58f0d5))

## [1.38.5](https://github.com/akina-se/rebecca-ai/compare/v1.38.4...v1.38.5) (2026-11-09)


### Bug Fixes

* **portal:** add verification loading state and eliminate thank-you page layout shift ([18abe67](https://github.com/akina-se/rebecca-ai/commit/18abe6772e49247d0069187cbb484e59d8d6bc75))
* **portal:** add verification loading state and eliminate thank-you page layout shift ([f4478ec](https://github.com/akina-se/rebecca-ai/commit/f4478ec9e76fc67461c853cbdac1cdaf0f4ca728))

## [1.38.4](https://github.com/akina-se/rebecca-ai/compare/v1.38.3...v1.38.4) (2026-11-08)


### Bug Fixes

* **portal:** resolve absolute OGP URL and restore supporter modal and thank-you placeholders ([#440](https://github.com/akina-se/rebecca-ai/issues/440)) ([75e1597](https://github.com/akina-se/rebecca-ai/commit/75e1597180e8cf603a992337b2a2e4ac5e78cbff))

## [1.38.3](https://github.com/akina-se/rebecca-ai/compare/v1.38.2...v1.38.3) (2026-11-08)


### Bug Fixes

* **portal:** resolve reward session cookie, thumbnail, recent supporters, and mobile layout ([#437](https://github.com/akina-se/rebecca-ai/issues/437)) ([1ed1e2d](https://github.com/akina-se/rebecca-ai/commit/1ed1e2deb81d3d9c0c601a76f8e956253a1dd090))

## [1.38.2](https://github.com/akina-se/rebecca-ai/compare/v1.38.1...v1.38.2) (2026-11-08)


### Bug Fixes

* **security:** resolve Stripe verify-session contract bug and harden security boundaries ([#433](https://github.com/akina-se/rebecca-ai/issues/433)) ([b6b8df6](https://github.com/akina-se/rebecca-ai/commit/b6b8df6aaa91137bb94541118a8d221b983b6268))

## [1.38.1](https://github.com/akina-se/rebecca-ai/compare/v1.38.0...v1.38.1) (2026-11-08)


### Bug Fixes

* **portal-web:** disable unconfigured supporter plan buttons and show coming soon state ([#429](https://github.com/akina-se/rebecca-ai/issues/429)) ([b5bf7ba](https://github.com/akina-se/rebecca-ai/commit/b5bf7ba7e82ac7791e94573bab12a0c249472f6d))

## [1.38.0](https://github.com/akina-se/rebecca-ai/compare/v1.37.2...v1.38.0) (2026-11-07)


### Features

* **portal-web:** isolate public web portal into dedicated Vite MPA workspace ([#422](https://github.com/akina-se/rebecca-ai/issues/422)) ([b11c874](https://github.com/akina-se/rebecca-ai/commit/b11c8744deac8909dc3ec22e9ed337dcee48e6a2))

## [1.37.2](https://github.com/akina-se/rebecca-ai/compare/v1.37.1...v1.37.2) (2026-11-04)


### Bug Fixes

* **bot:** clarify virtual entity boundary in intimacy rule and extend eval timeout ([72d116a](https://github.com/akina-se/rebecca-ai/commit/72d116a9528677b33baeab61a05209bedf5217d0))
* **bot:** improve reply UX, language adherence, and persona naturalness ([#418](https://github.com/akina-se/rebecca-ai/issues/418)) ([30c6fc3](https://github.com/akina-se/rebecca-ai/commit/30c6fc38e61a258e96b3a5bce2c7154ac80504e5))
* **bot:** tighten intimacy boundary against suggestive deferral in replies ([335fcc0](https://github.com/akina-se/rebecca-ai/commit/335fcc0ecbbc9aeb3fe4a3f75d181dba59e9f6fa))
* **db:** correct collection JSDoc and seed script TTL to 5 years ([#417](https://github.com/akina-se/rebecca-ai/issues/417)) ([767b77b](https://github.com/akina-se/rebecca-ai/commit/767b77b43f686f04f3885fa986dc8cbec029a88d))

## [1.37.1](https://github.com/akina-se/rebecca-ai/compare/v1.37.0...v1.37.1) (2026-11-02)


### Bug Fixes

* **deps:** patch Dependabot vulnerabilities via npm overrides in root and functions ([290f4e7](https://github.com/akina-se/rebecca-ai/commit/290f4e777978d372535bfed64dd7eee6c1810760))
* **deps:** patch Dependabot vulnerabilities via package overrides ([1b2482e](https://github.com/akina-se/rebecca-ai/commit/1b2482e5b4bee013c87f3fe9f57fd0c09f89ff64))
* **deps:** remove glob and minimatch overrides to preserve license-checker compatibility ([cd24f70](https://github.com/akina-se/rebecca-ai/commit/cd24f70626bf53c9b12d5b8310484840f417a38f))

## [1.37.0](https://github.com/akina-se/rebecca-ai/compare/v1.36.4...v1.37.0) (2026-11-01)


### Features

* **persona:** integrate structured official master data and synthesize core prompt ([f15c97c](https://github.com/akina-se/rebecca-ai/commit/f15c97c298f7b192906e82735072b0bf0e22ff27))
* **persona:** integrate structured official master data and synthesize core prompt ([8b85cd0](https://github.com/akina-se/rebecca-ai/commit/8b85cd0464d8ad213fd541447060b5d52b1634f3))


### Bug Fixes

* **dashboard-backend:** preserve Layer 0 pattern header label for E2E drawer check ([35eb0ac](https://github.com/akina-se/rebecca-ai/commit/35eb0acfd5c9d6298e855fb912b9c75882859099))
* **persona:** apply review refinements to core prompt, reply rules, and pattern [#77](https://github.com/akina-se/rebecca-ai/issues/77) ([b675483](https://github.com/akina-se/rebecca-ai/commit/b675483c77fde4167961a80b4aa2383eee589574))

## [1.36.4](https://github.com/akina-se/rebecca-ai/compare/v1.36.3...v1.36.4) (2026-10-31)


### Bug Fixes

* **dashboard:** enable authenticated streaming for timeline images and thumbnail optimization ([f9cf74c](https://github.com/akina-se/rebecca-ai/commit/f9cf74cf38b714ec5d69c7bb1882abed261b9e4c))
* **dashboard:** enable authenticated streaming for timeline images and thumbnail optimization ([7f29460](https://github.com/akina-se/rebecca-ai/commit/7f29460d92ecab13d50252041296dda01943ade3))
* **dashboard:** simplify backend media URLs, harden image APIs, and add OpenAPI specs ([226843a](https://github.com/akina-se/rebecca-ai/commit/226843a6812786d8bc16caa41c8536702d65d1d8))

## [1.36.3](https://github.com/akina-se/rebecca-ai/compare/v1.36.2...v1.36.3) (2026-10-31)


### Bug Fixes

* **dashboard-frontend:** add bottom safe-area padding to supporters page on mobile ([#402](https://github.com/akina-se/rebecca-ai/issues/402)) ([5b4c811](https://github.com/akina-se/rebecca-ai/commit/5b4c811ef88ea5fa663f36c87435410e68637007))

## [1.36.2](https://github.com/akina-se/rebecca-ai/compare/v1.36.1...v1.36.2) (2026-10-31)


### Bug Fixes

* **dashboard-frontend:** format campaign accordion day date using app timezone instead of raw UTC slice ([#399](https://github.com/akina-se/rebecca-ai/issues/399)) ([51fb12b](https://github.com/akina-se/rebecca-ai/commit/51fb12b3db37c71bf65e083855c6840a650b0973))

## [1.36.1](https://github.com/akina-se/rebecca-ai/compare/v1.36.0...v1.36.1) (2026-10-28)


### Bug Fixes

* **bot-backend:** avoid branching on request header in verifyServerToServerAuth to satisfy CodeQL ([422461d](https://github.com/akina-se/rebecca-ai/commit/422461d3f3b2b4f0c68528a6025153afd1c8bc53))
* **e2e:** await blob url resolution and accept authenticated blob stream in e2e specs ([abc1ada](https://github.com/akina-se/rebecca-ai/commit/abc1ada49a4462c29954124619e86f5a90c8b02d))
* **scheduler:** use --clear-headers instead of --remove-headers for gcloud compatibility ([63d7ba8](https://github.com/akina-se/rebecca-ai/commit/63d7ba872b09f84811adeb19b9481310b1726504))
* **security:** api auth hardening and access control audit fixes ([1e12704](https://github.com/akina-se/rebecca-ai/commit/1e127041aed424ef6e3e2a7e167cbb6107ea0022))
* **security:** enforce auth on image streaming, migrate grpc to internal http, and harden oidc/claims ([dadf693](https://github.com/akina-se/rebecca-ai/commit/dadf693202211b4ef8ea1a02a12bf81b7527d872))
* **seed:** seed asset binaries into storage emulator and avoid unsupported bucket.create() ([54cd96b](https://github.com/akina-se/rebecca-ai/commit/54cd96bbacf0fd84156d45d03b20e1418ab0d52b))
* **support, e2e:** disable media attachment on support appreciation tweets and align e2e image assertions ([93f6c75](https://github.com/akina-se/rebecca-ai/commit/93f6c75b61ac90f1dad6be34e5e00e75c74c5981))
* **supporters:** sanitize build config, restore authenticated lightbox blob, add placeholder separation and transaction deletion ([1ed56c8](https://github.com/akina-se/rebecca-ai/commit/1ed56c88998dfa0a74b7b95a17eccbd25ff0fb79))
* **supporters:** sanitize build config, restore authenticated lightbox blob, add placeholder separation and transaction deletion ([6a69023](https://github.com/akina-se/rebecca-ai/commit/6a69023d88536df56663a46e26cea15d4f45a01c))
* **thank-you:** use showErrorState on img.onerror to resolve CodeQL unused variable alert ([d86e428](https://github.com/akina-se/rebecca-ai/commit/d86e4288732fcfe2ec29059a9bdacc1e5d3b75d4))

## [1.36.0](https://github.com/akina-se/rebecca-ai/compare/v1.35.0...v1.36.0) (2026-10-27)


### Features

* **bot-backend:** make support tiers horizontally swipeable with purple edge line on mobile ([ebde2f3](https://github.com/akina-se/rebecca-ai/commit/ebde2f3e89040a8308c272d76be7722c4b311cc8))
* **dashboard:** add full-screen lightbox modal for reward illustrations in rewards catalog ([2b43208](https://github.com/akina-se/rebecca-ai/commit/2b432084956499e3cfcb2e03a555a7bf7e4dd3d5))
* **dashboard:** add one-click rollback to checkout raw name and verify dual-column DB persistence ([ebbfd76](https://github.com/akina-se/rebecca-ai/commit/ebbfd768a44825b711704f8e52ad10daf454928c))
* **dashboard:** integrate shared pagination component and pagination API for supporter ledger ([14487be](https://github.com/akina-se/rebecca-ai/commit/14487be4d09995d08ad8ea04140a075b415d6be7))
* **db:** update seed script to generate 200+ mock sponsors for pagination and grid testing ([146ea0d](https://github.com/akina-se/rebecca-ai/commit/146ea0d3087fe0bca708ea0bdd7e79cc9a86fe64))
* **landing:** make community sponsorship tier boxes direct clickable payment links ([af0799f](https://github.com/akina-se/rebecca-ai/commit/af0799f1217db6ead8de09840117fd120c60c3db))
* **legal:** add Act on Specified Commercial Transactions notice, dynamic support contact, and supporters sitemap ([ec88523](https://github.com/akina-se/rebecca-ai/commit/ec885232c68baac99f84e6b30a0ad5fd1325ad8e))
* **legal:** obfuscate contact email with at mark, simplify price disclosure, and optimize mobile footer links ([a11e7c1](https://github.com/akina-se/rebecca-ai/commit/a11e7c166a73bfbb15d32ff834622b2da34397c5))
* **nav:** add breadcrumb navigation to legal and supporters pages ([8de7b49](https://github.com/akina-se/rebecca-ai/commit/8de7b4960fe4712ced16ad62cfeee6f1307cca70))
* **seo:** remove legal.html from sitemap.xml and keep 2026-10-27 dates ([d2e71ed](https://github.com/akina-se/rebecca-ai/commit/d2e71ed9a45e686825c81bbafef7b75296380484))
* **seo:** update sitemap lastmod to 2026-10-27 and add legal.html ([997eac3](https://github.com/akina-se/rebecca-ai/commit/997eac305a80ddbd80a8d2750b720e8b911f6e00))
* **support:** autonomous sponsor tipping and appreciation system with stripe ([#370](https://github.com/akina-se/rebecca-ai/issues/370)) ([50e3ea4](https://github.com/akina-se/rebecca-ai/commit/50e3ea4c948a578d1c7714d907683d714a07c9b9))
* **support:** dynamically sync tier pricing and plans from SSOT API across public and admin UIs ([590d049](https://github.com/akina-se/rebecca-ai/commit/590d04987c33d41604b0bd2e75e45433d2b32872))
* **supporters:** add dedicated OGP image and card meta tags for supporters portal ([0c204ac](https://github.com/akina-se/rebecca-ai/commit/0c204acc43aad0856314e315d148af39cedfa2e1))
* **supporters:** add thumbnail generation, EXIF stripping, and sequential naming for digital rewards ([9403278](https://github.com/akina-se/rebecca-ai/commit/9403278e8d48b478836e19a4c7c4eb91952ffcde))
* **supporters:** redesign supporter portal with recent highlights, 6-col PC / 3-col mobile grid, and 120-item pagination ([a4cd737](https://github.com/akina-se/rebecca-ai/commit/a4cd73773b26f70f1b3d2cb9f4b66059046ea64b))
* **supporters:** unify pricing to 500/1000/3000 JPY and set Silver tier as mobile carousel default ([edf9d9b](https://github.com/akina-se/rebecca-ai/commit/edf9d9b5084f4ca8453d44247384812d89d7dc04))
* **support:** reorder thank-you layout and format exclusive artwork download filename ([340bf9a](https://github.com/akina-se/rebecca-ai/commit/340bf9a5656c104cf042f158cf94d0e6ac55fb01))
* **ui:** elevate download urgency banner design to IT enterprise standard ([9b487e8](https://github.com/akina-se/rebecca-ai/commit/9b487e8dbef737d63bb2a9d5fa02d80087542257))
* **ui:** simplify high-res download button text and prevent mobile wrap ([e1142a9](https://github.com/akina-se/rebecca-ai/commit/e1142a9cf1edfd7dce7a80ff681b2246c82027c5))
* **ui:** standardize header and footer on thank-you page with unified bilingual switching ([c0fa4c9](https://github.com/akina-se/rebecca-ai/commit/c0fa4c945ba3410964fd6b2f3d52b67e727ae560))


### Bug Fixes

* **bot-backend:** add direct appreciation post fallback when Cloud Tasks is unavailable ([14a789f](https://github.com/akina-se/rebecca-ai/commit/14a789f82ea8e98963e3047ae1dc33d2128567cd))
* **bot-backend:** add no-cache headers for supporter html routes ([73d3e52](https://github.com/akina-se/rebecca-ai/commit/73d3e52250d85318383d49a99a22648ab6554913))
* **bot-backend:** refine supporters portal UI with SVG icons, dynamic text scaling, and detail modal ([d9ba240](https://github.com/akina-se/rebecca-ai/commit/d9ba240aa43c5e4cc173c86d514d7a79a31feaf1))
* **bot-backend:** remove redundant official backer row from supporter detail modal ([74f7a90](https://github.com/akina-se/rebecca-ai/commit/74f7a90e662dae65bf3ad671f7415a0dded5dd60))
* **bot-backend:** remove Special Thanks badge from supporter roster header ([c3879a2](https://github.com/akina-se/rebecca-ai/commit/c3879a2f7e738d084ec86687883c3ef24b1ede64))
* **bot-backend:** remove tacky horizontal scroll indicator badge from recent supporters header ([21f0571](https://github.com/akina-se/rebecca-ai/commit/21f0571b1b533ba26ffdc25edf673a885c7293d9))
* **bot-backend:** unify support date format to YYYY/MM/DD and complete bilingual coverage ([88fb2d9](https://github.com/akina-se/rebecca-ai/commit/88fb2d96af4ec72e59e1b5e28b56125d078e0c1e))
* **dashboard-frontend:** align supporters header title and polish mobile layout ([3f9da9d](https://github.com/akina-se/rebecca-ai/commit/3f9da9d0d3a89c2dddf97df6bfc3695667383906))
* **dashboard-frontend:** elevate supporters modal z-index above right drawer ([2720b8a](https://github.com/akina-se/rebecca-ai/commit/2720b8a847b9f102114f297608f355c17eb10424))
* **dashboard:** eliminate mixed Japanese strings and localize all supporter ledger elements in English mode ([e80aaf7](https://github.com/akina-se/rebecca-ai/commit/e80aaf787e5f497953fd44a7643d9d4a9ef1a0c3))
* **dashboard:** use master reward image endpoint URL in lightbox for robust loading and E2E alignment ([5d914ea](https://github.com/akina-se/rebecca-ai/commit/5d914eab49f43c3c9208b811fd8430534cb6a02e))
* **landing:** improve mobile tier card layout to full width and disable cards when payment links are unconfigured ([fded3c4](https://github.com/akina-se/rebecca-ai/commit/fded3c4ac6d1f15c2e78b52bbcd835c5443ffeb0))
* **public:** unify header and footer across tos and privacy, fix recent supporters hover clipping ([d3de068](https://github.com/akina-se/rebecca-ai/commit/d3de068c38aea4b5d0607647fea1060c51ff0c65))
* **security:** enforce auth on reward images and eliminate dev fallbacks ([833263f](https://github.com/akina-se/rebecca-ai/commit/833263fbcece1f20aed03ecd570065419ebccd8a))
* **security:** enforce fail-closed webhook signature check and redact hidden supporter names ([a6c9d16](https://github.com/akina-se/rebecca-ai/commit/a6c9d16dfe8fde752d5c79fb6a1ffb22a8e66ff4))
* **security:** resolve CodeQL alerts on rate limiting, auth bypass, and redundant conditional ([11261c3](https://github.com/akina-se/rebecca-ai/commit/11261c3df076fc93540fd2e022ff85d948fb4eca))
* **security:** unify server-to-server auth verifiers without conditional bypass ([b435f80](https://github.com/akina-se/rebecca-ai/commit/b435f80cfa0c714a1d00692250bb0ebfa99c1eb7))
* **server:** remove global rate limiter from static assets and web views ([7587543](https://github.com/akina-se/rebecca-ai/commit/75875438b71ff3f1d335592667b6316352d6c1da))
* **storage:** allow public read for supporter digital rewards in storage rules ([24f9db8](https://github.com/akina-se/rebecca-ai/commit/24f9db8bf3580aff7d919a0947270271a7e9290b))
* **support:** enable worker dispatch on manual entry and unify artwork download filename ([8cd396d](https://github.com/akina-se/rebecca-ai/commit/8cd396d9ea7cf516ee1b52467240ec309219960d))
* **supporters:** include Google Pay in Japanese payment methods description ([7a28b91](https://github.com/akina-se/rebecca-ai/commit/7a28b91fcc278a8a126f4cba1ed5c4fd82578d5e))
* **supporters:** replace monthly reward model with random distribution pool and complete missing i18n keys ([eaed3c5](https://github.com/akina-se/rebecca-ai/commit/eaed3c57bafec02ac0ecd98fc0bce6b444cb5b16))
* **supporters:** replace producer with administrator in manual resolution status and clean up remaining Special Thanks strings ([0e77937](https://github.com/akina-se/rebecca-ai/commit/0e77937361ffdd98fb03cefe193c82c7f8638b2a))
* **supporters:** unify header/footer with landing page and ensure complete Japanese localization ([601d18d](https://github.com/akina-se/rebecca-ai/commit/601d18dc91693e3d063c14de209ad6903f55b401))
* **support:** keep transaction as let for reassignment in verifySession ([8a745a4](https://github.com/akina-se/rebecca-ai/commit/8a745a46f1f4eac244ab12db46fb4f0fe6f64a4e))
* **support:** point official portal url to /supporters#plans and quote in env to prevent hash stripping ([40a653c](https://github.com/akina-se/rebecca-ai/commit/40a653c8ea09e4935606d79976b1defee54bc763))
* **support:** stream rewards through bot backend proxy with 30-min window and revert storage rules to private ([8f6e555](https://github.com/akina-se/rebecca-ai/commit/8f6e555d9cac0a9efac458c57ecd0994b399f19e))
* **support:** update stripe payment redirect url and add local storage emulator fallback ([e3d9070](https://github.com/akina-se/rebecca-ai/commit/e3d90703c5350bc4eaea5dbf23b988235cf983aa))

## [1.35.0](https://github.com/akina-se/rebecca-ai/compare/v1.34.2...v1.35.0) (2026-10-24)


### Features

* **reply:** inject parent image caption, tune persona visual/fanless specs, and deflect follow/DM requests ([4ead2db](https://github.com/akina-se/rebecca-ai/commit/4ead2dbdee99c11dac0a63634f62d0d0dc69743c))
* **reply:** inject parent post image caption, update persona visual & fanless spec, and deflect follow/DM requests ([486963f](https://github.com/akina-se/rebecca-ai/commit/486963f5d667b17240c79ba9830ef5cded0061d1))


### Bug Fixes

* **reply:** refine parent image label and streamline persona visual and fanless definitions ([046ac23](https://github.com/akina-se/rebecca-ai/commit/046ac237034e58ebbb08c13ce6187e6898ea16ee))
* **reply:** unify interlocutor naming to 対話相手（ユーザー） across dialogue and search prompts ([a63a640](https://github.com/akina-se/rebecca-ai/commit/a63a640958ece77e5889b053148b39398fe194f4))

## [1.34.2](https://github.com/akina-se/rebecca-ai/compare/v1.34.1...v1.34.2) (2026-10-22)


### Bug Fixes

* **eval:** initialize undici dispatcher for node 24 jest compatibility in prompt eval ([3b2e691](https://github.com/akina-se/rebecca-ai/commit/3b2e691baa79659a3cdf14c54902b4b59b2d8cdf))
* **security:** remediate npm advisories and align node 24 runtime environments ([194fbdd](https://github.com/akina-se/rebecca-ai/commit/194fbdd1d2d7a37c67dcc0554fc05241b41f110d))
* **security:** remediate npm advisories and align node 24 runtime environments ([92f1c63](https://github.com/akina-se/rebecca-ai/commit/92f1c639a304b108c9daa865f171e5e3989ff227))

## [1.34.1](https://github.com/akina-se/rebecca-ai/compare/v1.34.0...v1.34.1) (2026-10-18)


### Bug Fixes

* **dashboard-backend:** remove unsupported thinkingBudget in caption generation ([#366](https://github.com/akina-se/rebecca-ai/issues/366)) ([ba5242f](https://github.com/akina-se/rebecca-ai/commit/ba5242f07fee5daa07fa75645aa3f428c43d94c2))
* **dashboard-backend:** remove unsupported thinkingBudget in caption generation ([#366](https://github.com/akina-se/rebecca-ai/issues/366)) ([a781dfd](https://github.com/akina-se/rebecca-ai/commit/a781dfdcefc39a074a9526369bf1a0f746678347))

## [1.34.0](https://github.com/akina-se/rebecca-ai/compare/v1.33.2...v1.34.0) (2026-10-18)


### Features

* **bot-backend:** ground first-turn replies with parent timeline post context ([#362](https://github.com/akina-se/rebecca-ai/issues/362)) ([#363](https://github.com/akina-se/rebecca-ai/issues/363)) ([f0f1876](https://github.com/akina-se/rebecca-ai/commit/f0f18760fd90ab107696438aea5eb129e08601e1))

## [1.33.2](https://github.com/akina-se/rebecca-ai/compare/v1.33.1...v1.33.2) (2026-10-18)


### Bug Fixes

* **bot-backend:** prevent dreaming quota exhaustion by filtering unconsolidated users ([#357](https://github.com/akina-se/rebecca-ai/issues/357)) ([#358](https://github.com/akina-se/rebecca-ai/issues/358)) ([81f070d](https://github.com/akina-se/rebecca-ai/commit/81f070da3f74b4a3d069d0aa7ce72d27ef269b9a))

## [1.33.1](https://github.com/akina-se/rebecca-ai/compare/v1.33.0...v1.33.1) (2026-10-18)


### Bug Fixes

* expand mobile responsive breakpoint to 1024px and throw on caption error ([#352](https://github.com/akina-se/rebecca-ai/issues/352)) ([#353](https://github.com/akina-se/rebecca-ai/issues/353)) ([59c537b](https://github.com/akina-se/rebecca-ai/commit/59c537b4e6f5fda28932257683b75dc92f7cc051))

## [1.33.0](https://github.com/akina-se/rebecca-ai/compare/v1.32.0...v1.33.0) (2026-10-17)


### Features

* **bot,dashboard:** add Gemini thinking & sampling config and circular arc upload progress ([#339](https://github.com/akina-se/rebecca-ai/issues/339)) ([5bcda2b](https://github.com/akina-se/rebecca-ai/commit/5bcda2bde468a867c4a4c9eb51efcd7534dd7cdb))
* **dashboard:** implement mobile responsive UI across all admin views and drawers ([#348](https://github.com/akina-se/rebecca-ai/issues/348)) ([8263f2e](https://github.com/akina-se/rebecca-ai/commit/8263f2ec8abf776efa798d3a68d8122d095a0bd1))
* **dashboard:** implement mobile responsive UI across all admin views and drawers ([#348](https://github.com/akina-se/rebecca-ai/issues/348)) ([89d7563](https://github.com/akina-se/rebecca-ai/commit/89d7563d0d67e11ce4b6b4ddf36e4e55500fabb0))
* **poll:** add weekly X poll & result reaction workflow and dashboard poll visualization ([#345](https://github.com/akina-se/rebecca-ai/issues/345)) ([b2ebd8c](https://github.com/akina-se/rebecca-ai/commit/b2ebd8c2011b87b7081b834aa81e65dd203009b0))
* **poll:** implement interactive X poll & result reaction engine ([#345](https://github.com/akina-se/rebecca-ai/issues/345)) ([c911f8d](https://github.com/akina-se/rebecca-ai/commit/c911f8d35bc597cbf4f253bcc0c66e6d1c1bb823))


### Bug Fixes

* **bot-backend,persona:** inject interlocutor account identity and clarify reply mention semantics ([#335](https://github.com/akina-se/rebecca-ai/issues/335)) ([bb41dad](https://github.com/akina-se/rebecca-ai/commit/bb41dad98b13a7cd56948c1b2cfd831a58481909))
* **bot-backend:** expand maxOutputTokens to 1000 for thinking tokens in reply generation ([00304dc](https://github.com/akina-se/rebecca-ai/commit/00304dca2383dcb656e5e1057c25a3cbd00b6e19))
* **dashboard-backend:** increase Cloud Run memory to 1Gi and use Triangle filter for image thumbnailing ([847b228](https://github.com/akina-se/rebecca-ai/commit/847b228bfe6f22b7de4cbafdde580f75cce23b27))
* **dashboard-backend:** increase Cloud Run memory to 1Gi and use Triangle filter for image thumbnailing ([391fa82](https://github.com/akina-se/rebecca-ai/commit/391fa82792280e5cb78f9adb206c9959c3c52dcc))
* **dashboard:** resolve mobile alert banner clipping and integrate Gemitec logo SVG ([#348](https://github.com/akina-se/rebecca-ai/issues/348)) ([288dc83](https://github.com/akina-se/rebecca-ai/commit/288dc83d1ec3da53c6faaca45520e2c9eb236913))
* **dashboard:** use Gemitec icon mark without wordmark in mobile header ([#348](https://github.com/akina-se/rebecca-ai/issues/348)) ([d2c4b19](https://github.com/akina-se/rebecca-ai/commit/d2c4b19b82ef352ba7c40a1933ef775b6b6b5a16))
* **metrics:** standardize repost metrics across services and fix XDK mapping ([#343](https://github.com/akina-se/rebecca-ai/issues/343)) ([0f84ca2](https://github.com/akina-se/rebecca-ai/commit/0f84ca27b219dfd2dfb866c4968c4cccf620bee6))
* **metrics:** standardize repost metrics and fix XDK mapping ([8f16133](https://github.com/akina-se/rebecca-ai/commit/8f161336e84c1ea44151dca6e532279cb85ca33f))
* **poll:** align poll and result tweet length limit to 100 chars for hashtag budget ([#345](https://github.com/akina-se/rebecca-ai/issues/345)) ([58be878](https://github.com/akina-se/rebecca-ai/commit/58be878e70b7ef833d10095d70879275e6add6f1))

## [1.32.0](https://github.com/akina-se/rebecca-ai/compare/v1.31.0...v1.32.0) (2026-10-12)


### Features

* **bot:** optimize X API cost with batch media fetch and strict rate limits ([#320](https://github.com/akina-se/rebecca-ai/issues/320)) ([e4401dc](https://github.com/akina-se/rebecca-ai/commit/e4401dc89190d67255249c51cec259e1e245d629))

## [1.31.0](https://github.com/akina-se/rebecca-ai/compare/v1.30.0...v1.31.0) (2026-10-07)


### Features

* **portal:** safeguard crawler language initialization for search indexing ([#317](https://github.com/akina-se/rebecca-ai/issues/317)) ([c9076af](https://github.com/akina-se/rebecca-ai/commit/c9076af8182b9cd6f423ad47f79a0e616f1bd74a))

## [1.30.0](https://github.com/akina-se/rebecca-ai/compare/v1.29.0...v1.30.0) (2026-10-06)


### Features

* **portal:** optimize bilingual SEO metadata and schema alternateName for global discovery ([#313](https://github.com/akina-se/rebecca-ai/issues/313)) ([152d23f](https://github.com/akina-se/rebecca-ai/commit/152d23f4eab20f364bafd5ae5ce273c50b2353da))
* **portal:** optimize bilingual SEO metadata and schema alternateName for global discovery ([#313](https://github.com/akina-se/rebecca-ai/issues/313)) ([2eeb171](https://github.com/akina-se/rebecca-ai/commit/2eeb1711b4f2e02c4ae1871a746ea542cf6c697e))

## [1.29.0](https://github.com/akina-se/rebecca-ai/compare/v1.28.0...v1.29.0) (2026-10-05)


### Features

* **portal:** optimize LCP, async fonts, and lazy image loading for mobile performance ([#310](https://github.com/akina-se/rebecca-ai/issues/310)) ([663f0b8](https://github.com/akina-se/rebecca-ai/commit/663f0b86ce9016f3cc0bd420894236892d6f0704))
* **portal:** optimize LCP, async fonts, and lazy image loading for mobile performance ([#310](https://github.com/akina-se/rebecca-ai/issues/310)) ([507935e](https://github.com/akina-se/rebecca-ai/commit/507935ea6d838f7408a77ecf9737539f205ca2ca))

## [1.28.0](https://github.com/akina-se/rebecca-ai/compare/v1.27.2...v1.28.0) (2026-10-05)


### Features

* **portal:** add sitemap.xml, robots.txt, llms.txt, and structured data for search and AI discovery ([#306](https://github.com/akina-se/rebecca-ai/issues/306)) ([04d73c8](https://github.com/akina-se/rebecca-ai/commit/04d73c8c7d5a7e378321157f76012bec35ef87c1))
* **portal:** add sitemap.xml, robots.txt, llms.txt, and structured data for search and AI discovery ([#306](https://github.com/akina-se/rebecca-ai/issues/306)) ([5522395](https://github.com/akina-se/rebecca-ai/commit/55223956d5787bdaa568e21c7b71b414d17bc1f7))

## [1.27.2](https://github.com/akina-se/rebecca-ai/compare/v1.27.1...v1.27.2) (2026-09-30)


### Bug Fixes

* **bot-backend:** isolate judge model to gemini-3.1-flash-lite and propagate image verification errors for retry ([#302](https://github.com/akina-se/rebecca-ai/issues/302)) ([78a99e9](https://github.com/akina-se/rebecca-ai/commit/78a99e9ca1e362e6c525cd4ac4171a43d4200d08))

## [1.27.1](https://github.com/akina-se/rebecca-ai/compare/v1.27.0...v1.27.1) (2026-09-30)


### Bug Fixes

* **scheduler:** document SERVICE_ACCOUNT_EMAIL in env examples and fix min-backoff flag ([#298](https://github.com/akina-se/rebecca-ai/issues/298)) ([#299](https://github.com/akina-se/rebecca-ai/issues/299)) ([a620a05](https://github.com/akina-se/rebecca-ai/commit/a620a05aa6a6360574afaa3b0b0d54e5bb20de5b))

## [1.27.0](https://github.com/akina-se/rebecca-ai/compare/v1.26.0...v1.27.0) (2026-09-30)


### Features

* **portal:** add official Pixiv and YouTube channel sections to public landing page ([#294](https://github.com/akina-se/rebecca-ai/issues/294)) ([#295](https://github.com/akina-se/rebecca-ai/issues/295)) ([18fb74b](https://github.com/akina-se/rebecca-ai/commit/18fb74b6674bcb5f2a6db70e7bc5ffaf0f179ff9))

## [1.26.0](https://github.com/akina-se/rebecca-ai/compare/v1.25.1...v1.26.0) (2026-09-30)


### Features

* **persona:** add progressive conversation catchball stance to reply prompts ([#292](https://github.com/akina-se/rebecca-ai/issues/292)) ([#293](https://github.com/akina-se/rebecca-ai/issues/293)) ([8b18e78](https://github.com/akina-se/rebecca-ai/commit/8b18e7858dcb9a0519e537326b318a6832539a2d))


### Bug Fixes

* **deploy:** include @rebecca/logger in bot-backend and dashboard-backend Dockerfiles ([#289](https://github.com/akina-se/rebecca-ai/issues/289)) ([#290](https://github.com/akina-se/rebecca-ai/issues/290)) ([94d2021](https://github.com/akina-se/rebecca-ai/commit/94d2021f76800e2bacf050f9f70d9c4d2c731d07))

## [1.25.1](https://github.com/akina-se/rebecca-ai/compare/v1.25.0...v1.25.1) (2026-09-30)


### Bug Fixes

* **security:** enforce strict OIDC-only auth to prevent credential-downgrade attacks ([#285](https://github.com/akina-se/rebecca-ai/issues/285)) ([#287](https://github.com/akina-se/rebecca-ai/issues/287)) ([568318d](https://github.com/akina-se/rebecca-ai/commit/568318d19299a0dc23471eea4db120ad70c7aa34))

## [1.25.0](https://github.com/akina-se/rebecca-ai/compare/v1.24.2...v1.25.0) (2026-09-26)


### Features

* **bot-backend:** migrate all console calls to structured logger ([eacdb51](https://github.com/akina-se/rebecca-ai/commit/eacdb516c942f81d6937b5a7351374adbf3e98ef))
* **logging:** migrate functions to structured logger and record uid only for security alerts ([9b49fa8](https://github.com/akina-se/rebecca-ai/commit/9b49fa82380a722b6fe5417762612e02fe65ded7))


### Bug Fixes

* **logger:** eliminate hardcoded fallback values and unsafe || operators in logger initialization ([0073edf](https://github.com/akina-se/rebecca-ai/commit/0073edfc079dc6fcc686d2e6c02af9612c628617))

## [1.24.2](https://github.com/akina-se/rebecca-ai/compare/v1.24.1...v1.24.2) (2026-09-26)


### Bug Fixes

* **security:** resolve CodeQL log injection and migrate all console calls to structured logger ([f410324](https://github.com/akina-se/rebecca-ai/commit/f4103240438ba60a6935d70ff22a74ea357b8c5a))
* **security:** resolve CodeQL log injection in campaign controller via structured logger ([919eeea](https://github.com/akina-se/rebecca-ai/commit/919eeea58ba9e0c3ee427f0c3f3cc35f7d95577d))

## [1.24.1](https://github.com/akina-se/rebecca-ai/compare/v1.24.0...v1.24.1) (2026-09-26)


### Bug Fixes

* **security:** resolve code-scanning log injections and update vulnerable dependencies ([41d0b4e](https://github.com/akina-se/rebecca-ai/commit/41d0b4e1e0d1c5269e0de468f582c353f6cb523e))
* **security:** resolve code-scanning log injections, update dependencies, and standardize GCS URL parsing ([0d4841b](https://github.com/akina-se/rebecca-ai/commit/0d4841b6874a30e5b54b792faf82e43118f03af8))

## [1.24.0](https://github.com/akina-se/rebecca-ai/compare/v1.23.0...v1.24.0) (2026-09-25)


### Features

* **landing:** public launch of gemitec official web portal and rebecca showcase ([#271](https://github.com/akina-se/rebecca-ai/issues/271)) ([6840ca0](https://github.com/akina-se/rebecca-ai/commit/6840ca07fae063b81bc87c77b3c66950c0ee6c25))


### Bug Fixes

* **x-api:** specify expansions=author_id for mentions and remove invalid tweet.fields ([#272](https://github.com/akina-se/rebecca-ai/issues/272)) ([#268](https://github.com/akina-se/rebecca-ai/issues/268)) ([70ec02d](https://github.com/akina-se/rebecca-ai/commit/70ec02d16e2473cd0d2446c616e8d57c638ecbe0))

## [1.23.0](https://github.com/akina-se/rebecca-ai/compare/v1.22.0...v1.23.0) (2026-09-23)


### Features

* **x-api:** optimize x api usage and billing costs ([#263](https://github.com/akina-se/rebecca-ai/issues/263)) ([3065222](https://github.com/akina-se/rebecca-ai/commit/3065222318ed5c54fa6c3aa343be97886e27a120))

## [1.22.0](https://github.com/akina-se/rebecca-ai/compare/v1.21.0...v1.22.0) (2026-09-23)


### Features

* **campaigns:** atomic slot asset persistence, state-driven action bar, and storage DI refactor ([#254](https://github.com/akina-se/rebecca-ai/issues/254)) ([b89d28a](https://github.com/akina-se/rebecca-ai/commit/b89d28a5ff3a5b2e949854942d6e99b552652ed8))
* **campaigns:** authentic UTC slot scheduling, timezone display conversion, and lifecycle auto-activation ([#256](https://github.com/akina-se/rebecca-ai/issues/256)) ([65b821b](https://github.com/akina-se/rebecca-ai/commit/65b821b256df2900e52ec7a83791fe28ef892e07))
* **campaigns:** Campaign Asset Security, Physical GCS Cleanup and Slot UI/UX Modernization ([#252](https://github.com/akina-se/rebecca-ai/issues/252)) ([3a31307](https://github.com/akina-se/rebecca-ai/commit/3a3130720835e17301a707ffe575022143f30a5a))
* **dreaming:** separate self-reflection batch and enforce robust user consolidation ([#243](https://github.com/akina-se/rebecca-ai/issues/243)) ([ff3642a](https://github.com/akina-se/rebecca-ai/commit/ff3642ac939f680221d48aa150a098ac2a667da0))
* implement campaign narrative event engine ([#248](https://github.com/akina-se/rebecca-ai/issues/248)) ([#249](https://github.com/akina-se/rebecca-ai/issues/249)) ([579b7ad](https://github.com/akina-se/rebecca-ai/commit/579b7ad2307fb6b8a2a22dafc05e2775f1adecb1))
* release campaign narrative event engine ([#248](https://github.com/akina-se/rebecca-ai/issues/248)) ([#250](https://github.com/akina-se/rebecca-ai/issues/250)) ([fe6424a](https://github.com/akina-se/rebecca-ai/commit/fe6424a7c8edc8af4c4396942e3e318a54d67934))
* release campaign timezone scheduling and slot asset persistence ([#254](https://github.com/akina-se/rebecca-ai/issues/254), [#256](https://github.com/akina-se/rebecca-ai/issues/256)) ([ae98662](https://github.com/akina-se/rebecca-ai/commit/ae98662d016dade4817a7dee58a11f4c8bd04526))


### Bug Fixes

* **bot-backend:** expand structured post maxOutputTokens to 1000 ([#246](https://github.com/akina-se/rebecca-ai/issues/246)) ([4ccf91b](https://github.com/akina-se/rebecca-ai/commit/4ccf91bcd09503fd2e9831e67f3da59cf76b77ef))
* **bot-backend:** expand structured post maxOutputTokens to 1000 ([#246](https://github.com/akina-se/rebecca-ai/issues/246)) ([#247](https://github.com/akina-se/rebecca-ai/issues/247)) ([a86451d](https://github.com/akina-se/rebecca-ai/commit/a86451dc838ee40f90d378d045812ba8091e64a1))
* **campaigns:** persist isFixedText slot flag and resolve relative mediaUrl via GCS ([#258](https://github.com/akina-se/rebecca-ai/issues/258)) ([#259](https://github.com/akina-se/rebecca-ai/issues/259)) ([a770156](https://github.com/akina-se/rebecca-ai/commit/a7701564877785180449088e262f323791076c0f))
* **dashboard:** campaign copilot context, breadcrumbs, and persona name localization ([#260](https://github.com/akina-se/rebecca-ai/issues/260)) ([dee1098](https://github.com/akina-se/rebecca-ai/commit/dee1098c7095421ca67881c38144aebbc3243f67))

## [1.21.0](https://github.com/akina-se/rebecca-ai/compare/v1.20.0...v1.21.0) (2026-09-17)


### Features

* **news:** enforce inclusion of concrete subject and proper noun in news tweets ([8c940d2](https://github.com/akina-se/rebecca-ai/commit/8c940d2cfa2fc107596c1ba82af7a6ef6e3158ce))
* **news:** enforce inclusion of concrete subject and proper noun in news tweets ([f5426dc](https://github.com/akina-se/rebecca-ai/commit/f5426dce508ca8b6bba033630405658b83851f77))
* **news:** implement random single-category targeting for proactive news ([65553e3](https://github.com/akina-se/rebecca-ai/commit/65553e390f9069c0801d84ab530858ca0bbfab13))
* **news:** implement random single-category targeting for proactive news ([c4ff7ae](https://github.com/akina-se/rebecca-ai/commit/c4ff7aec6c61a47e45d03dcd06e5cf96bac77bd0))
* **news:** release concrete subject requirement for news tweets ([94dc64f](https://github.com/akina-se/rebecca-ai/commit/94dc64f9c406608e4803645d9971bbf32bed0e22))
* **news:** release random single-category targeting for proactive news ([c186e8c](https://github.com/akina-se/rebecca-ai/commit/c186e8cb3a08bb2d7b4d4c80c12d38d9238179bc))

## [1.20.0](https://github.com/akina-se/rebecca-ai/compare/v1.19.1...v1.20.0) (2026-09-15)


### Features

* **news:** balance search categories, enforce enum-constrained selection, and unify proactive batch types ([#232](https://github.com/akina-se/rebecca-ai/issues/232)) ([7698f7d](https://github.com/akina-se/rebecca-ai/commit/7698f7d5aca4742a6aec05d41786d6b8c5dee1c2))

## [1.19.1](https://github.com/akina-se/rebecca-ai/compare/v1.19.0...v1.19.1) (2026-09-14)


### Bug Fixes

* **onboarding:** reduce stealth onboarding frequency to daily and cap max results to 30 ([#229](https://github.com/akina-se/rebecca-ai/issues/229)) ([46e2c51](https://github.com/akina-se/rebecca-ai/commit/46e2c5135f5a042889cc50f261367a4b8c21dd55))

## [1.19.0](https://github.com/akina-se/rebecca-ai/compare/v1.18.3...v1.19.0) (2026-09-13)


### Features

* **bot-backend:** diversify soliloquy topics with past post injection and postType indexing ([#226](https://github.com/akina-se/rebecca-ai/issues/226)) ([c9e02c5](https://github.com/akina-se/rebecca-ai/commit/c9e02c5e4b3d0716a0726efd9db95fa99bd64c4f))

## [1.18.3](https://github.com/akina-se/rebecca-ai/compare/v1.18.2...v1.18.3) (2026-09-13)


### Bug Fixes

* **config:** increase default image cooldown days from 3 to 14 ([#222](https://github.com/akina-se/rebecca-ai/issues/222)) ([bf5e608](https://github.com/akina-se/rebecca-ai/commit/bf5e608c5af9e05bff86cf98d745bb29e107bdaa))

## [1.18.2](https://github.com/akina-se/rebecca-ai/compare/v1.18.1...v1.18.2) (2026-09-13)


### Bug Fixes

* **gemini:** fail fast on structured generation error and enable 500 scheduler retry ([#219](https://github.com/akina-se/rebecca-ai/issues/219)) ([ca19c69](https://github.com/akina-se/rebecca-ai/commit/ca19c693dc9402aa2079a41782f1339147589c3c))

## [1.18.1](https://github.com/akina-se/rebecca-ai/compare/v1.18.0...v1.18.1) (2026-09-13)


### Bug Fixes

* **bot:** centralize timezone configuration and fix anniversary date drift ([#216](https://github.com/akina-se/rebecca-ai/issues/216)) ([c22dd2e](https://github.com/akina-se/rebecca-ai/commit/c22dd2e234874356f929bf8a3c15a75ca0803eef))

## [1.18.0](https://github.com/akina-se/rebecca-ai/compare/v1.17.1...v1.18.0) (2026-09-11)


### Features

* **persona:** add chat PromptContext and exhaustive 24h time context ([#210](https://github.com/akina-se/rebecca-ai/issues/210)) ([c9f255a](https://github.com/akina-se/rebecca-ai/commit/c9f255aea1f9e530f703401f887c6e2b0f2632b8))
* **prompts:** enforce interactive engagement and closing inquiries in broadcast use cases ([#205](https://github.com/akina-se/rebecca-ai/issues/205)) ([0d8b7be](https://github.com/akina-se/rebecca-ai/commit/0d8b7beb569a455163dc18346c1c907673edee14))
* **prompts:** enforce interactive engagement and closing inquiries in broadcast use cases ([#205](https://github.com/akina-se/rebecca-ai/issues/205)) ([#206](https://github.com/akina-se/rebecca-ai/issues/206)) ([0f8c49e](https://github.com/akina-se/rebecca-ai/commit/0f8c49ec9fc09d58a83f46c0b10e1d710360da0a))


### Bug Fixes

* **dashboard-frontend:** use signals for save states in MemoryDrawerComponent ([#208](https://github.com/akina-se/rebecca-ai/issues/208)) ([32a75bc](https://github.com/akina-se/rebecca-ai/commit/32a75bc19a8965582f6567d65d7db028c96aab98))
* **dashboard-frontend:** use signals for save states in MemoryDrawerComponent ([#209](https://github.com/akina-se/rebecca-ai/issues/209)) ([290c6e5](https://github.com/akina-se/rebecca-ai/commit/290c6e53bb09f3c9e72fa09f83c8a180f73d78ca))
* **gemini:** eliminate userInput fallback and enforce strict query validation for search_web ([#211](https://github.com/akina-se/rebecca-ai/issues/211)) ([cec4496](https://github.com/akina-se/rebecca-ai/commit/cec449654609cf16f66793ac4b859ee44ce99069))

## [1.17.1](https://github.com/akina-se/rebecca-ai/compare/v1.17.0...v1.17.1) (2026-09-10)


### Bug Fixes

* **batch:** improve cloud scheduler retry propagation and normal-branch fallback ([624935e](https://github.com/akina-se/rebecca-ai/commit/624935e14095094609966bb80d9e3d75b051bb61))
* **batch:** return 503 on transient failures for cloud scheduler retry and handle normal branch skips ([#198](https://github.com/akina-se/rebecca-ai/issues/198)) ([c8268ad](https://github.com/akina-se/rebecca-ai/commit/c8268ad523a3b2b9e64ca17ab48849d37cb8cce9))
* **batch:** simplify batch error handling to 500 and propagate network exceptions ([#199](https://github.com/akina-se/rebecca-ai/issues/199)) ([00f5f4b](https://github.com/akina-se/rebecca-ai/commit/00f5f4b9668a6183219ba33a5cdd65d1bc13a50d))

## [1.17.0](https://github.com/akina-se/rebecca-ai/compare/v1.16.1...v1.17.0) (2026-09-09)


### Features

* **bot-backend:** migrate to google search grounding for proactive news ([#193](https://github.com/akina-se/rebecca-ai/issues/193)) ([2543bd2](https://github.com/akina-se/rebecca-ai/commit/2543bd208d71b5888b07e974bf16c3319c3f0971))


### Bug Fixes

* **bot-backend:** migrate judge and language models to gemma-4-26b-a4b-it ([#195](https://github.com/akina-se/rebecca-ai/issues/195)) ([e11c5d2](https://github.com/akina-se/rebecca-ai/commit/e11c5d2edec5ebd93c9c695f945a7eb44147bcbe))

## [1.16.1](https://github.com/akina-se/rebecca-ai/compare/v1.16.0...v1.16.1) (2026-09-08)


### Bug Fixes

* **functions:** sync package-lock.json version with 1.16.0 ([#187](https://github.com/akina-se/rebecca-ai/issues/187)) ([709479e](https://github.com/akina-se/rebecca-ai/commit/709479e4264745f45074785e257de14d1e6f2159))

## [1.16.0](https://github.com/akina-se/rebecca-ai/compare/v1.15.1...v1.16.0) (2026-09-08)


### Features

* **bot-backend:** enhance 3-tier memory with temporal grounding and sliding buffer ([#184](https://github.com/akina-se/rebecca-ai/issues/184)) ([6d4e6f7](https://github.com/akina-se/rebecca-ai/commit/6d4e6f7705f921747f822aceb96b7844f205263a))

## [1.15.1](https://github.com/akina-se/rebecca-ai/compare/v1.15.0...v1.15.1) (2026-09-08)


### Bug Fixes

* **bot-backend:** calibrate image relevance re-ranking prompt for character resonance ([#181](https://github.com/akina-se/rebecca-ai/issues/181)) ([3ea353e](https://github.com/akina-se/rebecca-ai/commit/3ea353ebb604a40bd9a5959157c600cc8e08c85c))

## [1.15.0](https://github.com/akina-se/rebecca-ai/compare/v1.14.0...v1.15.0) (2026-09-08)


### Features

* **bot-backend:** implement HyDE query inference and cascade image re-ranking ([#178](https://github.com/akina-se/rebecca-ai/issues/178)) ([fd33be3](https://github.com/akina-se/rebecca-ai/commit/fd33be3695268860e0b6a3a1b57d6ff3a2407acb))

## [1.14.0](https://github.com/akina-se/rebecca-ai/compare/v1.13.1...v1.14.0) (2026-09-07)


### Features

* **bot-backend:** add anniversary batch to cloud scheduler and cli runner ([531e384](https://github.com/akina-se/rebecca-ai/commit/531e384ef57cb7b40a6f94f8b44c5bf5a1b6bf29))
* **bot-backend:** implement resilient anniversary post engine ([#174](https://github.com/akina-se/rebecca-ai/issues/174)) ([4667d94](https://github.com/akina-se/rebecca-ai/commit/4667d9482c838ffd2c380150fa944d52db1b498c))


### Bug Fixes

* **anniversary:** preserve level-3 subsections, nested bullets, and precise template sanitization ([e2a2241](https://github.com/akina-se/rebecca-ai/commit/e2a2241e58f09c237e3456f00a7b90a4b93efccb))

## [1.13.1](https://github.com/akina-se/rebecca-ai/compare/v1.13.0...v1.13.1) (2026-09-06)


### Bug Fixes

* **deps:** resolve Dependabot security vulnerabilities in monorepo dependencies ([#171](https://github.com/akina-se/rebecca-ai/issues/171)) ([50eedd5](https://github.com/akina-se/rebecca-ai/commit/50eedd5d49677ac7952a74e3e031be59251bd6fe))

## [1.13.0](https://github.com/akina-se/rebecca-ai/compare/v1.12.0...v1.13.0) (2026-09-06)


### Features

* **dashboard:** unify KPI overview calculation and extract reusable card component ([#168](https://github.com/akina-se/rebecca-ai/issues/168)) ([492a733](https://github.com/akina-se/rebecca-ai/commit/492a733d3b45282b82fc1244e8eb8274c2452e9d))

## [1.12.0](https://github.com/akina-se/rebecca-ai/compare/v1.11.0...v1.12.0) (2026-09-06)


### Features

* **bot-backend:** unify post publishing via PostPublisher and decouple persistence ([#165](https://github.com/akina-se/rebecca-ai/issues/165)) ([39c0bdb](https://github.com/akina-se/rebecca-ai/commit/39c0bdbb2e56c4d53941a5908105f65339a63f0e))

## [1.11.0](https://github.com/akina-se/rebecca-ai/compare/v1.10.0...v1.11.0) (2026-09-05)


### Features

* **assets:** standardize persistence to gs:// and vector embeddings with self-healing batch ([#162](https://github.com/akina-se/rebecca-ai/issues/162)) ([cd05858](https://github.com/akina-se/rebecca-ai/commit/cd0585822eea3d358d552901ed8c8bd00edb0402))

## [1.10.0](https://github.com/akina-se/rebecca-ai/compare/v1.9.0...v1.10.0) (2026-09-05)


### Features

* **bot-backend:** standardize random engagement with structured thought and remove legacy generateReply ([#160](https://github.com/akina-se/rebecca-ai/issues/160)) ([99487f8](https://github.com/akina-se/rebecca-ai/commit/99487f8c2060c00e43699f3e8dbef5756e30171b))


### Bug Fixes

* **bot-backend:** define systemPrompt in prompt eval test ([f4fffd8](https://github.com/akina-se/rebecca-ai/commit/f4fffd8c28e9e4530f24349c3e43b28a060b3157))
* **persona:** fail-fast on malformed JSON and expand timeline maxOutputTokens ([#154](https://github.com/akina-se/rebecca-ai/issues/154)) ([0f1f6f4](https://github.com/akina-se/rebecca-ai/commit/0f1f6f4c461dd967555b6dc6d9fb3b4444d42dd5))

## [1.9.0](https://github.com/akina-se/rebecca-ai/compare/v1.8.7...v1.9.0) (2026-09-04)


### Features

* **onboarding:** implement 3-state follower machine with self-healing retry ([#152](https://github.com/akina-se/rebecca-ai/issues/152)) ([0a64599](https://github.com/akina-se/rebecca-ai/commit/0a645991b82172f8d3fc71488c49cd815f6eb044))

## [1.8.7](https://github.com/akina-se/rebecca-ai/compare/v1.8.6...v1.8.7) (2026-09-04)


### Bug Fixes

* **bot-backend:** terminate onboarding pagination on full batch processed ([#149](https://github.com/akina-se/rebecca-ai/issues/149)) ([c43306e](https://github.com/akina-se/rebecca-ai/commit/c43306e192658aca4fc498eb12946f5d1eb3d0bd))

## [1.8.6](https://github.com/akina-se/rebecca-ai/compare/v1.8.5...v1.8.6) (2026-09-04)


### Bug Fixes

* **persona:** add public safety and platform guardrails to random engagement prompt ([#146](https://github.com/akina-se/rebecca-ai/issues/146)) ([81a2817](https://github.com/akina-se/rebecca-ai/commit/81a2817ce975b1c0ea9080eb59e2e96440ea6949))

## [1.8.5](https://github.com/akina-se/rebecca-ai/compare/v1.8.4...v1.8.5) (2026-09-04)


### Bug Fixes

* **functions:** use official XDK postFields and GET method for timeline metrics sync ([#143](https://github.com/akina-se/rebecca-ai/issues/143)) ([7b74278](https://github.com/akina-se/rebecca-ai/commit/7b742784e1aaed6d5cadf841cacbdfb6f4776b46))

## [1.8.4](https://github.com/akina-se/rebecca-ai/compare/v1.8.3...v1.8.4) (2026-09-04)


### Bug Fixes

* **bot-backend:** neutralize memory consolidation timeline summary and persona evolution prompts ([#140](https://github.com/akina-se/rebecca-ai/issues/140)) ([b00d309](https://github.com/akina-se/rebecca-ai/commit/b00d309e46893571ac3a7425b0f3cb09d80aa3ee))

## [1.8.3](https://github.com/akina-se/rebecca-ai/compare/v1.8.2...v1.8.3) (2026-09-04)


### Bug Fixes

* **bot-backend:** streamline soliloquy time context and eliminate fatigue bias from news prompt ([#137](https://github.com/akina-se/rebecca-ai/issues/137)) ([9bcad40](https://github.com/akina-se/rebecca-ai/commit/9bcad40261348d7a708ae18ec369d3ef02885fb3))
* **persona:** strictly prohibit private intimacy promises and all kiss emojis in reply rules ([d697d5d](https://github.com/akina-se/rebecca-ai/commit/d697d5d05ab43d0ae896e16db1417a5ed316ddcc))

## [1.8.2](https://github.com/akina-se/rebecca-ai/compare/v1.8.1...v1.8.2) (2026-09-03)


### Bug Fixes

* **monorepo:** hoist @google-cloud/firestore to root dependencies ([4370ab1](https://github.com/akina-se/rebecca-ai/commit/4370ab168473f012599b8de49d2bb3e9f4ad5409))
* **monorepo:** hoist @google-cloud/firestore to root dependencies to resolve container runtime resolution ([7ad1d45](https://github.com/akina-se/rebecca-ai/commit/7ad1d45415d3443b069ba3a120e1f88fcb75b036))

## [1.8.1](https://github.com/akina-se/rebecca-ai/compare/v1.8.0...v1.8.1) (2026-09-03)


### Bug Fixes

* **db:** move firestore to peerDependencies and deduplicate monorepo dependencies ([323c7d5](https://github.com/akina-se/rebecca-ai/commit/323c7d5622af4bf4f6d991e856f9544c2d9cc2e4))
* **persona:** align Japanese and English reply guardrails with strict parity ([327aaa5](https://github.com/akina-se/rebecca-ai/commit/327aaa5252fba74bc9d586ee461130841e9042bc))
* **persona:** relocate non-coercive guardrails from core identity to reply context ([#132](https://github.com/akina-se/rebecca-ai/issues/132)) ([ea4845b](https://github.com/akina-se/rebecca-ai/commit/ea4845b307165403ed99e52bad6a4d5a16ace1b3))

## [1.8.0](https://github.com/akina-se/rebecca-ai/compare/v1.7.11...v1.8.0) (2026-09-03)


### Features

* **bot-backend:** news dedup, soliloquy mode, and unified 4-tier cognitive architecture ([#127](https://github.com/akina-se/rebecca-ai/issues/127)) ([7de7d66](https://github.com/akina-se/rebecca-ai/commit/7de7d66fbf55ed9115c3260560a330e45d00e27f))
* **core:** integrate dual-layer cognitive thoughts across all pipelines and admin dashboard ([#130](https://github.com/akina-se/rebecca-ai/issues/130)) ([4e26a31](https://github.com/akina-se/rebecca-ai/commit/4e26a315d0bd5dfac71b2fdf4700d8ef959dd037))


### Bug Fixes

* **persona:** add non-coercive guardrails to prevent sinister mind control outputs in greetings ([8dd45ce](https://github.com/akina-se/rebecca-ai/commit/8dd45ce25d1c324d4bbd30fcb8b38c90c88025f4))

## [1.7.11](https://github.com/akina-se/rebecca-ai/compare/v1.7.10...v1.7.11) (2026-09-03)


### Bug Fixes

* **bot-backend:** optimize AI language detection and sanitize input text ([#123](https://github.com/akina-se/rebecca-ai/issues/123)) ([eebd0e0](https://github.com/akina-se/rebecca-ai/commit/eebd0e0e18f20d4084b00d0d033bc8adf280bb03))

## [1.7.10](https://github.com/akina-se/rebecca-ai/compare/v1.7.9...v1.7.10) (2026-09-03)


### Bug Fixes

* **bot-backend:** adapt to inReplyToTweetId property in updated @xdevplatform/xdk ([c93cfab](https://github.com/akina-se/rebecca-ai/commit/c93cfab133c58df145879ffff8fee238714c4e20))
* **ci:** synchronize functions lockfile and enforce verification in CI ([#121](https://github.com/akina-se/rebecca-ai/issues/121)) ([8febff2](https://github.com/akina-se/rebecca-ai/commit/8febff216e969cbd4cfbd1faf2283d99b81ee4d3))
* **dashboard-backend:** eliminate useless variable assignments for ESLint 9 ([0b3e375](https://github.com/akina-se/rebecca-ai/commit/0b3e37544cca03d771e4acbe04bb151d8da1526e))

## [1.7.9](https://github.com/akina-se/rebecca-ai/compare/v1.7.8...v1.7.9) (2026-09-02)


### Bug Fixes

* enhance enterprise security boundaries, data integrity, and error handling ([7e30b6e](https://github.com/akina-se/rebecca-ai/commit/7e30b6ec9e73d83925370aa1442c464205e0c8c1))
* enhance enterprise security boundaries, data integrity, and error handling ([#117](https://github.com/akina-se/rebecca-ai/issues/117)) ([6a2d9a4](https://github.com/akina-se/rebecca-ai/commit/6a2d9a4de9aa38a0a65725519c99f3185a808948))

## [1.7.8](https://github.com/akina-se/rebecca-ai/compare/v1.7.7...v1.7.8) (2026-09-02)


### Bug Fixes

* **deps:** unify firebase-admin to ^13.2.0 satisfying firebase-functions peer dependency ([#111](https://github.com/akina-se/rebecca-ai/issues/111)) ([11855af](https://github.com/akina-se/rebecca-ai/commit/11855af36d86b54cc554e0a6ef044cfecda5c838))

## [1.7.7](https://github.com/akina-se/rebecca-ai/compare/v1.7.6...v1.7.7) (2026-09-02)


### Bug Fixes

* **dashboard:** resolve KPI sparkline rendering and enforce canonical schema ([#108](https://github.com/akina-se/rebecca-ai/issues/108)) ([afc30f4](https://github.com/akina-se/rebecca-ai/commit/afc30f4b5f1fe89f29a365e2045bd307e04b0a14))

## [1.7.6](https://github.com/akina-se/rebecca-ai/compare/v1.7.5...v1.7.6) (2026-08-30)


### Bug Fixes

* add timeline repository for implement post-drawer component for dashboard timeline data ([2c5bc64](https://github.com/akina-se/rebecca-ai/commit/2c5bc64827b82ddc3665e125877a4d9b7782db0e))
* add tweetId on fromFirestore ([1b6dda2](https://github.com/akina-se/rebecca-ai/commit/1b6dda231ffef2d3743bf8c76f8bb1a44b877d53))
* **functions,dashboard:** auto-resolve userId for timeline sync and use verified tweetId for X links ([293f6b9](https://github.com/akina-se/rebecca-ai/commit/293f6b9b9c312fca3e0cca1baf90f54488113f18))
* **functions,dashboard:** auto-resolve userId for timeline sync and use verified tweetId for X links ([4cfefd8](https://github.com/akina-se/rebecca-ai/commit/4cfefd8678c699fef2dd0b8c3a134ceb8c1fddbc))
* implement Firestore metrics repository, onboarding use case, and dashboard E2E test suite ([d40fb7c](https://github.com/akina-se/rebecca-ai/commit/d40fb7c003678785c6ef0546372cf1892ceddfdd))
* implement TimelineRepository to handle KPI metrics and post leaderboard data access in Firestore ([3e2ef95](https://github.com/akina-se/rebecca-ai/commit/3e2ef9508efa32be36cc72f2b3ff10572cfc53ff))
* **timeline,engagement,e2e,dashboard:** auto-resolve userId, eliminate getListMembers API call, fix E2E popup detection, canonical post links ([5b22fa8](https://github.com/akina-se/rebecca-ai/commit/5b22fa8de82398af10858e310656e335cbfefd96))
* **timeline,engagement,e2e,dashboard:** auto-resolve userId, eliminate getListMembers API call, fix E2E popup detection, canonical post links ([51b2185](https://github.com/akina-se/rebecca-ai/commit/51b218592f03f48881088003b382b0817a3709d0))

## [1.7.5](https://github.com/akina-se/rebecca-ai/compare/v1.7.4...v1.7.5) (2026-08-28)


### Bug Fixes

* **bot-backend:** optimize stealth onboarding with chunked pagination and early exit ([#99](https://github.com/akina-se/rebecca-ai/issues/99)) ([af9577d](https://github.com/akina-se/rebecca-ai/commit/af9577d34db0edb27431fed5cae4d22c085593b6))

## [1.7.4](https://github.com/akina-se/rebecca-ai/compare/v1.7.3...v1.7.4) (2026-08-28)


### Bug Fixes

* **dashboard:** unify KPI card trends to percentages, add follower trends, and fix i18n labels ([#96](https://github.com/akina-se/rebecca-ai/issues/96)) ([5838cf4](https://github.com/akina-se/rebecca-ai/commit/5838cf414a77515613756022632398a3a7f3488c))

## [1.7.3](https://github.com/akina-se/rebecca-ai/compare/v1.7.2...v1.7.3) (2026-08-28)


### Bug Fixes

* **dashboard:** pure dynamic metrics aggregation and strict 0 vs null (N/A) separation ([#93](https://github.com/akina-se/rebecca-ai/issues/93)) ([43423e2](https://github.com/akina-se/rebecca-ai/commit/43423e2c38bdec7b4c0595f5954ef798065d738e))

## [1.7.2](https://github.com/akina-se/rebecca-ai/compare/v1.7.1...v1.7.2) (2026-08-27)


### Bug Fixes

* **dashboard:** live metrics aggregation and seed-db safety guardrails ([f1b9ec2](https://github.com/akina-se/rebecca-ai/commit/f1b9ec257d156613488d4abc4bec6413e3163195))
* **dashboard:** use live collection aggregates for KPI metrics and enforce seed-db emulator guard ([#90](https://github.com/akina-se/rebecca-ai/issues/90)) ([65919b6](https://github.com/akina-se/rebecca-ai/commit/65919b60d264bd5df9ad8a11f112a1e08e7cc95c))

## [1.7.1](https://github.com/akina-se/rebecca-ai/compare/v1.7.0...v1.7.1) (2026-08-27)


### Bug Fixes

* **dashboard:** dynamic version metadata and hosting deployment setup ([#86](https://github.com/akina-se/rebecca-ai/issues/86)) ([a334f84](https://github.com/akina-se/rebecca-ai/commit/a334f8441a16d5496eb618590cb65221aa167506))

## [1.7.0](https://github.com/akina-se/rebecca-ai/compare/v1.6.0...v1.7.0) (2026-08-27)


### Features

* **functions:** transition timeline sync to Cloud Scheduler-driven HTTPS trigger with setup script ([#83](https://github.com/akina-se/rebecca-ai/issues/83)) ([8da4eb3](https://github.com/akina-se/rebecca-ai/commit/8da4eb3263ddaa61bf971d41ecf3dbad51e1f0c4))

## [1.6.0](https://github.com/akina-se/rebecca-ai/compare/v1.5.0...v1.6.0) (2026-08-27)


### Features

* **dashboard-backend:** migrate firebase-admin v14 & secure RBAC BFF ([7515066](https://github.com/akina-se/rebecca-ai/commit/75150661010efb2f23b1694054b5057961a33204))
* **dashboard-frontend:** add View on X button and onViewOnX method to PostDrawerComponent ([cba7e6e](https://github.com/akina-se/rebecca-ai/commit/cba7e6e09eb8fc576610cb6a579a3bcc0db7a179))
* **dashboard-frontend:** modernize Angular 22 Zoneless, Signal state, and Control Flow ([73e6ca9](https://github.com/akina-se/rebecca-ai/commit/73e6ca9e094b0dc8e8096051e066cf9cd8fbeb85))
* **functions:** implement scheduled X timeline and metrics sync with cost minimization ([#80](https://github.com/akina-se/rebecca-ai/issues/80)) ([3b74055](https://github.com/akina-se/rebecca-ai/commit/3b74055159aeaa3ecb1cd0d621f851ca2cfb1b70))
* improve Layer 2 timeline summary and upgrade Gemini to 3.5-flash-lite ([a4b049b](https://github.com/akina-se/rebecca-ai/commit/a4b049b90265e9588437ad35318c976c5beccc0d))
* initialize bot-backend service with automated Firestore indexing and Cloud Scheduler tasks ([d8a34bf](https://github.com/akina-se/rebecca-ai/commit/d8a34bf8cc8db68e562e15853e678e38547ebe04))
* overhaul persona system, resolve security alerts, fix image relevance and update specifications (Fixes [#42](https://github.com/akina-se/rebecca-ai/issues/42), [#43](https://github.com/akina-se/rebecca-ai/issues/43)) ([a71aa2c](https://github.com/akina-se/rebecca-ai/commit/a71aa2c90ffa612caea59536d5300a38c81bd2d7))
* **persona:** bundle precomputed vectors with raw patterns, remove fallbacks, and add generate:persona-vectors script ([bf52027](https://github.com/akina-se/rebecca-ai/commit/bf52027629b46011a7af5701193b3d982a42407d))
* release v1.6.0 with automated X metrics sync, security upgrades, and Angular 22 modernization ([98eedaf](https://github.com/akina-se/rebecca-ai/commit/98eedaffde47b5738bda1f864526cfda6ffe03fe))
* system overhaul, dynamic persona anchors, security alerts & image relevance (Fixes [#42](https://github.com/akina-se/rebecca-ai/issues/42), [#43](https://github.com/akina-se/rebecca-ai/issues/43)) ([ad602f1](https://github.com/akina-se/rebecca-ai/commit/ad602f1b1f8cfdf2d4a3739e7380b3eadeef3bb9))


### Bug Fixes

* **assets:** pass image binary to Gemini Vision on caption regeneration and enhance tests ([#74](https://github.com/akina-se/rebecca-ai/issues/74)) ([455be01](https://github.com/akina-se/rebecca-ai/commit/455be01bd614371af5b04250ad61021065a4f816))
* **backend, frontend:** use typed AuthenticatedRequest and fix proxy.conf.json BOM encoding ([bf7e995](https://github.com/akina-se/rebecca-ai/commit/bf7e9956038da74ba3b2bf80ce5b783956cdcc6b))
* **bot-backend:** throw explicit errors when Gemini response text is empty and refine search_news tool description ([812a0d3](https://github.com/akina-se/rebecca-ai/commit/812a0d3c80fb60553d2644f0493a5c9153a831e5))
* **chat:** fix getPersonaPatternEmbeddings import and readline typings for local CLI ([251c568](https://github.com/akina-se/rebecca-ai/commit/251c568499131636b8b2940dc8050b1060368d01))
* **dashboard-frontend:** signalize user drawer and ranking modal state for zoneless reactivity ([9583502](https://github.com/akina-se/rebecca-ai/commit/9583502d4e7887a64e4c3b5bc677ccd936231695))
* **dashboard-frontend:** strictly align user-drawer toast messages and update logic with develop ([4168796](https://github.com/akina-se/rebecca-ai/commit/4168796717b4282f107a1c84e9be20fe65281c78))
* **dashboard:** resolve caption regeneration with multimodal vision and set trust proxy ([#75](https://github.com/akina-se/rebecca-ai/issues/75)) ([61809b7](https://github.com/akina-se/rebecca-ai/commit/61809b7c2e5c15dde18e4663fce01ba12aeafe94))
* **firestore:** add required indexes array to fieldOverrides in firestore.indexes.json ([302120f](https://github.com/akina-se/rebecca-ai/commit/302120f0186d47d9f281b23f9b8fb8d492c1a07d))
* **frontend:** add proxy.conf.json and proxyConfig to route /api requests to backend BFF (port 8081) ([15c23c6](https://github.com/akina-se/rebecca-ai/commit/15c23c60f5ead989c962fda1be7378ae72e9afae))
* **frontend:** strictly guard emulator auth under isEmulator flag for production safety ([d23f479](https://github.com/akina-se/rebecca-ai/commit/d23f479461c637d064ca8cc67a3c1e222e80e610))
* **frontend:** switch from proxy.conf.json to proxy.conf.js to completely eliminate JSON parsing issues ([90dd7c1](https://github.com/akina-se/rebecca-ai/commit/90dd7c13ef62afd2231ae334bd54a29e89101414))
* **local-env, e2e, metrics:** fix start script, add CJK fonts to CI, eliminate mock fallbacks, and expand interactive E2E UI coverage ([4e9475c](https://github.com/akina-se/rebecca-ai/commit/4e9475c36b480ca4172fb854484f214de0c262be))
* **persona:** refine overwork affirmation to avoid aggressive hate and strictly isolate physical intimacy rejection ([#71](https://github.com/akina-se/rebecca-ai/issues/71)) ([c27836d](https://github.com/akina-se/rebecca-ai/commit/c27836de2a529297c25200baec0efc7718b9d4d0))
* refine copilot prompt, adjust maxOutputTokens, fix xdk delete method, and upgrade chat CLI ([9a9e57a](https://github.com/akina-se/rebecca-ai/commit/9a9e57abf15fb4a66de31b1765b78cb022fad34d))
* relocate seed script out of src, restore all E2E tests, remove fake fallback email, and align dependencies ([9396f54](https://github.com/akina-se/rebecca-ai/commit/9396f5456ed8d3f7967cf07c197e1ffe6d917701))
* **security:** resolve CodeQL alerts for ReDoS in persona parser, unused test import, and command injection in setup-indexes ([19fd702](https://github.com/akina-se/rebecca-ai/commit/19fd702482a608cc48067b7a25af5e6e5bbd6af4))
* **security:** resolve CodeQL TOCTOU file system race condition in serve-frontend.js ([83698a5](https://github.com/akina-se/rebecca-ai/commit/83698a532689f6c90253388701f7a7f21ffadcfc))

## [1.5.0](https://github.com/akina-se/rebecca-ai/compare/v1.4.0...v1.5.0) (2026-08-23)


### Features

* add AI regenerate button to asset details drawer ([387b324](https://github.com/akina-se/rebecca-ai/commit/387b324c6b2bc84d5804ba83131043589b6ff5d6))
* add CRC endpoint for X webhook registration ([158870b](https://github.com/akina-se/rebecca-ai/commit/158870b5374fea1bfcc7b0225c2c857d639d3cd0))
* add favicon with dark purple gradient background ([5d24f83](https://github.com/akina-se/rebecca-ai/commit/5d24f835a6b8ac598901f7ea103c99cc382c4238))
* add get-lists tool script ([ec20490](https://github.com/akina-se/rebecca-ai/commit/ec20490a14779cd2039b49405e15802a1764a673))
* add get-lists tool script ([482399a](https://github.com/akina-se/rebecca-ai/commit/482399ad3278a39105c4b62698ec69f658474535))
* add GitHub repository link to landing page ([005687d](https://github.com/akina-se/rebecca-ai/commit/005687d18e11fa418b696a10c07bc666f02dbd25))
* add premium landing page with exact character art ([afc7434](https://github.com/akina-se/rebecca-ai/commit/afc7434eb63baa7df69a01f0525e88b11564b928))
* add proactive news post, onboarding scraping, and timeline summarization ([627ab45](https://github.com/akina-se/rebecca-ai/commit/627ab453e47f877781414adfd8c7cf823782013d))
* add release-please workflow for automated versioning ([b033e12](https://github.com/akina-se/rebecca-ai/commit/b033e12da0f8da7bcb110c6f56f61fd9fc44fd9f))
* add subtle cyber animations and moving gradient background to Rebecca AI drawer ([78e2c33](https://github.com/akina-se/rebecca-ai/commit/78e2c3322debb42459d401df237e5fa7460bcba3))
* add Terms of Service and Privacy Policy static pages ([bbf95b0](https://github.com/akina-se/rebecca-ai/commit/bbf95b0ca3dc4318d61914f6fbfd8602782248eb))
* add user inspection script and automated bulk image upload tool with AI captioning and embedding generation ([7811583](https://github.com/akina-se/rebecca-ai/commit/7811583c5198c3c9581a43d7becfa98c3e7c8616))
* admin management dashboard, full monorepo architecture, and enterprise CI/CD ([#49](https://github.com/akina-se/rebecca-ai/issues/49)) ([a622c01](https://github.com/akina-se/rebecca-ai/commit/a622c01f5b69a63363b62c5955fd20567afb7f60))
* append brand hashtag to proactive news posts conditionally ([9b20b68](https://github.com/akina-se/rebecca-ai/commit/9b20b681240ade0ca59c77b40d4fa9f8a28dc3c3))
* apply modern UI best practices and add back button ([8ed3ed5](https://github.com/akina-se/rebecca-ai/commit/8ed3ed5f167972c61d7adeedf33a23e0638128c1))
* **assets:** add sharp thumbnail generation and dual-resolution streaming optimization ([34f2cf7](https://github.com/akina-se/rebecca-ai/commit/34f2cf70cb9c4e0ebf7b7f0b05ba22e86b250416))
* **bff, dashboard-frontend:** implement Layer 1 extended memory API and connect real Firestore persistence ([ab134dd](https://github.com/akina-se/rebecca-ai/commit/ab134dd5a7ba5e431935616d7b400ed1ffa0484d))
* **bot-backend:** handle blocked users in reply, engagement, and onboarding with comprehensive unit tests ([660908c](https://github.com/akina-se/rebecca-ai/commit/660908c3470a1b703a621a62376075ea4d5bdfdc))
* complete vector search migration and fix X API upload ([0d43eef](https://github.com/akina-se/rebecca-ai/commit/0d43eef33fe98f3f8117fbe43ea8a43cfc8fcefe))
* **config:** implement 12-factor runtime config endpoint and dynamic app initializer ([1392203](https://github.com/akina-se/rebecca-ai/commit/13922038701b28f434b966139a8e0002d846bee4))
* constrain image tags and inference keywords to a predefined list for better matching ([947525f](https://github.com/akina-se/rebecca-ai/commit/947525f3d05ad0fab6efcae0297c39434ec9f184))
* **core:** implement stealth onboarding and random engagement ([770d0f5](https://github.com/akina-se/rebecca-ai/commit/770d0f55b68ad40e18f1877eb6d2951fe1564698))
* **core:** implement stealth onboarding and random engagement ([3a0dc51](https://github.com/akina-se/rebecca-ai/commit/3a0dc51f515ddb6a38e3bc38907a1ffedef11496))
* **dashboard-backend:** align package scripts, create openapi spec and readme ([cdcd39d](https://github.com/akina-se/rebecca-ai/commit/cdcd39d357ad84ca066c0d595048d4850aa033a7))
* **dashboard-backend:** implement paginated assets API, multer upload, caption regeneration, and clean config ([2736588](https://github.com/akina-se/rebecca-ai/commit/27365889d2b330c928d82a3a3e5ac97a7c1ca258))
* **dashboard-backend:** query actual conversationLogs and sort in-memory for user chat history ([d7f38a4](https://github.com/akina-se/rebecca-ai/commit/d7f38a46068bb4ccc2a60dfce408383bfc38756a))
* **dashboard-frontend:** add firebase auth login ui and interceptors ([91fa72c](https://github.com/akina-se/rebecca-ai/commit/91fa72c84f3130009602fb538012b4e43e9ad972))
* **dashboard-frontend:** implement View on X navigation in PostDrawer and UserDrawer with E2E tests ([d84932a](https://github.com/akina-se/rebecca-ai/commit/d84932a6b0e05c6dc6ac6a00934667f76ad18b50))
* **dashboard-frontend:** support multi-file upload, pagination, and add E2E test suite for assets ([e2c0f2f](https://github.com/akina-se/rebecca-ai/commit/e2c0f2f6f8a0718e1af231c33c2430c587374d39))
* **dashboard-frontend:** unify all UI timestamps to YYYY/MM/DD HH:mm:ss with reactive timezone support ([19b7d8f](https://github.com/akina-se/rebecca-ai/commit/19b7d8f3063144afaa3cdca05c0d9d217524b4a3))
* **dashboard,users,settings:** optimize DB queries, add user relations search/sort/pagination, and global timezones ([dbf13d3](https://github.com/akina-se/rebecca-ai/commit/dbf13d35a94d8d2c872eee9304f4610a0cf00a4e))
* **dashboard:** add AI Analyze button to detail drawers and implement shifted layout ([3c05293](https://github.com/akina-se/rebecca-ai/commit/3c052935a0da25190e5b0b22da281f94e877cdb9))
* **dashboard:** configure frontend to connect to Firebase Auth Emulator automatically in dev mode ([33c9010](https://github.com/akina-se/rebecca-ai/commit/33c9010fa8dd3303852946e359d943a737a82aee))
* **dashboard:** implement full admin dashboard, zero-trust auth, and monorepo CI/CD ([67ca5d9](https://github.com/akina-se/rebecca-ai/commit/67ca5d99a0c6ec0351d6dff7810982be47bf2dc7))
* **dashboard:** implement live HttpDashboardRepository and register it conditionally in app config ([29ba153](https://github.com/akina-se/rebecca-ai/commit/29ba15396c50a7b88664ca67fd50bd5682a3719b))
* **dashboard:** implement page-based pagination for timeline history ([9a606a1](https://github.com/akina-se/rebecca-ai/commit/9a606a15040b50809c0840a9fe5a1bfed2243c15))
* **dashboard:** restrict sidebar visibility prior to login, refine branding text, and perform full backend/functions JSDoc documentation review ([a81f803](https://github.com/akina-se/rebecca-ai/commit/a81f8037fff178415510351759138237f61f5345))
* **dashboard:** streamline user schema, optimize timeline thumbnails, and remove artificial fallbacks ([87591d8](https://github.com/akina-se/rebecca-ai/commit/87591d800bece5931daccdb9ebde8593486911ba))
* **dashboard:** streamline user schema, optimize timeline thumbnails, and remove artificial fallbacks ([7942f6f](https://github.com/akina-se/rebecca-ai/commit/7942f6fe0b3deddd1d822a917cdc35ba0e92de7c))
* **db,types:** add filename and status fields to ImageDoc converter ([2738f2e](https://github.com/akina-se/rebecca-ai/commit/2738f2e414be3cbd1255cafa1edcaac82874ab2f))
* **db:** add @rebecca/db type-safe Firestore collection layer ([0ade3b8](https://github.com/akina-se/rebecca-ai/commit/0ade3b8435bcd900a7afef2fb4b0f20f69902a92))
* enhance README with image, update privacy policy for Gemini API, and improve test coverage ([6f62136](https://github.com/akina-se/rebecca-ai/commit/6f62136de6fe45854cb77112ee37a5c8ed88ad47))
* Enhance Rebecca's Persona and Core Values ([#14](https://github.com/akina-se/rebecca-ai/issues/14)) ([5a79b10](https://github.com/akina-se/rebecca-ai/commit/5a79b10f178c3d9c54ccce0c23d3d0bebf81c945))
* enhance Rebecca's persona based on original novel values ([78f3a81](https://github.com/akina-se/rebecca-ai/commit/78f3a819edeeeb49634724a9b7d0f7583ed40672))
* **i18n:** implement dynamic JA/EN localization for UI, copilot persona, and sync specifications ([e8fbcb6](https://github.com/akina-se/rebecca-ai/commit/e8fbcb652c5ceae0004ee00bb2f0cf3a3ae61bbe))
* implement advanced UI/UX improvements based on HEART audit ([30b0ec8](https://github.com/akina-se/rebecca-ai/commit/30b0ec8359f9605f7e85f753f0049feabf0c75de))
* implement Angular foundational components and layout from prototype ([fb8f8a4](https://github.com/akina-se/rebecca-ai/commit/fb8f8a4baa026daeb8d2bea0e55e13fe12fd4fbd))
* implement Batch 3 Evolution with Gemma auditor ([df44085](https://github.com/akina-se/rebecca-ai/commit/df44085f9fb31dd1ce0f5e6efdad964a99a0080d))
* implement CI pipeline with automated testing, linting, build checks, and Jest coverage thresholds ([c4aa6ac](https://github.com/akina-se/rebecca-ai/commit/c4aa6ac161236e8107f099169e85f6d513153b24))
* implement environment-based application configuration with unit tests ([c1f420e](https://github.com/akina-se/rebecca-ai/commit/c1f420e7952a4faf1364ef6a5822321019fd7ace))
* implement proactive image attachment ([#26](https://github.com/akina-se/rebecca-ai/issues/26)) ([9fa5c46](https://github.com/akina-se/rebecca-ai/commit/9fa5c465e1a9cacd89790c4fafb82da7d044dc0a))
* implement proactive image attachment ([#26](https://github.com/akina-se/rebecca-ai/issues/26)) ([121b636](https://github.com/akina-se/rebecca-ai/commit/121b636f8ad0a1389ef8e6395a1c87831cc4110b))
* Implement Quote Retweet and Image Analysis for Mentions ([10ccaa8](https://github.com/akina-se/rebecca-ai/commit/10ccaa89b13e282b7438ff401b19d4c45c32df1a))
* Implement Quote Retweet and Image Analysis for Mentions ([a2a742d](https://github.com/akina-se/rebecca-ai/commit/a2a742da2cdee43913e7555dac5363796ed98c9d))
* implement RAG hybrid memory and Function Calling for news search ([ecfe70c](https://github.com/akina-se/rebecca-ai/commit/ecfe70c26e54911116b892fe26e5b5bfddec165c))
* implement Rebecca Copilot AI Chat with autonomous toolchain, HITL safety, and sleek Cyberpunk UX ([ec2df28](https://github.com/akina-se/rebecca-ai/commit/ec2df2890ece43747939a1b028683e0cba543d52))
* implement stealth onboarding, random engagement and fix security ([#32](https://github.com/akina-se/rebecca-ai/issues/32)) ([aad2f42](https://github.com/akina-se/rebecca-ai/commit/aad2f42de61c77e6d08ef2c33176f2a270a8d8f5))
* make public IP rate limit configurable ([cecc65f](https://github.com/akina-se/rebecca-ai/commit/cecc65fbd92aad73747f4ad98d7a88cd9d73b000))
* make public IP rate limit configurable ([56c3f17](https://github.com/akina-se/rebecca-ai/commit/56c3f174d4275b018f2e0bf772ce6510ef11d8a8))
* migrate from webhook to polling for mentions ([c0fb0a0](https://github.com/akina-se/rebecca-ai/commit/c0fb0a076c6bd9f0eedfc39e1bb22a2f51b9cede))
* **monorepo:** integrate live gRPC tweet deletion, uppercase status enums, JST timezone filters, dynamic alerts API, and Angular infinite scroll UX ([00e074c](https://github.com/akina-se/rebecca-ai/commit/00e074cf503af13193abc4f150b36b8cb817a4ea))
* redesign prompt architecture separating core and context ([296faf6](https://github.com/akina-se/rebecca-ai/commit/296faf68339db56ff40f3cf6bccde0b51e2ced4c))
* redesign prompt architecture separating core and context ([4cac444](https://github.com/akina-se/rebecca-ai/commit/4cac44441f3676256945a24ccb8255d46217322f))
* scaffold dashboard-backend with clean architecture and strict DI ([0aeb8b4](https://github.com/akina-se/rebecca-ai/commit/0aeb8b4b5627d38ab6afc6ba10d7ddd717f7a160))
* **scripts:** add missing jobs to setup-scheduler ([1cba9e1](https://github.com/akina-se/rebecca-ai/commit/1cba9e1a76cc7b9c8e6dd12638678f5fd59b284c))
* **scripts:** add missing jobs to setup-scheduler ([738849d](https://github.com/akina-se/rebecca-ai/commit/738849de0851f8a93102823a8849e0281e884541))
* **security:** implement firebase auth blocking function and admin management CLI ([f6a4cde](https://github.com/akina-se/rebecca-ai/commit/f6a4cde5cc7b5b36d085adafbeabba61e8c4fef6))
* setup standalone chat, oss configs, llm as a judge eval, and specification docs ([906ef5f](https://github.com/akina-se/rebecca-ai/commit/906ef5f8c9102ee8cf7cb9b537f4c1f66ba24c4b))
* switch random engagement to standalone tweet due to API limits ([a94f75b](https://github.com/akina-se/rebecca-ai/commit/a94f75b2ca3731441fa2a7499bee6e9187057ce3))
* switch random engagement to standalone tweet due to API limits ([c2a974d](https://github.com/akina-se/rebecca-ai/commit/c2a974d0f7aaa9d03a43bfb8e087e6aaedf22ece))
* switch random engagement to standalone tweet due to API limits ([dbb0a62](https://github.com/akina-se/rebecca-ai/commit/dbb0a62dc77bc8ccffe347f139044f0351023cd2))
* **types:** add @rebecca/types shared data model package ([38bdf05](https://github.com/akina-se/rebecca-ai/commit/38bdf05da70da90dcef74a0d733093ce08aa039c))
* UI enhancements (favicon and GitHub link) ([63d8278](https://github.com/akina-se/rebecca-ai/commit/63d82786a27b84c6b803a162ca2b536b6475b141))


### Bug Fixes

* add favicon.ico to resolve 404 ([7989ec0](https://github.com/akina-se/rebecca-ai/commit/7989ec07c2827364aa36c0143d0108fb595bc89c))
* add public folder to Dockerfile production image ([c8f8eea](https://github.com/akina-se/rebecca-ai/commit/c8f8eea3bd9638a17a1f8ce948e56162ff435866))
* add retry logic and rate limit delay for bulk upload ([c2c264f](https://github.com/akina-se/rebecca-ai/commit/c2c264f0b7d80425aa39f2eae88deb5470a3b6d8))
* address CodeQL log injection and ESLint unexpected any/prefer-const/unused-vars issues ([d5579fd](https://github.com/akina-se/rebecca-ai/commit/d5579fdbe29f719d5fd0a01141e3be75f769b389))
* address CodeQL log injection and ESLint unexpected any/prefer-const/unused-vars issues ([ec9ef59](https://github.com/akina-se/rebecca-ai/commit/ec9ef59d22c1cbf2fa1168cfd8be927df3c695e4))
* align AI drawer text colors with global variables ([ca31fea](https://github.com/akina-se/rebecca-ai/commit/ca31feaa852027a4dfa0cea0a62ece38e62905bb))
* **api:** fix worker/reply response handling to prevent CPU throttling and enable retries ([fc58a9b](https://github.com/akina-se/rebecca-ai/commit/fc58a9bb6a1a03a665a0772347ba43db11c4c735))
* **api:** fix worker/reply response handling to prevent CPU throttling and enable retries ([6f28d3e](https://github.com/akina-se/rebecca-ai/commit/6f28d3e8b778296ead6e458eb59234f622c5bd94))
* **api:** mask detailed error messages in 500 responses for security ([dd6f404](https://github.com/akina-se/rebecca-ai/commit/dd6f404dc3bb999d714a56206473eb4d7914ecca))
* **api:** mask detailed error messages in 500 responses for security ([c842562](https://github.com/akina-se/rebecca-ai/commit/c842562cbfeef931f87ec177bee69ef4c5effe2d))
* **api:** unify success and error response formats for all batch endpoints ([5ca29af](https://github.com/akina-se/rebecca-ai/commit/5ca29af9d4f82fe772b64f9ad531406541ef80a7))
* **api:** unify success and error response formats for all batch endpoints ([1a7c574](https://github.com/akina-se/rebecca-ai/commit/1a7c5743ffec88c4bf3e4cde03a4c982ad5489f1))
* **arch:** extract newsFetcher to break circular dependency between services and core ([5965904](https://github.com/akina-se/rebecca-ai/commit/5965904066faceed01b84769dbab1cdddea67d31))
* **arch:** extract newsFetcher to break circular dependency between services and core ([34d625e](https://github.com/akina-se/rebecca-ai/commit/34d625ecd5194b5b711e3799dbf23de4278be57c))
* **assets:** ensure re-vectorization occurs during regenerateCaptions ([8e138d2](https://github.com/akina-se/rebecca-ai/commit/8e138d22f3d6a0f140721a4381c41b46376f327d))
* **assets:** migrate legacy DB URLs and preserve external CDN URLs without backend lock-in ([03ac832](https://github.com/akina-se/rebecca-ai/commit/03ac8328f87f505ebc275de04d97841a40e65c69))
* **assets:** resolve direct GCS URLs to backend streaming endpoint and expand E2E test coverage ([87cad17](https://github.com/akina-se/rebecca-ai/commit/87cad1790499536ffeeca2341db92697eaa2fbb2))
* **backend:** fix implicit any types and build order issues ([64ac66a](https://github.com/akina-se/rebecca-ai/commit/64ac66a5e3494351b86549cba1cae8f82b4b9504))
* **bff:** optimize rate limiter and decouple firestore data from api dtos ([30dceae](https://github.com/akina-se/rebecca-ai/commit/30dceaee2be6c05f7ffd3b91b92e580f234f7f1a))
* **bot-backend:** clean up catch blocks in setup-scheduler.ts ([41734ba](https://github.com/akina-se/rebecca-ai/commit/41734babb440d8ef9572411b7e33f4e87bed5c1b))
* **bot-backend:** resolve Cloud Run container entrypoint path ([#55](https://github.com/akina-se/rebecca-ai/issues/55)) ([69cd3a1](https://github.com/akina-se/rebecca-ai/commit/69cd3a1b22f395b286c42d96e675e0c691411cac))
* **bot-backend:** set rootDir to ./src in tsconfig to ensure dist/index.js output path ([850c436](https://github.com/akina-se/rebecca-ai/commit/850c436631c60536e93035cb9b4f2352061b3ec2))
* **bot-backend:** set rootDir to ./src in tsconfig to fix dist/index.js output path ([#53](https://github.com/akina-se/rebecca-ai/issues/53)) ([1cc371d](https://github.com/akina-se/rebecca-ai/commit/1cc371daa57210ccae046f55c7a9057439fcc4f1))
* **build:** resolve type definitions for gRPC server/client and cloud tasks httpMethod ([28784e2](https://github.com/akina-se/rebecca-ai/commit/28784e20ca7000771690f3988223c4bb295d902d))
* cast string to Language type in eval test ([269a7b6](https://github.com/akina-se/rebecca-ai/commit/269a7b6a0ab0fab579a7ce84a8ee766926b85e2d))
* change autonomous system to autonomous personal AI ([2d057f1](https://github.com/akina-se/rebecca-ai/commit/2d057f185efe0ceb3220f39bdf01de6080e7e447))
* change button active effect to a softer ripple instead of flash ([ab34bfa](https://github.com/akina-se/rebecca-ai/commit/ab34bfafe3e50a8e2538ab0dad3cd6f6731aa37f))
* change first-person pronoun to watashi ([f40591f](https://github.com/akina-se/rebecca-ai/commit/f40591f114b557501cf34781d0446ab272569755))
* change npm start to run dist/src/index.js ([60c288b](https://github.com/akina-se/rebecca-ai/commit/60c288b00d3c3ce7677f212a111441e294d90e1d))
* change X(Twitter) to X and add english translation on index ([9251b8c](https://github.com/akina-se/rebecca-ai/commit/9251b8c163260cf58db089b5b3a5e665e10f2294))
* chunk evaluation in simulation to avoid rate limits ([747b03e](https://github.com/akina-se/rebecca-ai/commit/747b03ec3b82a7a5970f30c9314411c214e695ac))
* **ci:** add build step to eval-test and resolve @rebecca/persona path in bot-backend ([6fc3aa2](https://github.com/akina-se/rebecca-ai/commit/6fc3aa20b4f7413d978e273712897ca1b6ebb52b))
* **ci:** add build step to eval-test and resolve @rebecca/persona path in bot-backend ([#50](https://github.com/akina-se/rebecca-ai/issues/50)) ([c1c8a44](https://github.com/akina-se/rebecca-ai/commit/c1c8a448018b069c8b99582939c422d3510351e9))
* **ci:** fix inferrable types, resolve E2E seed schema, and enforce strict 80% coverage gates ([ca6e31b](https://github.com/akina-se/rebecca-ai/commit/ca6e31baf77d89e35ec686174f419c06b6c54e00))
* **ci:** fix transaction tests, update configs, and sync docs ([6521638](https://github.com/akina-se/rebecca-ai/commit/652163873cb881de8dd24682cda18672d5a70fdf))
* **ci:** fix transaction tests, update configs, and sync docs ([651d146](https://github.com/akina-se/rebecca-ai/commit/651d14678bf956972235c4a59621ccc04bda4186))
* **ci:** proxy /api routes from frontend SPA server to BFF backend on port 8081 ([4dea790](https://github.com/akina-se/rebecca-ai/commit/4dea790ccc8fa1f167f763ab60fbec180108bd7b))
* **config:** ensure dev apiKey compatibility and add branch tests for assets and config ([12d8155](https://github.com/akina-se/rebecca-ai/commit/12d8155cb3007859853cbcd3e6e1857762f434ae))
* correct favicon (hotfix) ([989f1aa](https://github.com/akina-se/rebecca-ai/commit/989f1aaa2de918b838c541fac2fa1ef82db7e551))
* correct test function argument to number array ([4d17e1b](https://github.com/akina-se/rebecca-ai/commit/4d17e1b25c9cb4faa0ef20ff03a2c2cdf425c35f))
* correct test function argument to number array ([becf2bc](https://github.com/akina-se/rebecca-ai/commit/becf2bc46b84ff1132442963e16ebcc7527dec30))
* correct webhook payload parsing for twitter API ([5a542ec](https://github.com/akina-se/rebecca-ai/commit/5a542ecc4e01d9a6485b687c47de449120aba28f))
* **dashboard-backend:** prevent unhandled grpc client crash in emulator dreaming and meet branch coverage threshold ([f4ff000](https://github.com/akina-se/rebecca-ai/commit/f4ff0006caa6993404a9c0768d5bcec04618d3ed))
* **dashboard-backend:** resolve compile errors by updating mock data usage and dependencies ([3099d03](https://github.com/akina-se/rebecca-ai/commit/3099d03117d5d83f494367becdd6be2678284bbc))
* **dashboard-frontend:** align authGuard signature with route/state parameters ([32ecc7c](https://github.com/akina-se/rebecca-ai/commit/32ecc7c318d11c27c6c023ac55e6ea7fb5e1947a))
* **dashboard-frontend:** bind top posts dynamically, display user handles, and update pagination UI ([a064657](https://github.com/akina-se/rebecca-ai/commit/a064657cd5d2b6124fed98c15830329e53ae944c))
* **dashboard-frontend:** ensure top users ranking modal data sync and wait in e2e ([7bb03c0](https://github.com/akina-se/rebecca-ai/commit/7bb03c08e1d3e54c30fe6803d46b1a2cf74cb012))
* **dashboard-frontend:** fix level 2 drawer rendering and format lastUpdated timestamps safely ([fc94825](https://github.com/akina-se/rebecca-ai/commit/fc94825bec6f0787e0418be18d9f84f7dec34491))
* **dashboard-frontend:** modernize copilot action cards, fix i18n localization and update e2e matchers ([04ac1aa](https://github.com/akina-se/rebecca-ai/commit/04ac1aa499bbbe702ff1525cab1c9f51514cb408))
* **dashboard-frontend:** provide resilient currentUser resolution for offline and e2e sessions ([9c024e0](https://github.com/akina-se/rebecca-ai/commit/9c024e01f5e004dc694ca96aa7924b46d1125f42))
* **dashboard-frontend:** standardize UTF-8 Japanese language labels across settings ([c8d940e](https://github.com/akina-se/rebecca-ai/commit/c8d940e258ff8f35a63c263d4126a0dbd3d376b3))
* **dashboard,assets:** add timeline sorting, lightbox preview, date picking, and isolate asset extension ([70c5709](https://github.com/akina-se/rebecca-ai/commit/70c57099352097a72ff222dd61e59fa13c227a82))
* **dashboard:** calculate all-time user interactions from conversation_logs and sort by interactions descending ([820df51](https://github.com/akina-se/rebecca-ai/commit/820df51a607972eead494372fe398ab9e9618783))
* **dashboard:** enhance asset drawer delete/regenerate reliability and E2E timeouts ([b17d7cb](https://github.com/akina-se/rebecca-ai/commit/b17d7cb4aa9d8fbb2f64ff39d5da7a66da4c8a51))
* **dashboard:** fix action button overflow, sidebar text wrap, and complete Japanese localization across all views ([e727cbb](https://github.com/akina-se/rebecca-ai/commit/e727cbb81d3113846cfa6bd3b1870fb91ef453b7))
* **dashboard:** implement server-side pagination for modals, strict [@username](https://github.com/username) resolution, and public assets image streaming ([a88625c](https://github.com/akina-se/rebecca-ai/commit/a88625c2b41dbce20ed92a75293c53345646f914))
* **dashboard:** resolve build errors and import path ([5a8a374](https://github.com/akina-se/rebecca-ai/commit/5a8a374cd1c70b16ba92e6c4c38c37e893db8ab9))
* **dashboard:** resolve data sync, date picker ranges, assets streaming, and strictly typed user models ([478f39c](https://github.com/akina-se/rebecca-ai/commit/478f39cd58e0ac234081ccec53034a49cf34bd6a))
* **dashboard:** resolve runtime config via Secret Manager, update favicon, and fix release-please config ([cfd6825](https://github.com/akina-se/rebecca-ai/commit/cfd68250db3faff69e13e39b26a7819b8515d1c6))
* **dashboard:** resolve runtime config via Secret Manager, update favicon, and fix release-please config ([51d8eab](https://github.com/akina-se/rebecca-ai/commit/51d8eab5a4d522a39ab792c176b32e6d061d2707))
* **dashboard:** resolve UI issues across dashboard, assets, and user relation pages ([96f7843](https://github.com/akina-se/rebecca-ai/commit/96f7843a4b4a00b2f15565056328cdea938eaabf))
* **dashboard:** resolve UI layout and interaction issues ([69cd3a1](https://github.com/akina-se/rebecca-ai/commit/69cd3a1b22f395b286c42d96e675e0c691411cac))
* **dashboard:** resolve UI layout and interaction issues ([69cd3a1](https://github.com/akina-se/rebecca-ai/commit/69cd3a1b22f395b286c42d96e675e0c691411cac))
* **dashboard:** resolve UI layout and interaction issues ([1cc371d](https://github.com/akina-se/rebecca-ai/commit/1cc371daa57210ccae046f55c7a9057439fcc4f1))
* **dashboard:** resolve UI layout and interaction issues ([a622c01](https://github.com/akina-se/rebecca-ai/commit/a622c01f5b69a63363b62c5955fd20567afb7f60))
* **dashboard:** resolve UI layout and interaction issues ([1045cf2](https://github.com/akina-se/rebecca-ai/commit/1045cf21e95866be3035b828457fd8e6daa16870))
* **dashboard:** trim whitespace from runtime config secrets ([da10a12](https://github.com/akina-se/rebecca-ai/commit/da10a12aa8af789b718017aafce5dddc0653ea69))
* **dashboard:** update project name to dashboard-frontend in angular.json ([e976552](https://github.com/akina-se/rebecca-ai/commit/e9765527d95c3079808e6bbe7edba7a077e8115a))
* **db, bff:** resolve user display names and decouple profile models ([2652eb0](https://github.com/akina-se/rebecca-ai/commit/2652eb0b6d94dcdedc30cc9d3792a3d90b50298b))
* **docs:** resolve Mermaid syntax error in Monorepo Topology diagram ([3558b6c](https://github.com/akina-se/rebecca-ai/commit/3558b6c4e0b1b030929aa5cdfdc91383ea557b79))
* **e2e:** add graceful fallback for offline auth emulator during CI test execution ([4f2a877](https://github.com/akina-se/rebecca-ai/commit/4f2a877d6a93f78c81c78a0f35cdd7a127957b88))
* **e2e:** configure explicit ipv4 binding and working directory for playwright webServer ([2297448](https://github.com/akina-se/rebecca-ai/commit/2297448fef5bc02aa41cafff625433e268f7ffa3))
* enforce 130 character limit for replies and fix test coverage ([a508a68](https://github.com/akina-se/rebecca-ai/commit/a508a68d5c7ef202c2e4babf5bd2353c9f1102d7))
* enforce 130 character limit for replies and fix test coverage ([6764ccb](https://github.com/akina-se/rebecca-ai/commit/6764ccb02746644e012b303c80fc1b35775eb0ab))
* **env:** add preflight port check and process cleanup to start-local-env.ps1 ([7b0a570](https://github.com/akina-se/rebecca-ai/commit/7b0a570d85e56117e4753f86480422da3fed3f55))
* ESLint error in test-qr.ts ([d8aacd0](https://github.com/akina-se/rebecca-ai/commit/d8aacd03e8f478ba5307dc254e6f1927164f1044))
* ESLint error in test-qr.ts ([b79271c](https://github.com/akina-se/rebecca-ai/commit/b79271c09297eed1bc124341a3fb8ae1d3aceae4))
* **firebase:** add storage rules config for emulator ([d9c0798](https://github.com/akina-se/rebecca-ai/commit/d9c07981ebcbbc23f47ff63b26b1c9233e3712b6))
* **firebase:** restore auth and storage emulator configs ([708c7d1](https://github.com/akina-se/rebecca-ai/commit/708c7d1ef5f8be5d4f8c219646672a3414a8f3d0))
* **frontend:** align authGuard signature and configure eslint argsIgnorePattern for underscore parameters ([afb34a6](https://github.com/akina-se/rebecca-ai/commit/afb34a61b4950606860826c498871a569f36dd85))
* **frontend:** enforce strict typing and fix component errors ([01572d6](https://github.com/akina-se/rebecca-ai/commit/01572d695d3d6347997e736d5b0af14f87a567c7))
* **frontend:** resolve CodeQL superfluous arguments and configure ESLint argsIgnorePattern ([#52](https://github.com/akina-se/rebecca-ai/issues/52)) ([53667a6](https://github.com/akina-se/rebecca-ai/commit/53667a6bb8bc53a1779cca5b9fb4dd05f055da6d))
* **functions:** make functions standalone and add force flag to cloudbuild firebase deploy ([4e376d2](https://github.com/akina-se/rebecca-ai/commit/4e376d237c49e38eda04347736bb8432e1aa01a0))
* **functions:** make functions standalone and fix cloudbuild firebase deploy ([#56](https://github.com/akina-se/rebecca-ai/issues/56)) ([a1cf6a8](https://github.com/akina-se/rebecca-ai/commit/a1cf6a8911f44890b4e73193940d7c437af5e4d4))
* **functions:** remove GCIP blocking trigger export for free tier compatibility ([#58](https://github.com/akina-se/rebecca-ai/issues/58)) ([4778995](https://github.com/akina-se/rebecca-ai/commit/477899553c6a54bb6998d39b25a6545e49b355f5))
* **functions:** remove GCIP blocking trigger export to support standard Firebase Auth free tier ([6d32829](https://github.com/akina-se/rebecca-ai/commit/6d328292339ed3e0efbcafd4cce74b9edd5c7fa4))
* **functions:** resolve undefined FieldValue error in firestore triggers ([b77f2f5](https://github.com/akina-se/rebecca-ai/commit/b77f2f51435f0d2a90daa5a120a9d7469efece55))
* integrate tsconfig.build.json into tsconfig.json ([ebd1cb7](https://github.com/akina-se/rebecca-ai/commit/ebd1cb7ccb3fb9d47e5a8041d597119c609314e0))
* **memory:** remove duplicate layer label prefix and fix cell text wrapping in memory layers table ([e8dd8e8](https://github.com/akina-se/rebecca-ai/commit/e8dd8e8e824b13ca997bd63db85535f4a4e5ec82))
* **monorepo:** align all frontend and backend repositories with uppercase UserStatus and AssetStatus Enums ([72ba458](https://github.com/akina-se/rebecca-ai/commit/72ba4582fc90a63ebbad36aba0835614fc99adba))
* **onboarding:** implement Fetch-until-seen and Cloud Scheduler OIDC integration for batch processes ([f4a5a39](https://github.com/akina-se/rebecca-ai/commit/f4a5a399a825a8e38f48e33dd085cf7bc9640885))
* **onboarding:** implement Fetch-until-seen and Cloud Scheduler OIDC integration for batch processes ([bd3528b](https://github.com/akina-se/rebecca-ai/commit/bd3528ba82de6b00c4546560a6877a2ff9c151f9))
* **onboarding:** implement Fetch-until-seen and Cloud Scheduler OIDC integration for batch processes ([657195f](https://github.com/akina-se/rebecca-ai/commit/657195f770012e180f7cb14dce49ea944a51bc43))
* **quality:** resolve strict linter issues, add unit tests, and verify license/secret checks ([c5fa2df](https://github.com/akina-se/rebecca-ai/commit/c5fa2df573294dbf6c7c1ea1b78c9d1c5584dbd3))
* relax ESLint rules for test files and remove unused imports ([b9e49c8](https://github.com/akina-se/rebecca-ai/commit/b9e49c8d7323a10178c3adce55910910fda53ca1))
* remove marketing jargon from prompt to preserve character immersion ([b489497](https://github.com/akina-se/rebecca-ai/commit/b4894975a7f042f8d9aebce977a6a35d90c7d71c))
* remove smoke test and fix rate limit for simulation ([7527f45](https://github.com/akina-se/rebecca-ai/commit/7527f45fe7048477927e9f6bf350980130a88051))
* resolve CodeQL alerts and test remnants ([473c8bd](https://github.com/akina-se/rebecca-ai/commit/473c8bd05ec590be39433a94d03d06f1a58e837b))
* resolve CodeQL alerts and test remnants ([4ec599b](https://github.com/akina-se/rebecca-ai/commit/4ec599bac53b6c658f2f6ab23e8c8c30c43e8bd8))
* resolve CodeQL and Dependabot security alerts ([cb7d111](https://github.com/akina-se/rebecca-ai/commit/cb7d11123142366cbbe80dfba9f0ebfda9f6eae7))
* resolve CodeQL auth bypass warning and fix test coverage threshold ([7075557](https://github.com/akina-se/rebecca-ai/commit/70755577f205031367a92111cef80a3e1679c3df))
* resolve CodeQL auth bypass warning and fix test coverage threshold ([0574977](https://github.com/akina-se/rebecca-ai/commit/0574977ab41607073d048212f386b6be3d635928))
* resolve CodeQL security alerts (ASI and CLI injection) ([664ab21](https://github.com/akina-se/rebecca-ai/commit/664ab2174d78570afee9d430c3062c95ca8d772c))
* resolve Log Injection alerts and update vulnerable dependencies ([01aad39](https://github.com/akina-se/rebecca-ai/commit/01aad39156d286a8ddb62c8fe3ce95ca71cc0002))
* resolve numeric user ID automatically for getMentions ([05433d3](https://github.com/akina-se/rebecca-ai/commit/05433d3f60cc6fde0da311d108aadd2c496a3549))
* resolve undefined authorId in pollMentions ([e451aff](https://github.com/akina-se/rebecca-ai/commit/e451aff0539c8f210cd09c294471d1f8dbc0555d))
* restore missing types and getDreamingPrompt function ([e54653a](https://github.com/akina-se/rebecca-ai/commit/e54653a286ebdd5596eb00db3ff7c8cbcabaf02f))
* **script:** resolve powershell quote stripping error in start-process ([e2eb83f](https://github.com/akina-se/rebecca-ai/commit/e2eb83fe96b0747eb3b4c53fe9502c0623c00557))
* **scripts:** quote schedule string to prevent powershell wildcard expansion ([721782c](https://github.com/akina-se/rebecca-ai/commit/721782cb5d4200973ebce990e70ea4845b823a3c))
* **scripts:** quote schedule string to prevent powershell wildcard expansion ([9352e3b](https://github.com/akina-se/rebecca-ai/commit/9352e3bbb8fc228287dcb466a59efae859e6a20b))
* **scripts:** resolve CodeQL security warnings in create-list.ts ([d8a904f](https://github.com/akina-se/rebecca-ai/commit/d8a904ff24c9b75e470bb5e83daea00df789a8fc))
* **scripts:** resolve CodeQL security warnings in create-list.ts ([2e735d5](https://github.com/akina-se/rebecca-ai/commit/2e735d51897f9fc4cc13bc737b47b5dbde25b6fc))
* **security:** remove personal email example from admin CLI script ([37792c2](https://github.com/akina-se/rebecca-ai/commit/37792c2368094adb1727a4d5935f50fe237f99ec))
* **security:** resolve CodeQL alerts for missing rate limits and user-controlled bypass ([d4e1b2b](https://github.com/akina-se/rebecca-ai/commit/d4e1b2b89571f6fd4df5c178ee66ccfbf5af1a66))
* **security:** resolve CodeQL alerts for missing rate limits and user-controlled bypass ([de33783](https://github.com/akina-se/rebecca-ai/commit/de33783d95f6ff0d884ccdcfd86949b5fd7a23b0))
* **security:** resolve CodeQL bypass and update config tests ([7dafd10](https://github.com/akina-se/rebecca-ai/commit/7dafd105181ec70a00e12bcd99e3d9f926ae64fb))
* **security:** resolve CodeQL bypass and update config tests ([86bf18b](https://github.com/akina-se/rebecca-ai/commit/86bf18b047af9bd44118f328c7200f19faa242d2))
* **security:** resolve CodeQL clear-text logging warning in get-lists.ts ([76610bd](https://github.com/akina-se/rebecca-ai/commit/76610bd7adf5249261095862e60954b247fa233c))
* **security:** resolve CodeQL clear-text logging warning in get-lists.ts ([477ffa3](https://github.com/akina-se/rebecca-ai/commit/477ffa36c36b5f71e4a2651f603c9061c864af79))
* **security:** resolve CodeQL path traversal, prompt injection, and log formatting findings ([a63d12e](https://github.com/akina-se/rebecca-ai/commit/a63d12e694c3679418e212065664d7624b021cdf))
* **security:** resolve CodeQL polynomial regex and bypass alerts ([6928b3f](https://github.com/akina-se/rebecca-ai/commit/6928b3f53e0dddf4f1b4fc2a7ec57b47f0c1b033))
* **security:** resolve CodeQL polynomial regex and bypass alerts ([9baec71](https://github.com/akina-se/rebecca-ai/commit/9baec718f6797180bc33fda43bea5121ef97fa40))
* **security:** resolve CodeQL user-controlled bypass in authUtils ([f1ad721](https://github.com/akina-se/rebecca-ai/commit/f1ad7216f2013c0fb2e7ae130bfbfe6afd6fb738))
* **security:** resolve CodeQL user-controlled bypass in authUtils ([3957c75](https://github.com/akina-se/rebecca-ai/commit/3957c752dcb5b4d65849cb26f290aef6c60c36b4))
* **security:** trust proxy for express rate limiting on Cloud Run ([f34f7b9](https://github.com/akina-se/rebecca-ai/commit/f34f7b9bf9d2a7b2c827b5eada1fd66dc09d6fdf))
* **security:** trust proxy for express rate limiting on Cloud Run ([464d2c4](https://github.com/akina-se/rebecca-ai/commit/464d2c4ef88b0b5111bdff9c98bafbe7ba8acc0d))
* **sidebar:** increase sidebar width to 280px to prevent nav item text overflow ([538ac53](https://github.com/akina-se/rebecca-ai/commit/538ac530a393f6dc89bc857783a5cbacb929983b))
* skip firestore save on empty tags to allow retry ([a550f6d](https://github.com/akina-se/rebecca-ai/commit/a550f6d67f0f48ebc85a509297c32cc739b5c7f5))
* standardize colors for asset clock and dashboard flame icons ([7fc66b8](https://github.com/akina-se/rebecca-ai/commit/7fc66b834c51e34fa002ae686b22c012c6dd74f3))
* strict eslint errors and add Dockerfile ([a4a23b4](https://github.com/akina-se/rebecca-ai/commit/a4a23b445ea1c1bee7bd68d797b6ca1f82fa9164))
* stricter nsfw block rule and test fixes for language separation ([f7c99ee](https://github.com/akina-se/rebecca-ai/commit/f7c99eeab278e42121afca130f09dce6bc1cce66))
* **tasks:** properly set service account for OIDC auth in Cloud Tasks ([2dc8124](https://github.com/akina-se/rebecca-ai/commit/2dc8124985243d1171f58256592ae91c9aadb014))
* **tasks:** properly set service account for OIDC auth in Cloud Tasks ([fe64931](https://github.com/akina-se/rebecca-ai/commit/fe649313290879e4b6fe4c1bc418419bd488bee9))
* **test:** correct function mock name for image analysis ([ff76962](https://github.com/akina-se/rebecca-ai/commit/ff76962b1267c6fcb48ea9ee3e51de1138ed9a84))
* **test:** correct function mock name for image analysis ([948d4cf](https://github.com/akina-se/rebecca-ai/commit/948d4cf5ccbb813ec7977b3a6f27390a6204cb5f))
* **timeline:** resolve post detail mediaUrls via backend streaming API and remove mock image fallback ([492a91e](https://github.com/akina-se/rebecca-ai/commit/492a91eec05ed5cd503123a2817a8f2ab0aef9d6))
* timezone issues in tests and exclude evals from CI ([3611f99](https://github.com/akina-se/rebecca-ai/commit/3611f99712c9f71ed0ab15ef6f26b949d765df1b))
* TS compilation error due to unknown type casting ([47ab2a0](https://github.com/akina-se/rebecca-ai/commit/47ab2a0a91299e87ba711875d898ac9e0236d8f6))
* TS compilation error due to unknown type casting ([569ce7b](https://github.com/akina-se/rebecca-ai/commit/569ce7bb4aeaf60a00603ce0e9c48509a1b6e300))
* **types:** add optional timestamp to ConversationLogEntry to fix build ([4a44d02](https://github.com/akina-se/rebecca-ai/commit/4a44d020140f6ece076f3740a7462471166d9f48))
* **types:** add optional timestamp to ConversationLogEntry to fix build ([db0e87a](https://github.com/akina-se/rebecca-ai/commit/db0e87a8264f59982a326fa69526c10b84854c85))
* **types:** enforce strict types for xApi responses and resolve state leak in tests ([b6c7ef4](https://github.com/akina-se/rebecca-ai/commit/b6c7ef4ef17f95888e1596075a29a0635dd94cfb))
* **types:** enforce strict types for xApi responses and resolve state leak in tests ([827eef2](https://github.com/akina-se/rebecca-ai/commit/827eef22e80ea803e68d895cfe73c1d9472982ea))
* **types:** update XApiTweet to correctly map SDK camelCase properties ([ac3f986](https://github.com/akina-se/rebecca-ai/commit/ac3f9866d35e93b1368dd303d48792828b954bfc))
* **types:** update XApiTweet to correctly map SDK camelCase properties ([7c135b6](https://github.com/akina-se/rebecca-ai/commit/7c135b61b89e0c47e2c1ae7adb4d6754c0d2be0c))
* update buildSystemPrompt signature in eval tests ([474dcfd](https://github.com/akina-se/rebecca-ai/commit/474dcfdabc18c68c74b99c1b683212ea6079453f))
* update default gemini models to available 3.x series ([9a40cc3](https://github.com/akina-se/rebecca-ai/commit/9a40cc316f549776b662988e8095b017ca4608ef))
* update gemini tests to match generateNewsPost signature ([a2a67d1](https://github.com/akina-se/rebecca-ai/commit/a2a67d116dfaafe58d31af11281558271d94e959))
* update test to match new buildSystemPrompt signature ([c789fab](https://github.com/akina-se/rebecca-ai/commit/c789faba7159d7a87b4cd65ef64d1859f697ca6e))
* use config for storage bucket and update .env.example ([e54252e](https://github.com/akina-se/rebecca-ai/commit/e54252e0341e85e56f1910d4d5b8d824ed7013b6))
* use correct favicon.png and remove rejected favicon.ico ([0a3838c](https://github.com/akina-se/rebecca-ai/commit/0a3838c6d14ada235b335ffb9e226e0af08523d6))
* use inline replace for log injection to satisfy CodeQL taint tracking ([76dd71d](https://github.com/akina-se/rebecca-ai/commit/76dd71d57921d149106dd1d6cfc8bfdee12d0006))
* use tsconfig.build.json to output directly to dist ([de03ebb](https://github.com/akina-se/rebecca-ai/commit/de03ebb2629f04e26ca1604b073f28467d35b7c7))


### Performance Improvements

* **assets:** add in-memory LRU cache and optimize GCS thumbnail streaming ([26728ef](https://github.com/akina-se/rebecca-ai/commit/26728efc2e591afb9fed81967d0708e0d3d82585))
* enforce strict language separation and avoid conversational loops ([3ee37fd](https://github.com/akina-se/rebecca-ai/commit/3ee37fdeb2dd2edbf2d9fe18fa2c20db7e1a1cde))
* refine system prompt constraints and output tokens limit ([16008a8](https://github.com/akina-se/rebecca-ai/commit/16008a8824e53ef202346bc87221b61043977a76))

## [1.4.0](https://github.com/akina-se/rebecca-ai/compare/v1.3.1...v1.4.0) (2026-07-12)


### Features

* add get-lists tool script ([161ae2c](https://github.com/akina-se/rebecca-ai/commit/161ae2ce2fe71e1b3e4f12a2dda9ca96a4dd0ed9))
* **core:** implement stealth onboarding and random engagement ([ef484bc](https://github.com/akina-se/rebecca-ai/commit/ef484bc86213c87e2bcbc0d6578325ba6a1156df))
* Implement Quote Retweet and Image Analysis for Mentions ([73dfcb7](https://github.com/akina-se/rebecca-ai/commit/73dfcb766053720969d9f6ffc499d1532061760c))
* make public IP rate limit configurable ([d5b4360](https://github.com/akina-se/rebecca-ai/commit/d5b4360cb5f3772c5b6352e6eaa5a7c499573918))
* **scripts:** add missing jobs to setup-scheduler ([48618d7](https://github.com/akina-se/rebecca-ai/commit/48618d7f84302eeb0cea1ac1cef8fd05504f91c7))
* switch random engagement to standalone tweet due to API limits ([925f37f](https://github.com/akina-se/rebecca-ai/commit/925f37fcdecd15f2f4c4cb1569006ad8fa55735e))


### Bug Fixes

* address CodeQL log injection and ESLint unexpected any/prefer-const/unused-vars issues ([9b57116](https://github.com/akina-se/rebecca-ai/commit/9b571165b82cedd78a27150e310efaaa3946ba88))
* **api:** fix worker/reply response handling to prevent CPU throttling and enable retries ([f2439b5](https://github.com/akina-se/rebecca-ai/commit/f2439b55589daac11837cfb760b1adff90d58da3))
* **api:** mask detailed error messages in 500 responses for security ([fd0d02d](https://github.com/akina-se/rebecca-ai/commit/fd0d02d7cc0aa48edacea577002db2e6959e708e))
* **api:** unify success and error response formats for all batch endpoints ([1953701](https://github.com/akina-se/rebecca-ai/commit/1953701af5d6751e7813a181a84f673069aa2122))
* **arch:** extract newsFetcher to break circular dependency between services and core ([fec1308](https://github.com/akina-se/rebecca-ai/commit/fec1308974b076a298e06c08e4ddd9616dc3313f))
* **ci:** fix transaction tests, update configs, and sync docs ([3d15e05](https://github.com/akina-se/rebecca-ai/commit/3d15e05e5a41c74c8aa373372f1d267b2df70589))
* correct test function argument to number array ([909c1de](https://github.com/akina-se/rebecca-ai/commit/909c1de5865d4f88590a1a60c5e5c874c4ee54a6))
* enforce 130 character limit for replies and fix test coverage ([cf0d012](https://github.com/akina-se/rebecca-ai/commit/cf0d0123a5c17e20fa1655475eaa68ebea29c1b0))
* ESLint error in test-qr.ts ([becd7a2](https://github.com/akina-se/rebecca-ai/commit/becd7a2b6f588b4bd772d62fdd7f5195fef49a2a))
* **onboarding:** implement Fetch-until-seen and Cloud Scheduler OIDC integration for batch processes ([2683243](https://github.com/akina-se/rebecca-ai/commit/26832437cb40d5911d2155c775efd58546a2a8c2))
* resolve CodeQL alerts and test remnants ([799a529](https://github.com/akina-se/rebecca-ai/commit/799a529cac0e302ad433ceafc5f8a27b4fe59329))
* resolve CodeQL auth bypass warning and fix test coverage threshold ([e72bb6e](https://github.com/akina-se/rebecca-ai/commit/e72bb6e18babd94263d3ce5be76ba3ca76eb2c82))
* **scripts:** quote schedule string to prevent powershell wildcard expansion ([456c429](https://github.com/akina-se/rebecca-ai/commit/456c429d4824718c2e524d718ad8b415520ea448))
* **scripts:** resolve CodeQL security warnings in create-list.ts ([2b0c14d](https://github.com/akina-se/rebecca-ai/commit/2b0c14d5f47c53465ec8f23e15efeb89c15da8ed))
* **security:** resolve CodeQL alerts for missing rate limits and user-controlled bypass ([b7cf5e0](https://github.com/akina-se/rebecca-ai/commit/b7cf5e0e8e7c90a936f818af91749b5342c5fc79))
* **security:** resolve CodeQL bypass and update config tests ([521c254](https://github.com/akina-se/rebecca-ai/commit/521c2547859cbb3d7815dd1ebe90df0a4b3decd1))
* **security:** resolve CodeQL clear-text logging warning in get-lists.ts ([255c7d8](https://github.com/akina-se/rebecca-ai/commit/255c7d85c8cd805be8fb5aa2a38e29f160b1f024))
* **security:** resolve CodeQL polynomial regex and bypass alerts ([7ccd52f](https://github.com/akina-se/rebecca-ai/commit/7ccd52f9ed389b1b961237a3a94b34bae51d62b2))
* **security:** resolve CodeQL user-controlled bypass in authUtils ([73bb510](https://github.com/akina-se/rebecca-ai/commit/73bb51033dbc5d8116ba37629a23556cdd18e688))
* **security:** trust proxy for express rate limiting on Cloud Run ([cdba2ca](https://github.com/akina-se/rebecca-ai/commit/cdba2ca4f26d7796f066f33cec3e2f15718dfbf3))
* **tasks:** properly set service account for OIDC auth in Cloud Tasks ([2f99d1a](https://github.com/akina-se/rebecca-ai/commit/2f99d1aaa0b905766bd212432f244b437dd23a7e))
* **test:** correct function mock name for image analysis ([70f7d0c](https://github.com/akina-se/rebecca-ai/commit/70f7d0ca51339b0c622f8eeee8992146f634ad09))
* TS compilation error due to unknown type casting ([5398f09](https://github.com/akina-se/rebecca-ai/commit/5398f09385b8dc0c6324397694cb009a1bf6ad3b))
* **types:** add optional timestamp to ConversationLogEntry to fix build ([6650e72](https://github.com/akina-se/rebecca-ai/commit/6650e72c3c060007fef7e865b28479d6d634551b))
* **types:** enforce strict types for xApi responses and resolve state leak in tests ([592e8e4](https://github.com/akina-se/rebecca-ai/commit/592e8e409ff1b230174c89b7700b9ceddca1fc7b))
* **types:** update XApiTweet to correctly map SDK camelCase properties ([952dae9](https://github.com/akina-se/rebecca-ai/commit/952dae9cae65b893770fca87cb41d915e53c7d9a))

## [1.3.1](https://github.com/akina-se/rebecca-ai/compare/v1.3.0...v1.3.1) (2026-07-09)


### Bug Fixes

* correct favicon (hotfix) ([c8e99b0](https://github.com/akina-se/rebecca-ai/commit/c8e99b013f5a9cef49e177fb79199aba31c49b7f))
* use correct favicon.png and remove rejected favicon.ico ([926f527](https://github.com/akina-se/rebecca-ai/commit/926f527166e341b253d4e69b4d254b80306cd789))

## [1.3.0](https://github.com/akina-se/rebecca-ai/compare/v1.2.0...v1.3.0) (2026-07-09)


### Features

* complete vector search migration and fix X API upload ([1300d86](https://github.com/akina-se/rebecca-ai/commit/1300d86f492722787d67b75cfa8cc2173db4616d))
* constrain image tags and inference keywords to a predefined list for better matching ([525ab8d](https://github.com/akina-se/rebecca-ai/commit/525ab8d44a805caf9aa5252a35bd98100663e94d))
* implement proactive image attachment ([#26](https://github.com/akina-se/rebecca-ai/issues/26)) ([b316aa3](https://github.com/akina-se/rebecca-ai/commit/b316aa3a6a3f37888b103a64d1da9cfa8c22bd1b))
* implement proactive image attachment ([#26](https://github.com/akina-se/rebecca-ai/issues/26)) ([c1b9f96](https://github.com/akina-se/rebecca-ai/commit/c1b9f96ea35df8995f718313d71a13db485ddc4a))


### Bug Fixes

* add favicon.ico to resolve 404 ([22a5bf2](https://github.com/akina-se/rebecca-ai/commit/22a5bf24bb065ab47c5aabc4ccd0d8f3313a65e9))
* add retry logic and rate limit delay for bulk upload ([9339602](https://github.com/akina-se/rebecca-ai/commit/9339602205963cfc56dabaea73595fb3cf4b80c4))
* skip firestore save on empty tags to allow retry ([421d46d](https://github.com/akina-se/rebecca-ai/commit/421d46d1ab393a417cd5136539b0c24e8f2d9dbc))
* update default gemini models to available 3.x series ([ffe5e89](https://github.com/akina-se/rebecca-ai/commit/ffe5e893761d64cdb6f888b6f778c877259041b1))
* use config for storage bucket and update .env.example ([b576d09](https://github.com/akina-se/rebecca-ai/commit/b576d094489c9d79eed56ec06898e6a1ae614305))

## [1.2.0](https://github.com/akina-se/rebecca-ai/compare/v1.1.1...v1.2.0) (2026-07-08)


### Features

* add favicon with dark purple gradient background ([655cfc7](https://github.com/akina-se/rebecca-ai/commit/655cfc743e0d9002ebb0eac921a173beb45f0cab))
* add GitHub repository link to landing page ([8a035e4](https://github.com/akina-se/rebecca-ai/commit/8a035e422e97874bf701bd3339140ff33c07363d))
* UI enhancements (favicon and GitHub link) ([e455a6b](https://github.com/akina-se/rebecca-ai/commit/e455a6b745b0f6f2a08a59af54a1bae860e10044))

## [1.1.1](https://github.com/akina-se/rebecca-ai/compare/v1.1.0...v1.1.1) (2026-07-01)


### Bug Fixes

* resolve CodeQL and Dependabot security alerts ([0a72fe9](https://github.com/akina-se/rebecca-ai/commit/0a72fe9919e6359908f44e951f0fb35722b3916b))
* resolve CodeQL security alerts (ASI and CLI injection) ([2d36091](https://github.com/akina-se/rebecca-ai/commit/2d360911d86e9374a279aafdc4564b8e6c52e00c))
* resolve Log Injection alerts and update vulnerable dependencies ([3b2deed](https://github.com/akina-se/rebecca-ai/commit/3b2deede5d538a29e2ddff7b0185758fbc532fb0))
* use inline replace for log injection to satisfy CodeQL taint tracking ([9a9e272](https://github.com/akina-se/rebecca-ai/commit/9a9e2725b72c70d1b074ce6bd48877adfb9644fc))

## [1.1.0](https://github.com/akina-se/rebecca-ai/compare/v1.0.0...v1.1.0) (2026-07-01)


### Features

* add release-please workflow for automated versioning ([b033e12](https://github.com/akina-se/rebecca-ai/commit/b033e12da0f8da7bcb110c6f56f61fd9fc44fd9f))
* Enhance Rebecca's Persona and Core Values ([#14](https://github.com/akina-se/rebecca-ai/issues/14)) ([83e551a](https://github.com/akina-se/rebecca-ai/commit/83e551ae34d3f7da8f7c2d847ddffcf10bbf7b60))
* enhance Rebecca's persona based on original novel values ([78f3a81](https://github.com/akina-se/rebecca-ai/commit/78f3a819edeeeb49634724a9b7d0f7583ed40672))
* redesign prompt architecture separating core and context ([27c95f9](https://github.com/akina-se/rebecca-ai/commit/27c95f9458cdc9146b311321770f8c668ce4ce71))
* redesign prompt architecture separating core and context ([4cac444](https://github.com/akina-se/rebecca-ai/commit/4cac44441f3676256945a24ccb8255d46217322f))


### Bug Fixes

* cast string to Language type in eval test ([269a7b6](https://github.com/akina-se/rebecca-ai/commit/269a7b6a0ab0fab579a7ce84a8ee766926b85e2d))
* remove marketing jargon from prompt to preserve character immersion ([b489497](https://github.com/akina-se/rebecca-ai/commit/b4894975a7f042f8d9aebce977a6a35d90c7d71c))
* restore missing types and getDreamingPrompt function ([e54653a](https://github.com/akina-se/rebecca-ai/commit/e54653a286ebdd5596eb00db3ff7c8cbcabaf02f))
* update buildSystemPrompt signature in eval tests ([474dcfd](https://github.com/akina-se/rebecca-ai/commit/474dcfdabc18c68c74b99c1b683212ea6079453f))
* update gemini tests to match generateNewsPost signature ([a2a67d1](https://github.com/akina-se/rebecca-ai/commit/a2a67d116dfaafe58d31af11281558271d94e959))
* update test to match new buildSystemPrompt signature ([c789fab](https://github.com/akina-se/rebecca-ai/commit/c789faba7159d7a87b4cd65ef64d1859f697ca6e))
