import SwiftUI
import UIKit

struct NativeCanvasView: View {
    @StateObject private var model: CanvasModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var composerHeight: CGFloat = 52
    @State private var composing = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var verticalSize
    @State private var sheet: Panel?
    @State private var prompt = ""
    @State private var agentAssignment = AgentAssignment.automatic
    /// The connections a task may run on (`GET /api/agent-runners`).
    @State private var runners: AgentRunners?
    /// This phone's pick, sent with every task as the card's `runner`, as the web composer does.
    @State private var storedPick: RunnerPick? = RunnerPick.saved
    @State private var modelPickerOpen = false
    @State private var loadingModels = false
    @State private var modelError: String?
    @State private var contextReferences: [PromptContextReference] = []
    @State private var contextPickerOpen = false
    @State private var peoplePickerOpen = false
    /// The full-screen frame behind the canvas and the frame of the safe-area-bound content,
    /// in global coordinates; together they give the size of a system side rail.
    @State private var screenFrame = CGRect.zero
    @State private var contentFrame = CGRect.zero
    @State private var dismissedMention: String?
    @FocusState private var promptFocused: Bool
    @State private var sending = false
    /// The scope key the person dismissed with the chip's ×; a new selection brings the chip back.
    @State private var dismissedScope: String?
    @State private var actionBusy = false
    @State private var clipboardAvailable = CanvasClipboard.isAvailable
    @State private var copiedSelection = false
    private let initialName: String
    private let currentUser: TondoUser?
    private enum Panel: Identifiable {
        case frames, inspector, tasks, comments, pages
        case export(CanvasSelection)
        var id: String {
            switch self {
            case .frames: return "frames"
            case .inspector: return "inspector"
            case .tasks: return "tasks"
            case .comments: return "comments"
            case .pages: return "pages"
            case .export: return "export"
            }
        }
    }

    init(id: String, name: String, client: TondoClient, currentUser: TondoUser? = nil) {
        self.currentUser = currentUser
        self.initialName = name
        _model = StateObject(wrappedValue: CanvasModel(id: id, client: client, userID: currentUser?.id))
    }

