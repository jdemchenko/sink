# Синк Браузер (iOS)

Полноценный iOS-браузер на **Swift / SwiftUI + `WKWebView`** со **встроенным локальным сервером Синка** (`http://127.0.0.1:17821`, без внешней зависимости от `sink.apps.grok.bot`), нативной панелью плеера и фоновым воспроизведением медиа уровня Brave.

> Это самостоятельный браузер, а не тонкая WebView-обёртка: вкладки, приватный режим, HTTPS-First, нативная блокировка трекеров (`WKContentRuleList`), менеджер загрузок (`WKDownloadDelegate`), поиск по странице, закладки, история, встроенный HTTP/1.1 + SQLite сервер Синка на устройстве и постоянный фоновый аудио-движок.

---

## Что реализовано

### 1. Полноценный браузер (UX)
- **Умная адресная строка (`AddressBarView`)**: ввод URL и поиск (Яндекс / Google / DuckDuckGo), подсказки из закладок и истории, индикатор загрузки, карточка безопасности сайта (HTTPS / TLS, версия для ПК, быстрые действия).
- **Многовкладочность (`TabManager`, `TabSwitcherView`)**:
  - каждая вкладка владеет собственным `WKWebView` с визуальным превью (`takeSnapshot`);
  - **Приватный режим (Инкогнито)** на `WKWebsiteDataStore.nonPersistent()`;
  - индикатор воспроизведения звука на карточке вкладки, поиск среди вкладок, восстановление недавно закрытых.
- **Стартовая страница (`StartPageView`)**: карточка активного Синка, быстрый набор (Избранное), счётчики HTTPS-защит и блокировок трекеров, недавние сайты.
- **Навигация (`BrowserToolbarView`)**: Назад / Вперёд (с долгим нажатием для списка истории), центральная кнопка расширения **Синк**, счётчик вкладок, полное меню.
- **HTTPS-First (`HTTPSUpgradePolicy`)**: автопереход `http:// → https://` с безопасным откатом при ошибке TLS на старых сайтах.
- **Загрузки (`DownloadManager`, `DownloadsView`)**: нативный `WKDownloadDelegate`, сохранение в `Documents/Downloads`, прогресс, отмена, системный Share Sheet.
- **Поиск на странице (`FindInPageBar`, `FindInPageScript.js`)**: подсветка совпадений, счётчик «N из M», переходы вперёд/назад.
- **Закладки, История, Настройки и 3-экранный Онбординг** полностью на русском языке.

