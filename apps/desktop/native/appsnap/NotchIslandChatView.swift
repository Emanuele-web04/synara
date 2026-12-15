import AppKit
import SwiftUI

// One chat, opened from the island with a right-click: its header, the live
// transcript, what the agent is waiting on, and a composer, inside the island.
// "Pop out" hands the chat to the app's own mini chat window. Shared pieces
// (glyphs, buttons, palette) live in NotchIslandView.swift.

@available(macOS 13.0, *)
struct NotchIslandChatView: View {
    @ObservedObject var model: NotchIslandModel

    var body: some View {
        VStack(spacing: 10) {
            NotchIslandChatHeader(model: model)
            if let chat = model.chat {
                NotchIslandTranscript(
                    chat: chat,
                    icons: model.icons,
                    labels: model.labels,
                    reduceMotion: model.reduceMotion
                )
                .id(chat.threadId)
                if let approval = chat.approval {
                    NotchIslandApprovalCard(
                        approval: approval,
                        labels: model.labels,
                        resolve: { model.onResolveApproval(approval.requestId, $0) }
                    )
                }
            } else {
                HStack(spacing: 7) {
                    NotchIslandSpinner(size: 12, reduceMotion: model.reduceMotion)
                    Text(model.labels.loadingChat)
                        .font(.system(size: 12))
                        .foregroundStyle(NotchIslandPalette.muted)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            NotchIslandComposer(model: model)
        }
    }
}

/// The chat's name and status, as its row shows them, with where to take it next.
@available(macOS 13.0, *)
private struct NotchIslandChatHeader: View {
    @ObservedObject var model: NotchIslandModel

    var body: some View {
        let row = model.chatRow
        let title = model.chat?.title ?? row?.title ?? ""
        let project = model.chat?.project ?? row?.project
        let state = model.chat?.state ?? row?.state
        HStack(alignment: .center, spacing: 9) {
            NotchIslandGlyph(icon: model.icon(provider: model.chat?.provider ?? row?.provider), size: 16)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(NotchIslandPalette.ink)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if let project {
                        Text(project)
                        if state != nil { Text("·") }
                    }
                    if let state {
                        Text(model.labels.status(state))
                            .foregroundStyle(NotchIslandPalette.status(state))
                    }
                }
                .font(.system(size: 12))
                .foregroundStyle(NotchIslandPalette.muted)
                .lineLimit(1)
            }
            Spacer(minLength: 8)
            Button(model.labels.popOut, action: model.onPopOutChat)
                .buttonStyle(NotchIslandSecondaryButtonStyle())
            Button(model.labels.openApp) {
                if let threadId = model.chatThreadId { model.onOpenThread(threadId) }
            }
            .buttonStyle(NotchIslandSecondaryButtonStyle())
        }
    }
}

/// Layout can move the bottom even when the reader hasn't scrolled.
struct NotchIslandTranscriptFollow {
    private var previous: CGRect?
    private var following = true

    mutating func viewportChanged(to height: CGFloat) -> Bool {
        guard let previous else { return false }
        return shouldScroll(content: previous, viewportHeight: height)
    }

    mutating func shouldScroll(content: CGRect, viewportHeight: CGFloat) -> Bool {
        guard viewportHeight > 0 else { return false }
        defer { previous = content }
        let atBottom = content.maxY <= viewportHeight + 1
        if let previous, content.minY != previous.minY {
            if content.minY > previous.minY && !atBottom {
                following = false
            } else if content.minY < previous.minY && atBottom {
                following = true
            }
        }
        return following && !atBottom
    }
}

/// The transcript, newest at the bottom, which it follows while lines arrive.
/// Rows follow the app's chat: a bubble for the user, plain text for the agent,
/// and one muted line with its glyph for each piece of work.
@available(macOS 13.0, *)
private struct NotchIslandTranscript: View {
    let chat: NotchIslandChat
    let icons: [String: NSImage]
    let labels: NotchIslandLabels
    let reduceMotion: Bool

    private static let bottom = "notch-island-chat-bottom"
    @State private var follow = NotchIslandTranscriptFollow()

    var body: some View {
        GeometryReader { viewport in
            transcript(viewportHeight: viewport.size.height)
        }
    }

