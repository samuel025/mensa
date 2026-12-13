//// Smart wallet: stateless `collection_fee` script, run on every `Deposit`.
////
//// Money of one asset coming into the wallet must pay the treasury `fee_bps`
//// basis points of what was sent, so a desk used only to collect payments owes
//// a fee too. A top-up signed by one of the desk's owners is free.
////
//// New work for Mensa, on the library's depositor mechanism.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use mensa/asset_spending_period_limit_logic.{net_outflow}
use mensa/treasury_fee_logic.{treasury_received}

/// The deposit pays the treasury its share. With `received` the wallet's net
/// gain of the asset and `fee` the treasury's, what was sent is
/// `received + fee`, and `fee >= floor(sent * fee_bps / 10000)` is required.
/// A deposit that brings none of the asset (ADA only, or another token) owes
/// nothing.
pub fn fee_sufficient(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
  owners: List<VerificationKeyHash>,
) -> Bool {
  let received =
    0 - net_outflow(self, wallet, wallet_token_name, asset_policy, asset_name)
  if received <= 0 || list.any(owners, list.has(self.extra_signatories, _)) {
    True
  } else {
    let fee = treasury_received(self, treasury, asset_policy, asset_name)
    fee >= 0 && ( fee + 1 ) * 10_000 > ( received + fee ) * fee_bps
  }
}
