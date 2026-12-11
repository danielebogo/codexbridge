import Foundation

/// Keeps stored data in memory so tests leave no preference files behind.
final class MockUserDefaults: UserDefaults {
    /// Values written during the test.
    private var values: [String: Data] = [:]

    override func data(forKey key: String) -> Data? {
        values[key]
    }

    override func set(_ value: Any?, forKey key: String) {
        values[key] = value as? Data
    }
}