    var body: some View {
        VStack(spacing: 0) {
            if let error = model.previewError {
                HStack {
                    Text(error).font(.footnote)
                    Spacer()
                    Button("Retry") { model.retryViews() }
                }.padding(12)
            }
            if let error = model.error ?? model.connectionError {
                HStack {
                    Text(error).font(.caption)
                    Spacer()
                    Button { if model.error != nil { model.error = nil } else { model.connectionError = nil } } label: { Image(systemName: "xmark") }.accessibilityLabel("Dismiss message")
                }.padding(12).background(Color.orange.opacity(0.12))
            }
            ZStack(alignment: .bottom) {
                VStack(spacing: 10) {
                    if peoplePickerOpen {
                        peoplePicker.transition(StudioMotion.panel(reduceMotion: reduceMotion))
                    } else if modelPickerOpen {
                        modelPicker.transition(StudioMotion.panel(reduceMotion: reduceMotion))
                    } else if showContextPicker {
                        contextPicker.transition(StudioMotion.panel(reduceMotion: reduceMotion))
                    } else if let frame = model.selected, !frame.editableDocument && !commentCardOpen && !composing {
                        Text(frame.unavailable ? "Preview unavailable" : (frame.hasPreview ? "Read-only preview" : "Loading preview…"))
                            .font(.caption).padding(8).background(.regularMaterial, in: Capsule())
                    }
                    if sideRailWidth > 0 && canvasToolsVisible && model.selected != nil && !commentCardOpen {
                        selectionDock
                    }
                    if composing || sideRailWidth > 0 {
                        if !pickerReplacesDraft {
                            composer.transition(StudioMotion.panel(reduceMotion: reduceMotion))
                        }
                    } else if !peoplePickerOpen {
                        canvasDock.transition(StudioMotion.panel(reduceMotion: reduceMotion))
                    }
                }
                .frame(maxWidth: 620).padding(12)
                // Animate the controls independently of the live canvas and its camera.
                .animation(StudioMotion.fade, value: composing)
                .animation(StudioMotion.fade, value: peoplePickerOpen)
                .animation(StudioMotion.fade, value: modelPickerOpen)
                .animation(StudioMotion.fade, value: showContextPicker)
                .opacity(sheet != nil && sideRailWidth == 0 ? 0 : 1)
                .animation(StudioMotion.fade, value: sheet != nil && sideRailWidth == 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .overlay {
                if showsStarter { frameStarter.padding(.bottom, 76) }
            }
            .overlay {
                CommentPopover(model: model, anchor: model.commentAnchor, trailingInset: 0)
            }
            .padding(.top, headerInset)
            .background(GeometryReader { proxy in
                Color.clear
                    .onAppear { contentFrame = proxy.frame(in: .global) }
                    .onChange(of: proxy.frame(in: .global)) { contentFrame = $0 }
            })
            .background {
                // Extend only the artwork behind the status bar and camera cutout.
                // Controls and the keyboard keep their normal safe areas.
                BlitzCanvasSurface(model: model, dockHeight: composerHeight)
                    .overlay {
                        // Above a landscape keyboard there's only room for the draft.
                        // Keep the live canvas mounted and shield it from stray touches.
                        if compactDraft { Color("CanvasPaper") }
                    }
                    .ignoresSafeArea(.container)
                    .background {
                        GeometryReader { proxy in
                            Color.clear
                                .onAppear { screenFrame = proxy.frame(in: .global) }
                                .onChange(of: proxy.frame(in: .global)) { screenFrame = $0 }
                        }.ignoresSafeArea()
                    }
            }
            .overlay(alignment: .top) {
                if showCanvasHeader { canvasHeader }
            }
            .overlay(alignment: .bottomTrailing) {
                if sideRailWidth > 0 && canvasToolsVisible {
                    // Extend into the rail horizontally. The composer and tools share the
                    // same bottom safe area, including while the keyboard is visible.
                    canvasToolRail.frame(width: max(sideRailWidth - 12, 0))
                        .padding(.trailing, 12)
                        .padding(.bottom, 12)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                        .ignoresSafeArea(.container, edges: .trailing)
                }
            }
            .overlay(alignment: .trailing) {
                if let panel = sidePanel {
                    // Hosted on its own so the panel's navigation title and toolbar (for its
                    // sheet form) do not reach the canvas's navigation bar.
                    SidePanelHost(content: panelContent(panel)
                        .environment(\.closeCanvasPanel, CloseCanvasPanel { sheet = nil }))
                        .id(panel.id)
                        .frame(width: sidePanelWidth)
                        .frame(maxHeight: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 34, style: .continuous))
                        .modifier(ComposerGlass(cornerRadius: 34))
                        .padding(.top, 4).padding(.bottom, 12).padding(.trailing, 4)
                        // Down to the screen's foot, like the rail. The top stays under the
                        // navigation bar: the bar takes every touch in its band, even see-through,
                        // so a header up there could not be tapped.
                        .ignoresSafeArea(.container, edges: .bottom)
                        .transition(.move(edge: .trailing).combined(with: .opacity))
                        .accessibilityIdentifier("canvas.sidePanel")
                }
            }
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: sidePanel?.id)
            .overlay(alignment: .top) {
                VStack(spacing: 6) {
                    // A live connection needs no badge; say so only while it is not.
                    if !model.connected && !compactDraft {
                        Label(model.connecting ? "Connecting…" : "Offline", systemImage: model.connecting ? "arrow.triangle.2.circlepath" : "wifi.slash")
                            .font(.caption).foregroundStyle(.secondary)
                            .padding(.horizontal, 10).padding(.vertical, 5)
                            .background(.regularMaterial, in: Capsule())
                            .accessibilityIdentifier("canvas.connectionStatus")
                    }
                    // Keep a single live status visible even with several agents at work.
                    // With a side rail they sit beside the canvas name instead.
                    if sideRailWidth == 0, !compactDraft, let agent = model.workingAgents.first {
                        Button {
                            if model.workingAgents.count > 1 || !model.goToWork(of: agent) { sheet = .tasks }
                        } label: {
                            WorkingAgentLabel(agent: agent, others: model.workingAgents.count - 1)
                                .padding(.horizontal, 14).frame(minHeight: 44).modifier(FloatingGlass())
                        }
                        .buttonStyle(StudioPressStyle())
                    }
                }
                .frame(maxWidth: 420)
                .padding(.horizontal, 64)
                .padding(.top, 12 + headerInset)
                .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: model.workingAgents)
            }
            .overlay(alignment: .topLeading) {
                // With a side rail the bar's title is hidden, and items placed in the bar are
                // moved into its overflow menu once the rail fills up (a collaborator's people
                // button is enough). The name and the first working agent are pills of our own,
                // as the canvas actions are a capsule of our own (`railActions`).
                if sideRailWidth > 0 && (sidePanel == nil || hasRoomBesidePanel) {
                    // The content already ends at the inner edge of the system rail.
                    HStack(alignment: .top, spacing: 8) {
                        // The agent gets a line of its own: beside a long canvas name its status had no room.
                        VStack(alignment: .leading, spacing: 8) {
                            Button { openPagePicker() } label: {
                                canvasTitle
                                    .font(.title3.weight(.semibold))
                                    .padding(.horizontal, 22).frame(height: 48)
                                    .modifier(FloatingGlass())
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(StudioPressStyle())
                            .layoutPriority(1)
                            .accessibilityLabel(canvasTitleAccessibilityLabel)
                            .accessibilityIdentifier("canvas.name")
                            if let agent = model.workingAgents.first {
                                // At most 420 pt wide, and as narrow as its status: the spacer takes
                                // the rest of the cap, so the glass never stretches past the words.
                                HStack(spacing: 0) {
                                    Button { if model.workingAgents.count > 1 || !model.goToWork(of: agent) { sheet = .tasks } } label: {
                                        WorkingAgentLabel(agent: agent, others: model.workingAgents.count - 1)
                                            .padding(.leading, 18).padding(.trailing, 20).frame(height: 40)
                                            .modifier(ComposerGlass(cornerRadius: 20))
                                            .contentShape(Capsule())
                                    }
                                    .buttonStyle(StudioPressStyle())
                                    .accessibilityIdentifier("canvas.workingAgent")
                                    Spacer(minLength: 0)
                                }
                                .frame(maxWidth: 420)
                                .transition(.move(edge: .top).combined(with: .opacity))
                            }
                        }
                        Spacer(minLength: 0)
                        if sidePanel == nil { railActions }
                    }
                    .padding(.leading, 16)
                    .padding(.trailing, sidePanel == nil ? 0 : sidePanelWidth + 4)
                    .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: model.workingAgents)
                }
            }
        }
        .background {
            BlitzCanvasPaper().ignoresSafeArea().allowsHitTesting(false)
        }
        .background(CanvasBackSwipeGuard())
        .accessibilityAction(.escape) {
            if sheet != nil { sheet = nil }
            else if showContextPicker || modelPickerOpen || peoplePickerOpen {
                closeContextPicker()
                modelPickerOpen = false
                peoplePickerOpen = false
            } else if promptFocused || composing {
                promptFocused = false
                composing = false
            } else { dismiss() }
        }
        .navigationTitle("")
        .toolbar(usesFloatingHeader ? .hidden : .automatic, for: .navigationBar)
        .toolbarBackground(.hidden, for: .navigationBar)
        // With a side rail, panels open beside the canvas instead of as sheets.
        .sheet(item: Binding(get: { sideRailWidth > 0 ? nil : sheet }, set: { sheet = $0 })) { panel in
            switch panel {
            case .pages:
                panelContent(panel)
                    .presentationDetents([.height(min(420, CGFloat(model.pages.count) * 62 + 162)), .large])
                    .presentationDragIndicator(.visible)
            case .frames, .tasks, .comments:
                panelContent(panel).presentationDetents([.medium, .large])
            default:
                panelContent(panel)
            }
        }
        .task { await loadModels() }
        .onAppear {
            clipboardAvailable = CanvasClipboard.isAvailable; if scenePhase == .active { model.start() }
            #if DEBUG
            switch UserDefaults.standard.string(forKey: "openPanel") {
            case "frames": DispatchQueue.main.asyncAfter(deadline: .now() + 2) { sheet = .frames }
            case "comments": DispatchQueue.main.asyncAfter(deadline: .now() + 2) { sheet = .comments }
            case "tasks": DispatchQueue.main.asyncAfter(deadline: .now() + 2) { sheet = .tasks }
            case "pages": DispatchQueue.main.asyncAfter(deadline: .now() + 2) { openPagePicker() }
            default: break
            }
            #endif
        }
        #if DEBUG
        // -openComment <id>: open that thread's card at its pin, as a tap on the pin does,
        // once it has loaded (for at most 30 s; leaving the canvas cancels the wait).
        .task {
            guard let id = UserDefaults.standard.string(forKey: "openComment") else { return }
            for _ in 0..<150 where !model.comments.contains(where: { $0.id == id }) {
                try? await Task.sleep(nanoseconds: 200_000_000)
                if Task.isCancelled { return }
            }
            guard model.comments.contains(where: { $0.id == id }) else { return }
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if !Task.isCancelled { model.focusedCommentID = id }
        }
        #endif
        .onDisappear { model.stop() }
        .onChange(of: scenePhase) { phase in if phase == .active { clipboardAvailable = CanvasClipboard.isAvailable; model.start() } else if phase == .background { model.stop() } }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
            clipboardAvailable = CanvasClipboard.isAvailable
            copiedSelection = false
        }
        .onChange(of: model.promptScope?.key) { _ in copiedSelection = false }
        .onChange(of: sheet?.id) { panel in
            if panel != nil { promptFocused = false }
        }
        .onChange(of: model.deleted) { deleted in if deleted { dismiss() } }
        .onChange(of: verticalSize == .compact && promptFocused && showContextPicker) { needsRoom in
            // A typed @ needs the same room as opening Mention from the button.
            if needsRoom { contextPickerOpen = true; promptFocused = false }
        }
        // A picker and a comment card share the space above the composer.
        .onChange(of: peoplePickerOpen || modelPickerOpen || showContextPicker) { open in
            if open { model.focusedCommentID = nil; model.commentDraft = nil }
        }
        .onChange(of: promptFocused) { focused in
            if focused {
                peoplePickerOpen = false
            }
        }
        .onChange(of: model.presences.isEmpty) { empty in if empty { peoplePickerOpen = false } }
        // Editing can be disabled while Frame properties is open (from another window): close it.
        .onChange(of: model.editingDisabled) { locked in if locked && sheet?.id == "inspector" { sheet = nil } }
        .onChange(of: model.activePageID) { _ in
            dismissedScope = nil
            if sheet?.id == "inspector" || sheet?.id == "export" { sheet = nil }
        }
    }

    private var commentCardOpen: Bool {
        model.commentDraft != nil || model.focusedCommentID.map { id in model.comments.contains { $0.id == id } } == true
    }

    private var canSend: Bool {
        !sending && model.canPrompt && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var hasComposerContext: Bool {
        promptScope != nil || !contextReferences.isEmpty || agentAssignment != .automatic
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            if hasComposerContext {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if case .specialist(let agent) = agentAssignment {
                            ComposerContextChip(label: agent.name, symbol: agent.symbol) {
                                agentAssignment = .automatic
                            }
                        }
                        if let scope = promptScope {
                            ComposerContextChip(label: scope.label, symbol: scope.isElement ? "scope" : "rectangle") {
                                dismissedScope = scope.key
                            }
                        }
                        ForEach(contextReferences) { reference in
                            ComposerContextChip(label: reference.name, symbol: reference.symbol) {
                                contextReferences.removeAll { $0.id == reference.id }
                            }
                        }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 16).padding(.bottom, 8)
            }
            TextField(promptPlaceholder, text: $prompt,
                      prompt: Text(promptPlaceholder).foregroundColor(ComposerColors.muted.opacity(0.88)),
                      axis: .vertical)
                .lineLimit(1...(contentFrame.height < 360 ? 2 : 5)).textFieldStyle(.plain)
                .font(.callout).padding(.horizontal, 16)
                .focused($promptFocused)
                .frame(minHeight: compactDraft && !hasComposerContext ? 60 : nil, alignment: .top)
                .accessibilityIdentifier("canvas.prompt")
                .onAppear { if composing { promptFocused = true } }
                .onChange(of: promptFocused) { focused in if focused { modelPickerOpen = false } }
            HStack(spacing: 4) {
                Button {
                    if showContextPicker { closeContextPicker() }
                    else { modelPickerOpen = false; peoplePickerOpen = false; contextPickerOpen = true; dismissedMention = nil; promptFocused = false }
                } label: {
                    Image(systemName: "at").font(.system(size: 18, weight: .regular))
                        .foregroundStyle(ComposerColors.action)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(StudioPressStyle())
                .accessibilityLabel("Mention agents or context")
                .accessibilityIdentifier("canvas.addContext")
                if sideRailWidth == 0 {
                    Button {
                        closeContextPicker()
                        modelPickerOpen = false
                        promptFocused = false
                        composing = false
                    } label: {
                        Image(systemName: "keyboard").font(.system(size: 17))
                            .foregroundStyle(ComposerColors.muted)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(StudioPressStyle()).accessibilityLabel("Minimize Orbit")
                }
                Spacer(minLength: 0)
                Button {
                    closeContextPicker()
                    promptFocused = false
                    peoplePickerOpen = false
                    modelPickerOpen.toggle()
                    if modelPickerOpen { Task { await loadModels() } }
                } label: {
                    HStack(spacing: 6) {
                        if resolved == nil { Image(systemName: "slider.horizontal.3").font(.footnote) }
                        else { AgentIdentity(name: runnerBrand, color: ComposerColors.muted).frame(width: 14, height: 14) }
                        Text(runnerLabel)
                            .font(.subheadline.weight(.medium))
                            .lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .foregroundStyle(ComposerColors.muted).padding(.horizontal, 6).frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(StudioPressStyle()).disabled(sending)
                .accessibilityLabel("Choose model")
                .accessibilityValue(runnerLabel)
                .accessibilityIdentifier("canvas.modelPicker")
                ComposerSendButton(enabled: canSend, sending: sending, label: "Send design task", action: sendPrompt)
            }
            .padding(.leading, 2).padding(.trailing, 9)
        }
        .padding(.top, hasComposerContext ? 4 : 16)
        .padding(.bottom, 4)
        .disabled(sending)
        .background(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.90), in: RoundedRectangle(cornerRadius: 24))
        .modifier(ComposerGlass())
        .background(GeometryReader { proxy in Color.clear.preference(key: ComposerHeightKey.self, value: proxy.size.height) })
        .onPreferenceChange(ComposerHeightKey.self) {
            composerHeight = $0
            model.composerHeight = $0
        }
    }

    // A short landscape window fits the picker or the draft. The draft stays
    // in the parent and regains focus when the picker closes.
    private var pickerReplacesDraft: Bool {
        verticalSize == .compact && (contextPickerOpen || modelPickerOpen)
    }

    private func pickerHeight(_ preferred: CGFloat, footer: CGFloat = 0) -> CGFloat {
        let draftHeight = pickerReplacesDraft || peoplePickerOpen ? 0 : composerHeight
        return min(preferred, max(52, contentFrame.height - headerInset - draftHeight - 106 - footer))
    }

    private func openPeoplePicker() {
        modelPickerOpen = false
        contextPickerOpen = false
        dismissedMention = prompt
        promptFocused = false
        composing = false
        peoplePickerOpen = true
    }

    /// Everyone else on the canvas, people and agents, with the page each is on.
    private var peoplePicker: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("On this canvas").font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Button { peoplePickerOpen = false } label: {
                    Image(systemName: "xmark").font(.footnote.weight(.medium))
                        .foregroundStyle(ComposerColors.action)
                        .frame(width: 32, height: 32).background(Color.primary.opacity(0.055), in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(StudioPressStyle()).accessibilityLabel("Close people")
            }.padding(.leading, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    if model.presences.isEmpty {
                        Text("Nobody else is here right now.").foregroundStyle(.secondary).padding(12)
                    }
                    ForEach(model.presences) { presence in
                        HStack(spacing: 12) {
                            PresenceAvatar(presence: presence).frame(width: 28, height: 28)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(presence.name).lineLimit(1)
                                Text(presenceDetail(presence)).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 12).padding(.vertical, 8).frame(minHeight: 48)
                        .accessibilityElement(children: .combine)
                    }
                }.padding(.bottom, 12)
            }.frame(height: pickerHeight(min(CGFloat(max(model.presences.count, 1)) * 60 + 12, 300)))
        }
        .padding(8).modifier(ComposerGlass())
        .accessibilityIdentifier("canvas.people")
    }

    /// "Agent · Page 2": what the collaborator is and the page they are looking at. Agents
    /// (and older clients) report no viewport, so their page is unknown and left out.
    private func presenceDetail(_ presence: CanvasPresence) -> String {
        let page = presence.viewport?.pageId.flatMap { pageID in
            pageID == model.activePageID ? "This page" : model.pages.first { $0.id == pageID }?.name
        }
        let parts = [presence.kind == "agent" ? "Agent" : nil, page].compactMap { $0 }
        return parts.isEmpty ? "On this canvas" : parts.joined(separator: " · ")
    }

    private func openPagePicker() {
        peoplePickerOpen = false
        modelPickerOpen = false
        contextPickerOpen = false
        dismissedMention = prompt
        promptFocused = false
        composing = false
        model.focusedCommentID = nil
        model.commentDraft = nil
        sheet = .pages
    }

    /// The canvas name as the title shows it, behind a lock while editing is disabled.
    private var canvasTitle: some View {
        HStack(spacing: 6) {
            if model.editingDisabled {
                Image(systemName: "lock.fill").font(.subheadline.weight(.semibold))
                    .foregroundStyle(ComposerColors.muted)
            }
            VStack(spacing: 0) {
                Text(model.canvas?.name ?? initialName).lineLimit(1)
                if model.pages.count > 1 {
                    Text(model.activePage.name).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            Image(systemName: "list.bullet.rectangle").font(.footnote).foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
    }

    private var canvasTitleAccessibilityLabel: String {
        "Canvas \(model.canvas?.name ?? initialName)\(model.editingDisabled ? ", editing disabled" : ""), pages, \(model.activePage.name)"
    }

    private var modelPicker: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Orbit model").font(.headline)
                Spacer()
                Button { modelPickerOpen = false } label: {
                    Image(systemName: "xmark").font(.footnote.weight(.medium))
                        .foregroundStyle(ComposerColors.action)
                        .frame(width: 32, height: 32).background(Color.primary.opacity(0.055), in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(StudioPressStyle()).accessibilityLabel("Close model picker")
            }.padding(.leading, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    if loadingModels && runners == nil {
                        ProgressView("Loading models…").padding(12).frame(maxWidth: .infinity)
                    }
                    if let modelError {
                        Text(modelError).font(.callout).foregroundStyle(.secondary).padding(.horizontal, 12)
                        Button("Retry") { Task { await loadModels() } }.padding(12)
                    }
                    if let runners, runners.runners.isEmpty {
                        Text("Auto uses the server’s model. Connect a model account to choose your own.")
                            .font(.callout).foregroundStyle(.secondary).padding(12)
                    }
                    ForEach(runners?.runners ?? []) { runner in
                        if (runners?.runners.count ?? 0) > 1 {
                            Text(runner.name).font(.caption).foregroundStyle(.secondary)
                                .padding(.horizontal, 12).padding(.top, 8)
                        }
                        ForEach(runner.models) { option in
                            let chosen = resolved?.pick.provider == runner.provider && resolved?.pick.model == option.id
                            Button { choose(option.id, on: runner) } label: {
                                HStack(spacing: 12) {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(option.name).font(.body)
                                        if let blurb = option.blurb, !blurb.isEmpty {
                                            Text(blurb).font(.caption).foregroundStyle(.secondary)
                                                .multilineTextAlignment(.leading)
                                        }
                                    }
                                    Spacer(minLength: 0)
                                    if chosen { Image(systemName: "checkmark").font(.callout).foregroundStyle(ComposerColors.action) }
                                }
                                .padding(12).frame(minHeight: 48).contentShape(Rectangle())
                            }
                            .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                            .accessibilityLabel("Use " + option.name + " on " + runner.name)
                            .accessibilityAddTraits(chosen ? [.isSelected] : [])
                        }
                    }
                }
            }.frame(height: pickerHeight(runners?.runners.isEmpty == false ? 240 : 100, footer: 56))
            Divider().padding(.horizontal, 12)
            Link(runners?.runners.isEmpty == false ? "Model settings…" : "Connect a model…",
                 destination: modelSettingsURL)
                .font(.callout).padding(12).frame(minHeight: 44)
        }
        .padding(8).modifier(ComposerGlass())
        .accessibilityIdentifier("canvas.modelOptions")
    }

    private var modelSettingsURL: URL {
        var url = URLComponents(url: model.client.server.origin.appendingPathComponent("settings"), resolvingAgainstBaseURL: false)!
        url.queryItems = [URLQueryItem(name: "pane", value: "agent")]
        return url.url!
    }

    private func loadModels() async {
        guard !loadingModels else { return }
        loadingModels = true
        defer { loadingModels = false }
        do {
            runners = try await model.client.get("/api/agent-runners")
            modelError = nil
        } catch { modelError = error.localizedDescription }
    }

    /// The pick this phone sends, against what is connected now; nil runs on the server's default.
    private var resolved: (runner: AgentRunner, pick: RunnerPick)? { runners?.resolve(storedPick) }
    private var runnerLabel: String {
        guard let resolved else { return "Auto" }
        return resolved.runner.modelName(resolved.pick.model ?? resolved.runner.model)
    }
    private var runnerBrand: String {
        guard let resolved else { return "tondo" }
        return resolved.runner.provider.contains("anthropic") || resolved.runner.provider.contains("claude")
            ? "claude" : resolved.runner.name + " " + (resolved.pick.model ?? "")
    }

    private func choose(_ modelID: String, on runner: AgentRunner) {
        let effort = resolved?.pick.provider == runner.provider ? resolved?.pick.effort : runner.effort
        storedPick = RunnerPick(provider: runner.provider, model: modelID, effort: effort)
        if let data = try? JSONEncoder().encode(storedPick) { UserDefaults.standard.set(data, forKey: RunnerPick.storageKey) }
        modelPickerOpen = false
    }

    private var mentionQuery: String? { PromptContextReference.mentionQuery(in: prompt) }
    private var showContextPicker: Bool {
        contextPickerOpen || (promptFocused && mentionQuery != nil && dismissedMention != prompt)
    }
    private var availableContext: [PromptContextReference] {
        let people = PromptContextReference.people(currentUser: currentUser, presences: model.presences)
        let frames = (model.canvas?.frames ?? []).map { PromptContextReference(kind: .frame, sourceID: $0.id, name: $0.name) }
        let query = mentionQuery ?? ""
        return (people + frames).filter { item in
            !contextReferences.contains(where: { $0.id == item.id }) &&
                (query.isEmpty || item.name.localizedCaseInsensitiveContains(query))
        }
    }

    private var contextPicker: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Mention").font(.headline)
                Spacer()
                Button(action: closeContextPicker) {
                    Image(systemName: "xmark").font(.footnote.weight(.medium))
                        .foregroundStyle(ComposerColors.action)
                        .frame(width: 32, height: 32).background(Color.primary.opacity(0.055), in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(StudioPressStyle()).accessibilityLabel("Close context picker")
            }.padding(.leading, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !availableAgents.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Agents").font(.subheadline).foregroundStyle(.secondary)
                                .padding(.horizontal, 12).padding(.bottom, 4)
                            ForEach(availableAgents, id: \.self) { assignment in
                                Button { selectAgent(assignment) } label: {
                                    HStack(spacing: 12) {
                                        AgentIdentity(name: assignment == .automatic ? "Orbit" : assignment.label).frame(width: 20, height: 20)
                                        Text(assignment == .automatic ? "Orbit" : assignment.label)
                                            .lineLimit(2).multilineTextAlignment(.leading)
                                        Spacer(minLength: 0)
                                        if assignment == agentAssignment { Image(systemName: "checkmark").font(.caption).foregroundStyle(ComposerColors.action) }
                                    }
                                    .padding(.horizontal, 12).padding(.vertical, 8)
                                    .frame(minHeight: 48).contentShape(Rectangle())
                                }
                                .buttonStyle(StudioPressStyle(pressedScale: 0.985)).disabled(sending)
                                .accessibilityLabel("Assign to " + (assignment == .automatic ? "Orbit" : assignment.label))
                            }
                        }
                    }
                    ForEach(PromptContextReference.Kind.allCases, id: \.self) { kind in
                        let items = availableContext.filter { $0.kind == kind }
                        if !items.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(kind.sectionTitle).font(.subheadline).foregroundStyle(.secondary)
                                    .padding(.horizontal, 12).padding(.bottom, 4)
                                ForEach(items) { item in
                                    Button { addContext(item) } label: {
                                        HStack(spacing: 12) {
                                            if item.kind == .person {
                                                Text(item.name.split(separator: " ").prefix(2).compactMap { $0.first.map(String.init) }.joined())
                                                    .font(.caption.weight(.medium)).frame(width: 28, height: 28)
                                                    .background(Color.primary.opacity(0.08), in: Circle())
                                            } else {
                                                Image(systemName: item.symbol).font(.title3)
                                                    .foregroundStyle(ComposerColors.action).frame(width: 28)
                                            }
                                            Text(item.name).lineLimit(2).multilineTextAlignment(.leading)
                                            if item.kind == .person && item.sourceID == currentUser?.id {
                                                Text("(You)").foregroundStyle(.secondary)
                                            }
                                            Spacer(minLength: 0)
                                        }
                                        .padding(.horizontal, 12).padding(.vertical, 8)
                                        .frame(minHeight: 48).contentShape(Rectangle())
                                    }
                                    .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                                    .accessibilityLabel("Add \(kind.rawValue) \(item.name)")
                                }
                            }
                        }
                    }
                    if availableContext.isEmpty && availableAgents.isEmpty {
                        Text("No matching context").foregroundStyle(.secondary).padding(12)
                    }
                }.padding(.bottom, 12)
            }.frame(height: pickerHeight(promptFocused ? 180 : 344))
        }
        .padding(8).modifier(ComposerGlass())
        .accessibilityIdentifier("canvas.contextPicker")
        .disabled(sending)
    }

    private var availableAgents: [AgentAssignment] {
        let query = mentionQuery ?? ""
        return ([AgentAssignment.automatic] + SpecialistAgent.allCases.map { .specialist($0) }).filter {
            query.isEmpty || ($0 == .automatic ? "Orbit" : $0.label).localizedCaseInsensitiveContains(query)
        }
    }

    private func selectAgent(_ assignment: AgentAssignment) {
        guard !sending else { return }
        agentAssignment = assignment
        finishContextSelection()
    }

    private func closeContextPicker() {
        contextPickerOpen = false
        dismissedMention = prompt
    }

    private func addContext(_ item: PromptContextReference) {
        guard !sending else { return }
        if !contextReferences.contains(where: { $0.id == item.id }) { contextReferences.append(item) }
        finishContextSelection()
    }

    private func finishContextSelection() {
        prompt = PromptContextReference.removingMentionQuery(from: prompt)
        dismissedMention = prompt
        contextPickerOpen = false
        promptFocused = true
    }

    private var presenceLabel: String {
        "\(model.presences.count) \(model.presences.count == 1 ? "person" : "people") on this canvas"
    }

    /// The canvas menu, in the bar or in `railActions`.
    @ViewBuilder private var canvasActions: some View {
        Section {
            Button { openPagePicker() } label: { Label("Pages", systemImage: "doc.on.doc") }
                .disabled(model.canvas == nil)
                .accessibilityIdentifier("canvas.pagePicker")
        }
        Button { sheet = .tasks } label: { Label("Agent tasks", systemImage: "checklist") }
        Button { sheet = .comments } label: { Label("Comments", systemImage: "bubble.left.and.bubble.right") }
        ShareLink(item: model.client.server.origin.appendingPathComponent("c/\(model.id)")) { Label("Share canvas link", systemImage: "square.and.arrow.up") }
        if model.selected != nil {
            Button { openExport() } label: { Label("Export selection", systemImage: "square.and.arrow.up.on.square") }
            if sideRailWidth == 0 { canvasCommands }
        } else if clipboardAvailable && !model.editingDisabled {
            pasteAction
        }
    }

    /// Shared actions for the floating phone header and the side rail.
    private var railActions: some View {
        HStack(spacing: 0) {
            if !model.presences.isEmpty {
                Button { openPeoplePicker() } label: {
                    Image(systemName: "person.2").frame(width: 52, height: 48).contentShape(Rectangle())
                }
                .buttonStyle(StudioPressStyle())
                .accessibilityLabel(presenceLabel)
                .accessibilityIdentifier("canvas.presence")
            }
            Menu { canvasActions } label: {
                Image(systemName: "ellipsis").frame(width: model.presences.isEmpty ? 48 : 52, height: 48).contentShape(Rectangle())
            }
            .buttonStyle(StudioPressStyle())
            .accessibilityLabel("Canvas actions")
        }
        .font(.system(size: 22, weight: .regular))
        .fixedSize()
        .modifier(FloatingGlass())
    }

    /// The panel open beside the canvas: with a side rail, panels are not sheets.
    private var sidePanel: Panel? { sideRailWidth > 0 ? sheet : nil }

    private var hasRoomBesidePanel: Bool { contentFrame.width >= 600 }

    /// A wide layout gets a side panel like a split view; a narrow one a near-full card.
    private var sidePanelWidth: CGFloat {
        let width = contentFrame.width
        return hasRoomBesidePanel ? min(max(width * 0.45, 320), 440) : max(width - 16, 0)
    }

    @ViewBuilder private func panelContent(_ panel: Panel) -> some View {
        switch panel {
        case .frames: framesPanel
        case .inspector:
            // Beside the canvas the panel outlives a change of selection; a new identity per frame
            // reloads the draft instead of saving one frame's edits onto the next.
            if let frame = model.selected, frame.editableDocument {
                FrameInspector(model: model, original: frame).id(frame.id)
            } else { Text("Select an editable frame to view its properties.") }
        case .tasks: TasksPanel(model: model)
        case .comments: CommentsPanel(model: model)
        case .pages:
            // Beside the canvas the list stays open, so a pick shows at once and the next is a tap away.
            PanelNavigation("Pages", inline: true) {
                PageList(model: model, showsToggle: true) { id in
                    model.selectPage(id)
                    if sideRailWidth == 0 { sheet = nil }
                }
                .padding(.horizontal, 8)
                .accessibilityIdentifier("canvas.pageOptions")
            }
        case .export(let selection):
            SelectionExportPanel(selection: selection, origin: model.client.server.origin)
        }
    }

    private var canvasToolsVisible: Bool {
        !promptFocused && !showContextPicker && !modelPickerOpen && !peoplePickerOpen
    }

    private var usesFloatingHeader: Bool { sideRailWidth == 0 }
    private var compactDraft: Bool { promptFocused && contentFrame.height < 270 && contentFrame.height > 0 }
    private var showCanvasHeader: Bool { usesFloatingHeader && !compactDraft }
    private var headerInset: CGFloat { showCanvasHeader ? 60 : 0 }

    // A transparent navigation bar still intercepts touches across its entire width.
    // Give only the controls a hit area so drags in the gaps start on the canvas.
    private var canvasHeader: some View {
        HStack(spacing: 12) {
            HStack(spacing: 0) {
                Button { withAnimation(reduceMotion ? nil : .default) { dismiss() } } label: {
                    Image(systemName: "chevron.backward")
                        .font(.system(size: 18, weight: .semibold))
                        .frame(width: 46, height: 48).contentShape(Rectangle())
                }
                .accessibilityLabel("Back")
                Button { if model.canvas != nil { openPagePicker() } } label: {
                    canvasTitle.font(.headline)
                        .padding(.trailing, 16).frame(height: 48)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(canvasTitleAccessibilityLabel)
                .accessibilityIdentifier("canvas.title")
            }
            .buttonStyle(StudioPressStyle())
            .modifier(FloatingGlass())
            Spacer(minLength: 0)
            railActions
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
    }

    /// The width of a system side rail on the trailing edge (iPhone Duo unfolded keeps the
    /// status bar and navigation buttons in one), or 0. Landscape iPhones inset both sides
    /// equally, so a rail is a wide trailing inset with none on the leading side.
    private var sideRailWidth: CGFloat {
        let trailing = screenFrame.maxX - contentFrame.maxX
        let leading = contentFrame.minX - screenFrame.minX
        return trailing > 44 && leading < 1 ? trailing : 0
    }

    private var showsStarter: Bool {
        model.canvas != nil && model.pageFrames.isEmpty && model.canEdit && model.workingAgents.isEmpty &&
        canvasToolsVisible && !composing && !commentCardOpen && sheet == nil && sideRailWidth == 0 &&
        contentFrame.height > 420 && !typeSize.isAccessibilitySize
    }

    private func presetSymbol(_ preset: CanvasModel.FramePreset) -> String {
        switch preset {
        case .phone: return "iphone"
        case .desktop: return "desktopcomputer"
        case .square: return "square"
        }
    }

    private var frameStarter: some View {
        VStack(spacing: 20) {
            Text("Choose a frame").font(.title2.bold()).tracking(-0.45).accessibilityAddTraits(.isHeader)
            HStack(spacing: 10) {
                ForEach(CanvasModel.FramePreset.allCases, id: \.self) { preset in
                    Button { Task { await model.addFrame(preset) } } label: {
                        VStack(spacing: 5) {
                            Image(systemName: presetSymbol(preset))
                                .font(.system(size: 26, weight: .light)).frame(height: 40)
                            Text(preset.rawValue).font(.subheadline.weight(.semibold))
                            Text(verbatim: "\(preset.size.width) × \(preset.size.height)")
                                .font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
                        }
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity).padding(.vertical, 16)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 19))
                        .overlay(RoundedRectangle(cornerRadius: 19).strokeBorder(.primary.opacity(0.1)))
                        .contentShape(Rectangle())
                    }.buttonStyle(StudioPressStyle())
                }
            }
        }
        .frame(maxWidth: 420).padding(.horizontal, 18)
    }

    private var framePresets: some View {
        ForEach(CanvasModel.FramePreset.allCases, id: \.self) { preset in
            Button { Task { await model.addFrame(preset) } } label: {
                Label("\(preset.rawValue) · \(preset.size.width) × \(preset.size.height)", systemImage: presetSymbol(preset))
            }
        }
    }

    private var addFrameMenu: some View {
        Menu {
            framePresets
        } label: {
            Image(systemName: "plus").font(.system(size: 19))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(StudioPressStyle())
        .accessibilityLabel("Add frame").disabled(!model.canEdit)
    }

    // The tools and Orbit share the thumb zone. On small screens the label
    // yields before any button loses its tap target.
    private var orbitButtonIcon: some View {
        Group {
            if prompt.isEmpty { OrbitSymbol() }
            else { Image(systemName: "square.and.pencil").font(.body) }
        }.frame(width: 21, height: 21)
    }

    private var canvasDock: some View {
        HStack(spacing: 10) {
            if model.selected != nil && !commentCardOpen {
                selectionDock
            } else if !showsStarter || model.canUndo {
                GlassDock {
                    if !model.editingDisabled {
                        GlassDockButton(label: "Undo", symbol: "arrow.uturn.backward") { Task { await model.undo() } }
                            .disabled(!model.canUndo).accessibilityIdentifier("canvas.undo")
                            .keyboardShortcut("z", modifiers: .command)
                        addFrameMenu
                        Divider().frame(height: 20)
                    }
                    GlassDockButton(label: "Fit canvas", symbol: "viewfinder") { model.viewportCommand += 1 }
                    GlassDockButton(label: "Frames", symbol: "square.3.layers.3d") { sheet = .frames }
                    if contentFrame.width >= 650 {
                        Divider().frame(height: 20)
                        GlassDockButton(label: "Comments", symbol: "bubble.left") { sheet = .comments }
                        GlassDockButton(label: "Agent tasks", symbol: "checklist") { sheet = .tasks }
                    }
                }
                .fixedSize()
            }
            Button {
                composing = true
                model.focusedCommentID = nil
                model.commentDraft = nil
            } label: {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 7) { orbitButtonIcon; Text(prompt.isEmpty ? "Ask Orbit" : "Draft") }
                        .fixedSize().padding(.horizontal, 17)
                    HStack(spacing: 6) { orbitButtonIcon; Text(prompt.isEmpty ? "Orbit" : "Draft") }
                        .fixedSize().padding(.horizontal, 12)
                    orbitButtonIcon
                }
                .font(.subheadline.weight(.semibold))
                .frame(minWidth: 52, minHeight: 52)
                .foregroundStyle(Color(uiColor: .systemBackground))
                .background(ComposerColors.action, in: Capsule())
            }
            .buttonStyle(StudioPressStyle())
            .accessibilityLabel(prompt.isEmpty ? "Ask Orbit" : "Resume draft")
            .accessibilityIdentifier("canvas.askOrbit")
        }
        .animation(reduceMotion ? nil : StudioMotion.fade, value: model.selected != nil && !commentCardOpen)
        .onAppear { composerHeight = 52; model.composerHeight = 52 }
    }

    private var canvasToolRail: some View {
        VStack(spacing: 2) {
            // Read-only keeps only the tools that look: no undo, no new frame, no properties.
            if !model.editingDisabled {
                GlassDockButton(label: "Undo", symbol: "arrow.uturn.backward") { Task { await model.undo() } }
                    .disabled(!model.canUndo).accessibilityIdentifier("canvas.undo")
                    .keyboardShortcut("z", modifiers: .command)
                Divider().frame(width: 24).padding(.vertical, 2)
                addFrameMenu
            }
            GlassDockButton(label: "Fit canvas", symbol: "viewfinder") { model.viewportCommand += 1 }
            GlassDockButton(label: "Frames", symbol: "square.3.layers.3d") { sheet = .frames }
            if !model.editingDisabled {
                GlassDockButton(label: "Frame properties", symbol: "slider.horizontal.3") { sheet = .inspector }
                    .disabled(model.selection == nil || !model.canEdit)
            }
        }.padding(.horizontal, 1).padding(.vertical, 4).modifier(FloatingGlass())
    }

    /// The selection scopes the prompt, as on the web, until the chip is dismissed.
    private var promptScope: PromptScope? {
        guard let scope = model.promptScope, scope.key != dismissedScope else { return nil }
        return scope
    }

    private var promptPlaceholder: String {
        let agent = agentAssignment == .automatic ? "Orbit" : agentAssignment.label
        guard let scope = promptScope else { return "Ask \(agent) to design…" }
        return scope.isElement ? "Ask \(agent) to change this element…" : "Ask \(agent) to change this frame…"
    }

    private func sendPrompt() {
        guard canSend else { return }
        let value = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        sending = true
        let scope = promptScope?.scope
        let page = model.activePageID
        let assignment = agentAssignment
        let title = PromptContextReference.taskTitle(value, references: contextReferences)
        Task {
            // A saved pick is only honoured once the runner list is known: without it the task
            // would go out with no runner and quietly run on the server's default instead.
            if storedPick != nil && runners == nil { await loadModels() }
            if storedPick != nil && runners == nil {
                model.error = "Couldn’t load your models, so the task wasn’t sent. Try again."
                sending = false
                return
            }
            guard model.canPrompt, page == model.activePageID, scope == promptScope?.scope else {
                sending = false
                model.error = "The canvas or selection changed. Review your draft and send again."
                return
            }
            let runner = resolved?.pick
            do {
                try await model.queue(title, scope: scope, assignment: assignment, runner: runner)
                prompt = ""
                contextReferences = []
                agentAssignment = .automatic
                contextPickerOpen = false
                promptFocused = false
                composing = false
                sheet = .tasks
            }
            catch { model.error = error.localizedDescription }
            sending = false
        }
    }
    private var framesPanel: some View {
        PanelNavigation(model.activePage.name) {
            List {
                if model.pageFrames.isEmpty { Text("No frames on this page.").foregroundStyle(.secondary) }
                ForEach(model.pageFrames) { frame in
                    Button {
                        model.select(frame.id)
                        sheet = nil
                    } label: {
                        HStack {
                            Image(systemName: "rectangle")
                            VStack(alignment: .leading) { Text(frame.name); Text("\(Int(frame.width)) × \(Int(frame.height))").font(.caption).foregroundStyle(.secondary) }
                            Spacer()
                            if model.selectedID == frame.id { Image(systemName: "checkmark") }
                        }.padding(.vertical, 5)
                    }
                }
            }
        }
    }
    // A selection replaces the tool group in the same position. Clipboard
    // and destructive commands live in its menu, away from frequent taps.
    private var selectionDock: some View {
        GlassDock {
            GlassDockButton(label: "Deselect", symbol: "xmark") { model.select(nil) }
            if !model.editingDisabled {
                GlassDockButton(label: "Frame properties", symbol: "slider.horizontal.3") { sheet = .inspector }
                    .disabled(model.selection == nil || !model.canEdit)
            }
            GlassDockButton(label: "Comment", symbol: "bubble.left") { model.startCommentOnSelection() }
                .accessibilityIdentifier("canvas.comment")
            GlassDockButton(label: "Export", symbol: "square.and.arrow.up") { openExport() }
                .disabled(model.selection == nil).accessibilityIdentifier("canvas.export")
            Menu {
                Section(model.selected?.name ?? "Selection") {
                    Button {
                        guard let selection = model.selection else { return }
                        runSelectionAction { try await model.copySelection(selection); clipboardAvailable = true; copiedSelection = true }
                    } label: { Label(copiedSelection ? "Copied" : "Copy", systemImage: copiedSelection ? "checkmark" : "doc.on.doc") }
                    .disabled(model.selection == nil).accessibilityIdentifier("canvas.copy")
                    if !model.editingDisabled {
                        pasteAction
                        Button {
                            guard let selection = model.selection else { return }
                            runSelectionAction { try await model.duplicateSelection(selection) }
                        } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
                        .disabled(!canEditSelection).accessibilityIdentifier("canvas.duplicate")
                    }
                }
                if !model.editingDisabled {
                    Button(role: .destructive) {
                        guard let selection = model.selection else { return }
                        runSelectionAction { try await model.deleteSelection(selection) }
                    } label: { Label("Delete", systemImage: "trash") }
                    .disabled(!canEditSelection).accessibilityIdentifier("canvas.delete")
                }
            } label: {
                Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(StudioPressStyle())
            .accessibilityLabel("Selection actions").accessibilityIdentifier("canvas.selectionActions")
        }
        .fixedSize()
        .disabled(actionBusy)
    }

    private var pasteAction: some View {
        Button {
            let selection = model.selection
            runSelectionAction { try await model.pasteSelection(selection) }
        } label: { Label("Paste", systemImage: "doc.on.clipboard") }
        .disabled(!clipboardAvailable || !model.canEdit || actionBusy).accessibilityIdentifier("canvas.paste")
    }

    @ViewBuilder private var canvasCommands: some View {
        Section {
            if !model.editingDisabled {
                Button { Task { await model.undo() } } label: { Label("Undo", systemImage: "arrow.uturn.backward") }
                    .disabled(!model.canUndo).keyboardShortcut("z", modifiers: .command)
                Menu {
                    framePresets
                } label: { Label("Add frame", systemImage: "plus") }
                .disabled(!model.canEdit)
            }
            Button { model.viewportCommand += 1 } label: { Label("Fit canvas", systemImage: "viewfinder") }
            Button { sheet = .frames } label: { Label("Frames", systemImage: "square.3.layers.3d") }
        }
    }

    private var canEditSelection: Bool { model.canEdit && model.selection != nil && model.selected?.locked != true }

    private func runSelectionAction(_ action: @escaping () async throws -> Void) {
        actionBusy = true
        Task {
            do { try await action() } catch { model.error = error.localizedDescription }
            actionBusy = false
        }
    }

    private func openExport() {
        if let selection = model.selection { sheet = .export(selection) }
    }
}

