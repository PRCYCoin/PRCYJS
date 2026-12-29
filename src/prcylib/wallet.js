const bip39 = require("bip39");
const cryptoBrowserify = require("crypto-browserify");
const hdkey = require("../hdkey");
const bs58check = require("bs58check");
const secp256k1 = require("secp256k1");
const sha3 = require("js-sha3");
const config = require("./config");
const utils = require("./utils");
const constants = require('../prcylib/constants');

const http = require("./http");
const prcyindex = require("./index");
// How long a scan's answer may send nothing. The server sends a space every 20 s while it
// prepares a big wallet's; an answer that never came stopped the wallet for good.
var SCAN_IDLE_MS = 180000;

var coinType = "0";
var viewPath = "m/44'/" + coinType + "'/0'/0/0";
var spendPath = "m/44'/" + coinType + "'/0'/0/0";
var apiTXServer = config.PRCY_TX_SERVER;
// Ask the server to leave out outputs this wallet reported spent (see
// reportSpentOutputs). It does so only for wallets with many outputs (1,000 by
// default); an older server ignores it.
var filterspents = true;
var currentStatus = "Idle";
var currentStatusVal = 1;
// Current mnemonics for the current session
var mnemonics;
// Current seed for the current session (prcycoin or Bitcoin)
var seed;
// Last payment received
var lastPayment;
// Last reward received
var lastReward;
// Last reward type received
var lastRewardType;
// Total number of Masternode rewards earned
var rewardMNCount = 0;
// Last Masternode reward earned (amount)
var lastMNReward;
// Total number of Staking rewards earned
var rewardStakeCount = 0;
// Last Staking reward earned (amount)
var lastStakeReward;
// Total number of PoA Mined rewards earned
var rewardPoACount = 0;
// Last PoA Mined reward earned (amount)
var lastPoAReward;
// Total number of rewards earned
var rewardCount = 0;
// Total rewards earned in PRCY
var rewardTotal = 0;
// Transaction Fee
var txFee = 0;

// Debug variables
var enableDebug = config.ENABLE_DEBUG;
var enableRewardsCounter = config.ENABLE_REWARDS_COUNTER;
var startDate;
var endDate;
var scanTime;

// Get the current job status
Wallet.prototype.currentStatus = function () {
  console.log(currentStatus);
  return currentStatus;
}

// Get the current job status value
Wallet.prototype.currentStatusValue = function () {
  console.log(currentStatusVal);
  return currentStatusVal;
}

// How far the wallet is through the step it's on, for a progress count:
// { step, done, total }, or null between steps. step is "outputs" (working out each
// output's keys and amount) or "spent" (asking the server which outputs are spent).
// Unlike currentStatus(), it doesn't log, so it can be read often.
Wallet.prototype.currentProgress = function () {
  var p = this.progress;
  return p ? { step: p.step, done: p.done, total: p.total } : null;
}

// Where the wallet stands on the server before its transactions arrive, for the
// loader, or null when there is nothing to tell:
//   { state: "queued" }                  the scan waits for a free scanner
//   { state: "scanning", done, total }   the scan runs: done of total parts of the chain
//   { state: "preparing" }               the chain is scanned; the server prepares the
//                                        wallet's transactions
// A server without the scan-progress patch says none of it: null, except "preparing"
// for an answer that takes more than 20 seconds (a "still scanning" answer is
// immediate; a wallet's transactions can take minutes). Doesn't log.
Wallet.prototype.currentScanProgress = function () {
  if (this.scanRequestAt && Date.now() - this.scanRequestAt > 20000) {
    return { state: "preparing" };
  }
  var s = this.scanState;
  return s ? Object.assign({}, s) : null;
}

// The "still scanning" answer's news (scanWallet in the PRCY-Scanner's app.js).
function scanStateOf(parsed) {
  if (parsed.preparing) return { state: "preparing" };
  if (parsed.queued) return { state: "queued" };
  var p = parsed.progress;
  if (p && typeof p.done === "number" && typeof p.total === "number" && p.total > 0 && p.done >= 0) {
    if (p.done >= p.total) return { state: "preparing" };
    return { state: "scanning", done: p.done, total: p.total };
  }
  return null;
}

// Get the current 24 word Mnemonic Recovery Phrase
Wallet.prototype.getMnemonics = function () {
  return mnemonics;
}

// Get the current seed used: prcycoin or Bitcoin
Wallet.prototype.getSeed = function () {
  return seed;
}

// Get the current View Path
Wallet.prototype.getViewPath = function () {
  return viewPath;
}

// Get the current Spend Path
Wallet.prototype.getSpendPath = function () {
  return spendPath;
}

// Set the current View Path
Wallet.prototype.setViewPath = function (passedViewPath) {
  viewPath = passedViewPath;
  return viewPath;
}

// Set the current Spend Path
Wallet.prototype.setSpendPath = function (passedSpendPath) {
  spendPath = passedSpendPath;
  return spendPath;
}

// Get last payment received in PRCY
Wallet.prototype.lastPayment = function () {
  return lastPayment / constants.COIN;
}

// Get last reward received in PRCY (includes Masternode, Mined, Minted)
Wallet.prototype.lastReward = function () {
  return lastReward / constants.COIN;
}

// Get last reward type received (between Masternode, Mined, Minted)
Wallet.prototype.lastRewardType = function () {
  return lastRewardType;
}

// Get last Masternode reward received in PRCY
Wallet.prototype.lastMNReward = function () {
  return lastMNReward / constants.COIN;
}

// Get last Stake (Minted) reward received in PRCY
Wallet.prototype.lastStakeReward = function () {
  return lastStakeReward / constants.COIN;
}

// Get last PoA Mined reward received in PRCY
Wallet.prototype.lastPoAReward = function () {
  return lastPoAReward / constants.COIN;
}

// Get the total count of Masternode rewards received
Wallet.prototype.rewardMNCount = function () {
  return rewardMNCount;
}

// Get the total count of Stake (Minted) rewards received
Wallet.prototype.rewardStakeCount = function () {
  return rewardStakeCount;
}

// Get the total count of PoA Mined rewards received
Wallet.prototype.rewardPoACount = function () {
  return rewardPoACount;
}

// Get the total count of rewards received (includes Masternode, Mined, Minted)
Wallet.prototype.rewardCount = function () {
  return rewardCount;
}

// Get total rewards received in PRCY (includes Masternode, Mined, Minted)
Wallet.prototype.rewardTotal = function () {
  return rewardTotal / constants.COIN;
}

// Get the Estimated Transaction Fee in PRCY - 0.26 default like QT wallet if the value has not changed from 0
Wallet.prototype.estimatedFee = function () {
  if (txFee == 0) {
    // Use estimated constants.BASE_FEE
    txFee = constants.TX_FEE;
  }
  return txFee;
}

// Generate a new 24 word Mnemonic Recovery Phrase using bip39
Wallet.prototype.generateMnemonic = function generateMnemonic() {
  var mnemonics = bip39.generateMnemonic(256);
  return mnemonics;
}

