//// Smart wallet delegated script: the Business plan's fee. A percentage on
//// every payment of `asset`, plus a charge with the first payment of each
//// period. Logic: `mensa/plan_fee_logic`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use mensa/plan_fee_logic.{initial_state_valid, params_valid, validate_withdraw}

validator plan_fee(
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
  monthly_fee: Int,
  period_ms: Int,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) {
        params_valid(fee_bps, monthly_fee, period_ms) && initial_state_valid(d)
      },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      treasury,
      asset_policy,
      asset_name,
      fee_bps,
      monthly_fee,
      period_ms,
    )
  }

  else(_) {
    fail
  }
}
