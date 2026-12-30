import SwiftUI

/// Owned by the library, so navigating away never discards an unsent brief.
struct AgentDraft {
    var text = ""
    var assignment = AgentAssignment.automatic
    var canvasID: String?
    var sending = false
    var issue: String?
    var receipt: CanvasSummary?
}

struct WorkingAgentsView: View {
    let client: TondoClient
    @Binding var draft: AgentDraft
    @FocusState.Binding var writing: Bool
    let createCanvas: () -> Void
    let openCanvas: (CanvasSummary) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme
    @State private var canvases: [CanvasSummary] = []
    @State private var loading = true
    @State private var updatedAt: Date?
    @State private var error: String?
    @State private var choosingCanvas = false
    @State private var requestNewCanvas = false
    @State private var query = ""
    @State private var selectedStarter: BriefStarter?
    @State private var browsingStarters = false
    @State private var pendingStarter: BriefStarter?
    @State private var refreshing = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shortWindow: Bool { height == .compact && !typeSize.isAccessibilitySize }
    private var target: CanvasSummary? { canvases.first { $0.id == draft.canvasID } }
    private var agent: String { draft.assignment == .automatic ? "Orbit" : draft.assignment.label }
    private var brief: String { draft.text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var recent: [CanvasSummary] { canvases.sorted { $0.updatedAt > $1.updatedAt } }

    private var activeCanvases: [CanvasSummary] {
        canvases.filter { !($0.activeTasks ?? []).isEmpty }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        GeometryReader { area in
            content(area: area.size)
        }
    }

    private func content(area: CGSize) -> some View {
        let hasSpace = area.height > 430 && !typeSize.isAccessibilitySize
        let showArt = !shortWindow && hasSpace && (activeCanvases.isEmpty || area.height > 740 || writing)
        let composing = target != nil || !brief.isEmpty
        let artSize: CGFloat = writing ? 90 : (area.height > 840 ? 178 : (composing ? 102 : 134))
        let topInset: CGFloat = shortWindow ? 6 : (showArt ? 24 : 12)
        return ScrollViewReader { reader in
            ScrollView {
                VStack(spacing: 0) {
                    if loading && canvases.isEmpty {
                        ProgressView("Checking agent activity…").padding(.top, 56)
                    } else {
                        HStack(spacing: 24) {
                            if shortWindow && !writing {
                                VStack(spacing: 4) {
                                    portrait(size: 106)
                                    quickStartsButton
                                }
                            }
                            VStack(spacing: 18) {
                                if showArt {
                                    portrait(size: artSize)
                                        .frame(maxWidth: .infinity)
                                        .overlay(alignment: .topTrailing) {
                                            if writing { dismissKeyboard }
                                        }
                                }
                                if !writing && (!composing || area.height > 840) {
                                    Text("What are we making?")
                                        .font(shortWindow ? .title3.bold() : .title.bold())
                                        .tracking(-0.9).multilineTextAlignment(.center)
                                        .foregroundStyle(ComposerColors.action)
                                        .accessibilityAddTraits(.isHeader)
                                }
                                composer(inlineDone: writing && !showArt).id("brief")
                                feedback
                            }
                            .frame(maxWidth: 620)
                        }
                        .padding(.horizontal, 18)
                        .padding(.top, area.height > 840 ? 46 : topInset)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: showArt)
                        if !writing {
                            if !activeCanvases.isEmpty { activity.padding(.horizontal, 18).padding(.top, 24) }
                            if error == nil && !shortWindow {
                                if !activeCanvases.isEmpty && area.height < 740 {
                                    quickStartsButton.padding(.top, 16)
                                } else {
                                    starters(available: min(area.width, 940)).padding(.top, 28)
                                }
                            }
                        }
                    }
                }
                .frame(maxWidth: 940).frame(maxWidth: .infinity)
                .padding(.bottom, 18)
            }
            .animation(StudioMotion.fade, value: loading)
            .scrollDismissesKeyboard(.interactively)
            .overlay(alignment: .bottom) {
                if shortWindow && !writing {
                    LinearGradient(colors: [libraryPaper.opacity(0), libraryPaper],
                                   startPoint: .top, endPoint: .bottom)
                        .frame(height: 16).allowsHitTesting(false)
                }
            }
            .onChange(of: writing) { focused in
                if focused { reader.scrollTo("brief", anchor: .center) }
            }
        }
        .background(libraryPaper)
        .onChange(of: draft.text) { value in
            if !value.isEmpty { draft.receipt = nil }
            draft.issue = nil
        }
        .onChange(of: draft.assignment) { _ in
            draft.issue = nil
            draft.receipt = nil
        }
        .sheet(isPresented: $choosingCanvas, onDismiss: {
            query = ""
            if requestNewCanvas { requestNewCanvas = false; createCanvas() }
        }) { canvasPicker }
        .sheet(isPresented: $browsingStarters, onDismiss: {
            if let pendingStarter {
                self.pendingStarter = nil
                choose(pendingStarter)
            }
        }) {
            NavigationStack {
                ScrollView {
                    let columns = shortWindow ? (typeSize <= .large ? 6 : 3) : (typeSize.isAccessibilitySize ? 1 : 2)
                    starterGrid(columns: columns, limit: BriefStarter.allCases.count)
                        .padding(18)
                }
                .background(libraryPaper)
                .navigationTitle("Quick starts").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { browsingStarters = false } } }
            }
        }
        .alert("Replace your draft?", isPresented: Binding(
            get: { selectedStarter != nil }, set: { if !$0 { selectedStarter = nil } }
        ), presenting: selectedStarter) { starter in
            Button("Replace draft", role: .destructive) { use(starter) }
            Button("Cancel", role: .cancel) {}
        }
        .refreshable { await refresh() }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(nanoseconds: 5_000_000_000) } catch { return }
            }
        }
        .task(id: draft.canvasID) {
            // A canvas created by the library may be newer than the last poll.
            if draft.canvasID != nil && target == nil && !loading { await refresh() }
        }
    }

    private func portrait(size: CGFloat) -> some View {
        ZStack {
            if draft.assignment == .automatic {
                OrbitArtwork(paused: writing || choosingCanvas || browsingStarters || selectedStarter != nil)
            } else {
                Image(systemName: draft.assignment.symbol)
                    .font(.system(size: size * 0.41, weight: .medium))
                    .foregroundStyle(LinearGradient(colors: [.indigo, .purple], startPoint: .bottomLeading, endPoint: .topTrailing))
                    .frame(width: size * 0.86, height: size * 0.86)
                    .background(.thinMaterial, in: Circle())
                    .shadow(color: Color.indigo.opacity(0.14), radius: 14, y: 6)
            }
        }
        .frame(width: size, height: size)
        .background {
            if draft.assignment != .automatic {
                RadialGradient(colors: [.indigo.opacity(scheme == .dark ? 0.17 : 0.11), .clear],
                               center: .center, startRadius: size * 0.12, endRadius: size * 0.67)
                    .frame(width: size * 2, height: size * 2)
            }
        }
        .accessibilityHidden(true)
    }

    private var agentMenu: some View {
        Menu {
            Picker("Agent", selection: $draft.assignment) {
                Label("Orbit", systemImage: "circle.hexagongrid").tag(AgentAssignment.automatic)
                ForEach(SpecialistAgent.allCases) { role in
                    Label(role.name, systemImage: role.symbol).tag(AgentAssignment.specialist(role))
                }
            }
        } label: {
            HStack(spacing: 6) {
                AgentIdentity(name: agent).frame(width: 17, height: 17)
                Text(agent).font(.subheadline.weight(.medium))
            }
            .foregroundStyle(ComposerColors.action)
            .padding(.horizontal, 6).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(StudioPressStyle())
        .accessibilityLabel("Choose agent").accessibilityValue(agent)
    }

    private var canvasButton: some View {
        let needsCanvas = target == nil && !brief.isEmpty
        return HStack(spacing: 0) {
            Button {
                writing = false
                choosingCanvas = true
            } label: {
                HStack(spacing: 7) {
                    if let target {
                        LibraryPreview(canvas: target, origin: client.server.origin, row: true)
                            .frame(width: 26, height: 24).clipShape(RoundedRectangle(cornerRadius: 6))
                            .accessibilityHidden(true)
                    } else {
                        Image(systemName: "plus").font(.footnote.weight(.semibold))
                    }
                    Text(target?.name ?? (needsCanvas ? "Choose canvas" : "Canvas"))
                        .lineLimit(1).font(.subheadline.weight(.medium))
                }
                .padding(.leading, target == nil ? 12 : 6).padding(.trailing, target == nil ? 12 : 0)
                .padding(.vertical, 10).frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Choose canvas").accessibilityValue(target?.name ?? "None")
            if target != nil {
                Button {
                    draft.canvasID = nil
                    draft.receipt = nil
                    draft.issue = nil
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(ComposerColors.muted)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Remove canvas from brief")
            }
        }
        .buttonStyle(StudioPressStyle())
        .background {
            Capsule().fill(Color.primary.opacity(0.055))
                .overlay { if needsCanvas { Capsule().strokeBorder(ComposerColors.action.opacity(0.45)) } }
                .padding(.vertical, 4)
        }
    }

    private var sendButton: some View {
        ComposerSendButton(enabled: !brief.isEmpty && target != nil && error == nil,
                           sending: draft.sending, label: "Send design task", action: submit)
    }

    private var dismissKeyboard: some View {
        Button { writing = false } label: {
            Text("Done").font(.subheadline.weight(.semibold))
                .padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(StudioPressStyle())
        .accessibilityLabel("Dismiss keyboard")
    }

    private func composer(inlineDone: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)
        return VStack(alignment: .leading, spacing: shortWindow ? 4 : 10) {
            if target != nil { canvasButton }
            HStack(alignment: .top, spacing: 0) {
                TextField("Design brief", text: $draft.text,
                          prompt: Text("Describe your design…").foregroundColor(ComposerColors.muted.opacity(0.88)),
                          axis: .vertical)
                    .font(.body).lineLimit(1...(shortWindow ? 2 : 5))
                    .textFieldStyle(.plain).focused($writing)
                    .accessibilityLabel("Design brief")
                    .frame(maxWidth: .infinity, minHeight: shortWindow ? 28 : (target == nil ? 64 : 48), alignment: .topLeading)
                    .contentShape(Rectangle()).onTapGesture { writing = true }
                    .padding(.horizontal, 9)
                if inlineDone { dismissKeyboard }
            }
            ViewThatFits(in: .horizontal) {
                if target == nil {
                    HStack(spacing: 8) {
                        canvasButton
                        Spacer(minLength: 0)
                        agentMenu
                        sendButton
                    }
                }
                VStack(alignment: .leading, spacing: 2) {
                    if target == nil { canvasButton }
                    HStack(spacing: 6) {
                        agentMenu
                        Spacer(minLength: 0)
                        sendButton
                    }
                }
            }
        }
        .padding(.horizontal, 12).padding(.top, target != nil ? 10 : (shortWindow ? 14 : 21)).padding(.bottom, 10)
        .foregroundStyle(ComposerColors.action)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: shape)
        .overlay(shape.strokeBorder(Color.primary.opacity(writing ? 0.22 : 0.08)))
        .shadow(color: .black.opacity(scheme == .dark ? 0.19 : 0.055), radius: 15, y: 6)
        .disabled(draft.sending)
    }

    @ViewBuilder private var feedback: some View {
        if let message = error ?? draft.issue {
            VStack(spacing: 4) {
                Label(message, systemImage: "exclamationmark.circle").font(.callout).multilineTextAlignment(.leading)
                if error != nil {
                    Button("Try again") { Task { await refresh() } }.frame(minHeight: 44)
                }
            }
        } else if let canvas = draft.receipt, brief.isEmpty, !writing, canvas.id == target?.id,
                  !activeCanvases.contains(where: { $0.id == canvas.id }) {
            Button { openCanvas(canvas) } label: {
                Label("Sent to \(canvas.name)", systemImage: "checkmark.circle")
                    .frame(minHeight: 44)
            }.font(.subheadline.weight(.medium)).accessibilityHint("Opens the canvas")
        }
    }

    private var canvasPicker: some View {
        let results = recent.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
        return NavigationStack {
            List {
                Button { requestNewCanvas = true; choosingCanvas = false } label: {
                    Label("New canvas", systemImage: "plus").frame(minHeight: 44)
                }
                if results.isEmpty && !query.isEmpty { Text("No matching canvases").foregroundStyle(.secondary) }
                ForEach(results) { canvas in
                    Button {
                        draft.canvasID = canvas.id
                        draft.receipt = nil
                        draft.issue = nil
                        choosingCanvas = false
                    } label: {
                        HStack(spacing: 13) {
                            LibraryPreview(canvas: canvas, origin: client.server.origin, row: true)
                                .frame(width: 56, height: 44).clipShape(RoundedRectangle(cornerRadius: 10))
                            Text(canvas.name).font(.subheadline.weight(.medium)).multilineTextAlignment(.leading)
                            Spacer()
                            if draft.canvasID == canvas.id { Image(systemName: "checkmark") }
                        }
                        .frame(minHeight: 64).contentShape(Rectangle())
                    }
                    .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                    .accessibilityAddTraits(draft.canvasID == canvas.id ? [.isSelected] : [])
                    .listRowInsets(EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14))
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search canvases")
            .navigationTitle("Choose a canvas").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { choosingCanvas = false } } }
        }
    }

    private var quickStartsButton: some View {
        Button { browsingStarters = true } label: {
            Label("Quick starts", systemImage: "square.grid.2x2")
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(StudioPressStyle())
        .disabled(draft.sending)
    }

    private func starters(available: CGFloat) -> some View {
        let options = BriefStarter.allCases
        let columns: Int
        if typeSize.isAccessibilitySize { columns = 1 }
        else if available >= 730 && typeSize <= .large { columns = options.count }
        else { columns = available < 360 || typeSize > .large ? 2 : 3 }
        let limit = typeSize.isAccessibilitySize ? 2 : columns
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Quick starts").font(.title3.bold()).tracking(-0.4).accessibilityAddTraits(.isHeader)
                Spacer()
                if options.count > limit {
                    Button("See all") { browsingStarters = true }
                        .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                        .accessibilityLabel("See all quick starts")
                }
            }.frame(minHeight: 44)
            starterGrid(columns: columns, limit: limit)
        }.padding(.horizontal, 18).disabled(draft.sending)
    }

    private func starterGrid(columns: Int, limit: Int) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: columns), spacing: 18) {
            ForEach(BriefStarter.allCases.prefix(limit), id: \.self) { starter in
                Button {
                    if browsingStarters {
                        pendingStarter = starter
                        browsingStarters = false
                    } else { choose(starter) }
                } label: {
                    VStack(alignment: .leading, spacing: 9) {
                        StarterPrint(starter: starter)
                        Text(starter.rawValue).font(.subheadline.weight(.medium)).multilineTextAlignment(.leading)
                    }
                }
                .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                .accessibilityHint("Fill in an editable design brief")
            }
        }
    }

    private func choose(_ starter: BriefStarter) {
        if brief.isEmpty { use(starter) } else { selectedStarter = starter }
    }

    private func use(_ starter: BriefStarter) {
        draft.text = starter.prompt
        draft.issue = nil
        draft.receipt = nil
        writing = true
    }

    private func submit() {
        guard !draft.sending, !brief.isEmpty, error == nil, let canvas = target else { return }
        let title = brief, assignment = draft.assignment
        draft.sending = true
        draft.issue = nil
        writing = false
        Task { @MainActor in
            do {
                var pick: RunnerPick?
                if let saved = RunnerPick.saved {
                    let runners: AgentRunners = try await client.get("/api/agent-runners")
                    pick = runners.resolve(saved)?.pick
                }
                let request = CardQueueRequest(title: title, scope: nil, assignment: assignment, runner: pick)
                _ = try await client.queueCard(request, in: canvas.id)
                draft.text = ""
                draft.receipt = canvas
                draft.sending = false
                await refresh()
            } catch {
                draft.sending = false
                draft.issue = error.localizedDescription
            }
        }
    }

    private var activity: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .firstTextBaseline) {
                Text("Activity").font(.title3.bold()).tracking(-0.4)
                Spacer()
                if let updatedAt {
                    Text("Updated \(updatedAt.formatted(date: .omitted, time: .shortened))")
                        .font(.caption).foregroundStyle(ComposerColors.muted)
                }
            }
            LazyVGrid(columns: [GridItem(typeSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 324), spacing: 16, alignment: .top)], spacing: 16) {
                ForEach(activeCanvases) { canvas in
                    Button { openCanvas(canvas) } label: {
                        activityCard(canvas)
                    }
                    .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                    .multilineTextAlignment(.leading)
                    .accessibilityHint("Opens the canvas")
                }
            }
        }
    }

    private func activityCard(_ canvas: CanvasSummary) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                LibraryPreview(canvas: canvas, origin: client.server.origin, row: true)
                    .frame(width: 48, height: 44).clipShape(RoundedRectangle(cornerRadius: 10))
                    .accessibilityHidden(true)
                Text(canvas.name).font(.headline)
                Spacer()
            }.frame(minHeight: 44)
            Divider()
            let tasks = (canvas.activeTasks ?? []).sorted {
                if $0.agentName.isEmpty != $1.agentName.isEmpty { return !$0.agentName.isEmpty }
                return $0.startedAt > $1.startedAt
            }
            ForEach(tasks) { task in
                HStack(alignment: .top, spacing: 12) {
                    if task.agentName.isEmpty { Image(systemName: "clock").foregroundStyle(.secondary).frame(width: 26, height: 26) }
                    else { AgentIdentity(name: task.agentName).frame(width: 21, height: 21).frame(width: 26) }
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text(task.agentName.isEmpty ? "Queued" : task.agentName).font(.subheadline.bold())
                            Spacer()
                            Text(Date(timeIntervalSince1970: task.startedAt / 1000), style: .relative)
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Text(task.status).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        if let pipeline = task.pipeline, pipeline.count > 1 {
                            let stage = task.stage ?? 0
                            if pipeline.indices.contains(stage) {
                                HStack(spacing: 8) {
                                    ProgressView(value: Double(stage + 1), total: Double(pipeline.count))
                                        .tint(ComposerColors.action).frame(maxWidth: 76).accessibilityHidden(true)
                                    Text("Stage \(stage + 1) of \(pipeline.count)").font(.caption).foregroundStyle(ComposerColors.muted)
                                }
                            }
                        }
                    }
                }.padding(.bottom, 6)
            }
        }
        .padding(16)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 22))
        .contentShape(RoundedRectangle(cornerRadius: 22))
    }

    @MainActor private func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        let openBefore = AgentLiveActivities.shared.openActivityIDs(client: client)
        do {
            let result: [CanvasSummary] = try await client.get("/api/canvases")
            guard !Task.isCancelled else { return }
            // An older server must not look like an idle team.
            guard result.isEmpty || result.allSatisfy({ $0.activeTasks != nil }) else {
                canvases = []; updatedAt = nil
                error = "Update your Tondo server to see working agents here."
                loading = false
                return
            }
            canvases = result; updatedAt = Date(); error = nil
            await AgentLiveActivities.shared.reconcile(canvases: result, openBefore: openBefore, client: client)
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
        loading = false
    }
}