// The BIP39 seed of the words and the optional passphrase, made exactly as the desktop
// wallet makes it (CMnemonic::ToSeed): PBKDF2-HMAC-SHA512, 2,048 rounds, salt
// "mnemonic" + passphrase. The passphrase is used as typed. bip39 would NFKD-normalise
// it first, which the desktop doesn't: a passphrase with accented letters would then
// open a different wallet here than there. Without a passphrase this is exactly
// bip39.mnemonicToSeedSync(mnemonics), as before.
function mnemonicToSeed(mnemonics, passphrase) {
  if (!passphrase) {
    return bip39.mnemonicToSeedSync(mnemonics);
  }
  return cryptoBrowserify.pbkdf2Sync(
    Buffer.from(mnemonics.normalize("NFKD"), "utf8"),
    Buffer.from("mnemonic" + passphrase, "utf8"),
    2048,
    64,
    "sha512"
  );
}

// Generate Extended View Key from Mnemonics and master seed (prcycoin or Bitcoin)
function generateViewExtendedKey(mnemonics, masterseed, passphrase) {
  var seed = mnemonicToSeed(mnemonics, passphrase);
  var hd = hdkey.fromMasterSeed(seed);
  hd.setMasterSeed(masterseed);
  hd = hdkey.fromMasterSeed(seed);
  var childkey = hd.derive(viewPath);
  return childkey;
}

// Generate Extended Spend Key from Mnemonics and master seed (prcycoin or Bitcoin)
function generateSpendExtendedKey(mnemonics, masterseed, passphrase) {
  var seed = mnemonicToSeed(mnemonics, passphrase);
  var hd = hdkey.fromMasterSeed(seed);
  hd.setMasterSeed(masterseed);
  hd = hdkey.fromMasterSeed(seed);
  var childkey = hd.derive(spendPath);
  return childkey;
}

// Converts key to private spend key and private view key
function toBTCSecret(key) {
  var btcsecret = Buffer.concat([Buffer.from([28]), key, Buffer.from([1])]);
  return bs58check.encode(btcsecret);
}

// Check if coin type is from Audit or Masternode/Staking
function isSpecialCoin(type) {
  type = type.trim();
  return type == "coinbase" || type == "coinaudit" || type == "coinstake";
}

// Update Block count and recompute balance
Wallet.prototype.updateBlockcount = function () {
  var wl = this;
  // every minute, also after an error (one used to end it, and rewards then stayed immature)
  var again = function () {
    setTimeout(function () {
      wl.updateBlockcount();
    }, 60000);
  };
  http.requestJson({ url: `${this.apiServer}/api/blockcount` }, function (parsed) {
    if (Number.isInteger(parsed) && parsed > 0) {
      wl.currentBlockHeight = parsed;
      wl.recomputeBalance();
    }
    again();
  }, again);
};

function Wallet(input, apiServer, network, masterseed) {
  if (!input.mnemonics && !(input.viewkey && input.spendkey)) {
    throw "Input must be either mnemonics or view/spend key pair";
  }

  mnemonics = input.mnemonics.trim();
  if (!bip39.validateMnemonic(mnemonics)) {
    throw "Invalid mnemonics";
  }
  // The optional BIP39 passphrase (the desktop wallet's -mnemonicpassphrase), used as
  // typed: not trimmed, case and spaces count. A different one opens a different wallet.
  var passphrase = typeof input.passphrase === "string" ? input.passphrase : "";

  var net = network ? network : config.PRCYCHAIN;
  seed = masterseed ? masterseed : constants.SEED;

  coinType = net == "testnet" ? "1" : constants.CoinType;

  this.apiServer = apiServer ? apiServer : config.PRCY_SERVER;

  if (seed == "Bitcoin seed") {
    // Use any seed other than "prcycoin seed" AT YOUR OWN RISK
    // Note: Bitcoin seed follows the typical spend/view paths
    // These can not be accessed from the Desktop Wallet without special builds
    // Requiring edits to the Seed and Spend Path
    this.setViewPath("m/44'/" + coinType + "'/0'/0/0");
    this.setSpendPath("m/44'/" + coinType + "'/0'/0/0");
    // Generate private view and spend key
    this.extendedViewKey = generateViewExtendedKey(mnemonics, seed, passphrase);
    this.extendedSpendKey = generateSpendExtendedKey(mnemonics, seed, passphrase);
    if (secp256k1.privateKeyVerify(this.extendedSpendKey.privateKey)) {
      this.spendPubKey = secp256k1.publicKeyCreate(this.extendedSpendKey.privateKey);
    }
    this.viewPrivKey = Buffer.from(sha3.keccak_256(this.extendedSpendKey.privateKey), "hex");
    if (secp256k1.privateKeyVerify(this.viewPrivKey)) {
      this.viewPubKey = secp256k1.publicKeyCreate(this.viewPrivKey);
    }
    this.address = utils.generatePrivacyAddress(
      this.viewPubKey,
      this.spendPubKey
    );
  } else {
    // Use any seed other than "prcycoin seed" AT YOUR OWN RISK
    // Note: prcycoin seed uses a different spend path than typical
    // These can not be accessed from the Desktop Wallet without special builds
    // Requiring edits to the Seed
    this.setViewPath("m/44'/" + coinType + "'/0'/0/0");
    this.setSpendPath("m/44'/" + coinType + "'/1'/0/0");
    // Generate private view and spend key
    this.extendedViewKey = generateViewExtendedKey(mnemonics, seed, passphrase);
    this.extendedSpendKey = generateSpendExtendedKey(mnemonics, seed, passphrase);
    this.viewKey = toBTCSecret(this.extendedViewKey.privateKey);
    this.spendKey = toBTCSecret(this.extendedSpendKey.privateKey);
    this.pubSpend = Buffer.from(this.extendedSpendKey.publicKey)
      .reverse()
      .toString("hex");
    this.address = utils.generatePrivacyAddress(
      this.extendedViewKey.publicKey,
      this.extendedSpendKey.publicKey
    );
    this.viewPubKey = this.extendedViewKey.publicKey;
    this.spendPubKey = this.extendedSpendKey.publicKey;
    this.viewPrivKey = this.extendedViewKey.privateKey;
  }

  this.utxoDetails = {};
  this.unspentKeyImages = {};
  this.txKeyImageMap = {};
  this.scannedHeight = 0;
  this.pendingBalance = {};
  // the running sendAll: see sendAllProgress
  this.sendingAll = null;
  this.transactionHistory = {};
  this.isScanning = false;
  this.scanFailures = 0;
  // the first block this wallet was ever scanned from, when that is above 1
  this.scannedFrom = 0;
  this.wantWholeChain = false;
  this.progress = null;
  this.scanState = null;
  this.scanRequestAt = 0;
  this.currentBlockHeight = 0;
  this.updateBlockcount();
  this.getViewPath();
  this.getSpendPath();
}

// The outputs that can be spent now, by key image.
Wallet.prototype.spendableOutputs = function () {
  var spendable = {};
  for (const ki of Object.keys(this.unspentKeyImages)) {
    var detail = this.utxoDetails[ki];
    var immature = isSpecialCoin(detail.txtype) && detail.blockheight + constants.CONFIRMATIONS > this.currentBlockHeight;
    if (!immature && !detail.isOutgoing) spendable[ki] = detail;
  }
  return spendable;
};

// What a payment of `amount` PRCY would cost: { fee, inputs } with the highest fee it can
// have, in PRCY, or { error }.
Wallet.prototype.estimatePayment = function (amount) {
  try {
    var selection = prcyindex.SelectForPayment(this.spendableOutputs(), utils.parseAmount(amount));
    if (selection.error == "too many inputs") return { error: selection.error, maximum: selection.maximum / constants.COIN };
    if (selection.error) return { error: selection.error };
    return { fee: selection.fee / constants.COIN, inputs: selection.selectedCoins.length };
  } catch (e) {
    return { error: (e && e.message) || String(e) };
  }
};

