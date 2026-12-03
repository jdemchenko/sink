import SwiftUI
import UIKit

struct SinkImportTabView: View {
    @ObservedObject var sink: SinkExtensionController
    let currentTabMusicLink: DetectedMusicLink?

    @State private var urlInput: String = ""
    @State private var playlistName: String = ""
    @State private var clipboardHint: String?

    private func triggerImport() {
        let trimmed = urlInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !sink.isImporting else { return }
        clipboardHint = nil
        Task {
            await sink.importURL(trimmed, customPlaylistName: playlistName)
        }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                if let detected = currentTabMusicLink {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 8) {
                            Image(systemName: detected.platform.badgeIcon)
                                .foregroundStyle(SinkTheme.tealSoft)
                            Text("Найдена ссылка в активной вкладке")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(.white)
                        }

                        Text("\(detected.kindLabel): \(detected.url.absoluteString)")
                            .font(.caption)
                            .foregroundStyle(.white.opacity(0.78))
                            .lineLimit(2)

                        Button {
                            Task {
                                await sink.importURL(detected.url.absoluteString)
                            }
                        } label: {
                            Label("Импортировать эту вкладку в Синк", systemImage: "arrow.down.circle.fill")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 10)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(SinkTheme.tealBright)
                        .disabled(sink.isImporting)
                    }
                    .padding(16)
                    .background(SinkTheme.brandGradient, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                }

                // Manual URL import card
                VStack(alignment: .leading, spacing: 12) {
                    Text("Импорт по ссылке")
                        .font(.headline)

                    Text("Вставьте публичную ссылку на плейлист, альбом или трек из Spotify, Яндекс Музыки или YouTube.")
                        .font(.caption)
                        .foregroundStyle(.secondary)

                    HStack(spacing: 8) {
                        TextField("https://open.spotify.com/playlist/...", text: $urlInput)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .submitLabel(.go)
                            .onSubmit {
                                triggerImport()
                            }

                        if !urlInput.isEmpty {
                            Button {
                                urlInput = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(12)
                    .background(SinkTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                    TextField("Название плейлиста (необязательно)", text: $playlistName)
                        .submitLabel(.go)
                        .onSubmit {
                            triggerImport()
                        }
                        .padding(12)
                        .background(SinkTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                    if let clipboardHint {
                        Text(clipboardHint)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }

                    HStack(spacing: 10) {
                        Button {
                            if let pasted = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
                               !pasted.isEmpty {
                                urlInput = pasted
                                clipboardHint = nil
                            } else {
                                clipboardHint = "Буфер обмена пуст"
                            }
                        } label: {
                            Label("Вставить", systemImage: "doc.on.clipboard")
                                .font(.subheadline.weight(.medium))
                        }
                        .buttonStyle(.bordered)

                        Button {
                            triggerImport()
                        } label: {
                            if sink.isImporting {
                                ProgressView()
                                    .frame(maxWidth: .infinity)
                            } else {
                                Text("Импортировать")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity)
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(SinkTheme.teal)
                        .disabled(sink.isImporting || urlInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .padding(16)
                .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 18, style: .continuous))

                if let err = sink.importError {
                    HStack(spacing: 10) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .foregroundStyle(SinkTheme.danger)
                        Text(err)
                            .font(.caption)
                            .foregroundStyle(.primary)
                        Spacer()
                    }
                    .padding(12)
                    .background(SinkTheme.danger.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                if let job = sink.activeImportJob {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text(job.playlistName.isEmpty ? "Импорт" : job.playlistName)
                                .font(.subheadline.weight(.bold))
                            Spacer()
                            Text("\(job.processed) / \(max(job.total, job.processed))")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }

                        ProgressView(value: job.progress)
                            .tint(SinkTheme.tealBright)

                        Text(job.message)
                            .font(.caption)
                            .foregroundStyle(.secondary)

                        if job.status == "succeeded" {
                            Button {
                                sink.selectedTab = .library
                            } label: {
                                Label("Открыть в Медиатеке (\(job.matched) треков)", systemImage: "music.note.list")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(SinkTheme.teal)
                        }
                    }
                    .padding(16)
                    .background(SinkTheme.surfaceCard, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                }
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: sink.activeImportJob?.status) { status in
            if status == "succeeded" {
                urlInput = ""
                playlistName = ""
            }
        }
    }
}