private struct ComposerContextChip: View {
    @ScaledMetric(relativeTo: .subheadline) private var pillHeight = 32.0
    let label: String
    let symbol: String
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).font(.system(size: 14)).foregroundStyle(ComposerColors.muted)
            Text(label).lineLimit(1).truncationMode(.tail)
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.system(size: 10, weight: .medium))
                    .foregroundStyle(ComposerColors.muted).frame(width: 32, height: 44)
                    .contentShape(Rectangle())
            }.buttonStyle(StudioPressStyle()).accessibilityLabel("Remove \(label) context")
        }
        .font(.subheadline)
        .padding(.leading, 10)
        .frame(minHeight: max(44, pillHeight))
        // Keep the visual pill compact without shrinking the remove control.
        .background(Capsule().fill(Color.primary.opacity(0.025)).frame(height: pillHeight))
        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.10), lineWidth: 1).frame(height: pillHeight))
        .frame(maxWidth: 260)
        .fixedSize(horizontal: true, vertical: false)
    }
}

/// Opaque neutral colors avoid compounding SwiftUI's secondary-style opacity
/// inside brand paths. The light/dark roles follow the composer reference.
enum ComposerColors {
    static let action = adaptive(light: 0x292A30, dark: 0xE8E9ED)
    static let muted = adaptive(light: 0x595B66, dark: 0xC2C5D0)

    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            if traits.accessibilityContrast == .high { return .label }
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((value >> 16) & 255) / 255,
                           green: CGFloat((value >> 8) & 255) / 255,
                           blue: CGFloat(value & 255) / 255, alpha: 1)
        })
    }
}

