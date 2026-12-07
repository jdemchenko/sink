import SwiftUI

struct DownloadsView: View {
    @ObservedObject var downloadManager: DownloadManager
    @Environment(\.dismiss) private var dismiss

    @State private var shareFileURL: URL?

    var body: some View {
        NavigationStack {
            List {
                if downloadManager.items.isEmpty {
                    VStack(spacing: 12) {
                        Image(systemName: "arrow.down.circle")
                            .font(.largeTitle)
                            .foregroundStyle(SinkTheme.tealBright)
                        Text("Загрузок пока нет")
                            .font(.headline)
                        Text("Скачанные в браузере файлы появятся здесь. Их можно открыть или отправить через системное меню «Поделиться».")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
                } else {
                    ForEach(downloadManager.items) { item in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Image(systemName: icon(for: item.state))
                                    .foregroundStyle(color(for: item.state))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.filename)
                                        .font(.subheadline.weight(.semibold))
                                        .lineLimit(1)
                                    Text("\(statusLabel(for: item)) · \(item.formattedSize)")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()

                                if item.state == .downloading {
                                    Button {
                                        downloadManager.cancel(item)
                                    } label: {
                                        Image(systemName: "xmark.circle.fill")
                                            .foregroundStyle(.secondary)
                                    }
                                } else if item.state == .completed, let fileURL = item.localURL {
                                    Button {
                                        shareFileURL = fileURL
                                    } label: {
                                        Image(systemName: "square.and.arrow.up")
                                            .foregroundStyle(SinkTheme.teal)
                                    }
                                }
                            }

                            if item.state == .downloading {
                                ProgressView(value: item.progress)
                                    .tint(SinkTheme.tealBright)
                            }
                        }
                        .padding(.vertical, 4)
                        .swipeActions(edge: .trailing) {
                            Button(role: .destructive) {
                                downloadManager.delete(item)
                            } label: {
                                Label("Удалить", systemImage: "trash")
                            }
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Загрузки")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                }
            }
            .sheet(
                isPresented: Binding(
                    get: { shareFileURL != nil },
                    set: { if !$0 { shareFileURL = nil } }
                )
            ) {
                if let shareFileURL {
                    ShareSheet(items: [shareFileURL])
                }
            }
        }
    }

    private func icon(for state: DownloadItem.State) -> String {
        switch state {
        case .downloading: return "arrow.down.circle.fill"
        case .completed: return "checkmark.circle.fill"
        case .failed: return "exclamationmark.triangle.fill"
        case .cancelled: return "slash.circle"
        }
    }

    private func color(for state: DownloadItem.State) -> Color {
        switch state {
        case .downloading: return SinkTheme.skyGlow
        case .completed: return SinkTheme.tealBright
        case .failed: return SinkTheme.danger
        case .cancelled: return .secondary
        }
    }

    private func statusLabel(for item: DownloadItem) -> String {
        switch item.state {
        case .downloading: return "Загрузка \(Int(item.progress * 100))%"
        case .completed: return "Готово"
        case .failed: return item.errorMessage ?? "Ошибка"
        case .cancelled: return "Отменено"
        }
    }
}
