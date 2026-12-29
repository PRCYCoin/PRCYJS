const RingCT = require("./ringct");
const Bulletproofs = require("./bulletproofs");
const config = require("./config");
const http = require("./http");
const SimpleCoinSelect = require("../coinselection/simple");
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
// unknown: true, the server didn't answer after the transaction was sent to it, so it may
// have gone out all the same.
function SendRawTransaction(apiTXServer, hex, cb) {
  http.requestJson({
    url: `${apiTXServer}/api/broadcasttx`,
    method:"POST",
    body: JSON.stringify({rawtx: hex}),
  }, function (parsed) {
    if (parsed && typeof parsed === "object") return cb(parsed);
    cb({ result: false, reason: typeof parsed === "string" ? parsed : "the server's answer is not valid" });
  }, function (failure) {
    cb({
      result: false,
      unknown: true,
      reason: "no confirmation from the server (" + failure + "). The payment may have been sent all the same: " +
        "wait for the next blocks and check your transactions before you send it again",
    });
  });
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

// The coins and the fee for a payment of `amount`, a whole number of the smallest unit: see
// SimpleCoinSelect.selectCoins. ringSize 32, the largest used, gives the highest fee.
function SelectForPayment(allUnspents, amount, ringSize) {
  var coinMap = {};
  for (const ki of Object.keys(allUnspents)) {
    coinMap[ki] = allUnspents[ki].amount.amount;
  }
  return SimpleCoinSelect.selectCoins(coinMap, amount, ringSize || 32, 2);
}

// Create a Full Transaction providing: All Unspent UTXOs, a recipent Stealth Address, amount
// (a whole number of the smallest unit) and change address:
// cb(tx, pendingAmount, outGoingKeyImages, fee), or onError(reason); one of them, once.
function CreateFullTransaction(
  apiServer,
  allUnspents,
  recipient,
  amount,
  changeAddress,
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
    if (!Number.isSafeInteger(amount) || amount <= 0) return fail("the amount is not valid");
    var ringSize = utils.randomInt(5) + 28;
    if (enableDebug == true) {
      console.log("Creating Transaction");
      console.log("Using Ring Size: " + ringSize);
    }

    var selection = SelectForPayment(allUnspents, amount, ringSize);
    if (selection.error == "too many inputs") {
      // (the figure for the largest ring size: right whatever the next attempt draws)
      selection = SelectForPayment(allUnspents, amount);
      return fail(
        "this amount needs more than " + constants.MAX_TX_INPUTS + " of your coins, the most one transaction can spend. " +
        "You can send up to " + selection.maximum / constants.COIN + " PRCY at once. To send more, first send your balance " +
        "to your own address in parts: that joins the small coins"
      );
    }
    if (selection.error) return fail("there are not enough spendable coins for this amount and the fee");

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

    GetDecoys(apiServer, 200, guarded(function (decoysDetails) {
      if (decoysDetails.length < ringSize) return fail("the server sent too few decoys");
      CreatePRCYPrivacyTransaction(apiServer, ins, outs, decoysDetails, privateKeys, ringSize, guarded(function (tx) {
        if (!tx.vin) return fail("the transaction could not be made");
        ended = true;
        cb(tx, pendingAmount, outGoingKeyImages, selection.fee);
      }), fail);
    }), fail);
  })();
}

module.exports = {
    CreatePRCYPrivacyTransaction,
    SendRawTransaction,
    CreateFullTransaction,
    SelectForPayment,
    GetDecoys
}