/// Hosts a panel beside the canvas in its own hosting controller, so the navigation title and
/// toolbar it sets for its sheet form stay out of the canvas's navigation bar.
private struct SidePanelHost<Content: View>: UIViewControllerRepresentable {
    let content: Content
    func makeUIViewController(context: Context) -> UIHostingController<Content> {
        let controller = UIHostingController(rootView: content)
        controller.view.backgroundColor = .clear
        // The card floats inside the screen's edges, so only the keyboard should inset it.
        if #available(iOS 16.4, *) { controller.safeAreaRegions = .keyboard }
        return controller
    }
    func updateUIViewController(_ controller: UIHostingController<Content>, context: Context) {
        controller.rootView = content
    }
}

/// A panel's chrome. As a sheet it is a NavigationStack with the title, Cancel and Done (or the
/// panel's own action); beside the canvas it is a header with the title and that action, because
/// a NavigationStack there pops the canvas and a navigation title reaches the canvas's bar.
struct PanelNavigation<Confirm: View, Content: View>: View {
    private let title: String
    private let inline: Bool
    private let cancellable: Bool
    private let doneDisabled: Bool
    private let confirm: Confirm
    private let content: Content
    @Environment(\.closeCanvasPanel) private var closePanel
    @Environment(\.dismiss) private var dismiss

