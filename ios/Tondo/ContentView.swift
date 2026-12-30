import AuthenticationServices
import SwiftUI

struct ContentView: View {
    @State private var server = ServerAddress.atLaunch(
        saved: UserDefaults.standard.string(forKey: "serverOrigin"),
        deployment: Bundle.main.object(forInfoDictionaryKey: "TondoServerOrigin") as? String
    )
    @State private var pendingLink: CanvasLink?

    var body: some View {
        if let server {
            ConnectedWorkspace(server: server, pendingLink: $pendingLink)
        } else {
            ServerSetup { selection in
                if pendingLink?.serverOrigin != selection.origin.absoluteString { pendingLink = nil }
                UserDefaults.standard.set(selection.origin.absoluteString, forKey: "serverOrigin")
                withAnimation(StudioMotion.fade) { server = selection }
            }
            .onOpenURL { url in
                // A link may point to a canvas, but it cannot choose where credentials go.
                guard let link = CanvasLink.parse(url), ServerAddress(link.serverOrigin) != nil else { return }
                pendingLink = link
            }
        }
    }
}

private struct ServerSetup: View {
    let connect: (ServerAddress) -> Void
    @State private var address = ""
    @State private var invalid = false
    @FocusState private var focused: Bool

    private func submit() {
        guard let server = ServerAddress(address) else {
            invalid = true
            focused = true
            return
        }
        focused = false
        connect(server)
    }

    var body: some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    TondoWordmark(width: 142)
                        .padding(.bottom, 8)
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Connect to your server")
                            .font(.custom("Inter-Regular_Medium", size: 32, relativeTo: .largeTitle))
                            .tracking(-0.7).accessibilityAddTraits(.isHeader)
                        Text("Enter the web address where you use Tondo, or ask your workspace owner for it.")
                            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Server address").font(.subheadline.weight(.semibold))
                            .accessibilityHidden(true)
                        HStack(spacing: 10) {
                            Image(systemName: "globe").foregroundStyle(.secondary).accessibilityHidden(true)
                            TextField("Server address", text: $address, prompt: Text(verbatim: "https://studio.example.com"))
                                .keyboardType(.URL).textContentType(.URL)
                                .autocorrectionDisabled().textInputAutocapitalization(.never)
                                .focused($focused).submitLabel(.go).onSubmit(submit)
                                .onChange(of: address) { _ in invalid = false }
                                .accessibilityLabel("Server address")
                                .accessibilityIdentifier("setup.server")
                                .frame(minHeight: 52)
                        }
                        .padding(.horizontal, 16)
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
                        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(
                            Color.primary.opacity(focused ? 0.6 : 0.15), lineWidth: focused ? 1.5 : 1))
                        .contentShape(Rectangle()).onTapGesture { focused = true }
                        if invalid {
                            Label("Use an HTTPS address without a page path, query or login details.",
                                  systemImage: "exclamationmark.circle")
                                .font(.footnote).foregroundStyle(.red)
                        }
                    }
                    Button(action: submit) {
                        Text("Continue").font(.headline)
                            .frame(maxWidth: .infinity, minHeight: 52)
                            .foregroundStyle(Color(uiColor: .systemBackground))
                            .background(ComposerColors.action, in: RoundedRectangle(cornerRadius: 16))
                    }
                    .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                    .accessibilityIdentifier("setup.continue")
                }
                .padding(24)
                .frame(maxWidth: 480, minHeight: bounds.size.height)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .tint(.primary)
    }
}

/// No network, session import, analytics or activity registration before server selection.
private struct ConnectedWorkspace: View {
    @StateObject private var app: AppModel
    @Binding var pendingLink: CanvasLink?

    init(server: ServerAddress, pendingLink: Binding<CanvasLink?>) {
        _app = StateObject(wrappedValue: AppModel(server: server))
        _pendingLink = pendingLink
    }
    @State private var settings = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            if app.loading {
                VStack(spacing: 20) { TondoWordmark(); ProgressView("Opening your workspace…") }
            } else if app.user == nil {
                SignInView(app: app, settings: $settings).analyticsScreen("Sign in")
            } else {
                LibraryView(app: app, settings: $settings, pendingLink: $pendingLink)
            }
        }
        .animation(StudioMotion.fade, value: app.loading)
        .animation(StudioMotion.fade, value: app.user == nil)
        .tint(.primary)
        .onOpenURL { url in
            guard let link = CanvasLink.parse(url), link.serverOrigin == app.client.server.origin.absoluteString else { return }
            pendingLink = link
            settings = false
        }
        .task { await app.restore() }
        /* a setup that ran out of retries (offline at launch) tries again on each return */
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            Analytics.shared.start(server: app.client.server)
        }
        .sheet(isPresented: $settings) { NativeSettings(app: app).tint(.primary).analyticsScreen("Settings") }
    }
}

private struct TondoWordmark: View {
    var width: CGFloat = 110
    var body: some View {
        Image("TondoDough").resizable().scaledToFit()
            .frame(width: width)
            .foregroundStyle(.primary)
            .accessibilityLabel("Tondo")
    }
}

