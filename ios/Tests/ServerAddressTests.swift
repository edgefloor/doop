import Foundation
import TondoCore

@main
struct ServerAddressChecks {
    static func main() throws {
        let checks = ServerAddressChecks()
        checks.testNormalizesOriginAndStartsAtAuthentication()
        checks.testRejectsUnsafeOrUnsupportedServerAddresses()
        checks.testInitialServerSelection()
        checks.testNavigationUsesExactOrigin()
        checks.testSelfHostedPortIsPreserved()
        try checks.testExportDestinations()
        try checks.testServerResponseContracts()
        checks.testCardScopeBody()
        checks.testCardAgentAssignmentBody()
        checks.testPromptContext()
        try checks.testContextPeople()
        try checks.testAgentRunners()
        try checks.testAgentActivityStates()
        try checks.testLockScreenPrivacy()
        FrameSnappingChecks.run()
        try FrameWorkersChecks.run()
        try WorkingAgentsChecks.run()
        try PendingFrameMoveChecks.run()
        try ProviderSignInChecks.run()
        AppleSignInChecks.run()
        try CanvasSocketChecks.run()
        print("All core checks passed.")
    }
    func testNormalizesOriginAndStartsAtAuthentication() {
        let server = ServerAddress("  https://TONDO.example.org/ \n")!
        checkEqual(server.origin.absoluteString, "https://tondo.example.org")
        checkEqual(server.home.absoluteString, "https://tondo.example.org/auth")
    }

    func testRejectsUnsafeOrUnsupportedServerAddresses() {
        for value in ["", "tondo.example.org", "http://tondo.example.org", "javascript:alert(1)",
                      "https://user:secret@tondo.example.org", "https://tondo.example.org/path",
                      "https://tondo.example.org?token=secret", "https://tondo.example.org#fragment",
                      "https://tondo.example.org:0", "https://tondo.example.org:65536"] {
            checkNil(ServerAddress(value), value)
        }
    }

    func testInitialServerSelection() {
        checkNil(ServerAddress.atLaunch(saved: nil, deployment: nil), "Fresh install should ask for a server")
        checkNil(ServerAddress.atLaunch(saved: "not a URL", deployment: "http://example.org"), "Reject invalid origins")
        let origin = "https://studio.example.org"
        checkEqual(ServerAddress.atLaunch(saved: nil, deployment: origin)?.origin.absoluteString, origin)
        let local = "https://localhost:18443"
        checkEqual(ServerAddress.atLaunch(saved: local, deployment: origin)?.origin.absoluteString, local)
        checkEqual(ServerAddress.atLaunch(saved: "https://localhost", deployment: nil), .hosted)
    }

    func testNavigationUsesExactOrigin() {
        let server = ServerAddress("https://tondo.example.org")!
        checkTrue(server.contains(URL(string: "https://tondo.example.org/c/abc?tab=board")!))
        checkTrue(server.contains(URL(string: "https://tondo.example.org:443/auth")!))
        for value in ["https://tondo.example.org.evil.test", "https://evil.test/tondo.example.org",
                      "https://tondo.example.org:444/c/abc", "http://tondo.example.org",
                      "https://user@tondo.example.org", "file:///tmp/tondo.example.org"] {
            checkFalse(server.contains(URL(string: value)!), value)
        }
    }