    init(_ title: String, inline: Bool = false, cancellable: Bool = false, doneDisabled: Bool = false,
         @ViewBuilder confirm: () -> Confirm, @ViewBuilder content: () -> Content) {
        self.title = title
        self.inline = inline
        self.cancellable = cancellable
        self.doneDisabled = doneDisabled
        self.confirm = confirm()
        self.content = content()
    }

    private var hasConfirm: Bool { Confirm.self != EmptyView.self }

    var body: some View {
        if closePanel != nil {
            // A floating glass card, like the system share sheet: lists drop their grouped
            // backdrop so the glass shows through, and the card closes itself.
            VStack(spacing: 0) {
                HStack(spacing: 12) {
                    Text(title).font(.title3.weight(.semibold)).lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    confirm
                    Button { closePanel?() } label: {
                        Image(systemName: "xmark").font(.body.weight(.medium))
                            .frame(width: 40, height: 40)
                    }
                    .buttonStyle(StudioPressStyle())
                    .modifier(FloatingGlass())
                    .disabled(doneDisabled)
                    .accessibilityLabel("Close panel")
                    .accessibilityIdentifier("canvas.closePanel")
                }
                .padding(.leading, 22).padding(.trailing, 14).padding(.top, 14).padding(.bottom, 8)
                Divider().padding(.horizontal, 22)
                content.scrollContentBackground(.hidden)
            }
        } else {
            NavigationStack {
                content
                    .navigationTitle(title)
                    .navigationBarTitleDisplayMode(inline ? .inline : .automatic)
                    .toolbar {
                        if cancellable {
                            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            if hasConfirm { confirm } else { Button("Done") { dismiss() }.disabled(doneDisabled) }
                        }
                    }
            }
        }
    }
}