    private func transcript(viewportHeight: CGFloat) -> some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(chat.items.enumerated()), id: \.element.id) { index, item in
                        NotchIslandChatItem(item: item, icon: item.icon.flatMap { icons[$0] })
                            .padding(.top, gap(above: index))
                    }
                    if chat.working {
                        NotchIslandWorkLine(text: labels.stateWorking) {
                            NotchIslandSpinner(size: 11, reduceMotion: reduceMotion)
                        }
                        .padding(.top, chat.items.last?.kind == .tool ? 0 : NotchIslandChatMetrics.rowGap)
                    }
                    // Also the room for the bottom fade, so the last line rests clear of it.
                    Color.clear.frame(height: NotchIslandChatMetrics.bottomFade).id(Self.bottom)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                // Room for the top fade, so the first line rests clear of it.
                .padding(.top, NotchIslandChatMetrics.topFade)
                .onGeometryChange(for: CGRect.self) { geometry in
                    geometry.frame(in: .named("notch-island-transcript"))
                } action: { frame in
                    if follow.shouldScroll(content: frame, viewportHeight: viewportHeight) {
                        proxy.scrollTo(Self.bottom, anchor: .bottom)
                    }
                }
            }
            .coordinateSpace(name: "notch-island-transcript")
            .onChange(of: viewportHeight) { height in
                if follow.viewportChanged(to: height) {
                    proxy.scrollTo(Self.bottom, anchor: .bottom)
                }
            }
            // Lines dissolve into the island at both edges instead of being cut.
            .mask(
                VStack(spacing: 0) {
                    LinearGradient(
                        stops: Self.fadeStops,
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: NotchIslandChatMetrics.topFade)
                    Color.black
                    LinearGradient(
                        stops: Self.fadeStops,
                        startPoint: .bottom,
                        endPoint: .top
                    )
                    .frame(height: NotchIslandChatMetrics.bottomFade)
                }
            )
        }
    }

    /// Eased rather than linear, so the edge has no visible start.
    private static let fadeStops: [Gradient.Stop] = [
        .init(color: .clear, location: 0),
        .init(color: .black.opacity(0.12), location: 0.3),
        .init(color: .black.opacity(0.55), location: 0.65),
        .init(color: .black, location: 1),
    ]

    /// Lines of work stack tightly, as the app's work log does; messages get air.
    private func gap(above index: Int) -> CGFloat {
        guard index > 0 else { return 0 }
        let item = chat.items[index]
        return item.kind == .tool && chat.items[index - 1].kind == .tool
            ? 0
            : NotchIslandChatMetrics.rowGap
    }
}

/// The app's chat measures at the island's size: `leading-6` work rows with a
/// `size-5` glyph box, and its message bubble.
private enum NotchIslandChatMetrics {
    static let topFade: CGFloat = 22
    static let bottomFade: CGFloat = 14
    static let rowGap: CGFloat = 12
    static let workRowHeight: CGFloat = 24
    static let workGlyphBox: CGFloat = 20
    static let workGlyph: CGFloat = 15
    static let bubbleRadius: CGFloat = 16
}

/// One line of work as the app's `TimelineWorkEntryRow` draws it: a muted glyph
/// and one truncated muted line.
@available(macOS 13.0, *)
private struct NotchIslandWorkLine<Glyph: View>: View {
    let text: String
    @ViewBuilder let glyph: () -> Glyph

    var body: some View {
        HStack(alignment: .center, spacing: 6) {
            glyph()
                .frame(
                    width: NotchIslandChatMetrics.workGlyphBox,
                    height: NotchIslandChatMetrics.workGlyphBox
                )
            Text(text)
                .font(.system(size: 13))
                .foregroundStyle(NotchIslandPalette.muted)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .frame(height: NotchIslandChatMetrics.workRowHeight)
    }
}

@available(macOS 13.0, *)
private struct NotchIslandChatItem: View {
    let item: NotchIslandChat.Item
    /// The glyph the app draws beside this line of work, when it sent one.
    let icon: NSImage?

    var body: some View {
        switch item.kind {
        case .user:
            HStack(spacing: 0) {
                Spacer(minLength: 56)
                Text(Self.markdown(item.text))
                    .font(.system(size: 13))
                    .foregroundStyle(NotchIslandPalette.ink)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(
                        RoundedRectangle(
                            cornerRadius: NotchIslandChatMetrics.bubbleRadius,
                            style: .continuous
                        )
                        .fill(Color.white.opacity(0.08))
                    )
            }
        case .assistant:
            Text(Self.markdown(item.text))
                .font(.system(size: 13))
                .foregroundStyle(NotchIslandPalette.ink)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        case .tool:
            NotchIslandWorkLine(text: item.text) {
                if let icon {
                    // Drawn as a mask so every glyph takes the row's muted ink.
                    Image(nsImage: icon)
                        .renderingMode(.template)
                        .resizable()
                        .interpolation(.high)
                        .aspectRatio(contentMode: .fit)
                        .foregroundStyle(NotchIslandPalette.muted)
                        .frame(
                            width: NotchIslandChatMetrics.workGlyph,
                            height: NotchIslandChatMetrics.workGlyph
                        )
                } else {
                    NotchIslandDot(color: NotchIslandPalette.muted.opacity(0.6), size: 5)
                }
            }
        }
    }

