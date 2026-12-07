import SwiftUI

struct OnboardingView: View {
    let onComplete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var page = 0

    private func finishOnboarding() {
        onComplete()
        dismiss()
    }

    private struct Slide: Identifiable {
        let id: Int
        let icon: String
        let badge: String
        let title: String
        let description: String
        let bullets: [String]
    }

    private let slides: [Slide] = [
        Slide(
            id: 0,
            icon: "safari.fill",
            badge: "Полноценный браузер",
            title: "Веб без лишнего — со встроенным Синком",
            description: "Синк Браузер — это быстрый iOS-браузер на WebKit с вкладками, приватным режимом, загрузками и поиском по странице.",
            bullets: [
                "Вкладки + Инкогнито с отдельным хранилищем",
                "HTTPS-First и нативная блокировка трекеров",
                "Загрузка файлов, поиск на странице и закладки"
            ]
        ),
        Slide(
            id: 1,
            icon: "lock.shield.fill",
            badge: "Фоновый звук уровня Brave",
            title: "Музыка не гаснет при блокировке экрана",
            description: "Браузер использует UIBackgroundModes: audio и инъекцию защиты во все фреймы, чтобы аудио и YouTube продолжали играть в фоне.",
            bullets: [
                "Защита visibilityState во всех фреймах",
                "Предотвращение автопаузы WebKit в фоне",
                "Управление с экрана блокировки и AirPods"
            ]
        ),
        Slide(
            id: 2,
            icon: "waveform.badge.plus",
            badge: "Расширение Синк",
            title: "Импорт плейлистов прямо из адресной строки",
            description: "Откройте Spotify, Яндекс Музыку или YouTube в любой вкладке — нажмите «+ В Синк», и музыка останется в вашем плеере.",
            bullets: [
                "Мини-плеер поверх любых сайтов",
                "Отдельная фоновая вкладка Синка не сбивается",
                "Полный доступ к медиатеке и Telegram-входу"
            ]
        )
    ]

    var body: some View {
        ZStack {
            SinkTheme.brandGradient.ignoresSafeArea()

            VStack(spacing: 0) {
                HStack {
                    HStack(spacing: 8) {
                        SinkWaveGlyph(size: 22, color: SinkTheme.tealSoft)
                        Text("Синк Браузер")
                            .font(.headline.weight(.bold))
                            .foregroundStyle(.white)
                    }
                    Spacer()
                    Button("Пропустить") {
                        finishOnboarding()
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white.opacity(0.75))
                }
                .padding(.horizontal, 22)
                .padding(.top, 16)

                TabView(selection: $page) {
                    ForEach(slides) { slide in
                        VStack(spacing: 22) {
                            Spacer(minLength: 10)

                            ZStack {
                                Circle()
                                    .fill(SinkTheme.tealBright.opacity(0.18))
                                    .frame(width: 112, height: 112)
                                Circle()
                                    .strokeBorder(SinkTheme.tealSoft.opacity(0.45), lineWidth: 1.5)
                                    .frame(width: 112, height: 112)
                                Image(systemName: slide.icon)
                                    .font(.system(size: 46, weight: .semibold))
                                    .foregroundStyle(SinkTheme.tealSoft)
                            }

                            Text(slide.badge.uppercased())
                                .font(.caption2.weight(.bold))
                                .tracking(1.1)
                                .foregroundStyle(SinkTheme.ink)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 5)
                                .background(SinkTheme.tealSoft, in: Capsule())

                            Text(slide.title)
                                .font(.title2.weight(.bold))
                                .foregroundStyle(.white)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 24)

                            Text(slide.description)
                                .font(.subheadline)
                                .foregroundStyle(.white.opacity(0.78))
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 28)

                            VStack(alignment: .leading, spacing: 10) {
                                ForEach(slide.bullets, id: \.self) { bullet in
                                    HStack(alignment: .top, spacing: 10) {
                                        Image(systemName: "checkmark.circle.fill")
                                            .font(.subheadline)
                                            .foregroundStyle(SinkTheme.tealSoft)
                                        Text(bullet)
                                            .font(.subheadline)
                                            .foregroundStyle(.white.opacity(0.92))
                                    }
                                }
                            }
                            .padding(16)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                            .padding(.horizontal, 24)

                            Spacer(minLength: 16)
                        }
                        .tag(slide.id)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .always))

                Button {
                    if page < slides.count - 1 {
                        withAnimation { page += 1 }
                    } else {
                        finishOnboarding()
                    }
                } label: {
                    Text(page < slides.count - 1 ? "Далее" : "Начать работу")
                        .font(.headline.weight(.bold))
                        .foregroundStyle(SinkTheme.ink)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(SinkTheme.tealSoft, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 28)
            }
        }
    }
}