extension PanelNavigation where Confirm == EmptyView {
    init(_ title: String, inline: Bool = false, doneDisabled: Bool = false, @ViewBuilder content: () -> Content) {
        self.init(title, inline: inline, doneDisabled: doneDisabled, confirm: { EmptyView() }, content: content)
    }
}

/// Closes a canvas panel shown beside the canvas. Panels are written as sheets and close with
/// `dismiss()`, which beside the canvas would leave the canvas instead.
struct CloseCanvasPanel {
    private let action: () -> Void
    init(_ action: @escaping () -> Void) { self.action = action }
    func callAsFunction() { action() }
}

private struct CloseCanvasPanelKey: EnvironmentKey {
    static let defaultValue: CloseCanvasPanel? = nil
}

extension EnvironmentValues {
    /// Set when a panel is shown beside the canvas rather than as a sheet.
    var closeCanvasPanel: CloseCanvasPanel? {
        get { self[CloseCanvasPanelKey.self] }
        set { self[CloseCanvasPanelKey.self] = newValue }
    }
}

/// A collaborator's face, as on their canvas cursor: an agent's brand mark, or a person's
/// initials on a tint of their color.
private struct PresenceAvatar: View {
    let presence: CanvasPresence
    var body: some View {
        let color = Color(UIColor(hex: presence.color) ?? .systemBlue)
        ZStack {
            Circle().fill(color.opacity(presence.kind == "agent" ? 0.12 : 0.22))
            if presence.kind == "agent" {
                AgentIdentity(name: presence.name, color: color).padding(6)
            } else {
                Text(presence.name.split(separator: " ").prefix(2).compactMap { $0.first.map(String.init) }.joined())
                    .font(.caption.weight(.medium)).foregroundStyle(color)
            }
        }.accessibilityHidden(true)
    }
}

/// One agent at work and what it is doing: its brand mark, its name and its status,
/// and the web's twinkling dot matrix, which says the work is underway.
private struct WorkingAgentLabel: View {
    let agent: WorkingAgent
    /// Further agents at work, shown as "+N" when the bar has room for one pill only.
    var others = 0
    var body: some View {
        let color = Color(UIColor(hex: agent.color) ?? .systemBlue)
        HStack(spacing: 7) {
            AgentIdentity(name: agent.name, color: color).frame(width: 14, height: 14)
            Text(agent.name).font(.footnote.weight(.semibold)).foregroundStyle(.primary).fixedSize()
            // As wide as its words, truncated to the room it is given; the name, count and
            // matrix keep theirs. (A flexible frame here stretched the pill past short statuses.)
            Text(agent.status).font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
            if others > 0 { Text("+\(others)").font(.footnote.weight(.medium)).foregroundStyle(.secondary).fixedSize() }
            DotMatrix()
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(agent.name): \(agent.status)\(others > 0 ? ", and \(others) more" : "")")
        .accessibilityHint("Shows the working frame or opens agent tasks")
    }
}

/// The web's 3×3 "working" matrix (`ui/dot-matrix.tsx`): nine 3 pt dots, each twinkling
/// on its own offset into a 1.8 s cycle, so it reads as busy rather than as a marching wave.
struct DotMatrix: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Each dot's offset into the cycle, in seconds, as on the web.
    private static let delays: [Double] = [0.9, 0.3, 1.4, 1.1, 0, 0.6, 0.45, 1.6, 0.2]
    private static let period = 1.8
    var body: some View {
        // 20 redraws a second is smooth for a 1.8 s twinkle and far cheaper than every display frame.
        TimelineView(.periodic(from: .now, by: reduceMotion ? 3600 : 1.0 / 20)) { context in
            let time = context.date.timeIntervalSinceReferenceDate
            Grid(horizontalSpacing: 2, verticalSpacing: 2) {
                ForEach(0..<3, id: \.self) { row in
                    GridRow {
                        ForEach(0..<3, id: \.self) { column in
                            Circle().fill(Color.secondary).frame(width: 3, height: 3)
                                .opacity(reduceMotion ? 0.3 : Self.opacity(at: time - Self.delays[row * 3 + column]))
                        }
                    }
                }
            }
        }
        .fixedSize()
        .accessibilityHidden(true)
    }

    /// The web's `twinkle`: 0.3 at rest, up to 1 at 20% of the cycle, back to 0.3 by 70%,
    /// each step eased in and out.
    static func opacity(at time: Double) -> Double {
        let phase = time.truncatingRemainder(dividingBy: period) / period
        let p = phase < 0 ? phase + 1 : phase
        let ease = { (t: Double) in t * t * (3 - 2 * t) }
        if p < 0.2 { return 0.3 + 0.7 * ease(p / 0.2) }
        if p < 0.7 { return 1 - 0.7 * ease((p - 0.2) / 0.5) }
        return 0.3
    }
}

private struct ComposerHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 160
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// Keep range selection and scrolling for long sources without accepting text input.
private struct FrameHTMLView: UIViewRepresentable {
    let html: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.textColor = .label
        view.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .monospacedSystemFont(ofSize: 12, weight: .regular))
        view.adjustsFontForContentSizeCategory = true
        view.accessibilityLabel = "Frame HTML"
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != html { view.text = html }
    }
}