// What sendAll would send now: { total, fee, amount, payments, coins, left }, amounts in PRCY.
// total is what the coins are worth, fee the highest it can be, amount what then arrives.
// payments is how many transactions that takes: 0 when there is nothing to send. left is what
// stays in the wallet: { collateral, immature, pending, dust }. collateral is 0 when
// LOCK_COLLATERAL is off; dust is coins worth less than it costs to spend them.
Wallet.prototype.estimateSendAll = function () {
  var spendable = this.spendableOutputs();
  var plan = prcyindex.SelectAll(spendable);
  var all = 0, total = 0, fee = 0, coins = 0;
  for (const ki of Object.keys(spendable)) all += spendable[ki].amount.amount;
  for (const group of plan.groups) {
    total += group.selectedValueSum;
    fee += group.fee;
    coins += group.selectedCoins.length;
  }
  return {
    total: total / constants.COIN,
    fee: fee / constants.COIN,
    amount: (total - fee) / constants.COIN,
    payments: plan.groups.length,
    coins: coins,
    left: {
      collateral: (all - total - plan.dust.amount) / constants.COIN,
      immature: (this.immature || 0) / constants.COIN,
      pending: (this.pending || 0) / constants.COIN,
      dust: plan.dust.amount / constants.COIN,
    },
  };
};

// What consolidate would do now: { coins, payments, coinsAfter, total, fee }, with total (what
// the joined coins are worth) and fee (the highest it can be) in PRCY. coins is how many are
// joined, coinsAfter how many coins the wallet can then spend, those left alone included (but
// not a masternode's collateral while LOCK_COLLATERAL is on).
// payments is 0 when there is nothing to join.
Wallet.prototype.estimateConsolidate = function () {
  var spendable = this.spendableOutputs();
  var plan = { coins: 0, payments: 0, coinsAfter: 0, total: 0, fee: 0 };
  for (const group of prcyindex.SelectToJoin(spendable).groups) {
    plan.coins += group.selectedCoins.length;
    plan.payments++;
    plan.total += group.selectedValueSum;
    plan.fee += group.fee;
  }
  var usable = Object.keys(spendable).filter(function (ki) {
    return !(config.LOCK_COLLATERAL && spendable[ki].amount.amount == constants.COLLATERAL);
  });
  plan.coinsAfter = usable.length - plan.coins + plan.payments;
  plan.total /= constants.COIN;
  plan.fee /= constants.COIN;
  return plan;
};

const BAD_ADDRESS = "the address is not a valid PRCY address: check it for typing errors";

function isAddress(destination) {
  try {
    return !!utils.decodePrivacyAddress(String(destination));
  } catch (e) {
    return false; // a character that isn't base58
  }
}

// The one-time private key of each of these outputs, which spending them needs.
function addSpendKeys(wl, coins) {
  for (const ki of Object.keys(coins)) {
    coins[ki].oneTimePk = utils.computePrivateKeyFromTxPub(
      wl.viewPrivKey,
      wl.extendedSpendKey.privateKey,
      coins[ki].utxo.txpubkey
    );
  }
}

// Create a Raw Transaction to a destination Stealth Address for n amount in PRCY:
// cb(tx, changeAmount, outgoingKeyImages, fee). onError(reason) on any failure; without it,
// what is wrong with the input is thrown, and a later failure is only logged.
Wallet.prototype.createRawTransaction = function (destination, amount, cb, onError) {
  var refuse = function (reason) {
    if (!onError) throw new Error(reason);
    onError(reason);
  };
  var units;
  try {
    units = utils.parseAmount(amount);
  } catch (e) {
    return refuse(e.message);
  }
  if (!isAddress(destination)) return refuse(BAD_ADDRESS);
  // (it had to be 0.1 PRCY less than that, so a wallet could not be emptied. The coins are
  // chosen for the amount and the exact fee, and refused if they don't cover both.)
  if (!(this.spendable > units)) {
    return refuse("Insufficient funds! The amount and the fee are more than your spendable balance.");
  }

  var allUnspentUTXOs = this.spendableOutputs();
  try {
    addSpendKeys(this, allUnspentUTXOs);
  } catch (e) {
    return refuse((e && e.message) || String(e));
  }
  prcyindex.CreateFullTransaction(
    this.apiServer,
    allUnspentUTXOs,
    destination,
    units,
    this.address,
    cb,
    onError
  );
};

// Broadcast the created transaction (or its hex) to the network
Wallet.prototype.broadcastTransaction = function (tx, cb) {
  prcyindex.SendRawTransaction(
    apiTXServer,
    typeof tx === "string" ? tx : Buffer.from(tx.serialize()).toString("hex"),
    function (ret) {
      cb(ret);
      if (enableDebug == true) {
        console.log("Broadcasting TX using: " + apiTXServer);
      }
    }
  );
};

// Send n amount to destination Stealth Address: cb({ success: true, txid, fee }) with the fee
// paid, in PRCY, or cb({ success: false, reason }), always one of them. (Most failures never
// called back, and the page waited for ever: a mistyped address, a server error, no usable
// coins.) A failure with unknown: true may have been sent all the same.
Wallet.prototype.sendTo = function (destination, amount, cb) {
  var wl = this;
  var fail = function (reason) {
    cb({ success: false, reason: reason });
    if (enableDebug == true) {
      console.log("Error: " + reason);
    }
  };
  if (this.sendingAll) return fail(alreadyRunning(this));
  if (this.sendingOne) return fail(PAYMENT_UNDER_WAY);
  // One payment at a time: its coins count as spent only once it is sent, so a second one
  // could take the same coins. The node accepts both, and only one of them is ever mined.
  this.sendingOne = true;
  this.createRawTransaction(destination, amount, function (tx, changeAmount, outgoingKeyImages, fee) {
    broadcastPayment(wl, destination, utils.parseAmount(amount), tx, changeAmount, outgoingKeyImages, fee, function (ret) {
      wl.sendingOne = false;
      cb(ret);
    });
  }, function (reason) {
    wl.sendingOne = false;
    fail(reason);
  });
};

const ALREADY_SENDING = "your whole balance is being sent right now. Wait until that is done";
const ALREADY_JOINING = "your coins are being consolidated right now. Wait until that is done";
const PAYMENT_UNDER_WAY = "another payment is being made right now. Wait until that is done";

function alreadyRunning(wl) {
  return wl.sendingAll.consolidating ? ALREADY_JOINING : ALREADY_SENDING;
}

