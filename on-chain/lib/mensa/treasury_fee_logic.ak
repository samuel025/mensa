//// Smart wallet: stateless `treasury_fee` withdrawal script.
////
//// Every spend that moves the payment asset out of the wallet must also pay
//// the treasury at least `fee_bps` basis points of the amount that goes to
//// everyone else. The library's other scripts only restrict WHERE value may
//// go and HOW MUCH; none of them can require that a particular output exists,
//// so without this script the treasury fee is a convention the payment
//// builder follows and approvers check, not a rule of the wallet.
////
//// New work for Mensa; built on the library's `reference_withdraw` helper, the
//// same way the library's stateless `fee_cap` is.

use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Output, Transaction}
use mensa/asset_spending_period_limit_logic.{net_outflow}

/// A fee of at least 1 bp, and strictly under 100%.
pub fn params_valid(fee_bps: Int) -> Bool {
  fee_bps > 0 && fee_bps < 10_000
}

/// Quantity of the asset the treasury gains in this transaction: what its
/// outputs receive minus what its inputs bring. Netting the inputs stops a
/// transaction from "paying" the fee with the treasury's own funds.
pub fn treasury_received(
  self: Transaction,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
) -> Int {
  let received = at_credential(self.outputs, treasury, asset_policy, asset_name)
  let brought = at_credential(
    list.map(self.inputs, fn(i) { i.output }),
    treasury,
    asset_policy,
    asset_name,
  )
  received - brought
}

fn at_credential(
  outputs: List<Output>,
  credential: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(o, acc) {
      if o.address.payment_credential == credential {
        acc + assets.quantity_of(o.value, asset_policy, asset_name)
      } else {
        acc
      }
    },
  )
}

/// The spend pays the treasury `fee`, where `spent` is the wallet's net
/// outflow of the asset and `amount = spent - fee` is what everyone else
/// receives. Requires `fee >= floor(amount * fee_bps / 10000)`, written with
/// integers only as `(fee + 1) * 10000 > amount * fee_bps`. A spend that does
/// not move the asset out of the wallet owes no fee.
pub fn fee_sufficient(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
) -> Bool {
  let spent = net_outflow(
    self,
    wallet,
    wallet_token_name,
    asset_policy,
    asset_name,
  )
  if spent <= 0 {
    True
  } else {
    let fee = treasury_received(self, treasury, asset_policy, asset_name)
    let amount = spent - fee
    ( fee + 1 ) * 10_000 > amount * fee_bps
  }
}
