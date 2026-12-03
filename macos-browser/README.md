# Синк Браузер для macOS (`macos-browser/`)

Отдельное нативное приложение для **macOS 14+ (Sonoma)** на **SwiftUI + AppKit + WKWebView + Network + SQLite3 + CryptoKit** (собственный Xcode-проект `SinkBrowserMac.xcodeproj`, **не** Mac Catalyst и **не** сборка iOS-таргета).

Переносит все ключевые принципы и движки `ios-browser/` в нативный десктопный интерфейс macOS — без модификации `ios-browser/` и без внешних облачных серверов.

---

## Быстрый запуск из корня репозитория (на Mac с Xcode 15.4+)

```bash
git clone https://github.com/jdemchenko/sink.git
cd sink
git checkout cursor/macos-browser-app-6521

# 1. Открыть нативный macOS-проект в Xcode и нажать ⌘R (Run)
open macos-browser/SinkBrowserMac.xcodeproj
```

### Сборка и запуск тестов через `xcodebuild` (из корня репозитория)

```bash
# Сборка Debug-версии (без требования Developer ID подписи для локальной проверки)
xcodebuild \
  -project macos-browser/SinkBrowserMac.xcodeproj \
  -scheme SinkBrowserMac \
  -configuration Debug \
  -destination 'platform=macOS' \
  build

# Запуск unit-тестов (HTTPSUpgradePolicyTests, MusicLinkDetectorTests)
xcodebuild \
  -project macos-browser/SinkBrowserMac.xcodeproj \
  -scheme SinkBrowserMac \
  -configuration Debug \
  -destination 'platform=macOS' \
  test
```

### Пересборка встроенного веб-приложения Синк (опционально, при изменениях в `src/`)

```bash
# Требует Node.js + npm install в корне репозитория
bash macos-browser/scripts/bundle-web-app.sh
```

> В репозитории уже лежит свежая сборка `macos-browser/SinkBrowserMac/EmbeddedServer/SinkWebApp/`, поэтому для запуска из Xcode выполнять `npm run build` не обязательно.

### Регенерация `.xcodeproj` через XcodeGen (опционально)

```bash
cd macos-browser && xcodegen generate
```

---

## Что реализовано (паритет с `ios-browser/` + нативные адаптации macOS)

| Подсистема | `ios-browser/` (iOS 16+) | `macos-browser/` (macOS 14+ Native) |
|---|---|---|
| **Встроенный локальный сервер Синк** | `SinkEmbeddedServer` (`127.0.0.1:17821`) + `SinkWebApp` SPA + 0 облачных зависимостей | **100% паритет** (`Network.NWListener`, локальный SPA, те же `/api/*` роуты) |
| **Локальная база SQLite** | `Application Support/SinkBrowser/sink.sqlite3` | **100% паритет** (`~/Library/Application Support/SinkBrowserMac/sink.sqlite3`) |
| **Импорт, парсеры и тексты** | Spotify / Яндекс Музыка / YouTube + прогрессивный импорт по 8 треков + LRCLIB | **100% паритет** (`SinkURLParser`, `SinkSourceFetchers`, `SinkImportEngine`, `SinkLyricsService`) |
| **Встроенное расширение Синк** | Постоянный скрытый `WKWebView` на `127.0.0.1`, `SinkBridgeScript.js`, кнопка `+ В Синк`, 18+ YouTube вход | **100% паритет + десктопный UX**: выдвижная правая панель (`⌘⇧M`), мини-плеер внизу, вход в YouTube 18+ на `www.youtube.com` |
| **Фоновое аудио (Brave-движок)** | `MediaBackgroundingScript.js` (все фреймы `.atDocumentStart`) + `AVAudioSession` + `UIBackgroundTask` | **`MediaBackgroundingScript.js` (100% общий)** + **`MacBackgroundActivityManager`** (`ProcessInfo.beginActivity` отключает App Nap macOS вместо `AVAudioSession`/`UIBackgroundTask`) + хуки `NSApplication`/`NSWorkspace` (hide/resign/sleep/wake) |
| **Защита и приватность** | HTTPS-First + авто-откат TLS, `WKContentRuleList` + `AdBlockerScript.js`, блокировка popup, приватные вкладки (`nonPersistent`) | **100% паритет** + поповер безопасности у иконки замка |
| **Интерфейс браузера** | Нижний тулбар + сетка вкладок + листы | **Нативный десктоп macOS**: верхняя панель вкладок (Обычные/Приватные, закрепление, дублирование, недавно закрытые `⌘⇧T`), десктопный омнибар с автодополнением (`⌘L`), поиск на странице (`⌘F`), масштаб (`⌘+`/`⌘-`/`⌘0`), загрузки в `~/Downloads` с «Показать в Finder», окно «Настройки» (`⌘,`), полное меню macOS и шорткаты |

