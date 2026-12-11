//// Smart wallet: stateful `asset_spending_period_limit` withdrawal script.
////
//// Caps the wallet's cumulative outflow of ONE native asset (for example
//// USDCx or USDM) to `max_spend` token units per fixed `interval`-millisecond
//// period. The library's spending limits cap lovelace only, so without this
//// script a native token could leave the wallet in any amount.
////
//// Adapted from `lovelace_spending_period_limit_logic` in
//// input-output-hk/contracts-library-aiken v0.2.0 (Apache-2.0). What is new
//// here: the capped quantity is the amount of one `(policy, name)` asset
//// instead of lovelace, and a negative outflow is rejected. The state shape,
//// the period arithmetic and the "state lives in the wallet datum" design are
//// the library's.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal

/// Mutable state kept in the wallet datum's `spenders` map. `period` is the end
/// (POSIX ms) of the charged period, a multiple of `interval`; `0` means no
/// period has started. `acc_spend` is the token amount spent in that period.
pub type SpendingPeriodState {
  period: Int,
  acc_spend: Int,
}

/// The state a wallet must store when adding this script: no period, nothing
/// spent.
pub fn initial_state_valid(data: Data) -> Bool {
  expect state: SpendingPeriodState = data
  and {
    state.period == 0,
    state.acc_spend == 0,
  }
}

/// The state a replacement script may start from: exactly the state of the
/// script it replaces, so changing the limit does not give back what was
/// already spent in the period.
pub fn carried_state_valid(data: Data, previous_data: Data) -> Bool {
  expect state: SpendingPeriodState = data
  expect previous: SpendingPeriodState = previous_data
  and {
    state.period == previous.period,
    state.acc_spend == previous.acc_spend,
  }
}

/// What the wallet datum may hold for this script when it is added. A script
/// built without a predecessor starts from nothing spent. A script that names a
/// predecessor starts from that script's current state, read from the wallet
/// input datum, and from nothing else; a predecessor the wallet does not list
/// makes the transaction fail.
pub fn register_state_valid(
  data: Data,
  previous: Option<ScriptHash>,
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
) -> Bool {
  when previous is {
    None -> initial_state_valid(data)
    Some(previous_hash) ->
      carried_state_valid(
        data,
        withdrawal.own_withdrawal_data_in(
          self,
          wallet,
          wallet_token_name,
          previous_hash,
        ),
      )
  }
}

/// A positive period length and a non-negative budget.
pub fn params_valid(interval: Int, max_spend: Int) -> Bool {
  interval > 0 && max_spend >= 0
}

/// Validate one `Spend`. Both validity bounds must be finite and inside the
/// same `[start, end)` period. Inside the stored period the outflow
/// accumulates; a later period rolls over; an earlier period is rejected. The
/// next state is read from the wallet output datum, so the transition is
/// enforced by this script.
///
/// > [!WARNING]
/// > Both validity bounds must be finite, `wallet` must be a `Script`
/// > credential, and the transaction needs an NFT-bearing wallet input and
/// > output listing `own_hash` with a `SpendingPeriodState`; otherwise the
/// > transaction fails.
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  asset_policy: PolicyId,
  asset_name: AssetName,
  interval: Int,
  max_spend: Int,
) -> Bool {
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type
  expect current: SpendingPeriodState = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect next: SpendingPeriodState = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  if params_valid(interval, max_spend) {
    let tx_spend = net_outflow(
      self,
      wallet,
      wallet_token_name,
      asset_policy,
      asset_name,
    )
    let period = period_end(lower, interval)
    let same_period = if self.validity_range.upper_bound.is_inclusive {
      upper < period
    } else {
      upper <= period
    }
    let same_as_current = current.period == period
    let expected_acc = if same_as_current {
      current.acc_spend + tx_spend
    } else {
      tx_spend
    }
    and {
      tx_spend >= 0,
      same_period,
      period > 0,
      period >= current.period,
      expected_acc <= max_spend,
      next.period == period,
      next.acc_spend == expected_acc,
    }
  } else {
    False
  }
}

/// The end of the `[start, end)` period containing `time`: the next multiple of
/// `interval` strictly greater than `time`.
pub fn period_end(time: Int, interval: Int) -> Int {
  ( time / interval + 1 ) * interval
}

/// Net outflow of the capped asset at the wallet: the asset quantity in the
/// NFT-bearing wallet inputs minus the quantity in the NFT-bearing wallet
/// outputs. Other assets, and outputs at the wallet address without the NFT,
/// are not counted, so splitting a payment across outputs cannot hide spend.
pub fn net_outflow(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
) -> Int {
  let input = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let output = sum_at_credential(self.outputs, wallet, wallet_token_name)
  assets.quantity_of(input, asset_policy, asset_name) - assets.quantity_of(
    output,
    asset_policy,
    asset_name,
  )
}
