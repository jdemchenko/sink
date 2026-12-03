import SwiftUI

struct DownloadsView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var downloadManager: DownloadManager

    init(coordinator: AppCoordinator) {
        self.coordinator = coordinator
        self.downloadManager = coordinator.downloadManager
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Загрузки")
                    .font(.system(size: 13.5, weight: .bold))
                Spacer()
                if !downloadManager.items.isEmpty {
                    Button("Очистить список") {
                        downloadManager.clearFinished()
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11.5))
                }
            }
            .padding(12)

            Divider()

            if downloadManager.items.isEmpty {
                ContentUnavailableView(
                    "Нет загрузок",
                    systemImage: "arrow.down.circle",
                    description: Text("Скачанные файлы сохраняются в папку «Загрузки».")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 8) {
                        ForEach(downloadManager.items) { item in
                            downloadRow(item)
                        }
                    }
                    .padding(10)
                }
            }
        }
        .frame(width: 360, height: 380)
    }

    private func downloadRow(_ item: DownloadItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: icon(for: item.state))
                    .foregroundStyle(color(for: item.state))
                Text(item.filename)
                    .font(.system(size: 12.5, weight: .semibold))
                    .lineLimit(1)
                Spacer()
                actionButtons(for: item)
            }

            switch item.state {
            case .downloading(let progress, let bytesWritten, let expectedBytes):
                ProgressView(value: progress)
                    .tint(SinkTheme.teal)
                Text(progressLabel(written: bytesWritten, expected: expectedBytes))
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
            case .completed:
                Text("Сохранено в «Загрузки»")
                    .font(.system(size: 10.5))
                    .foregroundStyle(SinkTheme.success)
            case .failed(let message):
                Text("Ошибка: \(message)")
                    .font(.system(size: 10.5))
                    .foregroundStyle(SinkTheme.danger)
            case .cancelled:
                Text("Отменено")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 9))
        .overlay(
            RoundedRectangle(cornerRadius: 9)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func actionButtons(for item: DownloadItem) -> some View {
        switch item.state {
        case .downloading:
            Button("Отмена") {
                downloadManager.cancel(item)
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))
        case .completed:
            HStack(spacing: 6) {
                Button {
                    downloadManager.revealInFinder(item)
                } label: {
                    Image(systemName: "folder")
                        .font(.system(size: 12))
                }
                .buttonStyle(.borderless)
                .help("Показать в Finder")

                Button {
                    downloadManager.openFile(item)
                } label: {
                    Image(systemName: "arrow.up.forward.app")
                        .font(.system(size: 12))
                }
                .buttonStyle(.borderless)
                .help("Открыть файл")
            }
        case .failed, .cancelled:
            Button {
                downloadManager.remove(item)
            } label: {
                Image(systemName: "trash")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.borderless)
        }
    }

    private func icon(for state: DownloadItem.State) -> String {
        switch state {
        case .downloading: return "arrow.down.circle.fill"
        case .completed: return "checkmark.circle.fill"
        case .failed: return "exclamationmark.triangle.fill"
        case .cancelled: return "xmark.circle"
        }
    }

    private func color(for state: DownloadItem.State) -> Color {
        switch state {
        case .downloading: return SinkTheme.teal
        case .completed: return SinkTheme.success
        case .failed: return SinkTheme.danger
        case .cancelled: return .secondary
        }
    }

    private func progressLabel(written: Int64, expected: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        let done = formatter.string(fromByteCount: written)
        if expected > 0 {
            let total = formatter.string(fromByteCount: expected)
            return "\(done) из \(total)"
        }
        return done
    }
}