    /// Inline markdown with the text's own line breaks, styled as the app's
    /// chat: code in a monospaced chip, links in the accent. A message that
    /// does not parse is shown as written.
    private static func markdown(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        guard var parsed = try? AttributedString(markdown: text, options: options) else {
            return AttributedString(text)
        }
        for run in parsed.runs {
            if run.inlinePresentationIntent?.contains(.code) == true {
                parsed[run.range].font = .system(size: 12, design: .monospaced)
                parsed[run.range].backgroundColor = Color.white.opacity(0.09)
            }
            if run.link != nil {
                parsed[run.range].foregroundColor = NotchIslandPalette.brand
            }
        }
        return parsed
    }
}

/// What the agent wants to do, with the answer one click away.
@available(macOS 13.0, *)
private struct NotchIslandApprovalCard: View {
    let approval: NotchIslandChat.Approval
    let labels: NotchIslandLabels
    let resolve: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(approval.summary)
                .font(.system(size: 12))
                .foregroundStyle(NotchIslandPalette.muted)
                .lineLimit(2)
            if let detail = approval.detail {
                Text(detail)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(NotchIslandPalette.ink)
                    .lineLimit(4)
            }
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                Button(labels.deny) { resolve(false) }
                    .buttonStyle(NotchIslandSecondaryButtonStyle())
                Button(labels.allow) { resolve(true) }
                    .buttonStyle(NotchIslandPrimaryButtonStyle())
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(NotchIslandPalette.wash)
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(NotchIslandPalette.line)
                )
        )
    }
}

/// The app's small primary button: ink on the dark surface.
@available(macOS 13.0, *)
struct NotchIslandPrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(Color.black)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(NotchIslandPalette.ink.opacity(configuration.isPressed ? 0.8 : 1))
            )
    }
}

// Match the host's MAX_ISLAND_CHAT_TEXT_LENGTH, measured in UTF-16 code units.
func notchIslandCanSend(_ trimmedText: String) -> Bool {
    !trimmedText.isEmpty && trimmedText.utf16.count <= 20_000
}

/// One line that grows to a few; Return sends. While the agent works and the
/// field is empty, the button stops the turn instead.
@available(macOS 13.0, *)
private struct NotchIslandComposer: View {
    @ObservedObject var model: NotchIslandModel
    @State private var draft = ""
    @FocusState private var focused: Bool

    var body: some View {
        let working = model.chat?.working ?? false
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let stops = working && text.isEmpty
        let disabled = !stops && !notchIslandCanSend(text)
        HStack(alignment: .bottom, spacing: 6) {
            TextField(working ? model.labels.steer : model.labels.reply, text: $draft, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.system(size: 13))
                .foregroundStyle(NotchIslandPalette.ink)
                .lineLimit(1 ... 4)
                .focused($focused)
                .onSubmit(send)
                .padding(.vertical, 5)
            Button(action: stops ? model.onStopChat : send) {
                Image(systemName: stops ? "stop.fill" : "arrow.up")
                    .font(.system(size: stops ? 9 : 11, weight: .bold))
                    .foregroundStyle(disabled ? NotchIslandPalette.muted : Color.black)
                    .frame(width: 26, height: 26)
                    .background(
                        Circle().fill(
                            disabled ? Color.white.opacity(0.1) : NotchIslandPalette.ink
                        )
                    )
            }
            .buttonStyle(NotchIslandPressStyle())
            .disabled(disabled)
            .accessibilityLabel(stops ? model.labels.stop : model.labels.send)
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Color.white.opacity(0.06))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(NotchIslandPalette.line)
                )
        )
        .onAppear { focused = true }
        // A different chat starts from an empty field.
        .onChange(of: model.chatThreadId) { _ in draft = "" }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard notchIslandCanSend(text) else { return }
        model.onSendChat(text)
        draft = ""
    }
}