private struct SignInView: View {
    @ObservedObject var app: AppModel
    @Binding var settings: Bool
    @State private var email = ""
    @State private var password = ""
    @State private var name = ""
    @State private var registering = false
    @State private var submitting = false
    @State private var error: String?
    /// The raw nonce behind the Apple request in flight; its hash is in the identity token.
    @State private var appleNonce = ""
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private enum Field { case name, email, password }
    @FocusState private var focused: Field?
    private var canSubmit: Bool {
        !submitting && !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !password.isEmpty && (!registering || !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private func submit() {
        guard canSubmit else { return }
        focused = nil
        submitting = true
        error = nil
        Task {
            defer { submitting = false }
            do {
                try await app.signIn(email: email, password: password, name: registering ? name : nil)
                password = ""
            } catch { self.error = error.localizedDescription }
        }
    }

    private var offersProviders: Bool { app.providers.appleNative || !app.providers.available.isEmpty }

    private func finishAppleSignIn(_ result: Result<ASAuthorization, Error>) {
        switch result {
        case .failure(let failure):
            if (failure as? ASAuthorizationError)?.code != .canceled { error = failure.localizedDescription }
        case .success(let authorization):
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let data = credential.identityToken, let token = String(data: data, encoding: .utf8) else {
                error = "Apple did not return a sign-in token. Try again."
                return
            }
            let nonce = appleNonce
            let name = credential.fullName
            submitting = true
            error = nil
            Task {
                do {
                    try await app.signIn(appleIdentityToken: token, nonce: nonce,
                                         givenName: name?.givenName, familyName: name?.familyName)
                } catch { self.error = error.localizedDescription }
                submitting = false
            }
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    TondoWordmark(width: 124).padding(.bottom, 8)
                    VStack(alignment: .leading, spacing: 6) {
                        Text(registering ? "Create an account" : "Sign in")
                            .font(.custom("Inter-Regular_Medium", size: 32, relativeTo: .largeTitle))
                            .tracking(-0.6).accessibilityAddTraits(.isHeader)
                        Button { settings = true } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "server.rack")
                                Text(app.client.server.origin.absoluteString).lineLimit(2).truncationMode(.middle)
                                Image(systemName: "pencil").font(.footnote)
                            }
                            .font(.subheadline).foregroundStyle(.secondary)
                            .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(StudioPressStyle())
                        .disabled(submitting)
                        .accessibilityLabel("Server settings")
                        .accessibilityValue(app.client.server.origin.absoluteString)
                    }
                    if offersProviders {
                        VStack(spacing: 12) {
                            if app.providers.appleNative {
                                SignInWithAppleButton(registering ? .signUp : .signIn) { request in
                                    appleNonce = ProviderSignIn.newChallenge()
                                    request.requestedScopes = [.fullName, .email]
                                    request.nonce = AppleSignIn.hashedNonce(appleNonce)
                                } onCompletion: { result in finishAppleSignIn(result) }
                                .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
                                .frame(height: 50)
                                .disabled(submitting)
                                .accessibilityIdentifier("login.apple")
                            }
                            ForEach(app.providers.available, id: \.self) { provider in
                                Button {
                                    submitting = true
                                    error = nil
                                    Task {
                                        do { try await app.signIn(with: provider) }
                                        catch is SignInCancelled {}
                                        catch { self.error = error.localizedDescription }
                                        submitting = false
                                    }
                                } label: {
                                    HStack(spacing: 10) {
                                        ProviderMark(provider: provider)
                                        Text("\(registering ? "Sign up" : "Sign in") with \(app.providers.label(for: provider))").bold()
                                    }
                                    .frame(maxWidth: .infinity).padding(.vertical, 14)
                                    .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10))
                                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.primary.opacity(0.12)))
                                }
                                .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                                .disabled(submitting)
                                .accessibilityIdentifier("login.\(provider.rawValue)")
                            }
                        }
                        HStack(spacing: 12) {
                            Rectangle().fill(.quaternary).frame(height: 1)
                            Text("or").font(.footnote).foregroundStyle(.secondary)
                            Rectangle().fill(.quaternary).frame(height: 1)
                        }
                    }
                    VStack(spacing: 0) {
                        if registering {
                            TextField("Your name", text: $name).textContentType(.name)
                                .focused($focused, equals: .name).submitLabel(.next)
                                .onSubmit { focused = .email }.padding(.vertical, 16)
                            Divider()
                        }
                        TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("login.email")
                            .focused($focused, equals: .email).submitLabel(.next)
                            .onSubmit { focused = .password }.padding(.vertical, 16)
                        Divider()
                        SecureField("Password", text: $password).textContentType(registering ? .newPassword : .password)
                            .accessibilityIdentifier("login.password")
                            .focused($focused, equals: .password).submitLabel(.go)
                            .onSubmit(submit).padding(.vertical, 16)
                    }
                    .padding(.horizontal, 16)
                    .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
                    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.primary.opacity(0.1)))
                    .disabled(submitting)
                    if let message = error ?? app.error {
                        Label(message, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.red)
                    }
                    Button(action: submit) {
                        HStack(spacing: 10) {
                            if submitting { ProgressView().tint(Color(uiColor: .systemBackground)) }
                            Text(registering ? "Create account" : "Sign in").bold()
                        }
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .background(Color.primary, in: RoundedRectangle(cornerRadius: 15))
                        .opacity(canSubmit || submitting ? 1 : 0.55)
                    }
                    .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                    .disabled(!canSubmit)
                    .accessibilityIdentifier("login.submit")
                    Button(registering ? "Already have an account? Sign in" : "New to Tondo? Create an account") {
                        withAnimation(reduceMotion ? nil : StudioMotion.fade) { registering.toggle() }
                        error = nil
                        focused = registering ? .name : .email
                    }
                    .font(.subheadline.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
                    .disabled(submitting)
                }
                .padding(24).padding(.top, 24).frame(maxWidth: 480).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color(uiColor: .systemGroupedBackground))
            .toolbar(.hidden, for: .navigationBar)
        }
    }
}

