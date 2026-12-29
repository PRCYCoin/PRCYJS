const utils = require('./utils')
const config = require("../prcylib/config");
const constants = require('../prcylib/constants');

// Debug variables
var enableDebug = config.ENABLE_DEBUG;

// Chooses the coins that pay sendAmount and the fee. All amounts are whole numbers of the
// smallest unit. Returns { selectedCoins, selectedValueSum, fee }, or
//   { error: "insufficient" }                    not enough coins, with the fee
//   { error: "too many inputs", maximum }        enough, but in more coins than one
//                                                transaction can spend; maximum: the most
//                                                that can be sent in one
// The choice, as before: a coin that fits exactly; else the coins smaller than what is
// needed, the largest first; else the smallest coin that covers it alone.
const selectCoins = function (coinMap, sendAmount, ringSize, numOut) {
    const LockCollateral = config.LOCK_COLLATERAL;
    const max = constants.MAX_TX_INPUTS;
    const feeFor = (numIn) => utils.ComputeFee(numIn, numOut, ringSize);
    if (enableDebug == true) {
        console.log("LOCK_COLLATERAL: " + LockCollateral + ": Masternode Collateral will " + (LockCollateral ? "not " : "") + "be spent");
    }
    const targetForOne = sendAmount + feeFor(1);
    const smaller = [];
    let covering = null;
    let largest = null;
    let count = 0;
    for (const ki of Object.keys(coinMap)) {
        const amount = coinMap[ki];
        if (!(amount > 0) || (amount == constants.COLLATERAL && LockCollateral)) continue;
        count++;
        if (amount === targetForOne) {
            return {selectedCoins: [ki], selectedValueSum: amount, fee: feeFor(1)};
        }
        if (!largest || amount > largest.amount) largest = {ki: ki, amount: amount};
        if (amount < targetForOne) smaller.push({ki: ki, amount: amount});
        else if (!covering || amount < covering.amount) covering = {ki: ki, amount: amount};
    }
    smaller.sort((c1, c2) => c2.amount - c1.amount);

    // The fee grows with every coin added, so it is worked out for the number chosen. (It
    // was worked out for all of the wallet's small coins, also when one large coin paid:
    // up to 1 PRCY. And 50 coins could be chosen that didn't cover the amount, or that no
    // transaction can be signed for.)
    const chosen = [];
    let sum = 0;
    for (const coin of smaller.slice(0, max)) {
        chosen.push(coin.ki);
        sum += coin.amount;
        if (sum >= sendAmount + feeFor(chosen.length)) {
            return {selectedCoins: chosen, selectedValueSum: sum, fee: feeFor(chosen.length)};
        }
    }
    if (covering) {
        return {selectedCoins: [covering.ki], selectedValueSum: covering.amount, fee: feeFor(1)};
    }
    const total = smaller.reduce((all, coin) => all + coin.amount, 0);
    if (smaller.length > max && total >= sendAmount + feeFor(max)) {
        return {error: "too many inputs", maximum: Math.max(0, sum - feeFor(max)), coins: count};
    }
    return {error: "insufficient"};
}

module.exports = {
    selectCoins
};