private struct FrameInspector: View {
    @ObservedObject var model: CanvasModel
    @State var original: DesignFrame
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeCanvasPanel) private var closePanel
    @State private var name = ""
    @State private var width = 390.0
    @State private var height = 844.0
    @State private var error: String?
    @State private var saving = false
    @State private var deleting = false
    var body: some View {
        PanelNavigation("Frame properties", inline: true, cancellable: true,
                        confirm: { Button(saving ? "Saving…" : "Save", action: save).disabled(saving || model.editingDisabled) }) {
            Form {
                Section("Frame") {
                    TextField("Name", text: $name)
                    HStack { Text("Width"); Spacer(); TextField("Width", value: $width, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("Height"); Spacer(); TextField("Height", value: $height, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                Section("HTML (read-only)") {
                    FrameHTMLView(html: original.html).frame(height: 280)
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section { Button("Delete frame", role: .destructive) { deleting = true }.disabled(model.editingDisabled) }
            }
            .onAppear { name = original.name; width = original.width; height = original.height }
            .confirmationDialog("Delete this frame?", isPresented: $deleting, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { do { try await model.deleteFrame(original.id, original: original); close() } catch { self.error = error.localizedDescription } } }
            }
        }
    }
    private func save() {
        guard width.isFinite, height.isFinite, (1...10000).contains(width), (1...10000).contains(height), !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            error = "Enter a name and dimensions between 1 and 10,000."; return
        }
        guard model.canvas?.frames.contains(where: { $0.id == original.id }) == true else { error = "This frame was deleted."; return }
        var patch: [String: Any] = [:]
        if name != original.name { patch["name"] = name }
        if width != original.width { patch["width"] = width }
        if height != original.height { patch["height"] = height }
        saving = true
        Task { do { if !patch.isEmpty { try await model.patchFrame(original.id, patch: patch, original: original) }; close() } catch { self.error = error.localizedDescription }; saving = false }
    }

    /// Closes the sheet, or the side panel when shown beside the canvas.
    private func close() { if let closePanel { closePanel() } else { dismiss() } }
}

private struct TasksPanel: View {
    @ObservedObject var model: CanvasModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeCanvasPanel) private var closePanel
    @FocusState private var writing: Bool
    @State private var stopping: AgentTurn?

    var body: some View {
        PanelNavigation("Agent tasks") {
            List {
                if model.tasks.isEmpty {
                    Text("Ask your agent to design something. Tasks appear here as the team works.")
                        .foregroundStyle(.secondary)
                }
                ForEach(model.turns) { turn in
                    VStack(alignment: .leading, spacing: 10) {
                        if turn.feedback != nil {
                            Label(turn.task.status, systemImage: "arrowshape.turn.up.left")
                                .font(.caption).lineLimit(2).foregroundStyle(.secondary)
                        }
                        Text(turn.prompt).font(.body.weight(.medium)).textSelection(.enabled)
                        HStack(spacing: 6) {
                            Image(systemName: turn.failed ? "exclamationmark.circle" : turn.ended ? "checkmark.circle" : "sparkles")
                            Text([turn.author, turn.agent, turn.phase].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                            Spacer()
                            Text(Date(timeIntervalSince1970: turn.date / 1000), style: .relative)
                        }.font(.caption).foregroundStyle(.secondary)
                        transcript(turn)
                        if model.canPrompt {
                            HStack(spacing: 16) {
                                if turn.attempt != nil || turn.canReply {
                                    Button(turn.attempt == nil ? "Reply" : "Steer") {
                                        model.beginReply(turn)
                                        writing = true
                                    }.disabled(model.draftReply != nil)
                                }
                                if turn.canRetry {
                                    Button("Retry") { Task { await model.changeRun(turn) } }
                                } else if turn.canStop {
                                    Button("Stop", role: .destructive) { stopping = turn }.tint(.red)
                                }
                            }.font(.subheadline.weight(.semibold))
                                .buttonStyle(.bordered).buttonBorderShape(.capsule)
                                .disabled(model.agentBusy)
                        }
                    }.padding(.vertical, 6)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if model.draftReply != nil || model.agentError != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        if let error = model.agentError {
                            HStack {
                                Text(error).font(.footnote).foregroundStyle(.orange)
                                Spacer()
                                Button { model.agentError = nil } label: { Image(systemName: "xmark.circle") }
                                    .accessibilityLabel("Dismiss error")
                            }
                        }
                        if let draft = model.draftReply { editor(draft) }
                    }.padding().background(.regularMaterial)
                }
            }
            .confirmationDialog("Stop this task?", isPresented: Binding(
                get: { stopping != nil }, set: { if !$0 { stopping = nil } }
            ), titleVisibility: .visible, presenting: stopping) { target in
                Button("Stop task", role: .destructive) { Task { await model.changeRun(target) } }
            } message: { target in Text(target.prompt) }
        }
    }

    @ViewBuilder private func transcript(_ turn: AgentTurn) -> some View {
        let earlier = turn.steps.filter { $0.previous == true }
        if !earlier.isEmpty {
            DisclosureGroup("Earlier activity") { steps(earlier) }.font(.subheadline)
        }
        ForEach(turn.guidance) { message in
            Label(message.text, systemImage: "arrow.turn.down.right").font(.subheadline).textSelection(.enabled)
        }
        let current = turn.steps.filter { $0.previous != true }
        if current.count > 2 {
            DisclosureGroup("Show \(current.count - 2) more steps") { steps(Array(current.dropLast(2))) }
                .font(.subheadline)
        }
        steps(Array(current.suffix(2)))
        if let reason = turn.failure, turn.failed { Text(reason).foregroundStyle(.orange).font(.subheadline) }
        if let answer = turn.answer, turn.ended || turn.failed {
            if turn.failed {
                DisclosureGroup("Saved response") { Text(answer).textSelection(.enabled) }
            } else {
                Text(answer).textSelection(.enabled)
                if let runner = turn.ranOn { Text(runner).font(.caption).foregroundStyle(.secondary) }
            }
        }
        let linked = Set(current.suffix(2).compactMap(\.frameId))
        ForEach(turn.relatedIDs.filter { !linked.contains($0) }, id: \.self) { id in
            frameLink(id)
        }
    }

    private func steps(_ items: [OrbitStep]) -> some View {
        ForEach(items) { step in
            VStack(alignment: .leading, spacing: 4) {
                if !step.text.isEmpty {
                    Text(step.text).font(.subheadline).foregroundStyle(step.kind == "commentary" ? Color.primary : .secondary)
                        .textSelection(.enabled)
                }
                if let id = step.frameId { frameLink(id) }
                if let review = step.review {
                    ForEach(review.frames, id: \.frameId) { change in
                        frameLink(change.frameId, detail: change.interrupted == true ? "Interrupted" :
                                    change.kind == "created" ? "Created" : "Changed")
                    }
                    if review.truncated == true { Text("Some changes aren’t listed.").font(.caption) }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func frameLink(_ id: String, detail: String? = nil) -> some View {
        if let canvas = model.canvas, let frame = canvas.frames.first(where: { $0.id == id && $0.canvasId == canvas.id }),
           let page = model.pages.first(where: { $0.id == canvas.pageID(for: frame) }) {
            Button {
                writing = false
                guard model.visitFrame(id) else { return }
                if let closePanel { closePanel() } else { dismiss() }
            } label: {
                HStack {
                    Image(systemName: "viewfinder")
                    VStack(alignment: .leading) {
                        Text(frame.name.isEmpty ? "Untitled frame" : frame.name).lineLimit(2)
                        Text([detail, page.name].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "arrow.up.right").font(.caption)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(StudioPressStyle()).font(.subheadline)
                .accessibilityHint("Show frame on canvas")
        }
    }

    private func editor(_ draft: AgentDraftReply) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(draft.prompt).font(.caption).lineLimit(1)
                Spacer()
                Button("Cancel") { model.cancelReply() }.font(.subheadline)
            }
            if !model.draftAvailable {
                Text(model.connected ? "This run is no longer available. You can still copy your draft." : "Waiting to reconnect…")
                    .font(.footnote).foregroundStyle(.secondary)
                if let next = model.replacementTurn {
                    Button(next.attempt == nil ? "Use draft as reply" : "Use draft for current run") { model.retargetDraft() }
                        .font(.subheadline.weight(.medium))
                }
            }
            HStack(alignment: .bottom) {
                TextField(draft.attempt == nil ? "Reply…" : "Guide this run…",
                          text: Binding(get: { model.draftReply?.text ?? "" }, set: model.editReply), axis: .vertical)
                    .focused($writing).lineLimit(1...4).textFieldStyle(.roundedBorder)
                    .onAppear { writing = true }
                Button(draft.attempt == nil ? "Reply" : "Steer") { Task { await model.sendReply() } }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .tint(ComposerColors.action).foregroundStyle(Color(uiColor: .systemBackground))
                    .disabled(!model.draftAvailable || draft.trimmed.isEmpty || draft.trimmed.utf16.count > 4000)
            }
            if draft.trimmed.utf16.count > 4000 { Text("Shorten your message to 4,000 characters.").font(.caption) }
        }.disabled(model.agentBusy)
    }
}

private struct CommentsPanel: View {
    @ObservedObject var model: CanvasModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeCanvasPanel) private var closePanel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showResolved = false

    struct Thread: Identifiable {
        var root: CanvasComment
        var replies: [CanvasComment]
        var id: String { root.id }
        var lastAt: Double { replies.last?.at ?? root.at }
    }

    struct Group: Identifiable {
        var id: String
        var title: String
        var threads: [Thread]
    }

    private var threads: [Thread] {
        let comments = model.pageComments
        return comments.filter { $0.parentId == nil }.map { root in
            Thread(root: root, replies: comments.filter { $0.parentId == root.id }.sorted { $0.at < $1.at })
        }
    }

    /// Threads under their frame (canvas comments together), the most recently active first.
    private func groups(_ list: [Thread]) -> [Group] {
        let sorted = list.sorted { $0.lastAt > $1.lastAt }
        var order: [String] = []
        var byKey: [String: [Thread]] = [:]
        for thread in sorted {
            let key = thread.root.frameId ?? "canvas"
            if byKey[key] == nil { order.append(key) }
            byKey[key, default: []].append(thread)
        }
        return order.map { key in
            let title = key == "canvas" ? "Canvas" : (model.canvas?.frames.first { $0.id == key }?.name ?? "Deleted frame")
            return Group(id: key, title: title, threads: byKey[key] ?? [])
        }
    }

    var body: some View {
        let open = threads.filter { $0.root.resolvedAt == nil }
        let resolved = threads.filter { $0.root.resolvedAt != nil }
        PanelNavigation("Comments") {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if open.isEmpty {
                        VStack(spacing: 8) {
                            Image(systemName: "bubble.left.and.bubble.right").font(.largeTitle).foregroundStyle(.secondary)
                            Text("No open comments").font(.headline)
                            Text("Press and hold anywhere on the canvas to leave one.")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 48)
                    }
                    groupList(groups(open))
                    if !resolved.isEmpty {
                        Button { withAnimation(reduceMotion ? nil : .snappy) { showResolved.toggle() } } label: {
                            HStack(spacing: 6) {
                                Text("Resolved (\(resolved.count))")
                                Image(systemName: "chevron.right").rotationEffect(.degrees(showResolved ? 90 : 0))
                                Spacer(minLength: 0)
                            }
                            .font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                            .padding(.vertical, 14).contentShape(Rectangle())
                        }
                        .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                        if showResolved { groupList(groups(resolved)).opacity(0.6) }
                    }
                    if !open.isEmpty {
                        Label("Press and hold on the canvas to comment.", systemImage: "hand.point.up.left")
                            .font(.caption).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity).padding(.vertical, 18)
                    }
                }
                .padding(.horizontal, 20)
            }
        }
    }

    @ViewBuilder private func groupList(_ groups: [Group]) -> some View {
        ForEach(groups) { group in
            Text(group.title)
                .font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
                .padding(.top, 16).padding(.bottom, 2)
            ForEach(group.threads) { thread in
                Button { show(thread) } label: { ThreadRow(thread: thread) }
                    .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                    .accessibilityHint("Shows the comment on the canvas")
            }
        }
    }

    /// Close the list and show the thread at its pin.
    private func show(_ thread: Thread) {
        model.commentDraft = nil
        model.focusedCommentID = thread.root.id
        model.flyToCommentID = thread.root.id
        if let closePanel { closePanel() } else { dismiss() }
    }

    private struct ThreadRow: View {
        let thread: Thread

        var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                CommentRow(comment: thread.root, lineLimit: 3)
                if !thread.replies.isEmpty {
                    Text("\(thread.replies.count) \(thread.replies.count == 1 ? "reply" : "replies") · "
                         + Date(timeIntervalSince1970: thread.lastAt / 1000).formatted(.relative(presentation: .named)))
                        .font(.caption.weight(.medium)).foregroundStyle(.tint)
                        .padding(.leading, 38)
                }
            }
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
    }
}

