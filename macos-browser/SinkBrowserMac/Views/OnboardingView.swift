import SwiftUI

struct OnboardingView: View {
    @ObservedObject var coordinator: AppCoordinator
    @Environment(\.dismiss) private var dismiss
    @State private var step: Int = 0

    private let slides: [(icon: String, title: String, subtitle: String, bullets: [String])] = [
        (
            "waveform.circle.fill",
            "Фоновое аудио на macOS без пауз",
            "Смотрите и слушайте YouTube, подкасты и веб-плееры в соседних вкладках, при скрытом окне или переключении Space.",
            [
                "Защита от App Nap macOS во время воспроизведения",
                "Инъекция MediaBackgrounding во все фреймы (.atDocumentStart)",
                "Нативные горячие клавиши, вкладки и приватный режим"
            ]
        ),
        (
            "music.note.house.fill",
            "Встроенное расширение Синк — 100% локально",
            "Внутри приложения работает встроенный Swift HTTP-сервер (127.0.0.1) и локальная база SQLite без внешних облаков.",
            [
                "Импорт треков и плейлистов из Spotify, Яндекс Музыки и YouTube",
                "Кнопка «+ В Синк» прямо в адресной строке при открытии музыкальных ссылок",
                "Кэш текстов песен (LRCLIB) и вход в YouTube для треков 18+"
            ]
        ),
        (
            "lock.shield.fill",
            "Приватность и скорость из коробки",
            "HTTPS-First с автоматическим откатом, нативный блокировщик рекламы WKContentRuleList и быстрая навигация с клавиатуры.",
            [
                "Блокировка трекеров, рекламных скриптов и всплывающих окон",
                "Приватные вкладки в изолированном WKWebsiteDataStore.nonPersistent()",
                "Поиск на странице (⌘F), закладки (⌘D) и загрузки в Finder (⌘⌥L)"
            ]
        ),
    ]

    var body: some View {
        let slide = slides[step]
        VStack(spacing: 20) {
            HStack {
                SinkWaveGlyph(size: 28)
                Text("Синк Браузер для Mac")
                    .font(.headline)
                Spacer()
                Text("Шаг \(step + 1) из \(slides.count)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Spacer(minLength: 4)

            Image(systemName: slide.icon)
                .font(.system(size: 52))
                .foregroundStyle(SinkTheme.teal)

            Text(slide.title)
                .font(.title2.bold())
                .multilineTextAlignment(.center)

            Text(slide.subtitle)
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 420)

            VStack(alignment: .leading, spacing: 8) {
                ForEach(slide.bullets, id: \.self) { bullet in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(SinkTheme.teal)
                            .font(.system(size: 13))
                            .padding(.top, 2)
                        Text(bullet)
                            .font(.system(size: 12.5))
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 12))

            Spacer(minLength: 4)

            HStack {
                if step > 0 {
                    Button("Назад") {
                        step -= 1
                    }
                    .buttonStyle(.bordered)
                } else {
                    Button("Пропустить") {
                        finish()
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(.secondary)
                }

                Spacer()

                if step < slides.count - 1 {
                    Button("Далее") {
                        step += 1
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                } else {
                    Button("Начать работу") {
                        finish()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(SinkTheme.teal)
                    .keyboardShortcut(.defaultAction)
                }
            }
        }
        .padding(24)
        .frame(width: 520, height: 470)
    }

    private func finish() {
        coordinator.settings.hasCompletedOnboarding = true
        coordinator.isOnboardingPresented = false
        dismiss()
    }
}
