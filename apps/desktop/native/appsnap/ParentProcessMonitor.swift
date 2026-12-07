import Darwin
import Foundation

final class ParentProcessMonitor {
    private let originalParentProcessIdentifier = getppid()
    private var timer: Timer?

    func start(onParentExit: @escaping () -> Void = { exit(EXIT_SUCCESS) }) {
        guard originalParentProcessIdentifier > 1 else {
            exit(EXIT_SUCCESS)
        }

        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            self?.checkParent(onParentExit)
        }
        checkParent(onParentExit)
    }

    private func checkParent(_ onParentExit: () -> Void) {
        if getppid() != originalParentProcessIdentifier ||
            (Darwin.kill(originalParentProcessIdentifier, 0) != 0 && errno == ESRCH) {
            timer?.invalidate()
            timer = nil
            onParentExit()
        }
    }
}
