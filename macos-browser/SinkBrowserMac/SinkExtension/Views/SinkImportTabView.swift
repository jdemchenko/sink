import AppKit
import SwiftUI

struct SinkImportTabView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var sink: SinkExtensionController

    @State private var urlInput: String = ""

    private var detectedLink: DetectedMusicLink? {
        coordinator.tabManager.activeTab?.detectedMusicLink
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let detected = detectedLink {
                    detectedTabCard(detected)
                }

                manualImportCard

                if let job = sink.activeImportJob {
                    importProgressCard(job)
                }

                if let error = sink.importError, !error.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(SinkTheme.danger)
                        Text(error)
                            .font(.system(size: 12))
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SinkTheme.danger.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
                }

                supportedSourcesCard
            }
            .padding(14)
        }
    }

    private func detectedTabCard(_ detected: DetectedMusicLink) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: detected.platform.badgeIcon)
                    .foregroundStyle(SinkTheme.teal)
                    .font(.system(size: 16))
                VStack(alignment: .leading, spacing: 2) {
                    Text("Найдена ссылка в активной вкладке")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(SinkTheme.teal)
                    Text(detected.kindLabel)
                        .font(.system(size: 13.5, weight: .bold))
                }
                Spacer()
            }

            Text(detected.url.absoluteString)
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
                .lineLimit(2)

            Button {
                Task {
                    await sink.importURL(detected.url.absoluteString)
                }
            } label: {
                HStack {
                    Image(systemName: "plus.circle.fill")
                    Text("Импортировать в Синк")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(SinkTheme.teal)
            .disabled(sink.isImporting)
        }
        .padding(12)
        .background(SinkTheme.tealSoft, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(SinkTheme.teal.opacity(0.35), lineWidth: 1)
        )
    }

    private var manualImportCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Импорт по ссылке")
                .font(.system(size: 13.5, weight: .bold))

            Text("Вставьте ссылку на трек, альбом или плейлист Spotify, Яндекс Музыки или YouTube.")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)

            HStack(spacing: 6) {
                TextField("https://open.spotify.com/playlist/…", text: $urlInput)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit {
                        submitManualImport()
                    }

                Button {
                    if let pasted = NSPasteboard.general.string(forType: .string) {
                        urlInput = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
                    }
                } label: {
                    Image(systemName: "doc.on.clipboard")
                }
                .buttonStyle(.bordered)
                .help("Вставить из буфера обмена")
            }

            Button {
                submitManualImport()
            } label: {
                HStack {
                    if sink.isImporting {
                        ProgressView()
                            .controlSize(.small)
                    }
                    Text(sink.isImporting ? "Импортируем…" : "Импортировать")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(SinkTheme.teal)
            .disabled(urlInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || sink.isImporting)
        }
        .padding(12)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
    }

    private func importProgressCard(_ job: SinkImportJob) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(job.playlistName.isEmpty ? "Импорт плейлиста" : job.playlistName)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                Spacer()
                Text(statusLabel(job.status))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(statusColor(job.status))
            }

            ProgressView(value: job.progress)
                .tint(SinkTheme.teal)

            HStack {
                Text("Обработано: \(job.processed) из \(job.total) (найдено: \(job.matched))")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                Spacer()
                if job.status == "succeeded" || job.status == "done" {
                    Button("Открыть медиатеку") {
                        sink.selectedTab = .library
                    }
                    .buttonStyle(.link)
                    .font(.system(size: 11.5, weight: .semibold))
                }
            }
        }
        .padding(12)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
    }

    private var supportedSourcesCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Локальный движок на Mac")
                .font(.system(size: 12, weight: .semibold))
            Text("Импорт, сопоставление треков YouTube, поиск текстов LRCLIB и хранение медиатеки выполняются прямо на вашем компьютере в SQLite без облачных серверов.")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
            HStack(spacing: 12) {
                Label("Spotify", systemImage: "dot.radiowaves.left.and.right")
                Label("Яндекс Музыка", systemImage: "music.note")
                Label("YouTube", systemImage: "play.rectangle.fill")
            }
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(SinkTheme.teal)
        }
        .padding(12)
        .background(SinkTheme.surfaceCard.opacity(0.7), in: RoundedRectangle(cornerRadius: 12))
    }

    private func submitManualImport() {
        let trimmed = urlInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        Task {
            await sink.importURL(trimmed)
        }
    }

    private func statusLabel(_ status: String) -> String {
        switch status {
        case "succeeded", "done": return "Готово"
        case "failed": return "Ошибка"
        case "running": return "В процессе"
        default: return "В очереди"
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "succeeded", "done": return SinkTheme.success
        case "failed": return SinkTheme.danger
        default: return SinkTheme.teal
        }
    }
}