// Send a finished payment of `units` to the network, and note it in the wallet: cb as sendTo's.
function broadcastPayment(wl, destination, units, tx, changeAmount, outgoingKeyImages, fee, cb) {
  var isSelfPayment = destination == wl.address;
  var hex;
  try {
    hex = Buffer.from(tx.serialize()).toString("hex");
  } catch (e) {
    return cb({ success: false, reason: (e && e.message) || String(e) });
  }
  wl.broadcastTransaction(hex, function (ret) {
    if (ret.result) {
      // Update pending balance
      var pendingState = {};
      pendingState.outgoings = outgoingKeyImages;
      if (changeAmount > 0) {
        pendingState.amount = changeAmount;
        pendingState.txid = tx.getTxId().reverse().toString("hex");
      }
      wl.updatePendingState(pendingState);

      var historyItem = {
        type: isSelfPayment ? "Self Payment" : "Sent",
        amount: units,
        timestamp: Math.floor(Date.now() / 1000),
        txid: Buffer.from(tx.getTxId()).reverse().toString("hex"),
        confirmed: false,
      };
      wl.transactionHistory[historyItem.txid] = historyItem;
      cb({ success: true, txid: historyItem.txid, fee: fee / constants.COIN });
      if (enableDebug == true) {
        console.log("TXID: " + historyItem.txid);
        console.log("Explorer Link: https://explorer.prcycoin.com/tx/" + historyItem.txid);
      }
    } else {
      var failure = { success: false, reason: ret.reason || "the node refused the transaction" };
      if (ret.unknown) failure.unknown = true;
      cb(failure);
      if (enableDebug == true) {
        console.log("Error: " + failure.reason);
      }
    }
  });
}

// Send the whole spendable balance to destination Stealth Address, so that nothing is left of
// it: the fees come out of the amount, and there is no change. A transaction can spend
// constants.MAX_TX_INPUTS coins, so a wallet with more takes several payments, one after the
// other; each spends coins of its own, so none has to wait for the one before to confirm. The
// address can be the wallet's own: that joins small coins into larger ones.
// What estimateSendAll says is `left` stays: a masternode's collateral (LOCK_COLLATERAL),
// immature and pending coins, and dust.
//
// onProgress({ done, total, amount, fee }), optional, is called before each payment, with what
// is sent so far. sendAllProgress() returns the same at any time, and stopSendAll() ends it.
// cb(result), once: { success, txids, amount, fee, payments }, with what was really sent (in
// PRCY) and the number of payments planned. success is false when not all were sent: then there
// is a `reason`, and stopped: true or unknown: true (see sendTo) where that applies. What
// wasn't sent is still in the wallet, and sendAll can be called again.
Wallet.prototype.sendAll = function (destination, cb, onProgress) {
  payInGroups(this, destination, false, cb, onProgress);
};

// Join the wallet's coins into fewer, larger ones, as the desktop wallet does: up to
// constants.MAX_TX_INPUTS coins become one, sent to the wallet's own address. A payment can't
// spend more coins than that, so a wallet with thousands of small ones could only send part of
// its balance at once. The joined coins can be spent again once they are confirmed; with more
// than MAX_TX_INPUTS of them it can then be done again. See estimateConsolidate for what is
// joined; onProgress, sendAllProgress(), stopSendAll() and cb(result) are as for sendAll.
Wallet.prototype.consolidate = function (cb, onProgress) {
  payInGroups(this, this.address, true, cb, onProgress);
};

// What both have in common: one payment for each group of coins, one after the other.
function payInGroups(wl, destination, consolidating, cb, onProgress) {
  var select = consolidating ? prcyindex.SelectToJoin : prcyindex.SelectAll;
  var groups = [], txids = [], amount = 0, fee = 0;
  var sofar = function (more) {
    return Object.assign({ amount: amount / constants.COIN, fee: fee / constants.COIN }, more);
  };
  var refuse = function (reason) {
    cb(sofar({ success: false, reason: reason, txids: txids, payments: groups.length }));
  };
  if (wl.sendingAll) return refuse(alreadyRunning(wl));
  if (wl.sendingOne) return refuse(PAYMENT_UNDER_WAY);
  if (!isAddress(destination)) return refuse(BAD_ADDRESS);
  groups = select(wl.spendableOutputs()).groups;
  if (!groups.length) return refuse(consolidating ? "there are no coins to join" : "there are no spendable coins to send");

  var run = wl.sendingAll = { progress: sofar({ done: 0, total: groups.length }), stop: false, consolidating: consolidating };
  var end = function (result) {
    if (wl.sendingAll !== run) return;
    wl.sendingAll = null;
    cb(sofar(Object.assign({ txids: txids, payments: groups.length }, result)));
  };
  var fail = function (reason) {
    end({ success: false, reason: reason });
  };
  var pay = function (i, coins) {
    addSpendKeys(wl, coins);
    prcyindex.CreateSweepTransaction(wl.apiServer, coins, destination, wl.address, function (
      tx,
      changeAmount,
      outgoingKeyImages,
      paidFee,
      units
    ) {
      broadcastPayment(wl, destination, units, tx, changeAmount, outgoingKeyImages, paidFee, function (ret) {
        if (!ret.success) return end(ret);
        txids.push(ret.txid);
        amount += units;
        fee += paidFee;
        next(i + 1);
      });
    }, fail);
  };
  var next = function (i) {
    if (i == groups.length) return end({ success: true });
    // of the coins planned, those still there: a scan can find that one was spent elsewhere
    var spendable = wl.spendableOutputs(), coins = {};
    for (const ki of groups[i].selectedCoins) {
      if (spendable[ki]) coins[ki] = spendable[ki];
    }
    if (!select(coins).groups.length) return next(i + 1);
    if (run.stop) return end({ success: false, stopped: true, reason: "stopped" });
    run.progress = sofar({ done: i, total: groups.length });
    try {
      if (onProgress) onProgress(run.progress);
    } catch (e) {
      console.error(e); // the caller's own: the payments go on
    }
    // Making a transaction keeps the browser busy for some seconds: let it draw first.
    setTimeout(function () {
      try {
        pay(i, coins);
      } catch (e) {
        fail((e && e.message) || String(e));
      }
    }, 50);
  };
  next(0);
}

// While sendAll or consolidate runs: { done, total, amount, fee, stopping }, else null; with
// consolidating: true for consolidate. Doesn't log.
Wallet.prototype.sendAllProgress = function () {
  var run = this.sendingAll;
  return run ? Object.assign({ stopping: run.stop }, run.consolidating ? { consolidating: true } : null, run.progress) : null;
};

// Ends a running sendAll or consolidate after the payment it is working on.
Wallet.prototype.stopSendAll = function () {
  if (this.sendingAll) this.sendingAll.stop = true;
};

// The block this wallet's scans started at, when it was restored from a later block or date
// than the first: what it received before is not in its balance. 0: nothing is left out.
Wallet.prototype.scannedFromBlock = function () {
  return this.scannedFrom > 1 ? this.scannedFrom : 0;
};

// Scan from the first block after all: cb as for scanWalletTransactions. Needs a server with
// prcy-scanner-wallet-support.patch, which is also what says that there is something to scan.
Wallet.prototype.scanWholeChain = function (cb) {
  if (this.isScanning) {
    // after the scan under way: that one asked for the later blocks only
    var wl = this;
    setTimeout(function () { wl.scanWholeChain(cb); }, 500);
    return;
  }
  this.wantWholeChain = true;
  this.scannedHeight = 0;
  return this.scanWalletTransactions(cb);
};

// Update the pending balance state
Wallet.prototype.updatePendingState = function (pendingState) {
  for (const element of pendingState.outgoings) {
    this.utxoDetails[element].isOutgoing = true;
  }
  if (pendingState.txid) {
    this.pendingBalance[pendingState.txid] = pendingState.amount;
    if (!this.pendingInputs) this.pendingInputs = {};
    this.pendingInputs[pendingState.txid] = { keyimages: [...pendingState.outgoings], spentAt: 0 };
  }
};

