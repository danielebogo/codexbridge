import Foundation

extension ProviderListing {
    /// The document `app-state.js providers` prints, cut down to one provider of each kind.
    static let reportFixture = #"""
    {"providers":[
      {"id":"claude","name":"Claude Code","method":"cli","billing":"subscription","company":"Anthropic",
       "apiKey":{"accountName":"Claude API","billing":"metered","keyUrl":"https://platform.claude.com/docs/en/get-api-key"}},
      {"id":"grok","name":"Grok","method":"cli","billing":"subscription","company":"xAI"},
      {"id":"antigravity","name":"Google Antigravity","method":"cli","billing":"subscription","company":"Google"},
      {"id":"copilot","name":"GitHub Copilot","method":"cli","billing":"subscription","company":"GitHub",
       "host":{"label":"GitHub host","example":"github.com","hint":"Optional. Only for GitHub Enterprise Cloud on ghe.com.",
        "pattern":"^(?:https://)?((?:[a-z0-9][a-z0-9-]*\\.ghe|github)\\.com)/?$","refusal":"Enter github.com or a host like company.ghe.com."},
       "apiKey":{"accountName":"Copilot token","billing":"subscription","keyUrl":"https://github.com/settings/personal-access-tokens/new",
        "label":"Token","choice":"Access token","signInChoice":"GitHub sign-in","hint":"A fine-grained token with the “Copilot Requests” permission.",
        "refusedPrefix":"ghp_","refusal":"This is a classic token, which Copilot does not accept."}},
      {"id":"droid","name":"Factory Droid","method":"cli","billing":"subscription","company":"Factory","bridgeLogin":true,
       "warning":"Droid cannot turn off its own shell and file tools.","signInHint":"Droid opens in Terminal. Type /login to sign in, then close the window."},
      {"id":"qoder","name":"Qoder","method":"cli","billing":"subscription","company":"Qoder","bridgeLogin":true},
      {"id":"azure","name":"Azure OpenAI","method":"api","billing":"metered","company":"Microsoft Azure","keyUrl":"https://ai.azure.com",
       "address":{"label":"Endpoint","example":"https://my-resource.openai.azure.com","hint":"Your resource’s address."},
       "modelNames":{"label":"Deployments","example":"gpt-main","hint":"The names you gave your deployments."}},
      {"id":"deepseek","name":"DeepSeek","method":"api","billing":"metered","company":"DeepSeek","keyUrl":"https://platform.deepseek.com/api_keys"},
      {"id":"zai","name":"Z.ai","method":"api","billing":"metered","company":"Z.ai","endpoints":[
        {"name":"Global","baseUrl":"https://api.z.ai/api/paas/v4"},
        {"name":"Coding Plan","baseUrl":"https://api.z.ai/api/coding/paas/v4","billing":"subscription"},
        {"name":"China","baseUrl":"https://open.bigmodel.cn/api/paas/v4"}]},
      {"id":"nim","name":"NVIDIA NIM","method":"api","billing":"free","company":"NVIDIA","note":"May record prompts."},
      {"id":"openrouter","name":"OpenRouter","method":"api","billing":"credits","company":"OpenRouter"},
      {"id":"custom","name":"Custom provider","method":"api","billing":"metered",
       "address":{"label":"Base URL","example":"https://api.example.com/v1","hint":"The bridge adds /chat/completions."}}
    ]}
    """#

    /// A provider of the fixture report. An unknown identifier is a mistake in the test.
    static func fixture(_ id: String) -> ProviderListing {
        let report = try? JSONDecoder().decode(Report.self, from: Data(reportFixture.utf8))
        guard let listing = report?.providers.first(where: { $0.id == id }) else { fatalError("No provider \(id) in the fixture.") }
        return listing
    }
}