private struct CommentRow: View {
    let comment: CanvasComment
    var lineLimit: Int? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(commentInitials(comment.from))
                .font(.caption.weight(.semibold)).foregroundStyle(.white)
                .frame(width: 28, height: 28)
                // Solid, as the person's pin on the canvas: a tint vanishes on the glass panel.
                .background(Color(uiColor: commentAuthorColor(comment.from)), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(comment.from).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Text(Date(timeIntervalSince1970: comment.at / 1000).formatted(.relative(presentation: .named)))
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                if let lineLimit {
                    Text(comment.text).font(.subheadline).lineLimit(lineLimit)
                } else {
                    Text(comment.text).font(.subheadline).textSelection(.enabled)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}


/// Canvas panning must not trigger UINavigationController's edge-swipe navigation.
private struct CanvasBackSwipeGuard: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {}
    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) {
        controller.restoreGesture()
    }

    final class Controller: UIViewController {
        private var gestures: [(UIGestureRecognizer, Bool)] = []

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard let navigationController, gestures.isEmpty else { return }
            var backGestures = [navigationController.interactivePopGestureRecognizer].compactMap { $0 }
            #if compiler(>=6.2) // iOS 26 SDK; CI still builds with Xcode 16
            if #available(iOS 26.0, *), let contentSwipe = navigationController.interactiveContentPopGestureRecognizer {
                backGestures.append(contentSwipe)
            }
            #endif
            gestures = backGestures.map { ($0, $0.isEnabled) }
            for (gesture, _) in gestures { gesture.isEnabled = false }
        }

        override func viewWillDisappear(_ animated: Bool) {
            restoreGesture()
            super.viewWillDisappear(animated)
        }

        func restoreGesture() {
            for (gesture, enabled) in gestures { gesture.isEnabled = enabled }
            gestures.removeAll()
        }
    }
}

/// A comment card floating at its pin, the way the web and Figma open a thread: beside
/// the pin where there is room, else under or over it, kept clear of the screen's edges
/// and of the composer at the bottom. It follows the pin as the camera moves.
private struct CommentPopover: View {
    @ObservedObject var model: CanvasModel
    @ObservedObject var anchor: CommentAnchor
    /// Room the canvas tools take at the trailing edge.
    var trailingInset: CGFloat = 0
    @State private var cardHeight: CGFloat = 0

    private static let margin: CGFloat = 12
    private static let gap: CGFloat = 8
    /// The pin's bubble, whose bottom-left corner is the anchor.
    private static let pin: CGFloat = 28

    var body: some View {
        GeometryReader { proxy in
            if let place = anchor.place, hasCard {
                let area = proxy.frame(in: .global)
                let room = CGSize(width: area.width - trailingInset, height: area.height)
                let width = min(340, max(room.width - 2 * Self.margin, 0))
                let bottom = area.height - model.composerHeight - 12 - Self.gap
                // Never taller than the space above the composer (a phone with the keyboard
                // up): the thread's messages shrink and scroll instead.
                let maxHeight = max(bottom - Self.margin, 0)
                let height = min(cardHeight, maxHeight)
                let spot: CGPoint = switch place {
                case .at(let point):
                    self.place(pin: CGPoint(x: point.x - area.minX, y: point.y - area.minY),
                               width: width, height: height, in: room, bottom: bottom)
                case .pinless:
                    // Nothing to point at: docked above the composer, as the card used to be.
                    CGPoint(x: max((area.width - width) / 2, Self.margin), y: max(bottom - height, Self.margin))
                }
                card(maxHeight: maxHeight)
                    .frame(width: width)
                    .fixedSize(horizontal: false, vertical: true)
                    .background(GeometryReader { card in
                        Color.clear.preference(key: CommentCardHeightKey.self, value: card.size.height)
                    })
                    .offset(x: spot.x, y: spot.y)
                    // Unmeasured, it would show a frame at the wrong height first.
                    .opacity(cardHeight > 0 ? 1 : 0)
                    .transition(.opacity)
            }
        }
        .onPreferenceChange(CommentCardHeightKey.self) { cardHeight = $0 }
    }

    private var hasCard: Bool {
        model.commentDraft != nil || model.focusedCommentID.map { id in model.comments.contains { $0.id == id } } == true
    }

    @ViewBuilder private func card(maxHeight: CGFloat) -> some View {
        if let id = model.focusedCommentID, model.comments.contains(where: { $0.id == id }) {
            PinnedThreadCard(model: model, rootID: id, maxHeight: maxHeight).id(id)
        } else if model.commentDraft != nil {
            NewCommentCard(model: model)
        }
    }

    /// The card's top-left: right of the pin, else left of it, else under it, else over it,
    /// always inside the screen and above the composer, so a pin panned off an edge
    /// leaves its card at that edge.
    private func place(pin: CGPoint, width: CGFloat, height: CGFloat, in size: CGSize, bottom: CGFloat) -> CGPoint {
        let top = Self.margin
        let lowest = max(top, bottom - height)
        let rightmost = max(size.width - Self.margin - width, Self.margin)
        let spot: CGPoint
        if pin.x + Self.pin + Self.gap + width <= size.width - Self.margin {
            spot = CGPoint(x: pin.x + Self.pin + Self.gap, y: pin.y - Self.pin)
        } else if pin.x - Self.gap - width >= Self.margin {
            spot = CGPoint(x: pin.x - Self.gap - width, y: pin.y - Self.pin)
        } else {
            let x = pin.x + Self.pin / 2 - width / 2
            let below = pin.y + Self.gap
            spot = below + height <= bottom ? CGPoint(x: x, y: below) : CGPoint(x: x, y: pin.y - Self.pin - Self.gap - height)
        }
        return CGPoint(x: min(max(spot.x, Self.margin), rightmost), y: min(max(spot.y, top), lowest))
    }
}

private struct CommentCardHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The card a long-press opens: one new comment at the pressed spot, apart from
/// the Comments list, the way the web's Comment tool asks right at the pin.
private struct NewCommentCard: View {
    @ObservedObject var model: CanvasModel
    @State private var text = ""
    @State private var sending = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var canPost: Bool { !sending && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Label(model.commentDraft?.label ?? "", systemImage: "mappin").lineLimit(1)
                Spacer(minLength: 0)
                Button { model.commentDraft = nil } label: { Image(systemName: "xmark").font(.caption.weight(.semibold)) }
                    .buttonStyle(StudioPressStyle()).frame(width: 28, height: 28).contentShape(Rectangle())
                    .accessibilityLabel("Cancel comment")
            }
            .font(.caption.weight(.medium)).foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            HStack(alignment: .center, spacing: 8) {
                TextField("Add a comment…", text: $text, axis: .vertical)
                    .lineLimit(1...5).focused($focused)
                    .padding(.horizontal, 6).padding(.vertical, 7)
                ComposerSendButton(enabled: canPost, sending: sending, label: "Post comment", action: post)
            }
            if let error { Text(error).font(.caption).foregroundStyle(.red).padding(.horizontal, 6) }
        }
        .padding(10)
        .modifier(ComposerGlass(cornerRadius: 22))
        .onAppear { focused = true }
        // A new spot pressed while the card is open keeps what was typed.
    }

    private func post() {
        sending = true
        error = nil
        Task {
            do { try await model.postDraft(text); text = "" } catch { self.error = error.localizedDescription }
            sending = false
        }
    }
}

/// One thread, opened by tapping its pin: its messages and a reply field, without
/// the frame line the full list needs (the pin already shows where it is).
private struct PinnedThreadCard: View {
    @ObservedObject var model: CanvasModel
    let rootID: String
    /// The whole card's limit; the messages give way first.
    var maxHeight: CGFloat = .infinity
    @State private var text = ""
    @State private var sending = false
    @State private var error: String?

    private var root: CanvasComment? { model.comments.first { $0.id == rootID } }
    private var replies: [CanvasComment] {
        model.comments.filter { $0.parentId == rootID }.sorted { $0.at < $1.at }
    }
    private var canPost: Bool { !sending && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let root { CommentRow(comment: root) }
                    ForEach(replies) { CommentRow(comment: $0) }
                }
                .padding(.horizontal, 6).padding(.top, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // The reply row and padding take about 80 pt of the card.
            .frame(maxHeight: max(min(240, maxHeight - 80), 44))
            .fixedSize(horizontal: false, vertical: true)
            .overlay(alignment: .topTrailing) {
                Button { model.focusedCommentID = nil } label: { Image(systemName: "xmark").font(.caption.weight(.semibold)) }
                    .buttonStyle(StudioPressStyle()).foregroundStyle(.secondary)
                    .frame(width: 28, height: 28).contentShape(Rectangle())
                    .accessibilityLabel("Close thread")
            }
            HStack(alignment: .center, spacing: 8) {
                TextField("Reply…", text: $text, axis: .vertical)
                    .lineLimit(1...5)
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .background(.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
                ComposerSendButton(enabled: canPost, sending: sending, label: "Post reply", action: post)
            }
            if let error { Text(error).font(.caption).foregroundStyle(.red).padding(.horizontal, 6) }
        }
        .padding(10)
        .modifier(ComposerGlass(cornerRadius: 22))
    }

    private func post() {
        sending = true
        error = nil
        Task {
            do { try await model.reply(text, to: rootID); text = "" } catch { self.error = error.localizedDescription }
            sending = false
        }
    }
}