// A pending amount goes when its transaction arrives. One that never will, because its coins
// were spent by another transaction, stayed pending: that happens when a payment that got no
// answer was made again, and both had reached the network. It goes once its coins have been
// spent for 10 blocks without it: a scan can see the spend before the transaction itself.
Wallet.prototype.dropReplacedPending = function () {
  var spent = this.spentOnChain || new Set();
  for (const txid of Object.keys(this.pendingInputs || {})) {
    var entry = this.pendingInputs[txid];
    if (this.pendingBalance[txid] === undefined) {
      delete this.pendingInputs[txid];
    } else if (entry.keyimages.some((ki) => spent.has(ki))) {
      if (!entry.spentAt) entry.spentAt = this.currentBlockHeight;
      else if (this.currentBlockHeight >= entry.spentAt + 10) {
        delete this.pendingBalance[txid];
        delete this.pendingInputs[txid];
      }
    }
  }
};

// Recompute the balance of the wallet
Wallet.prototype.recomputeBalance = function () {
  var spendable = 0;
  var immature = 0;
  for (const ki of Object.keys(this.unspentKeyImages)) {
    // Don't count utxos being spent as spendable balance
    if (this.utxoDetails[ki].isOutgoing) {
      continue;
    }
    if (
      !(
        isSpecialCoin(this.utxoDetails[ki].txtype) &&
        this.utxoDetails[ki].blockheight + constants.CONFIRMATIONS >
        this.currentBlockHeight
      )
    ) {
      spendable += parseInt(this.utxoDetails[ki].amount.amount);
    } else {
      immature += parseInt(this.utxoDetails[ki].amount.amount);
    }
  }
  this.spendable = spendable;
  this.immature = immature;
  var pending = 0;
  for (const txid of Object.keys(this.pendingBalance)) {
    pending += this.pendingBalance[txid];
  }
  this.pending = pending;
};

// A scan that failed -- no answer, an error from the server or a proxy in front of
// it (a 504 when the answer takes too long), a broken answer, a failed spent check
// -- is tried again: after 15 s, then 30, 60, and every 2 minutes until it works.
// It used to end the scan for good: the error was only logged, isScanning stayed
// set so the Web Wallet's 45-second refresh did nothing either, and the loader
// spun forever. A retry asks for the same blocks again (scannedHeight only moves
// on success), so it redoes the same work and gets the same result.
function retryScan(wl, cb, failure) {
  wl.scanFailures = (wl.scanFailures || 0) + 1;
  // (the last percentage used to stay on the page)
  wl.scanState = null;
  var delay = Math.min(15000 * Math.pow(2, wl.scanFailures - 1), 120000);
  wl.progress = null;
  currentStatus = "The server did not answer (" + failure + "). Trying again in " + delay / 1000 + " seconds.";
  wl.currentStatus();
  setTimeout(function () {
    wl.isScanning = false;
    wl.scanWalletTransactions(cb);
  }, delay);
}

// Scan wallet for all related transactions for the connected wallet
Wallet.prototype.scanWalletTransactions = async function (cb) {
  if (this.isScanning) return;
  this.isScanning = true;
  if (enableDebug == true && startDate == undefined) {
    startDate = new Date();
    console.log("Scanning started at: " + startDate);
  }

  try {
    // Getting server encryption key
    if (!this.server_encryption_key) {
      var self = this;
      this.server_encryption_key = await new Promise(function (resolve, reject) {
        http.requestJson({ url: `${self.apiServer}/api/getencryptionkey` }, resolve, function (failure) { reject(new Error(failure)); });
      });
    }

    var keys = this.encryptedKeys();
  } catch (e) {
    this.server_encryption_key = null;
    retryScan(this, cb, (e && e.message) || String(e));
    return;
  }
  var bodyObj = Object.assign({ method: "scan" }, keys, {
    sinceblock: this.scannedHeight,
    filterspents: filterspents,
  });
  if (this.wantWholeChain) bodyObj.fromstart = true;
  var options = {
    url: `${this.apiServer}/wallet`,
    method: "POST",
    body: JSON.stringify(bodyObj),
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    },
  };
  var wl = this;
  wl.scanRequestAt = Date.now();
  requestFromServer(options, function (parsed) {
    wl.scanRequestAt = 0;
    if (!parsed || typeof parsed !== "object" || (!parsed.scanning && (!Array.isArray(parsed.utxos) || !parsed.txes))) {
      // a refusal comes as a text. It was taken for an answer and ended in a loop: most
      // likely the server has a new key, so ask for it again.
      wl.server_encryption_key = null;
      return retryScan(wl, cb, typeof parsed === "string" ? parsed : "an answer without the wallet");
    }
    wl.scannedFrom = parsed.startheight > 1 ? parsed.startheight : 0;
    if (wl.wantWholeChain) {
      // until the server has moved the start back: not while a scan of the wallet runs
      if (wl.scannedFrom) parsed = { scanning: true, queued: true };
      else wl.wantWholeChain = false;
    }
    currentStatus = "Currently scanning the chain for your transactions. If this is the first time you are using this wallet, it may take up to 20 minutes to complete";
    currentStatusVal = 2;
    wl.scanState = parsed.scanning ? scanStateOf(parsed) : null;
    if (parsed.scanning) {
      wl.scanFailures = 0;
      setTimeout(() => {
        wl.currentStatus();
        wl.isScanning = false;
        wl.scanWalletTransactions(cb);
      }, 15000);
    } else {
      if (enableDebug == true && endDate == undefined) {
        endDate = new Date();
        var seconds = (endDate.getTime() - startDate.getTime()) / 1000;
        console.log("Scanning finished at: " + endDate);
        console.log("Scan completed in " + seconds + " seconds");
        scanTime = seconds;
      }
      wl.reportSpent = parsed.reportspent === true;
      try {
        wl.readOwnInputs(parsed.owninputs);
      } catch (e) {
        return retryScan(wl, cb, (e && e.message) || String(e));
      }
      wl.computeWalletState(
        parsed.utxos,
        parsed.txes,
        parsed.scannedheight,
        cb
      ).then(function () {
        return wl.reportSpentOutputs();
      }, function (e) {
        retryScan(wl, cb, (e && e.message) || String(e));
      });
    }
  }, function (failure) {
    wl.scanRequestAt = 0;
    retryScan(wl, cb, failure);
  }, SCAN_IDLE_MS);
};

// The spent outputs of a big wallet that the server left out but that paid for a transaction
// it sent (owninputs: key image -> { utxo, type, out }): their amounts, for the history. Only
// those whose key image this wallet's keys give. Without them "Sent 100" was shown as
// "Received 899.9995", the change.
Wallet.prototype.readOwnInputs = function (owninputs) {
  if (!this.spentInputs) this.spentInputs = {};
  for (const ki of Object.keys(owninputs || {})) {
    if (this.utxoDetails[ki] || this.spentInputs[ki] !== undefined) continue;
    var own = owninputs[ki];
    if (!own || !own.out) continue;
    var details = utils.computeUTXODetails(this.viewPrivKey, this.extendedSpendKey.privateKey, [
      { txid: String(own.utxo).split("-")[0], utxo: own.out, txtype: own.type, blockheight: 0 },
    ]).utxoDetails;
    if (details[ki]) this.spentInputs[ki] = details[ki].amount.amount;
  }
};