/// The provider's own mark, per its sign-in branding guidelines (the same SVGs the web page inlines).
private struct ProviderMark: View {
    let provider: SignInProvider
    var body: some View {
        switch provider {
        case .google: Image("GoogleMark").resizable().frame(width: 18, height: 18).accessibilityHidden(true)
        case .microsoft: Image("MicrosoftMark").resizable().frame(width: 18, height: 18).accessibilityHidden(true)
        case .github: Image("GitHubMark").resizable().frame(width: 18, height: 18).accessibilityHidden(true)
        case .oidc: Image(systemName: "person.badge.key").font(.body).accessibilityHidden(true)
        }
    }
}

/// Both the library list and the permission-checked canvas detail contain these fields.
private struct CanvasDestination: Hashable, Decodable {
    let id: String
    let name: String

    init(_ summary: CanvasSummary) {
        id = summary.id
        name = summary.name
    }
}

// Silver paper behind the library stays fixed as previews scroll. Use the
// same graphite in dark mode on the gallery, agent feed and dock edge.
let libraryPaper = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark ? UIColor(red: 0.083, green: 0.085, blue: 0.098, alpha: 1) : .systemGroupedBackground
})

private struct LibraryView: View {
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject var app: AppModel
    @Binding var settings: Bool
    @State private var query = ""
    @State private var searching = false
    // Searches open as compact results without changing the saved browsing view.
    @State private var searchListMode = true
    @Environment(\.verticalSizeClass) private var verticalSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @Namespace private var tabSelection
    @State private var showingAgents = false
    @State private var agentDraft = AgentDraft()
    @FocusState private var writingTask: Bool
    @FocusState private var searchFocused: Bool
    @AppStorage("library.listMode") private var listMode = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var workspace = "all"
    @Binding var pendingLink: CanvasLink?
    @State private var path: [CanvasDestination] = []
    @State private var linkError: String?
    @State private var creating = false
    @State private var title = ""
    @State private var deleting: CanvasSummary?
    @State private var renaming: CanvasSummary?
    @State private var busy = false
    #if DEBUG
    /// `.task` restarts every time the library reappears, so `-openCanvas` must fire only once.
    @State private var openedLaunchCanvas = false
    #endif

    @AppStorage("library.byName") private var byName = false
    @Environment(\.horizontalSizeClass) private var horizontalSize
    @State private var sidebarHidden = false

