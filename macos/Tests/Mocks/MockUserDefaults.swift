import Foundation

/// Keeps stored values in memory so tests leave no preference files behind.
final class MockUserDefaults: UserDefaults {
    /// Values written during the test.
    private var values: [String: Any] = [:]

    override func data(forKey key: String) -> Data? {
        values[key] as? Data
    }

    override func bool(forKey key: String) -> Bool {
        values[key] as? Bool ?? false
    }

    override func object(forKey key: String) -> Any? {
        values[key]
    }

    override func string(forKey key: String) -> String? {
        values[key] as? String
    }

    override func removeObject(forKey key: String) {
        values[key] = nil
    }

    override func set(_ value: Any?, forKey key: String) {
        values[key] = value
    }

    override func set(_ value: Bool, forKey key: String) {
        values[key] = value
    }
}