// The amount an input of a transaction took from this wallet; undefined: not this wallet's.
Wallet.prototype.ownInputAmount = function (keyimage) {
  if (this.utxoDetails[keyimage]) return this.utxoDetails[keyimage].amount.amount;
  return this.spentInputs ? this.spentInputs[keyimage] : undefined;
};

Wallet.prototype.computeWalletState = async function (
  utxos,
  txes,
  scannedHeight,
  cb
) {
  if (enableDebug == true) {
    startDate = new Date();
    console.log("Processing UTXOs started at: " + startDate);
  } else {
    currentStatus = "Processing UTXOs. If you have a lot of UTXOs this may take some time to complete.";
    currentStatusVal = 3;
    this.currentStatus();
  }
  var allUTXOData = utxos.map(function (utxo) {
    var splits = utxo.split("-");
    return {
      txid: splits[0],
      utxo: txes[splits[0]].vout[parseInt(splits[1])],
      txtype: txes[splits[0]].type,
      blockheight: txes[splits[0]].blockindex,
    };
  });
  // Each output's key derivation, key image and amount cost about 5 ms in a browser
  // (pure-JavaScript secp256k1): 50 s for 10,000 outputs, during which the page froze.
  // Work through them 10 at a time and give the browser a turn every 50 ms or so: the
  // page keeps responding, and the total time and the result stay the same (the work
  // is per output; the slices are merged in order).
  var walletDetails = { utxoDetails: {}, keyImageList: [] };
  // the outputs worked out so far, "txid-n" -> key image: a scan that is tried again after a
  // failure doesn't work them out again
  if (!this.keyImageOf) this.keyImageOf = new Map();
  var sliceStart = Date.now();
  this.progress = { step: "outputs", done: 0, total: allUTXOData.length };
  try {
    for (var from = 0; from < allUTXOData.length; from += 10) {
      for (const data of allUTXOData.slice(from, from + 10)) {
        var outId = data.txid + "-" + (data.utxo && data.utxo.n);
        var known = this.keyImageOf.get(outId);
        if (known && this.utxoDetails[known] && outputId(this.utxoDetails[known]) === outId) {
          walletDetails.utxoDetails[known] = Object.assign(this.utxoDetails[known], { blockheight: data.blockheight });
          walletDetails.keyImageList.push(known);
          continue;
        }
        var part = utils.computeUTXODetails(this.viewPrivKey, this.extendedSpendKey.privateKey, [data]);
        for (const ki of part.keyImageList) {
          var detail = betterOutput(this.utxoDetails[ki], part.utxoDetails[ki]);
          this.utxoDetails[ki] = detail;
          this.keyImageOf.set(outId, ki);
          walletDetails.utxoDetails[ki] = detail;
          walletDetails.keyImageList.push(ki);
        }
      }
      this.progress.done = Math.min(from + 10, allUTXOData.length);
      if (Date.now() - sliceStart >= 50 && from + 10 < allUTXOData.length) {
        await yieldToBrowser();
        sliceStart = Date.now();
      }
    }
  } catch (e) {
    this.progress = null;
    throw e;
  }
  // Not those known to be spent, when the whole chain is scanned again: they would count until
  // the check below is done. It asks about them too, so one that a reorg gave back returns.
  var spentOnChain = this.spentOnChain || new Set();
  this.setUnspentKeyImages(walletDetails.keyImageList.filter((ki) => !spentOnChain.has(ki)));

  // The new key images and every unspent one (which already include the new
  // ones: setUnspentKeyImages just added them), each once.
  var unspents = Object.keys(this.unspentKeyImages);
  var keyimagesList = [...new Set(walletDetails.keyImageList.concat(unspents))];
  // Spent by one of these transactions? One set of all their inputs' key images,
  // instead of a pass over every input of every transaction for each key image:
  // that took 58 s at 10,000 outputs, and grew with the square of the count.
  var inputKeyImages = new Set();
  for (const tx of Object.values(txes)) {
    for (const input of tx.vin) {
      inputKeyImages.add(input.keyimage);
    }
  }
  var keyimages = [];
  var spentsKeyImages = [];
  for (const ki of keyimagesList) {
    if (inputKeyImages.has(ki)) {
      spentsKeyImages.push(ki);
    } else {
      keyimages.push(ki);
    }
  }
  this.setSpentKeyImages(spentsKeyImages);

  // Ask the server about the rest: 30 to a request (the list goes in the URL),
  // up to 4 requests at a time. Each answer only marks its own key images, so
  // the order they come back in doesn't matter. After a failure no new request
  // starts, and the failure is thrown as before.
  const numKeyImagesPerReq = 30;
  const parallelKeyImageReqs = 4;
  var slices = [];
  for (var start = 0; start < keyimages.length; start += numKeyImagesPerReq) {
    var batch = keyimages.slice(start, start + numKeyImagesPerReq);
    var slice = batch.join("-");
    if (slice.length > 0) slices.push({ list: slice, count: batch.length });
  }
  var wl = this;
  var nextSlice = 0;
  var failed = false;
  this.progress = { step: "spent", done: 0, total: keyimages.length };
  var checkSlices = async function () {
    while (!failed && nextSlice < slices.length) {
      var mine = slices[nextSlice++];
      try {
        await checkSlice(wl, mine.list);
      } catch (e) {
        failed = true;
        throw e;
      }
      if (wl.progress) wl.progress.done += mine.count;
    }
  };
  var checkers = [];
  for (var c = 0; c < Math.min(parallelKeyImageReqs, slices.length); c++) {
    checkers.push(checkSlices());
  }
  try {
    await Promise.all(checkers);
    await this.dropFalseAmounts(walletDetails.keyImageList);
  } finally {
    this.progress = null;
  }

  if (enableDebug == true) {
    endDate = new Date();
    var seconds = (endDate.getTime() - startDate.getTime()) / 1000;
    console.log("Processing UTXOs finished at: " + endDate);
    console.log("Processing UTXOs completed in " + seconds + " seconds");
    var processUTXOTime = seconds;
  }

  // Generate Tansaction History
  if (enableDebug == true) {
    startDate = new Date();
    console.log("Generating transaction history started at: " + startDate);
  } else {
    currentStatus = "Generating transaction history.";
    currentStatusVal = 4;
    this.currentStatus();
  }
  // Lookups for the loop below, which searched the whole output list and then all
  // output details for every output of every transaction (32 s at 10,000 outputs).
  // The first detail for an output wins, as the search's `break` did.
  var walletUtxos = new Set(utxos);
  var newUtxoDetails = new Map();
  for (const utxoDetail of Object.values(walletDetails.utxoDetails)) {
    var outKey = `${utxoDetail.txid}-${utxoDetail.utxo.n}`;
    if (!newUtxoDetails.has(outKey)) {
      newUtxoDetails.set(outKey, utxoDetail);
    }
  }
  for (const tx of Object.values(txes).concat(this.takeSpendTxs(txes, scannedHeight))) {
    // Check if this is transaction from me
    var isFromMe = true;
    for (const input of tx.vin) {
      if (this.ownInputAmount(input.keyimage) === undefined) {
        isFromMe = false;
        break;
      }
    }

    var credit = 0;
    var debit = 0;

    for (const input of tx.vin) {
      debit += this.ownInputAmount(input.keyimage) || 0;
    }

    var utxoAmountMap = {};
    var firstOut = 0;
    for (const out of tx.vout) {
      var utxostr = `${tx.txid}-${out.n}`;
      if (walletUtxos.has(utxostr)) {
        var outDetail = newUtxoDetails.get(utxostr);
        if (outDetail) {
          utxoAmountMap[out.n] = outDetail.amount.amount;
          credit += outDetail.amount.amount;
          if (firstOut == 0) {
            firstOut = outDetail.amount.amount;
          }
        }
      }
    }

    var TxAmount = 0;
    var txKind = "Received";
    if (tx.type == "coinaudit") {
      txKind = "Mined";
      TxAmount = credit;
    } else if (tx.type == "coinbase") {
      txKind = "Mined";
      TxAmount = credit;
    } else if (tx.type == "coinstake") {
      if (isFromMe) {
        txKind = "Minted";
      } else {
        txKind = "Masternode";
      }
      TxAmount = credit - debit;
    } else if (tx.type == "standard") {
      if (isFromMe) {
        // (rounded: parseInt(0.0005823 * 100000000) is one less than the fee)
        var fee = Math.round(tx.txfee * constants.COIN);
        if (debit == credit + fee) {
          TxAmount = firstOut;
          if (TxAmount == constants.COLLATERAL || debit == constants.COLLATERAL || credit == constants.COLLATERAL) {
            // send to self for masternode
            txKind = "Collateral";
          } else {
            // send to self
            txKind = "Self Payment";
          }
        } else {
          txKind = "Sent";
          TxAmount = debit - credit - fee;
        }
      } else {
        txKind = "Received";
        TxAmount = credit;
      }
    }
    if (TxAmount > 0) {
      var historyItem = {
        type: txKind,
        amount: TxAmount,
        timestamp: tx.blocktime,
        txid: tx.txid,
        confirmed: true,
      };
      // (scanWholeChain brings transactions that were counted before)
      var before = this.transactionHistory[tx.txid];
      var counted = !!(before && before.confirmed);
      if (historyItem.type == "Received") {
        lastPayment = historyItem.amount;
      }
      if (!counted && (historyItem.type == "Mined" || historyItem.type == "Minted" || historyItem.type == "Masternode") && historyItem.amount < "1200000000000") {
          rewardCount = rewardCount + 1;
          rewardTotal = rewardTotal + historyItem.amount;
          lastReward = historyItem.amount;
          lastRewardType = historyItem.type;
      }
      if (!counted && historyItem.type == "Masternode" && historyItem.amount < "600000000000") {
        lastMNReward = historyItem.amount;
        rewardMNCount = rewardMNCount + 1;
      }
      if (!counted && historyItem.type == "Minted" && historyItem.amount < "600000000000") {
        lastStakeReward = historyItem.amount;
        rewardStakeCount = rewardStakeCount + 1;
      }
      if (!counted && historyItem.type == "Mined" && historyItem.amount < "600000000000") {
        lastPoAReward = historyItem.amount;
        rewardPoACount = rewardPoACount + 1;
      }
      this.transactionHistory[tx.txid] = historyItem;
    }
  }
  if (enableRewardsCounter == true) {
    console.log("Your last received payment was: " + lastPayment / constants.COIN + " PRCY");
    console.log("Your last received reward was: " + lastReward / constants.COIN + " PRCY");
    console.log("Your last received reward type was: " + lastRewardType);
    console.log("Your last received MN reward was: " + lastMNReward / constants.COIN + " PRCY");
    console.log("Your last received Staking reward was: " + lastStakeReward / constants.COIN + " PRCY");
    console.log("Your last received PoA reward was: " + lastPoAReward / constants.COIN + " PRCY");
    console.log("You have received a total of: " + rewardMNCount + " MN rewards");
    console.log("You have received a total of: " + rewardStakeCount + " Staking rewards");
    console.log("You have received a total of: " + rewardPoACount + " PoA Mining rewards");
    console.log("You have received a total of: " + rewardCount + " rewards");
    console.log("You have received a total of: " + rewardTotal / constants.COIN + " PRCY from rewards");
  }
  if (enableDebug == true) {
    endDate = new Date();
    seconds = (endDate.getTime() - startDate.getTime()) / 1000;
    console.log("Generating transaction history finished at: " + endDate);
    console.log("Generating transaction history completed in " + seconds + " seconds");
    var genHistoryTime = seconds;
  }

  this.isScanning = false;
  this.scanFailures = 0;
  this.scannedHeight = scannedHeight;
  this.currentBlockHeight =
    this.currentBlockHeight <= this.scannedHeight
      ? this.scannedHeight
      : this.currentBlockHeight;
  currentStatus = "Recomputing your wallet balance";
  currentStatusVal = 5;
  this.currentStatus();
  this.dropReplacedPending();
  this.recomputeBalance();
  try {
    cb();
  } catch (e) {
    // the caller's own error, not a failed scan, which would be tried again and again
    setTimeout(function () { throw e; }, 0);
  }
  if (enableDebug == true) {
    var endDate = new Date();
    var totalTime = scanTime + processUTXOTime + genHistoryTime;
    console.log("Completed at: " + endDate);
    console.log("Completed in " + (totalTime / 60).toFixed(2) + " minutes (" + totalTime.toFixed(2) + " seconds)");
  }
  currentStatus = "Complete";
  currentStatusVal = 6;
  this.currentStatus();
};

