import Foundation
import Testing

// Failure modes:
// - A free model shown as costing $0.00, which hides that free endpoints may record prompts
// - Prices of fractions of a cent rounded away
// - Context, images or prices from an API catalog lost before the model step shows them
// - A route's price missing from the comparison, or an older service without prices that fails to decode
struct ModelPricingTests {
    @Test func test_summary_paidModel_showsBothPricesInDollars() {
        let pricing = ModelPricing(
            input: 0.4,
            output: 1.6
        )

        #expect(pricing.summary == "$0.40 / $1.60")
        #expect(pricing.detail == "$0.40 in · $1.60 out")
        #expect(!pricing.isFree)
    }

    @Test func test_summary_fractionOfACent_keepsItsDigits() {
        let pricing = ModelPricing(
            input: 0.075,
            output: 0.3
        )

        #expect(pricing.summary == "$0.075 / $0.30")
    }

    @Test func test_summary_freeModel_saysFree() {
        let pricing = ModelPricing(
            input: 0,
            output: 0
        )

        #expect(pricing.isFree)
        #expect(pricing.summary == "Free")
        #expect(pricing.detail == "Free")
    }

    @Test func test_catalogEntry_apiModel_keepsContextImagesAndPrice() throws {
        let json = #"{"model":"vendor/vision","name":"Vision","contextWindow":128000,"images":true,"pricing":{"input":0.4,"output":1.6}}"#

        let entry = try JSONDecoder().decode(ModelCatalog.Entry.self, from: Data(json.utf8))

        #expect(entry.contextSummary == "128K")
        #expect(entry.images == true)
        #expect(entry.pricing == ModelPricing(input: 0.4, output: 1.6))
    }

    @Test func test_catalogEntry_cliModel_hasNoDetails() throws {
        let json = #"{"model":"opus","name":"Opus"}"#

        let entry = try JSONDecoder().decode(ModelCatalog.Entry.self, from: Data(json.utf8))

        #expect(entry.contextSummary == nil)
        #expect(entry.images == nil)
        #expect(entry.pricing == nil)
    }

    @Test func test_bridgeModel_route_decodesItsPriceOnlyWhenReported() throws {
        let priced = #"{"id":"a","name":"A","provider":"openrouter","model":"a","visible":true,"pricing":{"input":1,"output":5}}"#
        let older = #"{"id":"b","name":"B","provider":"claude","model":"b","visible":true}"#

        let pricedModel = try JSONDecoder().decode(BridgeModel.self, from: Data(priced.utf8))
        let olderModel = try JSONDecoder().decode(BridgeModel.self, from: Data(older.utf8))

        #expect(pricedModel.pricing?.detail == "$1.00 in · $5.00 out")
        #expect(olderModel.pricing == nil)
    }
}
