import Foundation

/// Reads and removes bridge decisions without probing any protected project.
actor FolderGrantStore {
    /// The app's bundled service uses the account's default bridge home.
    private let directory: URL

    /// Allows tests to isolate all file operations under a temporary directory.
    init(directory: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".codex-claude-bridge/folder-grants")) {
        self.directory = directory
    }

    /// Reads a fresh snapshot. A new installation may not have any decisions yet.
    func grants() throws -> [FolderGrant] {
        let fd = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        if fd < 0 && errno == ENOENT { return [] }
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        guard let entries = fdopendir(fd) else {
            close(fd)
            throw POSIXError(.EIO)
        }
        defer { closedir(entries) }
        var result: [FolderGrant] = []
        while true {
            errno = 0
            guard let entry = readdir(entries) else {
                if errno != 0 { throw POSIXError(.EIO) }
                break
            }
            let name = withUnsafeBytes(of: entry.pointee.d_name) {
                String(decoding: $0.prefix(Int(entry.pointee.d_namlen)), as: UTF8.self)
            }
            if let grant = try read(name, in: fd) { result.append(grant) }
        }
        return result.sorted { ($0.folder, $0.provider, $0.id) < ($1.folder, $1.provider, $1.id) }
    }

    /// Verifies that the row still represents the selected grant before unlinking it.
    func revoke(_ grant: FolderGrant) throws {
        let fd = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { close(fd) }
        guard try read(grant.id, in: fd) == grant else { throw POSIXError(.ESTALE) }
        if unlinkat(fd, grant.id, 0) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }

    /// Accepts only private regular grant files inside the already opened directory.
    private func read(
        _ name: String,
        in directory: Int32
    ) throws -> FolderGrant? {
        guard name.wholeMatch(of: #/[0-9a-f]{64}\.json/#) != nil else { return nil }
        let fd = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if fd < 0 && (errno == ELOOP || errno == ENOENT) { return nil }
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        var info = stat()
        guard
            fstat(fd, &info) == 0,
            info.st_mode & S_IFMT == S_IFREG,
            info.st_mode & 0o077 == 0,
            info.st_uid == getuid(),
            info.st_nlink == 1,
            let data = try file.read(upToCount: 65537),
            data.count <= 65536,
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let provider = json["provider"] as? String,
            BridgeProvider.names[provider] != nil,
            let folder = json["folder"] as? String,
            folder.hasPrefix("/"),
            json["threadId"] is NSNull || (json["threadId"] as? String)?.isEmpty == false
        else {
            return nil
        }
        return FolderGrant(
            id: name,
            provider: provider,
            connection: json["connection"] as? String,
            folder: folder,
            threadId: json["threadId"] as? String
        )
    }
}
