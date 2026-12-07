import SwiftUI
import WebKit

struct FindInPageBar: View {
    let webView: WKWebView
    let mediaEngine: MediaBackgroundingEngine
    @Binding var isPresented: Bool

    @FocusState private var isFocused: Bool
    @State private var query: String = ""
    @State private var matchCount: Int = 0
    @State private var activeMatch: Int = 0

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)

            TextField("Найти на странице…", text: $query)
                .textFieldStyle(.plain)
                .font(.system(size: 13))
                .frame(width: 190)
                .focused($isFocused)
                .onChange(of: query) { _, newValue in
                    runSearch(newValue)
                }
                .onSubmit {
                    findNext()
                }

            if !query.isEmpty {
                Text(matchCount > 0 ? "\(activeMatch) из \(matchCount)" : "0")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, alignment: .trailing)
            }

            Divider()
                .frame(height: 16)

            Button {
                findPrevious()
            } label: {
                Image(systemName: "chevron.up")
                    .font(.system(size: 11, weight: .semibold))
            }
            .buttonStyle(.borderless)
            .disabled(matchCount == 0)

            Button {
                findNext()
            } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
            }
            .buttonStyle(.borderless)
            .disabled(matchCount == 0)

            Button {
                close()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
            }
            .buttonStyle(.borderless)
            .keyboardShortcut(.escape, modifiers: [])
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(SinkTheme.borderSubtle, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.16), radius: 10, y: 4)
        .onAppear {
            isFocused = true
        }
        .onDisappear {
            mediaEngine.clearFind(in: webView)
        }
    }

    private func runSearch(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            mediaEngine.clearFind(in: webView)
            matchCount = 0
            activeMatch = 0
            return
        }
        Task {
            let res = await mediaEngine.findInPage(query: trimmed, in: webView)
            matchCount = res.count
            activeMatch = res.active
        }
    }

    private func findNext() {
        Task {
            let res = await mediaEngine.findNext(in: webView)
            matchCount = res.count
            activeMatch = res.active
        }
    }

    private func findPrevious() {
        Task {
            let res = await mediaEngine.findPrevious(in: webView)
            matchCount = res.count
            activeMatch = res.active
        }
    }

    private func close() {
        mediaEngine.clearFind(in: webView)
        isPresented = false
    }
}