private enum BriefStarter: String, CaseIterable {
    case poster = "Event poster", palette = "Color palette", type = "Type study"
    case app = "App screen", landing = "Landing page", identity = "Logo studies"

    var prompt: String {
        switch self {
        case .poster: return "Design a poster for a late-night gallery opening. Use oversized type, an abstract cobalt print and a clear date and location."
        case .palette: return "Build a five-color palette for this project. Show hex values, accessible text pairings and one example of each color in use."
        case .type: return "Create a type specimen pairing an editorial serif with a clean sans. Show a headline, a pull quote and body text with sizes and line spacing."
        case .app: return "Create a mobile activity dashboard with a daily goal, a weekly trend and an action to start a new session."
        case .landing: return "Design a landing page for an independent studio. Lead with one striking project, then show selected work and a clear contact link."
        case .identity: return "Explore three distinct logo directions for this project. Show each in black and white, at display size and as a small app icon."
        }
    }
}

/// Each print is rendered in a common 128 × 102 space so the artwork can
/// adapt to split-view widths without depending on the user's canvas content.
private struct StarterPrint: View {
    let starter: BriefStarter
    private let ink = Color(red: 0.09, green: 0.085, blue: 0.10)
    private let cream = Color(red: 1, green: 0.96, blue: 0.82)
    private let blue = Color(red: 0.12, green: 0.20, blue: 0.95)