    func testExportDestinations() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let storage = ExportDirectory(root: root)
        let first = try storage.destination(suggestedFilename: "../../design.html")
        let second = try storage.destination(suggestedFilename: "design.html")
        checkFalse(first == second)
        checkEqual(first.lastPathComponent, "design.html")
        checkEqual(first.deletingLastPathComponent().deletingLastPathComponent(), root)
        checkFalse(FileManager.default.fileExists(atPath: first.path))
        try Data("export".utf8).write(to: first)
        try storage.remove(first)
        checkFalse(FileManager.default.fileExists(atPath: first.path))
        checkTrue(FileManager.default.fileExists(atPath: second.deletingLastPathComponent().path))
        for name in ["", ".", "..", "\n"] {
            let url = try storage.destination(suggestedFilename: name)
            checkEqual(url.lastPathComponent, "Tondo export")
        }
        let outside = root.appendingPathComponent("keep.txt")
        try Data("keep".utf8).write(to: outside)
        try storage.remove(outside)
        checkTrue(FileManager.default.fileExists(atPath: outside.path))
    }

    func testServerResponseContracts() throws {
        let library = try JSONDecoder().decode([CanvasSummary].self, from: Data(#"[{"id":"c","name":"Canvas","updatedAt":1000,"frameCount":0,"activeTasks":[{"id":"t","agentName":"Builder","status":"Designing","startedAt":1000}]}]"#.utf8))
        checkEqual(library.first?.activeTasks?.first?.agentName, "Builder")
        // /api/workspaces returns an envelope, unlike /api/canvases.
        let spaces = try JSONDecoder().decode(WorkspaceList.self, from: Data(#"{"workspaces":[],"billing":{"enabled":false}}"#.utf8))
        checkTrue(spaces.workspaces.isEmpty)
        let event = try JSONDecoder().decode(CanvasEvent.self, from: Data(#"{"type":"init","canvas":{"id":"qa","name":"Test","frames":[]},"presences":[],"comments":[],"tasks":[],"serverBuild":"dev","futureField":true}"#.utf8))
        checkEqual(event.canvas?.name, "Test")
        checkEqual(event.canvas?.frames.count, 0)
        let update = try JSONDecoder().decode(CanvasEvent.self, from: Data(#"{"type":"frame:updated","frame":{"id":"f","canvasId":"qa","name":"Frame","x":1.5,"y":-10,"width":390,"height":844,"html":"<h1>Hello</h1>","updatedBy":"agent"}}"#.utf8))
        checkEqual(update.frame?.html, "<h1>Hello</h1>")
        checkEqual(update.frame?.x, 1.5)
        let deletion = try JSONDecoder().decode(CanvasEvent.self, from: Data(#"{"type":"frame:deleted","frameId":"f"}"#.utf8))
        checkEqual(deletion.frameId, "f")
    }

    /// The prompt's scope posts the shape `shared/types.ts` calls CardScope: a frame id, plus
    /// the element selector only when one was picked.
    func testCardScopeBody() {
        let frame = CardScope(frameId: "f1").body
        checkEqual(frame["frameId"] as? String, "f1")
        checkNil(frame["selector"], "A frame scope carries no selector")
        let element = CardScope(frameId: "f1", selector: "body > main > h1:nth-of-type(1)").body
        checkEqual(element["selector"] as? String, "body > main > h1:nth-of-type(1)")
        checkTrue(JSONSerialization.isValidJSONObject(["title": "Make it bolder", "scope": element]))
    }

    func testAgentRunners() throws {
        let json = #"{"runners":[{"provider":"chatgpt","name":"ChatGPT","model":"model-b","effort":"medium","models":[{"id":"model-a","name":"Model A","blurb":""},{"id":"model-b","name":"Model B","blurb":"Everyday model"}],"efforts":[{"id":"low","name":"Low","blurb":""},{"id":"medium","name":"Medium","blurb":""}]},{"provider":"anthropic-key","name":"Claude","model":"other","models":[{"id":"other","name":"Other","blurb":""}]}],"default":"anthropic-key"}"#
        let runners = try JSONDecoder().decode(AgentRunners.self, from: Data(json.utf8))
        checkEqual(runners.runners.map(\.provider), ["chatgpt", "anthropic-key"])
        // No pick: the Settings default, on its configured model.
        checkEqual(runners.resolve(nil)?.pick, RunnerPick(provider: "anthropic-key", model: "other"))
        // A pick on a connected provider keeps its model and a known effort.
        checkEqual(runners.resolve(RunnerPick(provider: "chatgpt", model: "model-a", effort: "low"))?.pick,
                   RunnerPick(provider: "chatgpt", model: "model-a", effort: "low"))
        // An effort the provider does not offer falls back to the connection's own.
        checkEqual(runners.resolve(RunnerPick(provider: "chatgpt", model: "model-a", effort: "max"))?.pick.effort, "medium")
        // A pick naming a connection that is gone runs on the default.
        checkEqual(runners.resolve(RunnerPick(provider: "gemini-key", model: "x"))?.pick.provider, "anthropic-key")
        checkNil(try JSONDecoder().decode(AgentRunners.self, from: Data(#"{"runners":[]}"#.utf8)).resolve(nil), "Nothing connected: Auto")
        let body = CardQueueRequest(title: "Go", scope: nil, runner: RunnerPick(provider: "chatgpt", model: "model-a")).body
        checkEqual((body["runner"] as? [String: Any])?["provider"] as? String, "chatgpt")
        checkNil(CardQueueRequest(title: "Go", scope: nil).body["runner"], "No pick sends no runner")
    }

    func testPromptContext() {
        checkEqual(PromptContextReference.mentionQuery(in: "@"), "")
        checkEqual(PromptContextReference.mentionQuery(in: "Rewrite @Welcome card"), "Welcome card")
        checkNil(PromptContextReference.mentionQuery(in: "hello@example.com"), "Email is not a mention query")
        checkNil(PromptContextReference.mentionQuery(in: "@Page\nMore text"), "A newline ends mention completion")
        checkEqual(PromptContextReference.removingMentionQuery(from: "Rewrite @Welcome"), "Rewrite ")
        checkEqual(PromptContextReference.removingMentionQuery(from: "hello@example.com"), "hello@example.com")
        checkEqual(PromptContextReference.taskTitle("Rewrite", references: []), "Rewrite")
        let frame = PromptContextReference(kind: .frame, sourceID: "frame-1", name: "Welcome card")
        let title = PromptContextReference.taskTitle("Rewrite", references: [frame])
        checkTrue(title.contains("frame: \"Welcome card\" (id: \"frame-1\")"))
        let request = CardQueueRequest(title: title, scope: CardScope(frameId: "frame-1"), assignment: .specialist(.copy)).body
        checkEqual(request["title"] as? String, title)
        checkEqual(request["agents"] as? [String], ["copy"])
        checkEqual((request["scope"] as? [String: String])?["frameId"], "frame-1")
    }

    func testContextPeople() throws {
        let user = try JSONDecoder().decode(TondoUser.self, from: Data(#"{"id":"self","name":"Alex","email":"alex@example.com"}"#.utf8))
        let presences = try JSONDecoder().decode([CanvasPresence].self, from: Data(#"[{"clientId":"self-tab","userId":"self","name":"Alex","color":"red","kind":"user"},{"clientId":"other-tab","userId":"other","name":"Alex","color":"blue","kind":"user"},{"clientId":"other-tab-2","userId":"other","name":"Alex","color":"blue","kind":"user"},{"clientId":"legacy","name":"Alex","color":"green","kind":"user"},{"clientId":"legacy","name":"Alex","color":"green","kind":"user"},{"clientId":"agent","name":"Alex","color":"orange","kind":"agent"}]"#.utf8))
        let people = PromptContextReference.people(currentUser: user, presences: presences)
        checkEqual(people.map(\.sourceID), ["self", "other", "client:legacy"])
        checkEqual(people.map(\.name), ["Alex", "Alex", "Alex"])
        checkEqual(PromptContextReference.people(currentUser: nil, presences: presences).count, 3)
    }

    func testCardAgentAssignmentBody() {
        let automatic = CardQueueRequest(title: "Make it clearer", scope: nil).body
        checkEqual(automatic["title"] as? String, "Make it clearer")
        checkNil(automatic["agents"], "Auto leaves the server's default pipeline unchanged")

        let scopedAutomatic = CardQueueRequest(
            title: "Make this frame clearer",
            scope: CardScope(frameId: "frame-1")
        ).body
        checkNil(scopedAutomatic["agents"], "Auto keeps the default pipeline for scoped tasks")
        checkEqual((scopedAutomatic["scope"] as? [String: String])?["frameId"], "frame-1")

        let scoped = CardQueueRequest(
            title: "Rewrite this heading",
            scope: CardScope(frameId: "frame-1", selector: "main h1"),
            assignment: .specialist(.copy)
        ).body
        checkEqual(scoped["agents"] as? [String], ["copy"])
        checkEqual((scoped["scope"] as? [String: String])?["frameId"], "frame-1")
        checkEqual((scoped["scope"] as? [String: String])?["selector"], "main h1")
        checkTrue(JSONSerialization.isValidJSONObject(scoped))
        checkEqual(SpecialistAgent.allCases.map(\.id), ["ux", "copy", "brand", "a11y", "polish"])
    }

    func testAgentActivityStates() throws {
        func tasks(_ json: String) throws -> [CanvasTask] {
            try JSONDecoder().decode([CanvasTask].self, from: Data(json.utf8))
        }
        checkNil(AgentActivityState.summarize(canvasName: "Canvas", tasks: []), "Empty task history")
        let active = try tasks(#"[{"id":"working","agentName":"Builder","status":"Designing","startedAt":1000,"pipeline":["design","review"],"stage":1},{"id":"queued","agentName":"","status":"Next","startedAt":2000}]"#)
        let state = AgentActivityState.summarize(canvasName: "Canvas", tasks: active)!
        checkEqual(state.phase, "working")
        checkEqual(state.activeCount, 1)
        checkEqual(state.startedAt, 1)
        checkEqual(state.stage, 2)
        checkEqual(state.stageCount, 2)
        let queued = AgentActivityState.summarize(canvasName: "Canvas", tasks: [active[1]])!
        checkEqual(queued.phase, "queued")
        checkTrue(queued.isActive)
        checkNil(queued.stage, "No invented pipeline progress")
        let failed = try tasks(#"[{"id":"failed","agentName":"Builder","status":"Working","startedAt":1000,"failedAt":2000,"failureReason":"Could not connect"}]"#)
        let terminal = AgentActivityState.summarize(canvasName: "Canvas", tasks: failed)!
        checkEqual(terminal.phase, "failed")
        checkEqual(terminal.status, "Could not connect")
        checkFalse(terminal.isActive)
        let run = try tasks(#"[{"id":"a","agentName":"Claude","status":"Reading the brief","startedAt":1000,"endedAt":5000},{"id":"b","agentName":"Claude","status":"Laying out the hero","startedAt":5000,"endedAt":9000},{"id":"c","agentName":"Claude","status":"Picking colors","startedAt":9000,"endedAt":12000},{"id":"d","agentName":"Claude","status":"Tightening copy","startedAt":12000}]"#)
        let steps = AgentActivityState.summarize(canvasName: "Canvas", tasks: run)!
        checkEqual(steps.steps, ["Laying out the hero", "Picking colors"])
        checkEqual(steps.startedAt, 1)
        let first = AgentActivityState.summarize(canvasName: "Canvas", tasks: [run[3]])!
        checkEqual(first.steps, [])
        let data = try JSONEncoder().encode(state)
        checkEqual(try JSONDecoder().decode(AgentActivityState.self, from: data), state)
    }

    func testLockScreenPrivacy() throws {
        let json = """
        {"id":"card","agentName":"","status":"Private prompt","startedAt":1,"queuedBy":"Author",
         "guidance":[{"id":"direction","text":"Private guidance"}],
         "orbitActivity":[{"kind":"status","seq":1,"previous":true,"text":"Private earlier attempt"},
                          {"kind":"commentary","seq":2,"text":"Private commentary"}]}
        """
        var card = try JSONDecoder().decode(CanvasTask.self, from: Data(json.utf8))
        func checkCard(_ expected: String) throws {
            let state = AgentActivityState.summarize(canvasName: "Board", tasks: [card])!
            checkEqual(state.status, expected)
            let payload = String(decoding: try JSONEncoder().encode(state), as: UTF8.self)
            checkFalse(payload.contains("Private"), "Lock Screen content must omit private card text")
        }
        try checkCard("Queued")
        card.agentName = "Orbit"
        try checkCard("Working")
        let current = #"[{"seq":3,"kind":"status","text":"Drawing"},{"seq":4,"kind":"commentary","text":"Private notes"}]"#
        card.orbitActivity = try JSONDecoder().decode([OrbitStep].self, from: Data(current.utf8))
        try checkCard("Drawing")
        card.endedAt = 2
        try checkCard("Finished")
        card.endedAt = nil
        card.failedAt = 3
        card.failureReason = "Private error details"
        try checkCard("Failed")
        card.queuedBy = nil
        card.failedAt = nil
        card.orbitActivity = nil
        card.status = "Rendering"
        checkEqual(AgentActivityState.summarize(canvasName: "Board", tasks: [card])?.status, "Rendering")
    }

    func testSelfHostedPortIsPreserved() {
        let server = ServerAddress("https://design.example.com:8443")!
        checkEqual(server.home.absoluteString, "https://design.example.com:8443/auth")
        checkFalse(server.contains(URL(string: "https://design.example.com")!))
    }
}

private func checkEqual<T: Equatable>(_ actual: T, _ expected: T) { precondition(actual == expected) }
private func checkTrue(_ value: Bool) { precondition(value) }
private func checkFalse(_ value: Bool, _ message: String = "") { precondition(!value, message) }
private func checkNil<T>(_ value: T?, _ message: String) { precondition(value == nil, message) }
