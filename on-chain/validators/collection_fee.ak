//// Smart wallet delegated deposit script: money of `asset` paid into the wallet
//// carries a fee to `treasury`, unless one of `owners` signed. Listed under the
//// wallet's `depositors`, so every `Deposit` must run it. Stateless
//// (`Data = 0`). Logic: `mensa/collection_fee_logic`.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use mensa/collection_fee_logic.{fee_sufficient}
use mensa/treasury_fee_logic.{params_valid}

validator collection_fee(
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
  owners: List<VerificationKeyHash>,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Depositor,
      fn(d) { params_valid(fee_bps) && withdrawal.stateless_data_valid(d) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Depositor,
      fn(t) {
        fee_sufficient(
          t,
          wallet,
          wallet_token_name,
          treasury,
          asset_policy,
          asset_name,
          fee_bps,
          owners,
        )
      },
    )
  }

  else(_) {
    fail
  }
}