function outputId(detail) {
  return detail.txid + "-" + (detail.utxo && detail.utxo.n);
}

// Two outputs with the same one-time key have the same key image, so only one of them can ever
// be spent. Anyone can copy the key of an output of this wallet into a new one: keep the one
// whose amount is true, and the larger one if both are.
function betterOutput(known, found) {
  if (!known || outputId(known) === outputId(found)) return found;
  var worth = function (d) {
    return d.txtype != "standard" || utils.amountMatchesCommitment(d.utxo, d.amount) ? Number(d.amount.amount) : -1;
  };
  if (worth(found) <= worth(known)) return known;
  if (known.isOutgoing) found.isOutgoing = true;
  return found;
}

// Of these outputs, the unspent ones whose amount isn't what the chain says count as nothing.
// (Only the unspent: such an output can't be spent. That keeps a big wallet's load short.)
Wallet.prototype.dropFalseAmounts = async function (keyimages) {
  if (!this.checkedAmounts) this.checkedAmounts = new Set();
  var sliceStart = Date.now();
  for (const ki of keyimages) {
    var detail = this.utxoDetails[ki];
    if (!this.unspentKeyImages[ki] || !detail || this.checkedAmounts.has(outputId(detail)) || detail.txtype != "standard") continue;
    if (!utils.amountMatchesCommitment(detail.utxo, detail.amount)) {
      console.log("output " + detail.txid + "-" + detail.utxo.n + ": its amount doesn't match its commitment; not counted");
      detail.amount.amount = 0;
    }
    this.checkedAmounts.add(outputId(detail));
    if (Date.now() - sliceStart >= 50) {
      await yieldToBrowser();
      sliceStart = Date.now();
    }
  }
};

Wallet.prototype.setUnspentKeyImages = function (unspents) {
  for (const element of unspents) {
    this.unspentKeyImages[element] = true;
    if (this.utxoDetails[element]) {
      delete this.pendingBalance[this.utxoDetails[element].txid];
    }
  }
};

