const RingCT = require("./ringct");
const Bulletproofs = require("./bulletproofs");
const config = require("./config");
const http = require("./http");
const SimpleCoinSelect = require("../coinselection/simple");
const feeutils = require("../coinselection/utils");
const utils = require('./utils')
const constants = require('../prcylib/constants');

// Debug variables
var enableDebug = config.ENABLE_DEBUG;

// Create a Privacy Transaction using parameters in the format below.
// ins: [{hash, n, amount, blind, commitment}] : (hash, blind, commitment) => byte arrays, amount: string
// outs: [{address, amount}], amount is in string
// decoysDetails: [{hash, n, pubkey, commitment}]: (hash, pubkey, commitment) => byte arrays, amount: string
// privateKeys: [private keys corresponding to inputs being spent]
// ringSize: 27-32
// all commitments are in pubkey format (starts with 02 or 03)
// cb(tx), or onError(reason); one of them, once.
function CreatePRCYPrivacyTransaction(
  apiServer,
  ins,
  outs,
  decoysDetails,
  privateKeys,
  ringSize,
  cb,
  onError
) {
  var partialTx = RingCT.CreateRingCTTransaction(
    ins,
    outs,
    decoysDetails,
    privateKeys,
    ringSize
  );
  if (!partialTx.tx) {
    onError(typeof partialTx === "string" ? partialTx : "the transaction could not be signed");
    return;
  }

  var blinds = partialTx.blinds;
  var outAmounts = outs.map((e) => e.amount + "");
  var tx = partialTx.tx;
  var blindsHex = blinds.map((e) => Buffer.from(e).toString("hex"));
  Bulletproofs.CreateRangeBulletProof(apiServer, blindsHex, outAmounts, function(bp) {
    tx.bulletproofs = [...Buffer.from(bp, "hex")];
    cb(tx);
  }, onError);
}

// Send the provided raw transaction hex over the apiTXServer: cb({ result, reason }). With
// unknown: true, the server didn't say what became of the transaction after it was sent to
// it, so it may have gone out all the same.
function SendRawTransaction(apiTXServer, hex, cb) {
  var unknown = function (why) {
    cb({
      result: false,
      unknown: true,
      reason: "no confirmation from the server (" + why + "). The payment may have been sent all the same: " +
        "wait for the next blocks and check your transactions before you send it again",
    });
  };
  http.requestJson({
    url: `${apiTXServer}/api/broadcasttx`,
    method:"POST",
    body: JSON.stringify({rawtx: hex}),
  }, function (parsed) {
    // a text is no answer of the node: a server also sends one when the node was too slow
    if (!parsed || typeof parsed !== "object" || parsed.result === undefined) {
      return unknown(typeof parsed === "string" ? parsed : "its answer is not valid");
    }
    if (parsed.unknown && !parsed.result) return unknown(parsed.reason || "the node did not answer");
    cb(parsed);
  }, unknown);
}

// Get decoys from the API server: cb(decoys), or onError(reason)
function GetDecoys(apiServer, howmany, cb, onError) {
  http.requestJson({ url: `${apiServer}/api/decoys/${howmany}` }, function (parsed) {
    if (!parsed || !Array.isArray(parsed.decoys)) return onError("the server sent no decoys");
    // each output once, and only complete ones
    var seen = {};
    cb(parsed.decoys.filter(function (d) {
      if (!d || !d.txid || !d.utxo || !d.utxo.pubkey || !d.utxo.commitment) return false;
      var id = d.txid + "-" + d.utxo.n;
      if (seen[id]) return false;
      return (seen[id] = true);
    }));
  }, function (failure) {
    onError("the server sent no decoys (" + failure + ")");
  });
}

// The most decoys the server gives in one answer.
const DECOYS_PER_REQUEST = 600;

// Enough different decoys that no ring of a payment with numIn inputs needs one that another
// ring has: cb(decoys), or onError(reason). It was always 200, while 48 inputs take about 1,400:
// the decoys came back in ring after ring, and the coins really spent stood out as the ones that
// were there only once. A chain with too few outputs gives what it has.
function GetDecoysFor(apiServer, numIn, ringSize, cb, onError) {
  // (one more per input: the server may offer the coins being spent, which are left out)
  var needed = numIn * ringSize;
  var requests = Math.ceil(needed / (DECOYS_PER_REQUEST * 0.8)) + 2;
  var have = new Map();
  var failures = 0;
  var ask = function () {
    var missing = Math.ceil((needed - have.size) * 1.1) + 5;
    GetDecoys(apiServer, Math.min(DECOYS_PER_REQUEST, Math.max(200, missing)), function (decoys) {
      var before = have.size;
      for (const d of decoys) have.set(d.txid + "-" + d.utxo.n, d);
      requests--;
      if (have.size >= needed || have.size === before || requests <= 0) return cb([...have.values()]);
      ask();
    }, function (reason) {
      // nothing is sent yet: asking once more is safe, and many payments in a row are many requests
      if (++failures > 1) return onError(reason);
      setTimeout(ask, 1000);
    });
  };
  ask();
}

// The coins and the fee for a payment of `amount`, a whole number of the smallest unit: see
// SimpleCoinSelect.selectCoins. ringSize 32, the largest used, gives the highest fee.
function SelectForPayment(allUnspents, amount, ringSize) {
  return SimpleCoinSelect.selectCoins(amountsOf(allUnspents), amount, ringSize || 32, 2);
}

// Every coin, in groups that one transaction each can spend: see SimpleCoinSelect.groupAllCoins.
function SelectAll(allUnspents) {
  return SimpleCoinSelect.groupAllCoins(amountsOf(allUnspents), 32);
}

