import Foundation
import Testing

// Failure modes:
// - A refused key, an exhausted credit or an outage announced at every check, or never again after recovery
// - A notification left in Notification Center after every account answers again
// - Low credit announced again and again while the balance stays low
// - A balance that could not be read treated as empty
// - A threshold that is lost when the app restarts
// - An OpenRouter key near its spending cap left unannounced because the account balance is high
// - A balance in yuan compared with a threshold in dollars
// - Several accounts announced under one identifier, so that each notification replaces the one before
// - A notification that still names an account after it recovered
// - A balance read that failed, taken for accounts that recovered
// - A key cap that could not be read, taken for a key without a cap
// - A balance that could not be read, taken for a recovery because the key's cap is high
// - The balance of a replaced key, still shown or announced
// - The balance or the problem of a removed account, still shown or announced
// - A cap whose amount left is unknown, announced as all left, or taken for a recovery
// - A balance read before the first status, for an account removed meanwhile
// - An older status applied after a newer one while a notification is delivered
// - An older read that ends last and replaces a newer balance, or restores one a newer read left out
// - An account whose amount left is unknown, told to top up a balance that is not low
// - A refused key still shown after another one was saved or proved, or a later refusal hidden
// - A low credit confirmed after a notice said it could not be checked, and never announced
// - An amount of an earlier read announced as the one left now
// - A low credit macOS did not accept to announce, and never announced again
// - A refusal settled by a check that comes back when the app restarts
// - The same alert submitted twice while macOS reads the permission
// - A problem macOS did not accept to announce, and never announced again
// - A problem announced twice because another one ended while macOS read the permission
@MainActor
struct ProviderAlertsTests {
    private let notifier = MockBridgeNotifying()

    private let defaults = MockUserDefaults()

    /// What the next credit read returns.
    private final class Source {
        var credits: [ProviderCredit]? = []
        var duringRead: () async -> Void = {}
    }

    private let source = Source()

    private func makeAlerts() -> ProviderAlerts {
        ProviderAlerts(
            readCredits: { [source] in
                let credits = source.credits
                let hook = source.duringRead
                source.duringRead = {}
                await hook()
                return credits
            },
            notifier: notifier,
            defaults: defaults,
            accountName: { $0 == "openrouter-work" ? "OpenRouter" : "Lab" }
        )
    }

