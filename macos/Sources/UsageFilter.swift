/// Which routes the Usage page adds up.
enum UsageFilter: Hashable {
    /// Every route.
    case all

    /// The routes of one provider, such as `openrouter`.
    case provider(String)

    /// The routes of one account.
    case account(String)

    /// One route, by its slug.
    case model(String)

    /// Whether a route on some day counts.
    func includes(_ entry: UsageRecord.Entry) -> Bool {
        switch self {
        case .all: return true
        case .provider(let provider): return entry.route.provider == provider
        case .account(let account): return entry.route.connection == account
        case .model(let slug): return entry.slug == slug
        }
    }
}