    private var filtered: [CanvasSummary] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let items = app.canvases.filter { canvas in
            (term.isEmpty || canvas.name.localizedCaseInsensitiveContains(term)) &&
            (workspace == "all" || (workspace == "personal" ? canvas.workspaceId == nil : canvas.workspaceId == workspace))
        }
        return items.sorted {
            byName ? $0.name.localizedStandardCompare($1.name) == .orderedAscending : $0.updatedAt > $1.updatedAt
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            GeometryReader { proxy in
                let wide = verticalSize != .compact && horizontalSize == .regular && proxy.size.width >= 820 && !typeSize.isAccessibilitySize
                HStack(spacing: 0) {
                    if wide && !sidebarHidden { sidebar }
                    VStack(spacing: 0) {
                        if (!searching || wide) && (!writingTask || wide) {
                            libraryHeader(wide: wide)
                                .animation(StudioMotion.fade, value: showingAgents)
                        }
                        ZStack {
                            if showingAgents {
                                WorkingAgentsView(client: app.client, draft: $agentDraft, writing: $writingTask,
                                                  createCanvas: { title = ""; creating = true }, openCanvas: pushCanvas)
                                    .analyticsScreen("Agents")
                            } else {
                                library(wide: wide)
                            }
                        }
                        .animation(StudioMotion.fade, value: showingAgents)
                        .animation(StudioMotion.fade, value: libraryID)
                        if !wide && !writingTask {
                            ZStack {
                                if searching {
                                    librarySearchBar.padding(.horizontal, 18).padding(.vertical, 8)
                                        .transition(StudioMotion.panel(reduceMotion: reduceMotion))
                                } else { libraryDock }
                            }
                            .animation(StudioMotion.fade, value: searching)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(libraryPaper.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await app.reload() }
            .task(id: scenePhase) {
                guard scenePhase == .active else { return }
                await app.reload()
                #if DEBUG
                // -openCanvas <id> jumps straight to a canvas (simulator automation).
                if !Task.isCancelled, !openedLaunchCanvas, path.isEmpty, let id = UserDefaults.standard.string(forKey: "openCanvas"), let canvas = app.canvases.first(where: { $0.id == id }) {
                    openedLaunchCanvas = true
                    pushCanvas(canvas)
                }
                #endif
            }

            // `.id` gives each canvas its own view: replacing the open canvas (a Live Activity tap)
            // would otherwise reuse the destination and keep the old canvas's `@StateObject` model.
            .navigationDestination(for: CanvasDestination.self) { canvas in
                NativeCanvasView(id: canvas.id, name: canvas.name, client: app.client, currentUser: app.user).id(canvas.id).id(app.user?.id)
                    .analyticsScreen("Canvas", properties: ["canvas_id": canvas.id])
            }
            .alert("New canvas", isPresented: $creating) {
                TextField("Canvas name", text: $title)
                Button("Cancel", role: .cancel) {}
                Button("Create") { create() }
            }
            .alert("Rename canvas", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
                TextField("Canvas name", text: $title)
                Button("Cancel", role: .cancel) { renaming = nil }
                Button("Save") { if let canvas = renaming { rename(canvas) }; renaming = nil }
            }
            .confirmationDialog("Delete this canvas and its frames?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
                Button("Delete canvas", role: .destructive) { if let canvas = deleting { remove(canvas) }; deleting = nil }
            }
            .overlay { if busy { ProgressView().padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20)) } }
        }
        .task(id: pendingLink) {
            if let pendingLink { await open(pendingLink) }
        }
        .alert("Couldn’t open canvas", isPresented: Binding(get: { linkError != nil }, set: { if !$0 { linkError = nil } })) {
            Button("OK") { linkError = nil }
        } message: { Text(linkError ?? "") }
    }

    private var account: some View {
        Button { settings = true } label: {
            let initials = (app.user?.name ?? "Tondo").split(separator: " ").prefix(2).compactMap(\.first)
            Text(String(initials).uppercased())
                .font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.55)
                .frame(width: 38, height: 38)
                .background(Color.primary.opacity(0.075), in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(StudioPressStyle()).accessibilityLabel("Account and settings")
    }

    private var newCanvas: some View {
        Button { title = ""; creating = true } label: {
            ViewThatFits(in: .horizontal) {
                Label("New canvas", systemImage: "plus").fixedSize()
                Label("New", systemImage: "plus").fixedSize()
                Image(systemName: "plus")
            }
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 16).frame(minWidth: 44, minHeight: 44)
            .foregroundStyle(Color(uiColor: .systemBackground))
            .background(ComposerColors.action, in: Capsule())
        }
        .buttonStyle(StudioPressStyle()).disabled(busy)
        .accessibilityLabel("New canvas")
        .keyboardShortcut("n", modifiers: .command)
    }

    private func libraryHeader(wide: Bool) -> some View {
        HStack(spacing: 10) {
            if wide {
                Button { withAnimation(reduceMotion ? nil : StudioMotion.fade) { sidebarHidden.toggle() } } label: {
                    Image(systemName: "sidebar.left").frame(width: 44, height: 44)
                }.accessibilityLabel(sidebarHidden ? "Show sidebar" : "Hide sidebar")
                if !showingAgents {
                    if searching { librarySearchBar }
                    else {
                        Button { searching = true } label: {
                            Label("Search canvases", systemImage: "magnifyingglass")
                                .font(.callout).foregroundStyle(.secondary)
                                .frame(minHeight: 44)
                        }.keyboardShortcut("f", modifiers: .command)
                    }
                }
            } else if inlineWorkspace {
                workspaceTitle
            } else {
                TondoWordmark(width: 103)
            }
            if inlineWorkspace { viewOptions } else { Spacer(minLength: 0) }
            if !showingAgents { newCanvas }
            if !wide || sidebarHidden { account }
        }
        .padding(.horizontal, wide ? 26 : 18).padding(.vertical, 9)
        .foregroundStyle(ComposerColors.action)
    }

    private var workspaceName: String {
        if workspace == "personal" { return "Personal" }
        return app.workspaces.first { $0.id == workspace }?.name ?? "All canvases"
    }

    private func destination(_ label: String, _ symbol: String? = nil, id: String, count: Int? = nil) -> some View {
        let selected = showingAgents ? id == "agents" : workspace == id
        return Button {
            showingAgents = id == "agents"
            if !showingAgents { workspace = id }
            else { endSearch() }
        } label: {
            HStack(spacing: 12) {
                if let symbol { Image(systemName: symbol).frame(width: 22) }
                else { AgentsSymbol().fill(selected ? Color(uiColor: .systemBackground) : ComposerColors.action).frame(width: 20, height: 20) }
                Text(label).font(.body.weight(selected ? .semibold : .regular)).lineLimit(2)
                Spacer(minLength: 0)
                if let count { Text(count.formatted()).font(.footnote.monospacedDigit()).opacity(0.72) }
            }
            .padding(.horizontal, 12).frame(minHeight: 46)
            .foregroundStyle(selected ? Color(uiColor: .systemBackground) : Color.primary)
            .background(selected ? ComposerColors.action : .clear, in: RoundedRectangle(cornerRadius: 13))
            .contentShape(Rectangle())
            .animation(StudioMotion.fade, value: selected)
        }
        .buttonStyle(StudioPressStyle(pressedScale: 0.985))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 16) {
            TondoWordmark(width: 109).padding(.horizontal, 12).padding(.top, 14)
            ScrollView {
                VStack(alignment: .leading, spacing: 3) {
                    destination("All canvases", "square.grid.2x2", id: "all", count: app.canvases.count)
                    destination("Agents", id: "agents")
                    Text("Workspaces").font(.footnote.weight(.medium)).foregroundStyle(.secondary)
                        .padding(.horizontal, 12).padding(.top, 24).padding(.bottom, 6)
                    destination("Personal", "person", id: "personal", count: app.canvases.filter { $0.workspaceId == nil }.count)
                    ForEach(app.workspaces) { item in
                        destination(item.name, "square.stack", id: item.id, count: app.canvases.filter { $0.workspaceId == item.id }.count)
                    }
                }
            }
            Divider()
            Button { settings = true } label: {
                HStack {
                    Image(systemName: "person.crop.circle").font(.title2)
                    Text(app.user?.name ?? "Account").lineLimit(1)
                    Spacer()
                    Image(systemName: "gearshape").foregroundStyle(.secondary)
                }.padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(StudioPressStyle()).accessibilityLabel("Account and settings")
        }
        .padding(14).frame(width: 242)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .padding(.leading, 10).padding(.vertical, 8)
    }

    private var workspaceTitle: some View {
        Menu {
            Picker("Workspace", selection: $workspace) {
                Text("All canvases").tag("all")
                Text("Personal").tag("personal")
                ForEach(app.workspaces) { Text($0.name).tag($0.id) }
            }
        } label: {
            HStack(spacing: 8) {
                Text(workspaceName).font(inlineWorkspace ? .title2.bold() : .title.bold())
                    .tracking(-0.7).lineLimit(inlineWorkspace ? 1 : 2)
                Spacer(minLength: 0)
                Image(systemName: "folder").font(.body.weight(.medium)).frame(width: 44, height: 44)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Workspace").accessibilityValue(workspaceName).accessibilityAddTraits(.isHeader)
    }

    private var inlineWorkspace: Bool {
        verticalSize == .compact && !typeSize.isAccessibilitySize && !searching && !showingAgents
    }

    private var showingList: Bool { searching ? searchListMode : listMode }
    private var libraryID: String { workspace + (searching ? ":search" : ":library") }

    private var viewOptions: some View {
        Menu {
            Picker("View as", selection: searching ? $searchListMode : $listMode) {
                Label("Gallery", systemImage: "square.grid.2x2").tag(false)
                Label("List", systemImage: "list.bullet").tag(true)
            }
            Section("Sort by") {
                Picker("Sort by", selection: $byName) {
                    Label("Last edited", systemImage: "clock").tag(false)
                    Label("Name", systemImage: "textformat").tag(true)
                }
            }
        } label: {
            Image(systemName: "slider.horizontal.3")
                .font(.body.weight(.medium))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("View options")
        .accessibilityValue("\(showingList ? "List" : "Gallery"), \(byName ? "name" : "last edited")")
    }

    private func library(wide: Bool) -> some View {
        let results = filtered
        let columns = showingList || typeSize.isAccessibilitySize
            ? [GridItem(.flexible())]
            : [GridItem(.adaptive(minimum: wide ? 220 : 146), spacing: wide ? 20 : 14, alignment: .top)]
        let lead = !wide && !searching && !showingList && !byName && results.count >= 3 && horizontalSize == .compact && verticalSize != .compact && !typeSize.isAccessibilitySize
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !inlineWorkspace {
                    HStack(spacing: 0) {
                        if wide && !sidebarHidden {
                            Text(workspaceName).font(.title.bold()).tracking(-0.7)
                                .accessibilityAddTraits(.isHeader)
                            Spacer(minLength: 6)
                        } else { workspaceTitle }
                        viewOptions
                    }
                }
                if let error = app.error {
                    Label(error, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.red)
                    Button("Try again") { Task { await app.reload() } }
                }
                if results.isEmpty && app.error == nil {
                    VStack(spacing: 14) {
                        Image(systemName: query.isEmpty ? "rectangle.stack.badge.plus" : "magnifyingglass")
                            .font(.largeTitle).foregroundStyle(.secondary).accessibilityHidden(true)
                        Text(query.isEmpty ? "No canvases yet" : "No matching canvases")
                            .font(.headline).multilineTextAlignment(.center)
                        if !query.isEmpty {
                            Button("Clear search") { query = ""; searchFocused = true }.frame(minHeight: 44)
                        }
                    }.frame(maxWidth: .infinity).padding(.vertical, 60)
                }
                if lead, let first = results.first {
                    CanvasCard(canvas: first, origin: app.client.server.origin, listMode: false, featured: true) {
                        canvasActions(first)
                    }
                }
                LazyVGrid(columns: columns, spacing: showingList ? 0 : 16) {
                    ForEach(results.dropFirst(lead ? 1 : 0)) { canvas in
                        CanvasCard(canvas: canvas, origin: app.client.server.origin, listMode: showingList) {
                            canvasActions(canvas)
                        }
                    }
                }
            }
            .padding(.horizontal, wide ? 30 : 18).padding(.vertical, 8)
            .frame(maxWidth: 1200).frame(maxWidth: .infinity)
        }
        // Keep the shelf fixed on the paper. Soften the edge where previews
        // scroll out, and retain enough clearance for the final menu.
        .safeAreaInset(edge: .bottom, spacing: 0) { if !wide { Color.clear.frame(height: 18) } }
        .overlay(alignment: .bottom) {
            if !wide {
                LinearGradient(colors: [libraryPaper.opacity(0), libraryPaper],
                               startPoint: .top, endPoint: .bottom)
                    .frame(height: 18).allowsHitTesting(false)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .id(libraryID)
        .onChange(of: app.workspaces.map(\.id)) { ids in
            if workspace != "all", workspace != "personal", !ids.contains(workspace) { workspace = "all" }
        }
        .analyticsScreen("Library")
    }

    @ViewBuilder private func canvasActions(_ canvas: CanvasSummary) -> some View {
        Button { title = canvas.name; renaming = canvas } label: { Label("Rename", systemImage: "pencil") }
        Button { duplicate(canvas) } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
        if canvas.ownerId == app.user?.id {
            Button(role: .destructive) { deleting = canvas } label: { Label("Delete", systemImage: "trash") }
        }
    }

    private var librarySearchBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Find a canvas", text: $query).focused($searchFocused)
                .submitLabel(.search).accessibilityLabel("Find a canvas")
                .autocorrectionDisabled().textInputAutocapitalization(.never)
                .onAppear { searchFocused = true }
                .onSubmit { searchFocused = false }
            Button(action: endSearch) {
                Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(StudioPressStyle())
            .accessibilityLabel("Close search").keyboardShortcut(.cancelAction)
        }.padding(.leading, 18).padding(.trailing, 5).padding(.vertical, 4).modifier(FloatingGlass()).frame(maxWidth: 600)
            .frame(maxWidth: .infinity)
    }

    private func endSearch() {
        query = ""
        searchFocused = false
        searching = false
    }

    private func tab(_ label: String, agents: Bool) -> some View {
        let selected = showingAgents == agents
        return Button { showingAgents = agents } label: {
            HStack(spacing: 7) {
                if agents { AgentsSymbol().fill(ComposerColors.action)
                    .frame(width: 19, height: 19).drawingGroup() }
                else { Image(systemName: "square.grid.2x2.fill") }
                if !typeSize.isAccessibilitySize && (selected || typeSize <= .large) { Text(label).font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8) }
            }
            .padding(.horizontal, 12).frame(minWidth: 48, minHeight: 44)
            .foregroundStyle(ComposerColors.action)
            .background {
                if selected {
                    let indicator = Capsule().fill(ComposerColors.action.opacity(0.14))
                        .overlay(Capsule().strokeBorder(ComposerColors.action.opacity(contrast == .increased ? 0.65 : 0.16)))
                    if reduceMotion { indicator }
                    else { indicator.matchedGeometryEffect(id: "selection", in: tabSelection) }
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(StudioPressStyle())
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var libraryDock: some View {
        HStack(spacing: 12) {
            GlassDock {
                tab("Canvases", agents: false)
                tab("Agents", agents: true)
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: showingAgents)
            GlassDock {
                GlassDockButton(label: "Search canvases", symbol: "magnifyingglass") {
                    showingAgents = false
                    searching = true
                }.keyboardShortcut("f", modifiers: .command)
            }
        }
        .frame(maxWidth: .infinity).padding(.vertical, 8)
    }

    private func pushCanvas(_ canvas: CanvasSummary) {
        withAnimation(reduceMotion ? nil : .default) {
            path.append(CanvasDestination(canvas))
        }
    }

    private func open(_ link: CanvasLink) async {
        let client = app.client
        let userID = app.user?.id
        guard link.serverOrigin == client.server.origin.absoluteString else {
            pendingLink = nil
            return
        }
        do {
            let destination: CanvasDestination
            if let listed = app.canvases.first(where: { $0.id == link.canvasID }) {
                destination = CanvasDestination(listed)
            } else {
                // Link-only access is checked by the canvas endpoint and never adds it to the library.
                destination = try await client.get("/api/canvases/\(link.canvasID)")
            }
            guard !Task.isCancelled, pendingLink == link, app.client === client, app.user?.id == userID else { return }
            showingAgents = false
            linkError = nil
            withAnimation(reduceMotion ? nil : .default) { path = [destination] }
        } catch {
            guard !Task.isCancelled, pendingLink == link, app.client === client, app.user?.id == userID else { return }
            linkError = error.localizedDescription
        }
        pendingLink = nil
    }

    private func create() {
        let forTask = showingAgents
        busy = true
        Task {
            do {
                let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
                let canvas = try await app.createCanvas(name: name.isEmpty ? "Untitled canvas" : name, workspaceId: workspace == "all" || workspace == "personal" ? nil : workspace)
                if forTask {
                    agentDraft.canvasID = canvas.id
                    agentDraft.receipt = nil
                    agentDraft.issue = nil
                } else {
                    pushCanvas(canvas)
                }
            } catch {
                if forTask { agentDraft.issue = error.localizedDescription }
                else { app.error = error.localizedDescription }
            }
            busy = false
        }
    }
    private func duplicate(_ canvas: CanvasSummary) {
        Task {
            do { _ = try await app.client.data("/api/canvases/\(canvas.id)/duplicate", method: "POST"); await app.reload() }
            catch { app.error = error.localizedDescription }
        }
    }
    private func rename(_ canvas: CanvasSummary) {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        Task {
            do { _ = try await app.client.data("/api/canvases/\(canvas.id)", method: "PATCH", body: ["name": name]); await app.reload() }
            catch { app.error = error.localizedDescription }
        }
    }
    private func remove(_ canvas: CanvasSummary) {
        Task {
            do { _ = try await app.client.data("/api/canvases/\(canvas.id)", method: "DELETE"); await app.reload() }
            catch { app.error = error.localizedDescription }
        }
    }
}

private struct CanvasCard<Actions: View>: View {
    let canvas: CanvasSummary
    let origin: URL
    let listMode: Bool
    var featured = false
    @ViewBuilder var actions: () -> Actions
    @Environment(\.dynamicTypeSize) private var typeSize
    private var row: Bool { listMode && !typeSize.isAccessibilitySize }
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 16, style: .continuous) }

    var body: some View {
        if listMode {
            caption.padding(.vertical, 12)
                .overlay(alignment: .bottom) { Divider().padding(.leading, row ? 72 : 0) }
        } else {
            VStack(spacing: 7) {
                NavigationLink(value: CanvasDestination(canvas)) {
                    preview.aspectRatio(featured ? 2.03 : 1.37, contentMode: .fit)
                        .background(Color(uiColor: .secondarySystemGroupedBackground))
                        .clipShape(shape).overlay(shape.strokeBorder(.primary.opacity(0.09)))
                        .contentShape([.interaction, .contextMenuPreview], shape)
                }
                .buttonStyle(StudioPressStyle(pressedScale: 0.985))
                .contextMenu(menuItems: actions)
                // The caption is the single spoken link to the same canvas.
                .accessibilityHidden(true)
                caption
            }
        }
    }

    private var caption: some View {
        HStack(alignment: listMode ? .center : .top, spacing: 0) {
            NavigationLink(value: CanvasDestination(canvas)) {
                HStack(spacing: 12) {
                    if row {
                        preview.frame(width: 60, height: 54).clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                    details
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(StudioPressStyle(pressedScale: 0.985))
            .contextMenu(menuItems: actions)
            Menu(content: actions) {
                Image(systemName: "ellipsis").font(.subheadline.weight(.semibold)).foregroundStyle(ComposerColors.muted)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("More options for \(canvas.name)")
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(canvas.name).font(listMode || featured ? .headline : .subheadline.weight(.semibold))
                .lineLimit(listMode || typeSize.isAccessibilitySize ? nil : 2)
            let date = Date(timeIntervalSince1970: canvas.updatedAt / 1000)
            HStack(spacing: 5) {
                if canvas.shared == true {
                    Image(systemName: "person.2").accessibilityLabel("Shared with you")
                }
                ViewThatFits(in: .horizontal) {
                    Text("\(canvas.frameCount) \(canvas.frameCount == 1 ? "frame" : "frames") · \(date.formatted(.relative(presentation: .named, unitsStyle: .abbreviated)))")
                        .fixedSize(horizontal: true, vertical: false)
                    Text(date.formatted(.relative(presentation: .named, unitsStyle: .abbreviated)))
                }
            }
            .font(.caption).foregroundStyle(ComposerColors.muted)
        }
        .accessibilityElement(children: .combine)
    }

    private var preview: some View {
        LibraryPreview(canvas: canvas, origin: origin, row: row)
    }
}

struct LibraryPreview: View {
    let canvas: CanvasSummary
    let origin: URL
    let row: Bool

    var body: some View {
        ZStack {
            Color.primary.opacity(0.045)
            if let frameID = canvas.previewFrameId {
                let url = origin.appendingPathComponent("i/\(frameID).jpg").appending(queryItems: [URLQueryItem(name: "preview", value: "")])
                GeometryReader { geometry in
                    AsyncImage(url: url) { phase in
                        switch phase {
                        case .success(let image):
                            image.resizable().aspectRatio(contentMode: canvas.fitPreview == true ? .fit : .fill)
                        case .failure: placeholder
                        default: ProgressView().controlSize(.small)
                        }
                    }
                    .frame(width: geometry.size.width, height: geometry.size.height)
                }
            } else { placeholder }
        }
        // Keep tall artwork from intercepting taps on neighboring canvases.
        .clipped().allowsHitTesting(false).accessibilityHidden(true)
    }

    @ViewBuilder private var placeholder: some View {
        if row {
            Image(systemName: canvas.frameCount == 0 ? "rectangle.dashed" : "square.stack.3d.up").font(.title3).foregroundStyle(.secondary)
        } else {
            // An empty artboard should be recognisable even before it has a thumbnail.
            Canvas { context, size in
                var dots = Path()
                for x in stride(from: size.width / 2 - floor(size.width / 36) * 18, to: size.width, by: 18) {
                    for y in stride(from: size.height / 2 - floor(size.height / 36) * 18, to: size.height, by: 18) {
                        dots.addEllipse(in: CGRect(x: x, y: y, width: 1.5, height: 1.5))
                    }
                }
                context.fill(dots, with: .color(.primary.opacity(0.12)))
            }
            VStack(spacing: 12) {
                Image(systemName: canvas.frameCount == 0 ? "rectangle.dashed" : "square.stack.3d.up")
                    .font(.system(size: 32, weight: .light))
                if canvas.frameCount == 0 { Text("Empty canvas").font(.footnote) }
            }
            .foregroundStyle(ComposerColors.muted)
        }
    }
}

private struct NativeSettings: View {
    @ObservedObject var app: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var error: String?
    @State private var busy = false
    @State private var confirmingDeletion = false
    @State private var hasPassword = true
    @State private var deletionPassword = ""
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Server address", text: $address, prompt: Text(verbatim: "https://studio.example.com"))
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityLabel("Tondo server address")
                    if !address.isEmpty, ServerAddress(address) == nil {
                        Label("Enter an HTTPS address without a page path, query or login details.",
                              systemImage: "exclamationmark.circle")
                            .font(.footnote).foregroundStyle(.red)
                    }
                    if address != ServerAddress.hosted.origin.absoluteString {
                        Button("Use localhost") { address = ServerAddress.hosted.origin.absoluteString }
                    }
                } header: {
                    Text("Server")
                } footer: {
                    Text("Enter your Tondo HTTPS server. Your account and canvases stay on that server.")
                }
                if let user = app.user {
                    Section("Account") {
                        LabeledContent("Name", value: user.name)
                        LabeledContent("Email", value: user.email)
                        Link("Manage model accounts on the web", destination: app.client.server.origin.appendingPathComponent("settings"))
                        Button("Sign out", role: .destructive) {
                            busy = true
                            Task { do { try await app.signOut(); dismiss() } catch { self.error = error.localizedDescription }; busy = false }
                        }.disabled(busy)
                    }
                    Section {
                        Button("Delete account…", role: .destructive) {
                            busy = true
                            error = nil
                            Task {
                                do { hasPassword = try await app.hasPassword(); confirmingDeletion = true }
                                catch { self.error = error.localizedDescription }
                                busy = false
                            }
                        }.disabled(busy)
                    } footer: {
                        Text("Deletes your account on this server. Canvases only you own are removed; canvases shared with others stay with them.")
                    }
                    .alert("Delete your account?", isPresented: $confirmingDeletion) {
                        /* Provider-only accounts have no password to ask for. */
                        if hasPassword { SecureField("Password", text: $deletionPassword) }
                        Button("Delete", role: .destructive) {
                            busy = true
                            let password = hasPassword ? deletionPassword : nil
                            deletionPassword = ""
                            Task {
                                do { try await app.deleteAccount(password: password); dismiss() } catch { self.error = error.localizedDescription }
                                busy = false
                            }
                        }
                        Button("Cancel", role: .cancel) { deletionPassword = "" }
                    } message: {
                        Text(hasPassword ? "This cannot be undone. Enter your password to confirm." : "This cannot be undone.")
                    }
                }
                Section {
                    Link("Privacy policy", destination: app.client.server.origin.appendingPathComponent("privacy"))
                    Link("Terms of service", destination: app.client.server.origin.appendingPathComponent("terms"))
                    Link("Report a Tondo issue", destination: URL(string: "https://github.com/edgefloor/tondo/issues")!)
                } header: { Text("Help") }
                if let error { Section { Text(error).foregroundStyle(.red) } }
            }
            .navigationTitle(app.user == nil ? "Server settings" : "Settings")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard let server = ServerAddress(address) else { return }
                        if server != app.client.server { Task { await app.changeServer(server) } }
                        dismiss()
                    }.disabled(ServerAddress(address) == nil || busy)
                }
            }.onAppear { address = app.client.server.origin.absoluteString }
        }
    }
}