    @Test func test_observe_newProblem_announcesItOnceUntilItEnds() async {
        let alerts = makeAlerts()
        let problem = ProviderProblem(connection: "custom-lab", kind: .credits)

        await alerts.observe([problem])
        await alerts.observe([problem])
        await alerts.observe([])
        await alerts.observe([problem])

        #expect(notifier.notices == [
            .providerProblem(account: "Lab", kind: .credits),
            .providerProblem(account: "Lab", kind: .credits),
        ])
        #expect(notifier.withdrawn == [.providerProblem])
    }

    @Test func test_observe_differentProblem_isAnnounced() async {
        let alerts = makeAlerts()

        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .unavailable)])
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .auth)])

        #expect(notifier.notices == [
            .providerProblem(account: "Lab", kind: .unavailable),
            .providerProblem(account: "Lab", kind: .auth),
        ])
        #expect(alerts.problems["custom-lab"] == .auth)
    }

    @Test func test_refreshCredits_belowThreshold_announcesOnceUntilTopUp() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 3.2)]

        await alerts.refreshCredits()
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 20)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1)]
        await alerts.refreshCredits()

        #expect(notifier.notices == [
            .lowCredit(account: "OpenRouter", remaining: 3.2, cap: nil),
            .lowCredit(account: "OpenRouter", remaining: 1, cap: nil),
        ])
        #expect(notifier.withdrawn == [.lowCredit])
        #expect(alerts.credits["openrouter-work"]?.remaining == 1)
    }

    @Test func test_refreshCredits_keyCapBelowThreshold_announcesTheCap() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1.25)]

        await alerts.refreshCredits()

        #expect(notifier.notices == [.lowCredit(account: "OpenRouter", remaining: 1.25, cap: 10)])
    }

    @Test func test_refreshCredits_balanceInYuan_isNotComparedWithDollars() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "custom-lab", currency: "CNY", remaining: 1)]

        await alerts.refreshCredits()

        #expect(notifier.notices.isEmpty)
        #expect(alerts.credits["custom-lab"]?.currency == "CNY")
    }

    @Test func test_refreshCredits_unreadableBalance_announcesNothing() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", problem: "failed")]

        await alerts.refreshCredits()

        #expect(notifier.notices.isEmpty)
        #expect(alerts.credits["openrouter-work"]?.problem == "failed")
    }

    @Test func test_lowCreditThreshold_defaultsToFiveDollarsAndIsKept() {
        let alerts = makeAlerts()
        #expect(alerts.lowCreditThreshold == 5)

        alerts.lowCreditThreshold = 12.5

        #expect(makeAlerts().lowCreditThreshold == 12.5)
    }

    @Test func test_problemKind_describesTheProblemForTheAccountRow() {
        #expect(ProviderProblem.Kind.auth.label == "API key refused")
        #expect(ProviderProblem.Kind.credits.label == "Out of credit")
        #expect(ProviderProblem.Kind.unavailable.label == "Not answering")
        #expect(ProviderProblem.Kind.other.label == "Last request failed")
    }

    @Test func test_observe_secondAccount_announcesBothTogether() async {
        let alerts = makeAlerts()
        let lab = ProviderProblem(connection: "custom-lab", kind: .credits)

        await alerts.observe([lab])
        await alerts.observe([lab, ProviderProblem(connection: "openrouter-work", kind: .auth)])

        #expect(notifier.notices == [
            .providerProblem(account: "Lab", kind: .credits),
            .providerProblems(accounts: ["Lab", "OpenRouter"]),
        ])
    }

    @Test func test_refreshCredits_severalLowAccounts_announcesThemTogether() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "custom-lab", remaining: 1),
            ProviderCredit(account: "openrouter-work", remaining: 3.2),
        ]

        await alerts.refreshCredits()

        #expect(notifier.notices == [.lowCredits(accounts: ["Lab", "OpenRouter"])])
    }

    @Test func test_notices_severalAccounts_nameThemAll() {
        #expect(BridgeNotice.providerProblems(accounts: ["Lab", "OpenRouter"]).title == "Lab and OpenRouter need attention")
        #expect(BridgeNotice.lowCredits(accounts: ["Lab", "OpenRouter"]).title == "Lab and OpenRouter are low on credit")
        #expect(BridgeNotice.lowCredits(accounts: ["Lab", "OpenRouter"]).destination == .providers)
    }

    @Test func test_observe_oneOfTwoRecovers_namesOnlyTheOther() async {
        let alerts = makeAlerts()
        let lab = ProviderProblem(connection: "custom-lab", kind: .credits)

        await alerts.observe([lab, ProviderProblem(connection: "openrouter-work", kind: .auth)])
        await alerts.observe([lab])

        #expect(notifier.notices.last == .providerProblem(account: "Lab", kind: .credits))
    }

    @Test func test_refreshCredits_oneOfTwoToppedUp_namesOnlyTheOther() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "custom-lab", remaining: 1),
            ProviderCredit(account: "openrouter-work", remaining: 3.2),
        ]
        await alerts.refreshCredits()
        source.credits = [
            ProviderCredit(account: "custom-lab", remaining: 1),
            ProviderCredit(account: "openrouter-work", remaining: 30),
        ]

        await alerts.refreshCredits()

        #expect(notifier.notices.last == .lowCredit(account: "Lab", remaining: 1, cap: nil))
    }

    @Test func test_refreshCredits_readFailed_keepsTheAlert() async {
        let alerts = makeAlerts()
        let low = [ProviderCredit(account: "openrouter-work", remaining: 3.2)]
        source.credits = low
        await alerts.refreshCredits()
        source.credits = nil
        await alerts.refreshCredits()
        source.credits = low

        await alerts.refreshCredits()

        #expect(notifier.notices == [.lowCredit(account: "OpenRouter", remaining: 3.2, cap: nil)])
        #expect(notifier.withdrawn.isEmpty)
        #expect(alerts.credits["openrouter-work"]?.remaining == 3.2)
    }

    @Test func test_refreshCredits_capReadFailed_keepsTheLowCapAlert() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyProblem: "failed")]

        await alerts.refreshCredits()

        #expect(notifier.notices == [.lowCredit(account: "OpenRouter", remaining: 1, cap: 10)])
        #expect(notifier.withdrawn.isEmpty)
        #expect(alerts.credits["openrouter-work"]?.keyRemaining == 1)
    }

    @Test func test_replacedKey_lowBalance_readsAgainAndWithdrawsTheAlert() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 40)]

        await alerts.replacedKey(of: "openrouter-work")

        #expect(alerts.credits["openrouter-work"]?.remaining == 40)
        #expect(notifier.withdrawn == [.lowCredit])
    }

    @Test func test_replacedKey_duringARead_dropsThatRead() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1)]
        source.duringRead = { [source] in
            source.credits = [ProviderCredit(account: "openrouter-work", remaining: 40)]
            await alerts.replacedKey(of: "openrouter-work")
        }

        await alerts.refreshCredits()

        #expect(alerts.credits["openrouter-work"]?.remaining == 40)
        #expect(notifier.notices.isEmpty)
    }

    @Test func test_refreshCredits_balanceReadFailed_keepsTheLowBalanceAlert() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1, keyLimit: 50, keyRemaining: 30)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", problem: "failed", keyLimit: 50, keyRemaining: 30)]

        await alerts.refreshCredits()

        let credit = alerts.credits["openrouter-work"]
        #expect(notifier.notices == [.lowCredit(account: "OpenRouter", remaining: 1, cap: nil)])
        #expect(notifier.withdrawn.isEmpty)
        #expect(credit?.remaining == 1)
        #expect(credit?.isBalanceFromAnEarlierRead == true)
    }

    @Test func test_refreshCredits_capWithoutWhatIsLeft_keepsTheLastAmountLeft() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyProblem: "failed")]

        await alerts.refreshCredits()

        let credit = alerts.credits["openrouter-work"]
        #expect(credit?.keyRemaining == 1)
        #expect(credit?.isCapFromAnEarlierRead == true)
        #expect(notifier.withdrawn.isEmpty)
    }

    @Test func test_refreshCredits_capChangedWithoutWhatIsLeft_keepsNoAmountLeft() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 50, keyRemaining: 40)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 3, keyProblem: "failed")]

        await alerts.refreshCredits()

        let credit = alerts.credits["openrouter-work"]
        #expect(credit?.keyLimit == 3)
        #expect(credit?.keyRemaining == nil)
    }

    @Test func test_forget_removedDuringARead_dropsItsBalanceAndItsProblem() async {
        let alerts = makeAlerts()
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .auth)])
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1)]
        source.duringRead = {
            await alerts.forget("openrouter-work")
            await alerts.forget("custom-lab")
        }

        await alerts.refreshCredits()

        #expect(alerts.credits.isEmpty)
        #expect(alerts.problems.isEmpty)
        #expect(notifier.notices == [.providerProblem(account: "Lab", kind: .auth)])
        #expect(notifier.withdrawn == [.providerProblem])
    }

    @Test func test_refreshCredits_lowCapChangedWithoutWhatIsLeft_keepsTheAlert() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 3, keyProblem: "failed")]

        await alerts.refreshCredits()

        #expect(notifier.withdrawn.isEmpty)
        #expect(alerts.credits["openrouter-work"]?.dollarsLeft?.amount == 3)
    }

    @Test func test_refreshCredits_lowCapWithoutWhatIsLeft_announcesItAsAnUpperBound() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 3, keyProblem: "failed")]

        await alerts.refreshCredits()

        #expect(notifier.notices == [.lowCreditCap(account: "OpenRouter", cap: 3)])
    }

    @Test(arguments: [20.0, 100.0])
    func test_refreshCredits_highCapWithoutWhatIsLeft_isNoRecovery(cap: Double) async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1)]
        await alerts.refreshCredits()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: cap, keyProblem: "failed")]

        await alerts.refreshCredits()

        #expect(notifier.withdrawn.isEmpty)
    }

    @Test func test_reconcile_firstStatusDuringARead_keepsOnlyTheListedAccounts() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 2),
        ]
        source.duringRead = { await alerts.reconcile(listed: ["custom-lab"], forgetting: []) }

        await alerts.refreshCredits()

        #expect(Array(alerts.credits.keys) == ["custom-lab"])
        #expect(notifier.notices == [.lowCredit(account: "Lab", remaining: 2, cap: nil)])
    }

    @Test func test_lowCreditCap_body_saysItIsAnUpperBound() {
        let notice = BridgeNotice.lowCreditCap(account: "OpenRouter", cap: 3)

        #expect(notice.title == "OpenRouter’s API key is near its spending cap")
        #expect(notice.body.hasPrefix("At most $3.00 is available on this key"))
        #expect(notice.destination == .providers)
    }

    @Test func test_reconcile_newerStatusWhileANoticeIsDelivered_keepsTheNewerAccounts() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 2),
        ]
        await alerts.refreshCredits()
        let suspension = MockSuspension()
        notifier.whileDelivering = { await suspension.hold() }
        let older = Task { await alerts.reconcile(listed: ["custom-lab"], forgetting: ["openrouter-work"]) }
        await suspension.reached()
        notifier.whileDelivering = {}

        await alerts.reconcile(listed: ["custom-lab", "custom-new"], forgetting: [])
        suspension.release()
        await older.value
        source.credits = [
            ProviderCredit(account: "custom-lab", remaining: 2),
            ProviderCredit(account: "custom-new", remaining: 3),
        ]
        await alerts.refreshCredits()

        #expect(Set(alerts.credits.keys) == ["custom-lab", "custom-new"])
    }

    @Test func test_refreshCredits_olderReadEndsLast_keepsTheNewerBalance() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 20),
            ProviderCredit(account: "custom-lab", remaining: 10),
        ]
        source.duringRead = { [source] in
            source.credits = [
                ProviderCredit(account: "openrouter-work", remaining: 20),
                ProviderCredit(account: "custom-lab", remaining: 1),
            ]
            await alerts.replacedKey(of: "openrouter-work")
        }

        await alerts.refreshCredits()

        #expect(alerts.credits["custom-lab"]?.remaining == 1)
        #expect(notifier.notices == [.lowCredit(account: "Lab", remaining: 1, cap: nil)])
        #expect(notifier.withdrawn.isEmpty)
    }

    @Test func test_refreshCredits_olderReadEndsLast_doesNotRestoreAnAccountTheNewerOneLeftOut() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 20),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]
        source.duringRead = { [source] in
            source.credits = [ProviderCredit(account: "openrouter-work", remaining: 20)]
            await alerts.replacedKey(of: "openrouter-work")
        }

        await alerts.refreshCredits()

        #expect(alerts.credits["custom-lab"] == nil)
        #expect(notifier.notices.isEmpty)
    }

    @Test func test_refreshCredits_otherRecoversAndTheCapIsUnreadable_doesNotCallTheBalanceLow() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]
        await alerts.refreshCredits()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 100, keyProblem: "failed"),
            ProviderCredit(account: "custom-lab", remaining: 30),
        ]

        await alerts.refreshCredits()

        #expect(notifier.notices.last == .creditUnverified(accounts: ["OpenRouter"]))
    }

    @Test func test_refreshCredits_anotherAccountTurnsLow_namesOnlyTheOneKnownToBeLow() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1)]
        await alerts.refreshCredits()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 100, keyProblem: "failed"),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]

        await alerts.refreshCredits()

        #expect(notifier.notices.last == .lowCredit(account: "Lab", remaining: 1, cap: nil))
    }

    @Test func test_creditUnverified_text_asksForACheckInsteadOfATopUp() {
        let notice = BridgeNotice.creditUnverified(accounts: ["OpenRouter"])

        #expect(notice.title == "Could not check the credit of OpenRouter")
        #expect(notice.body == "It was low when it was last read, and what is left now could not be read. Check it with the provider.")
        #expect(BridgeNotice.creditUnverified(accounts: ["Lab", "OpenRouter"]).body.hasPrefix("They were low when they were last read"))
        #expect(notice.destination == .providers)
    }

    @Test func test_keyVerified_refusedKey_isNoLongerAProblemUntilItFailsAgain() async {
        let alerts = makeAlerts()
        let verified = Date(timeIntervalSince1970: 100)
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .auth, lastAt: 90_000)])

        await alerts.keyVerified(of: "custom-lab", at: verified)
        #expect(alerts.problems.isEmpty)
        #expect(notifier.withdrawn == [.providerProblem])
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .auth, lastAt: 90_000), ProviderProblem(connection: "openrouter-work", kind: .credits)])
        #expect(alerts.problems == ["openrouter-work": .credits])
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .auth, lastAt: 110_000)])

        #expect(alerts.problems == ["custom-lab": .auth])
    }

    @Test func test_keyVerified_accountOutOfCredit_keepsItsProblem() async {
        let alerts = makeAlerts()
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .credits, lastAt: 1)])

        await alerts.keyVerified(of: "custom-lab")

        #expect(alerts.problems == ["custom-lab": .credits])
    }

    @Test func test_replacedKey_refusedKey_isNoLongerAProblem() async {
        let alerts = makeAlerts()
        await alerts.observe([ProviderProblem(connection: "custom-lab", kind: .auth, lastAt: 1)])

        await alerts.replacedKey(of: "custom-lab")

        #expect(alerts.problems.isEmpty)
    }

    @Test func test_refreshCredits_unverifiedCreditConfirmedLow_isAnnouncedOnce() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 10, keyRemaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]
        await alerts.refreshCredits()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 100, keyProblem: "failed"),
            ProviderCredit(account: "custom-lab", remaining: 30),
        ]
        await alerts.refreshCredits()
        #expect(notifier.notices.last == .creditUnverified(accounts: ["OpenRouter"]))
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 50, keyLimit: 100, keyRemaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 30),
        ]

        await alerts.refreshCredits()
        await alerts.refreshCredits()

        #expect(notifier.notices.last == .lowCredit(account: "OpenRouter", remaining: 1, cap: 100))
        #expect(notifier.notices.count == 3)
    }

    @Test func test_refreshCredits_otherRecoversAndTheBalanceIsUnreadable_doesNotAnnounceTheOldAmount() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]
        await alerts.refreshCredits()
        source.credits = [
            ProviderCredit(account: "openrouter-work", problem: "failed"),
            ProviderCredit(account: "custom-lab", remaining: 30),
        ]

        await alerts.refreshCredits()

        #expect(notifier.notices.last == .creditUnverified(accounts: ["OpenRouter"]))
        #expect(alerts.credits["openrouter-work"]?.remaining == 1)
    }

    @Test func test_refreshCredits_refusedNotice_isAnnouncedAtTheNextRead() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1)]
        notifier.stubbedDelivery = false
        await alerts.refreshCredits()
        notifier.stubbedDelivery = true

        await alerts.refreshCredits()
        await alerts.refreshCredits()

        #expect(notifier.notices.count == 2)
    }

    @Test func test_refreshCredits_toppedUpDuringDelivery_isTakenBack() async {
        let alerts = makeAlerts()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 1)]
        let delivery = MockSuspension()
        notifier.whileDelivering = { await delivery.hold() }
        let first = Task { await alerts.refreshCredits() }
        await delivery.reached()
        source.credits = [ProviderCredit(account: "openrouter-work", remaining: 30)]
        await alerts.refreshCredits()

        delivery.release()
        await first.value

        #expect(notifier.withdrawn == [.lowCredit])
    }

    @Test func test_refreshCredits_refusedReplacement_isTriedAgain() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]
        await alerts.refreshCredits()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 30),
        ]
        notifier.stubbedDelivery = false
        await alerts.refreshCredits()
        notifier.stubbedDelivery = true

        await alerts.refreshCredits()
        await alerts.refreshCredits()

        #expect(notifier.notices.suffix(2) == Array(repeating: .lowCredit(account: "OpenRouter", remaining: 1, cap: nil), count: 2))
        #expect(notifier.notices.count == 3)
    }

    @Test func test_keyVerified_afterARelaunch_staysSettled() async {
        let refusal = ProviderProblem(connection: "custom-lab", kind: .auth, lastAt: 90_000)
        await makeAlerts().keyVerified(of: "custom-lab", at: Date(timeIntervalSince1970: 100))

        let relaunched = makeAlerts()
        await relaunched.observe([refusal])

        #expect(relaunched.problems.isEmpty)
        #expect(notifier.notices.isEmpty)
    }

    @Test func test_forget_lowAccountWhileMacOSReadsThePermission_announcesTheOtherOnce() async {
        let alerts = makeAlerts()
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 2),
        ]
        let permission = MockSuspension()
        notifier.beforeNotice = { await permission.hold() }
        let read = Task { await alerts.refreshCredits() }
        await permission.reached()
        notifier.beforeNotice = {}

        await alerts.forget("openrouter-work")
        permission.release()
        await read.value

        #expect(notifier.notices == [.lowCredit(account: "Lab", remaining: 2, cap: nil)])
    }

    @Test func test_observe_problemEndsWhileMacOSReadsThePermission_announcesTheOtherOnce() async {
        let alerts = makeAlerts()
        let lab = ProviderProblem(connection: "custom-lab", kind: .credits)
        let permission = MockSuspension()
        notifier.beforeNotice = { await permission.hold() }
        let first = Task { await alerts.observe([lab, ProviderProblem(connection: "openrouter-work", kind: .auth)]) }
        await permission.reached()
        notifier.beforeNotice = {}

        await alerts.observe([lab])
        permission.release()
        await first.value

        #expect(notifier.notices == [.providerProblem(account: "Lab", kind: .credits)])
    }

    @Test func test_refreshCredits_allRecoverBeforeTheReplacementIsBuilt_announcesTheNextLowOnes() async {
        let alerts = makeAlerts()
        let low = [
            ProviderCredit(account: "openrouter-work", remaining: 1),
            ProviderCredit(account: "custom-lab", remaining: 1),
        ]
        source.credits = low
        await alerts.refreshCredits()
        source.credits = [low[0], ProviderCredit(account: "custom-lab", remaining: 30)]
        let permission = MockSuspension()
        notifier.beforeNotice = { await permission.hold() }
        let replacement = Task { await alerts.refreshCredits() }
        await permission.reached()
        notifier.beforeNotice = {}
        source.credits = [
            ProviderCredit(account: "openrouter-work", remaining: 30),
            ProviderCredit(account: "custom-lab", remaining: 30),
        ]
        await alerts.refreshCredits()
        permission.release()
        await replacement.value
        #expect(notifier.withdrawn == [.lowCredit])
        source.credits = low

        await alerts.refreshCredits()

        #expect(notifier.notices == Array(repeating: .lowCredits(accounts: ["Lab", "OpenRouter"]), count: 2))
    }

    @Test func test_observe_refusedNotice_isAnnouncedAtTheNextStatus() async {
        let alerts = makeAlerts()
        let problem = ProviderProblem(connection: "custom-lab", kind: .credits)
        notifier.stubbedDelivery = false
        await alerts.observe([problem])
        notifier.stubbedDelivery = true

        await alerts.observe([problem])
        await alerts.observe([problem])

        #expect(notifier.notices.count == 2)
    }

    @Test func test_observe_secondProblemEndsWhileMacOSReadsThePermission_repeatsNothing() async {
        let alerts = makeAlerts()
        let lab = ProviderProblem(connection: "custom-lab", kind: .credits)
        await alerts.observe([lab])
        let permission = MockSuspension()
        notifier.beforeNotice = { await permission.hold() }
        let second = Task { await alerts.observe([lab, ProviderProblem(connection: "openrouter-work", kind: .auth)]) }
        await permission.reached()
        notifier.beforeNotice = {}

        await alerts.observe([lab])
        permission.release()
        await second.value

        #expect(notifier.notices == [.providerProblem(account: "Lab", kind: .credits)])
    }
}