    var body: some View {
        Color.clear.aspectRatio(128.0 / 102, contentMode: .fit)
            .overlay {
                GeometryReader { proxy in
                    printArt.frame(width: 128, height: 102)
                        .scaleEffect(proxy.size.width / 128, anchor: .topLeading)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .accessibilityHidden(true)
    }

    @ViewBuilder private var printArt: some View {
        switch starter {
        case .poster:
            ZStack {
                blue
                ForEach(0..<19) { i in
                    Ellipse().stroke(cream, lineWidth: 1.65)
                        .frame(width: 155, height: 51)
                        .rotationEffect(.degrees(-56 + Double(i) * 3.1))
                        .offset(x: CGFloat(i - 9) * 1.4)
                }
            }
        case .palette:
            ZStack {
                Color(red: 0.87, green: 0.84, blue: 0.78)
                let colors = [ink, Color(red: 0.43, green: 0.54, blue: 0.32), Color(red: 0.83, green: 0.94, blue: 0.42), cream, Color(red: 1, green: 0.33, blue: 0.17)]
                ForEach(colors.indices, id: \.self) { i in
                    RoundedRectangle(cornerRadius: 5).fill(colors[i]).frame(width: 34, height: 95)
                        .overlay(alignment: .bottom) { Circle().fill(.white).frame(width: 5, height: 5).padding(10) }
                        .shadow(color: .black.opacity(0.23), radius: 3, x: -1, y: 1)
                        .rotationEffect(.degrees(Double(i - 2) * 20), anchor: UnitPoint(x: 0.5, y: 0.87))
                        .offset(y: 13)
                }
            }
        case .type:
            ZStack {
                Color(red: 0.99, green: 0.48, blue: 0.31)
                Text("Aa").font(.system(size: 81, design: .serif)).tracking(-8).foregroundStyle(ink).fixedSize().offset(x: -3, y: -3)
            }
        case .app:
            ZStack {
                let lime = Color(red: 0.78, green: 0.96, blue: 0.38)
                lime
                RoundedRectangle(cornerRadius: 19).fill(ink)
                    .frame(width: 81, height: 141)
                    .overlay(alignment: .top) {
                        ZStack {
                            Circle().stroke(lime.opacity(0.18), lineWidth: 6)
                            Circle().trim(from: 0, to: 0.74).stroke(lime, style: StrokeStyle(lineWidth: 6, lineCap: .round))
                                .rotationEffect(.degrees(-90))
                            Text("74%").font(.system(size: 14, weight: .semibold, design: .rounded)).foregroundStyle(.white)
                        }.frame(width: 50, height: 50).padding(.top, 20)
                    }
                    .rotationEffect(.degrees(11)).offset(y: 32)
            }
        case .landing:
            ZStack(alignment: .topLeading) {
                Color(red: 0.69, green: 0.72, blue: 0.95)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 3) { ForEach(0..<3) { _ in Circle().frame(width: 3, height: 3) } }
                    Text("Studio.").font(.system(size: 24, weight: .bold)).tracking(-1.4)
                    ZStack {
                        ink
                        ForEach(0..<12) { i in
                            Capsule().fill(cream).frame(width: 68, height: 6).rotationEffect(.degrees(Double(i) * 15))
                        }
                    }.frame(width: 96, height: 62)
                }.padding(9).foregroundStyle(ink).background(.white, in: RoundedRectangle(cornerRadius: 8))
                    .compositingGroup().shadow(radius: 3).rotationEffect(.degrees(-8)).offset(x: 13, y: 15)
            }
        case .identity:
            ZStack {
                ink
                ForEach(0..<4) { i in
                    Capsule().fill(cream).frame(width: 33, height: 46)
                        .offset(x: -16, y: -16).rotationEffect(.degrees(Double(i) * 90 + 20))
                }
            }
        }
    }
}