### 2. Фоновый звук уровня Brave (`MediaBackgrounding/`)
- **`Info.plist`**: заявлен `UIBackgroundModes: audio` и все privacy-описания на русском; добавлен обязательный для App Store **`PrivacyInfo.xcprivacy`**.
- **`MediaBackgroundingScript.js`**: инжектируется через `WKUserScript(..., injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)` во **все фреймы**, включая cross-origin `<iframe>` (YouTube / `youtube-nocookie.com`):
  1. Подмена `Document.prototype.visibilityState` (`"visible"`) и `hidden` (`false`) + перехват `visibilitychange` / `pagehide` / `freeze` в capture-фазе.
  2. Защита от C++-паузы WebKit (`HTMLMediaElement.prototype.play/pause` + флаг `userHitPause`): если WebKit ставит видео на паузу в фоне без вызова `.pause()`, скрипт мгновенно возобновляет воспроизведение; реальная пауза пользователя (или с экрана блокировки) уважается.
  3. Защита Picture-in-Picture (`webkitpresentationmodechanged` capture-блок).
  4. Реакция на `scenePhase == .background` с отложенным дожимом (`250 мс` и `700 мс`, по мотивам Brave PR #40830).
- **`AudioSessionManager` + `NowPlayingBridge`**:
  - `AVAudioSession` в категории `.playback` (поддержка динамика, Bluetooth A2DP, AirPlay, обработка звонков и отключения наушников);
  - `MPNowPlayingInfoCenter` (название, артист, обложка, длительность, позиция) и `MPRemoteCommandCenter` (Play / Pause / Next / Prev / Seek на экране блокировки и AirPods).

### 3. Синк как встроенное расширение браузера (`SinkExtension/`)
- **Постоянный фоновый `WKWebView` Синка**: музыка продолжает играть, пока вы открываете любые другие вкладки в браузере.
- **Автоопределение ссылок в адресной строке (`MusicLinkDetector`)**: открываете трек/плейлист Spotify, Яндекс Музыки или YouTube в обычной вкладке → в адресной строке появляется кнопка **«+ В Синк»** для импорта в одно касание.
- **Панель расширения Синк (`SinkExtensionSheetView`)** из 4 вкладок:
  1. **Плеер** — нативный iOS-плеер (обложка + fallback на превью YouTube, плавная перемотка с реальной длительностью, sticky shuffle, повтор, интерактивный лист очереди, статус фонового звука и ошибки встраивания).
  2. **Медиатека** — нативный список плейлистов и треков с обложками, поиском и кнопкой «Перемешать».
  3. **Импорт** — импорт текущей вкладки или произвольной ссылки через встроенный локальный API Синка (`/api/import/url` + `/step`) с прогрессом и сохранением в SQLite.
  4. **Веб-Синк** — полный встроенный SPA с локального сервера `http://127.0.0.1:17821` (включая «Слова» через LRCLIB + локальный кэш SQLite, очередь и видео-док).
- **Сворачиваемый мини-плеер (`SinkMiniPlayerBar`)** поверх нижней панели браузера с обложкой и полосой прогресса.

### 4. Встроенный локальный сервер (`EmbeddedServer/`)
- **Чистый Swift + системные фреймворки iOS** (`Network.framework`, `SQLite3`, `CryptoKit`), ноль сторонних CocoaPods/SPM.
- При запуске поднимается `SinkEmbeddedServer` на `127.0.0.1:17821` (с авто-fallback на свободный порт и авто-перезапуском при возврате из фона).
- Отдаёт собранный SPA из бандла `SinkBrowser/EmbeddedServer/SinkWebApp/` и локальные маршруты `/api/health`, `/api/auth/*`, `/api/library/local`, `/api/library/server`, `/api/library/merge`, `/api/lyrics`, `/api/import/*`.
- Данные хранятся на устройстве в `Application Support/SinkBrowser/sink.sqlite3` (WAL-режим).
- Чтобы пересобрать веб-бандл после правок во фронтенде: `./ios-browser/scripts/bundle-web-app.sh`.

---

## Как установить на iPhone (Mac + Xcode)

> На Linux-сервере собрать `.ipa` невозможно (требуется macOS и Xcode). Проект `SinkBrowser.xcodeproj` полностью готов — открывается в Xcode без дополнительных генераторов.

### Вариант A — Установка на свой iPhone по кабелю (бесплатный Apple ID или Developer Account)
1. Склонируйте репозиторий и перейдите в ветку:
   ```bash
   git clone https://github.com/jdemchenko/sink.git
   cd sink
   git checkout cursor/ios-sink-browser-8efc
   ```
2. Откройте проект в **Xcode 15.4+ / Xcode 16** на Mac:
   ```bash
   open ios-browser/SinkBrowser.xcodeproj
   ```
3. Выберите проект **SinkBrowser** → таргет **SinkBrowser** → вкладка **Signing & Capabilities**:
   - включите **Automatically manage signing**;
   - в поле **Team** выберите ваш Apple ID (Personal Team или Apple Developer Team);
   - при конфликте Bundle Identifier измените `bot.grok.sink.browser` на свой уникальный (например, `ru.ivandemchenko.sinkbrowser`).
4. Подключите iPhone по кабелю (или выберите симулятор **iPhone 16 Pro**), нажмите **⌘R (Run)**.
5. При первом запуске с Personal Team откройте на iPhone: **Настройки → Основные → VPN и управление устройством → Доверять разработчику**.
   *(Бесплатный Personal Team требует переподписи раз в 7 дней; платный Apple Developer Program $99/год — 1 год и TestFlight.)*

### Вариант B — Установка через TestFlight (рекомендуется для постоянной работы без 7-дневного лимита)
1. В Xcode (с платным Apple Developer Team) выберите destination **Any iOS Device (arm64)**.
2. Нажмите **Product → Archive**.
3. В окне **Organizer** нажмите **Distribute App → TestFlight & App Store → Upload**.
4. В App Store Connect добавьте себя в **Internal Testing** — сборка станет доступна в приложении **TestFlight** на iPhone через 5–10 минут (Internal Testing не требует публичного App Review).

### При желании перегенерировать проект через XcodeGen
```bash
cd ios-browser
xcodegen generate
```

---

## Локальные проверки (работают и на Linux, и на macOS)

```bash
# Проверка структуры Xcode-проекта, Info.plist, PrivacyInfo, Assets и баланса Swift-файлов
python3 ios-browser/scripts/verify-project.py

# Автотесты реальных JS-скриптов (MediaBackgroundingScript, FindInPageScript, SinkBridgeScript) в Chromium
node ios-browser/scripts/verify-js-engines.mjs
```

---

## Честно о рисках App Store и YouTube ToS

Подробный разбор см. в документе `ios-browser-tos-and-install-ru.md` в проектном хранилище:
- **Для личной установки через Xcode или TestFlight Internal Testing** проект работает полностью и не проходит публичный App Store Review.
- **При публичной публикации в App Store** наличие встроенной функции фонового воспроизведения YouTube-видео создаёт высокий риск отказа по **App Store Review Guideline 5.2.3** (использование медиа вопреки условиям правообладателя) и жалобам со стороны YouTube по **YouTube API Terms of Service** (прецедент **Musi**, удалён в 2024, отказ суда 16 марта 2026).
- Статус **полноценного браузера** (как у Brave) снижает риск по сравнению с тонкой обёрткой над YouTube, но не снимает его полностью, если в скриншотах/описании App Store акцентировать «фоновый YouTube без Premium».