// The coins that can be joined, in groups that one transaction each can spend: see
// SimpleCoinSelect.groupCoinsToJoin.
function SelectToJoin(allUnspents) {
  return SimpleCoinSelect.groupCoinsToJoin(amountsOf(allUnspents), 32);
}

function amountsOf(allUnspents) {
  var coinMap = {};
  for (const ki of Object.keys(allUnspents)) {
    coinMap[ki] = allUnspents[ki].amount.amount;
  }
  return coinMap;
}

// Create a Full Transaction providing: All Unspent UTXOs, a recipent Stealth Address, amount
// (a whole number of the smallest unit) and change address:
// cb(tx, pendingAmount, outGoingKeyImages, fee, amount), or onError(reason); one of them, once.
function CreateFullTransaction(
  apiServer,
  allUnspents,
  recipient,
  amount,
  changeAddress,
  cb,
  onError
) {
  MakeTransaction(apiServer, allUnspents, recipient, changeAddress, function (ringSize) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("the amount is not valid");
    var selection = SelectForPayment(allUnspents, amount, ringSize);
    if (selection.error == "too many inputs") {
      // (the figure for the largest ring size: right whatever the next attempt draws)
      selection = SelectForPayment(allUnspents, amount);
      throw new Error(
        "this amount needs more than " + constants.MAX_TX_INPUTS + " of your coins, the most one transaction can spend. " +
        "You can send up to " + selection.maximum / constants.COIN + " PRCY at once. To send more, first send your balance " +
        "to your own address in parts: that joins the small coins"
      );
    }
    if (selection.error) throw new Error("there are not enough spendable coins for this amount and the fee");
    selection.amount = amount;
    return selection;
  }, cb, onError);
}

// Create a Transaction that spends all of the given coins (MAX_TX_INPUTS at most) and sends
// what they are worth, less the fee, to the recipient. It has one output and no change.
// cb(tx, pendingAmount, outGoingKeyImages, fee, amount), or onError(reason); one of them, once.
function CreateSweepTransaction(
  apiServer,
  coins,
  recipient,
  changeAddress,
  cb,
  onError
) {
  MakeTransaction(apiServer, coins, recipient, changeAddress, function (ringSize) {
    var kis = Object.keys(coins);
    if (!kis.length || kis.length > constants.MAX_TX_INPUTS) throw new Error("one transaction can't spend these coins");
    var sum = kis.reduce(function (all, ki) { return all + coins[ki].amount.amount; }, 0);
    var fee = feeutils.ComputeFee(kis.length, 1, ringSize);
    if (!(sum > fee)) throw new Error("these coins are worth less than the fee");
    return { selectedCoins: kis, selectedValueSum: sum, fee: fee, amount: sum - fee };
  }, cb, onError);
}

// The part both have in common. choose(ringSize) returns the coins, the fee and the amount to
// send, or throws an Error with the reason why not.
function MakeTransaction(
  apiServer,
  allUnspents,
  recipient,
  changeAddress,
  choose,
  cb,
  onError
) {
  var ended = false;
  var fail = function (reason) {
    if (ended) return;
    ended = true;
    if (onError) onError(reason);
    else console.error("The transaction could not be made: " + reason);
  };
  // an exception in here, or in an answer's callback, is a failure too: nothing caught it
  var guarded = function (fn) {
    return function () {
      if (ended) return;
      try {
        fn.apply(null, arguments);
      } catch (e) {
        if (ended) throw e; // the caller's own
        fail((e && e.message) || String(e));
      }
    };
  };

  guarded(function () {
    var ringSize = utils.randomInt(5) + 28;
    if (enableDebug == true) {
      console.log("Creating Transaction");
      console.log("Using Ring Size: " + ringSize);
    }

    var selection = choose(ringSize);
    var amount = selection.amount;

    // create ins
    var ins = [];
    var outs = [];
    var privateKeys = [];
    if (enableDebug == true) {
      console.log("Using txFee: " + selection.fee / constants.COIN);
    }
    for (const ki of selection.selectedCoins) {
      privateKeys.push(allUnspents[ki].oneTimePk);
      ins.push({
        hash: Buffer.from(allUnspents[ki].txid, "hex").reverse(),
        n: allUnspents[ki].utxo.n,
        blind: allUnspents[ki].amount.blind,
        amount: allUnspents[ki].amount.amount + "",
      });
    }

    var outGoingKeyImages = [...selection.selectedCoins];
    var changeAmount = selection.selectedValueSum - amount - selection.fee;
    if (!Number.isSafeInteger(changeAmount) || changeAmount < 0) return fail("the amounts don't add up");
    outs.push({
      amount: "" + amount,
      address: recipient,
      blind: utils.generateRandom32Bytes()
    });
    if (changeAmount > 0) {
      outs.push({
        amount: "" + changeAmount,
        address: changeAddress,
        blind: utils.generateRandom32Bytes()
      });
    }
    var pendingAmount = changeAmount;
    if (changeAddress == recipient) {
      pendingAmount += amount;
    }

    GetDecoysFor(apiServer, ins.length, ringSize, guarded(function (decoysDetails) {
      if (decoysDetails.length < ringSize) return fail("the server sent too few decoys");
      CreatePRCYPrivacyTransaction(apiServer, ins, outs, decoysDetails, privateKeys, ringSize, guarded(function (tx) {
        if (!tx.vin) return fail("the transaction could not be made");
        ended = true;
        cb(tx, pendingAmount, outGoingKeyImages, selection.fee, amount);
      }), fail);
    }), fail);
  })();
}

module.exports = {
    CreatePRCYPrivacyTransaction,
    SendRawTransaction,
    CreateFullTransaction,
    CreateSweepTransaction,
    SelectForPayment,
    SelectAll,
    SelectToJoin,
    GetDecoys
}
