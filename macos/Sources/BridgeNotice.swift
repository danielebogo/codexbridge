import Foundation

/// What a notification says and opens.
enum BridgeNotice: Equatable {
    /// Models that appeared in a provider catalog.
    case newModels([DiscoveredModel])

    /// The version that was published.
    case update(version: String)

    /// The bridge is not running, although the user did not stop it.
    case stopped

    /// The bridge runs without answering.
    case unresponsive

    /// Codex is not set up to use the running bridge.
    case disconnected

    /// The names of the accounts that are signed out.
    case signIn(accounts: [String])

    /// The share of the monthly budget that paid routes reached, and whether their accounts were turned off then.
    case budget(percent: Int, spent: Double, limit: Double, paused: Bool)

    /// The name of an API account and what went wrong with its latest turn.
    case providerProblem(account: String, kind: ProviderProblem.Kind)

    /// The name of a prepaid account and the dollars left on it, or under its key’s spending cap when `cap` is set.
    case lowCredit(account: String, remaining: Double, cap: Double?)

    /// An OpenRouter key whose spending cap is below the threshold, while what is left of it could not be read: the
    /// cap is the most the key can still spend.
    case lowCreditCap(account: String, cap: Double)

    /// The names of several API accounts with a problem, announced together so that none replaces another.
    case providerProblems(accounts: [String])

    /// The names of several prepaid accounts low on credit, announced together so that none replaces another.
    case lowCredits(accounts: [String])

    /// The names of accounts that were low on credit when they were last read, while what is left now could not be
    /// read: they may have recovered.
    case creditUnverified(accounts: [String])

    /// The first line.
    var title: String {
        switch self {
        case .newModels(let models): return models.count == 1 ? "New model available" : "New models available"
        case .update(let version): return "Codex Bridge \(version) is available"
        case .stopped: return "Codex Bridge stopped unexpectedly"
        case .unresponsive: return "Codex Bridge isn’t responding"
        case .disconnected: return "Codex is disconnected from the bridge"
        case .signIn(let accounts): return "\(Self.list(accounts)) \(accounts.count == 1 ? "needs" : "need") you to sign in"
        case .budget(let percent, _, _, _): return percent >= 100 ? "Monthly budget reached" : "\(percent)% of the monthly budget used"
        case .providerProblem(let account, let kind):
            switch kind {
            case .auth: return "\(account) refused its API key"
            case .credits: return "\(account) is out of credit"
            case .unavailable: return "\(account) isn’t answering"
            case .other: return "\(account) failed a request"
            }
        case .lowCredit(let account, _, let cap):
            return cap == nil ? "\(account) is low on credit" : "\(account)’s API key is near its spending cap"
        case .lowCreditCap(let account, _): return "\(account)’s API key is near its spending cap"
        case .providerProblems(let accounts): return "\(Self.list(accounts)) need attention"
        case .lowCredits(let accounts): return "\(Self.list(accounts)) are low on credit"
        case .creditUnverified(let accounts): return "Could not check the credit of \(Self.list(accounts))"
        }
    }

    /// What it means and what to do.
    var body: String {
        switch self {
        case .newModels(let models):
            return "\(Self.list(models.map(\.name))). Open Settings to add \(models.count == 1 ? "it" : "them") to Codex."
        case .update: return "Open Settings to update."
        case .stopped: return "Bridge models don’t work in Codex until it runs again. Open Codex Bridge to start it."
        case .unresponsive: return "Open Codex Bridge to check its status and log."
        case .disconnected: return "Bridge models are missing from Codex. Open Codex Bridge to connect it again."
        case .signIn(let accounts):
            return "\(accounts.count == 1 ? "Its" : "Their") models don’t answer in Codex until you sign in."
        case .budget(_, let spent, let limit, let paused):
            let amounts = "\(Self.dollars(spent)) of \(Self.dollars(limit)) this month on metered and credit routes."
            return paused ? "\(amounts) Their accounts were paused, with the chats that use them. You can turn them on again in Providers." : amounts
        case .providerProblem(_, let kind):
            switch kind {
            case .auth: return "Its models don’t answer in Codex until you replace the key in Providers."
            case .credits: return "Its models don’t answer in Codex until you add credit with the provider."
            case .unavailable: return "Its models fail in Codex for now. The bridge tries again at the next request."
            case .other: return "Open Codex Bridge to check the account and the log."
            }
        case .lowCredit(_, let remaining, let cap):
            guard let cap else {
                return "\(Self.dollars(remaining)) left. Add credit with the provider so its models keep answering."
            }
            return "\(Self.dollars(remaining)) of \(Self.dollars(cap)) left on this key. Raise its limit with the provider so its models keep answering."
        case .lowCreditCap(_, let cap):
            return "At most \(Self.dollars(cap)) is available on this key, because what is left of its cap could not be read. Raise its limit with the provider so its models keep answering."
        case .providerProblems: return "Their models don’t answer normally in Codex. Open Providers to see what each account needs."
        case .lowCredits: return "Add credit, or raise a key’s limit, with each provider so their models keep answering."
        case .creditUnverified(let accounts):
            let state = accounts.count == 1 ? "It was low when it was last read" : "They were low when they were last read"
            return "\(state), and what is left now could not be read. Check it with the provider."
        }
    }

    /// Where a click leads.
    var destination: BridgeDestination {
        switch self {
        case .newModels: return .newModels
        case .update: return .updates
        case .stopped, .unresponsive, .disconnected: return .panel
        case .signIn, .providerProblem, .lowCredit, .lowCreditCap, .providerProblems, .lowCredits, .creditUnverified: return .providers
        case .budget: return .usage
        }
    }

    /// An amount in US dollars, as the providers bill it.
    private static func dollars(_ amount: Double) -> String {
        amount.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
    }

    /// Joins names in the user's language.
    private static func list(_ names: [String]) -> String {
        names.formatted(.list(type: .and))
    }
}
