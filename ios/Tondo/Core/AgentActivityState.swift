import Foundation

public struct AgentActivityState: Codable, Hashable {
    public var canvasName: String
    public var agentName: String
    public var status: String
    public var phase: String
    public var activeCount: Int
    public var startedAt: Double
    /// Earlier statuses of the same run, oldest first, shown as checked steps.
    public var steps: [String]?
    public var stage: Int?
    public var stageCount: Int?

    public var isActive: Bool { phase == "working" || phase == "queued" }

    public static func summarize(canvasName: String, tasks: [CanvasTask], feedback: [TaskFeedback] = []) -> Self? {
        let replies = replyTasks(feedback)
        let sorted = (tasks + replies).sorted { $0.startedAt > $1.startedAt }
        let unfinished = sorted.filter { $0.endedAt == nil && $0.failedAt == nil }
        let running = unfinished.filter { !$0.agentName.isEmpty }
        let live = running.first { $0.orbitAttempt != nil }
        guard let task = live ?? running.first ?? unfinished.first ?? sorted.first else { return nil }
        let run = run(of: task, in: sorted)
        let phase = !running.isEmpty ? "working" : !unfinished.isEmpty ? "queued" : task.failedAt != nil ? "failed" : "finished"
        let count = task.pipeline?.count ?? 0
        let step = task.stage ?? 0
        // A board card's status is the prompt. Never use it or a free-form
        // failure reason as Lock Screen copy, even before the first live step.
        let statuses = task.orbitActivity?.filter {
            $0.kind == "status" && $0.previous != true && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        } ?? []
        let status: String
        if phase == "working", let current = statuses.last {
            status = current.text
        } else if task.queuedBy != nil {
            status = phase.capitalized
        } else {
            status = phase == "failed" ? task.failureReason ?? task.status : task.status
        }
        let history = statuses.isEmpty ? run.dropFirst().prefix(recentSteps).reversed().map(\.status)
            : statuses.dropLast().suffix(recentSteps).map(\.text)
        return Self(
            canvasName: String(canvasName.prefix(80)),
            agentName: String((task.agentName.isEmpty ? "Tondo" : task.agentName).prefix(60)),
            status: String(status.prefix(200)),
            phase: phase,
            activeCount: running.count,
            startedAt: (task.runStartedAt ?? run[run.count - 1].startedAt) / 1000,
            steps: history.map { String($0.prefix(80)) },
            stage: count > 0 && step >= 0 && step < count ? step + 1 : nil,
            stageCount: count > 0 && step >= 0 && step < count ? count : nil
        )
    }

    static func replyTasks(_ feedback: [TaskFeedback]) -> [CanvasTask] {
        // A follow-up has its own lifecycle. Acknowledgements by external
        // tools are delivery receipts, not an active resident run.
        feedback.compactMap { item -> CanvasTask? in
            guard item.orbitAttempt != nil || item.claimedByResident == true || item.orbitActivity != nil else { return nil }
            guard item.orbitAttempt != nil || item.completedAt != nil || item.failedAt != nil ||
                    (item.claimedByResident == true && item.deliveredAt != nil) else { return nil }
            return CanvasTask(id: item.id, agentName: item.claimedBy ?? "Orbit", status: item.completedAt == nil ? "Working on a reply" : "Finished",
                              startedAt: item.deliveredAt ?? item.at, endedAt: item.completedAt,
                              runStartedAt: item.deliveredAt ?? item.at, failedAt: item.failedAt,
                              failureReason: item.failureReason, queuedBy: item.from,
                              orbitAttempt: item.orbitAttempt, orbitActivity: item.orbitActivity)
        }
    }

    /// Finished steps kept above the current one; mirrors shared/agentActivity.ts.
    private static let recentSteps = 2
    private static let handoffMS: Double = 5_000

    /// The task and the statuses the same agent posted right before it, newest
    /// first: each set_status closes the previous task as it opens the next.
    private static func run(of task: CanvasTask, in sorted: [CanvasTask]) -> [CanvasTask] {
        var run = [task]
        guard let index = sorted.firstIndex(of: task) else { return run }
        for earlier in sorted[(index + 1)...] {
            guard (earlier.agentKey ?? earlier.agentName) == (task.agentKey ?? task.agentName), earlier.owner == task.owner else { continue }
            guard earlier.queuedBy == nil, earlier.failedAt == nil, let ended = earlier.endedAt,
                  abs(run[run.count - 1].startedAt - ended) <= handoffMS else { break }
            run.append(earlier)
        }
        return run
    }
}