Wallet.prototype.setSpentKeyImages = function (spents) {
  if (!this.spentOnChain) this.spentOnChain = new Set();
  for (const element of spents) {
    delete this.unspentKeyImages[element];
    this.utxoDetails[element].isOutgoing = false;
    // only spends seen on the chain come here: an input of a transaction in the
    // scan's answer, or a key image the server's /api/keyimages has
    this.spentOnChain.add(element);
  }
};

// The wallet's keys as the server takes them: the view key and the public spend
// key, encrypted to the server's key (needs server_encryption_key).
Wallet.prototype.encryptedKeys = function () {
  var encrypted = utils.encryptKeys(
    Buffer.from(this.server_encryption_key, 'hex').reverse(),
    this.viewPrivKey,
    this.spendPubKey,
  );
  return {
    encrypted: true,
    encryptedviewkey: Buffer.from(encrypted.encryptedViewKey).toString('hex'),
    encryptedspendpub: Buffer.from(encrypted.encryptedSpendPub).reverse().toString('hex'),
    r: Buffer.from(encrypted.R).reverse().toString('hex'),
  };
};

// Tell the server which of the wallet's outputs are spent, with the key image that
// spent each (method markspentkeys), so that the next login of a big wallet doesn't
// download every output it ever received again. Only when the server asks for it
// (reportspent), for a wallet with more than 1,000 outputs by default: which output a spend
// used is what the chain hides, so it isn't told where it brings nothing. Only the browser can tell: it takes
// the spend key. Each output is reported once per session, after a scan completes,
// 2,000 to a request. Not reported: pending sends (not on the chain yet). A server
// that doesn't know the method (an older one answers "Invalid method") gets no more
// reports this session; a failed request is tried again after the next scan.
var SPENT_REPORT_SIZE = 2000;
Wallet.prototype.reportSpentOutputs = async function () {
  if (!this.reportSpent || this.spentReportsOff || this.reportingSpent || !this.server_encryption_key) return;
  if (!this.spentReported) this.spentReported = new Set();
  var pairs = [];
  for (const ki of this.spentOnChain || []) {
    var detail = this.utxoDetails[ki];
    if (this.spentReported.has(ki) || !detail || detail.txid == null || !detail.utxo || detail.utxo.n == null) continue;
    pairs.push([detail.txid + "-" + detail.utxo.n, ki]);
  }
  this.reportingSpent = true;
  try {
    for (var i = 0; i < pairs.length; i += SPENT_REPORT_SIZE) {
      var part = pairs.slice(i, i + SPENT_REPORT_SIZE);
      var body = Object.assign({ method: "markspentkeys" }, this.encryptedKeys(), {
        spents: part.map((p) => p[0]).join(":"),
        keyimages: part.map((p) => p[1]).join(":"),
      });
      var url = `${this.apiServer}/wallet`;
      var answer = await new Promise(function (resolve, reject) {
        http.requestJson({ url: url, method: "POST", body: JSON.stringify(body) }, resolve, function (failure) { reject(new Error(failure)); });
      });
      if (answer === "Invalid method") {
        this.spentReportsOff = true;
        return;
      }
      if (!answer || !answer.success) return;
      for (const p of part) this.spentReported.add(p[1]);
    }
  } catch (e) {
    console.log("could not report spent outputs: " + ((e && e.message) || e));
  } finally {
    this.reportingSpent = false;
  }
};

// The payments the server named for spent outputs (spendtxs in the spent check's answer) that
// belong in the history and are not in `txes`, which has only transactions with an output of
// this wallet. A payment without change has none, such as one that empties the wallet: it was
// missing after the next login, and a balance of 0 had no explanation. Each is taken once, when
// the scan is past its block: until then its change may just not have been found yet.
Wallet.prototype.takeSpendTxs = function (txes, scannedHeight) {
  var ready = [];
  for (const txid of Object.keys(this.spendTxs || {})) {
    var tx = this.spendTxs[txid], known = this.transactionHistory[txid];
    if (!txes[txid] && !(known && known.confirmed)) {
      if (!(tx.blockindex <= scannedHeight)) continue;
      ready.push(tx);
    }
    delete this.spendTxs[txid];
  }
  return ready;
};

function updateKeyImageSpent(wl, parsed) {
  var unspents = parsed.unspents;
  var spents = parsed.spents;
  if (!wl.spendTxs) wl.spendTxs = {};
  for (const tx of Array.isArray(parsed.spendtxs) ? parsed.spendtxs : []) {
    if (tx && tx.txid && Array.isArray(tx.vin)) wl.spendTxs[tx.txid] = Object.assign({}, tx, { vout: [] });
  }
  wl.setSpentKeyImages(spents);
  wl.setUnspentKeyImages(unspents);
}

function checkKeyImagesSpent(wl, keyImageList) {
  return new Promise(function (resolve, reject) {
    http.requestJson({ url: `${wl.apiServer}/api/keyimages/${keyImageList}` }, function (parsed) {
      if (!parsed || !Array.isArray(parsed.spents) || !Array.isArray(parsed.unspents)) {
        return reject(new Error("the spent check's answer is not valid"));
      }
      updateKeyImageSpent(wl, parsed);
      resolve();
    }, function (failure) {
      reject(new Error(failure));
    });
  });
}

// One request of the spent check, tried again after 2, 5, 10 and 20 s. A big wallet makes
// thousands of them, and one that failed used to restart its whole load, for as long as
// one in each round failed.
async function checkSlice(wl, keyImageList) {
  for (const wait of [2000, 5000, 10000, 20000, null]) {
    try {
      return await checkKeyImagesSpent(wl, keyImageList);
    } catch (e) {
      if (wait === null) throw e;
    }
    await new Promise(function (done) { setTimeout(done, wait); });
  }
}

// Let the browser handle input, rendering and other callbacks before going on. Not a
// timer: chained timers wait at least 4 ms each, and browsers slow timers in a
// background tab to one a second or less, which would stretch a big wallet's load
// by many minutes when its tab isn't in front. A MessageChannel message isn't
// slowed (React's scheduler yields the same way).
function yieldToBrowser() {
  return new Promise(function (resolve) {
    if (typeof MessageChannel !== "undefined") {
      var channel = new MessageChannel();
      channel.port1.onmessage = function () {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    } else if (typeof setImmediate === "function") {
      setImmediate(resolve);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

// cb(answer) on success; otherwise onError(reason), when given. A failure is logged
// with the URL only: the request itself holds the wallet's keys (encrypted for a
// scan, but markSpents sends the private view key as it is), and it used to be
// printed whole to the console, where screenshots pick it up.
function requestFromServer(options, cb, onError, idleMs) {
  http.requestJson(options, cb, function (failure) {
    console.log("request to " + options.url + " failed: " + failure);
    if (onError) onError(failure);
  }, idleMs);
}

// Generate an Integrated Address with the provided paymentID
Wallet.prototype.generateIntegratedPrivacyAddress = function (paymentID) {
  this.integratedaddress = utils.generateIntegratedPrivacyAddress(
    this.extendedViewKey.publicKey,
    this.extendedSpendKey.publicKey,
    paymentID
  );
};

// For the page: this prcyjs uses input.passphrase. An older one ignores it, and would
// open a different wallet than the one asked for, without an error.
Wallet.passphraseSupported = true;

module.exports = Wallet;