### Платформенные отличия и честные ограничения

- **Нет `AVAudioSession` / `UIBackgroundModes`**: на macOS системного `AVAudioSession` не существует — вместо этого используется `MacBackgroundActivityManager` (`ProcessInfo.processInfo.beginActivity` с `.userInitiatedAllowingIdleSystemSleep` и `.latencyCritical`), чтобы macOS App Nap не замораживал фоновые вкладки и локальный сервер Синк.
- **Нет системного Now Playing over-ride**: как и в `ios-browser/`, `NowPlayingBridge` собирает телеметрию `sinkMediaBridge` для индикаторов вкладок и не конфликтует с нативным управлением медиаклавишами WebKit на macOS.
- **Сборка и тестирование в облачной Linux-среде**: данная ветка подготовлена на облачной Linux-машине без `xcodebuild`/`swiftc`. Все Swift-файлы, `.pbxproj`, `.plist`, entitlements, `Assets.xcassets`, `SinkWebApp`, правила `WKContentRuleList` и все 4 JS-движка проверены статически (`python3 macos-browser/scripts/verify-project.py` и `node --check`), однако **первая компиляция в Xcode на macOS и ручная проверка UI/аудио должны быть выполнены на Mac**.

---

## Горячие клавиши macOS

- `⌘T` / `⌘⇧N` — Новая вкладка / Новая приватная вкладка
- `⌘W` / `⌘⇧T` — Закрыть вкладку / Вернуть последнюю закрытую
- `⌘L` — Фокус в адресную строку
- `⌘[` / `⌘]` / `⌘R` — Назад / Вперёд / Обновить
- `⌘F` — Поиск на странице
- `⌘+` / `⌘-` / `⌘0` — Масштаб страницы
- `⌘D` / `⌘⇧B` — Добавить в закладки / Закладки и история
- `⌘⌥L` — Загрузки
- `⌘⇧M` — Открыть / скрыть панель Синк
- `⌘⇧S` — Импортировать текущую ссылку в Синк
- `⌥⌘Space` / `⌥⌘←` / `⌥⌘→` — Пауза/плей, предыдущий и следующий трек Синк
- `⌘1`…`⌘9`, `⌃⇥` / `⌃⇧⇥` — Переключение вкладок
- `⌘,` — Настройки

---

## Заметка о распространении и YouTube ToS

- **Личная сборка из Xcode / прямое распространение на macOS (не через Mac App Store, например нотаризированный `.dmg`)**: приложение полностью автономно (локальный сервер `127.0.0.1` + SQLite, App Sandbox выключен в `SinkBrowserMac.entitlements` для беспроблемного доступа к локальному сокету и папке «Загрузки») и не зависит от ограничений App Store Review.
- **Публикация в Mac App Store**: как и для iOS-версии, нужно учитывать Apple Guideline 5.2.3 и YouTube ToS (не рекламировать приложение как «бесплатный фоновый плеер YouTube» и при необходимости включить App Sandbox с `com.apple.security.network.client`, `com.apple.security.network.server` и `com.apple.security.files.downloads.read-write`).

---

## Проверка целостности проекта (Linux и macOS)

```bash
python3 macos-browser/scripts/verify-project.py
```
