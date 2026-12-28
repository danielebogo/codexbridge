import Testing

// Failure modes:
// - Two updates that run at once and submit the same notification
// - A change made during an update that is never applied
@MainActor
struct SerialUpdateTests {
    @Test func test_run_requestsDuringAnUpdate_runItOnceMore() async {
        let serial = SerialUpdate()
        let suspension = MockSuspension()
        var runs = 0
        let first = Task {
            await serial.run {
                runs += 1
                if runs == 1 { await suspension.hold() }
            }
        }
        await suspension.reached()

        await serial.run { runs += 1 }
        await serial.run { runs += 1 }
        #expect(runs == 1)
        suspension.release()
        await first.value

        #expect(runs == 2)
        await serial.run { runs += 1 }
        #expect(runs == 3)
    }
}
