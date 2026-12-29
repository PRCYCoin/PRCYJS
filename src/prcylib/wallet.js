const bip39 = require("bip39");
const cryptoBrowserify = require("crypto-browserify");
const hdkey = require("../hdkey");
const bs58check = require("bs58check");
const secp256k1 = require("secp256k1");
const sha3 = require("js-sha3");
const config = require("./config");
const utils = require("./utils");
const request = require("postman-request");
const constants = require('../prcylib/constants');

const promisify = (fn) => {
  return (...args) => {
    return new Promise((resolve, reject) => {
      fn(...args, function (err, res) {
        if (err) {
          return reject(err);
        }
        return resolve(res);
      });
    });
  };
};

const requestPromise = promisify(request);
const prcyindex = require("./index");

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
  var options = {
    url: `${this.apiServer}/api/blockcount`,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    },
  };
  var wl = this;
  request(options, function (error, response, body) {
    if (!error && response.statusCode == 200) {
      var parsed = JSON.parse(body);
      wl.currentBlockHeight = parsed;
      wl.recomputeBalance();
      setTimeout(function () {
        wl.updateBlockcount();
      }, 60000);
    }
  });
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
  this.transactionHistory = {};
  this.isScanning = false;
  this.scanFailures = 0;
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
  var decoded = false;
  try {
    decoded = utils.decodePrivacyAddress(String(destination));
  } catch (e) {
    // a character that isn't base58
  }
  if (!decoded) return refuse("the address is not a valid PRCY address: check it for typing errors");
  // Check for Spendable amount with a bit of padding for fees
  if (!(this.spendable > units + 0.1 * constants.COIN)) {
    return refuse("Insufficient funds! Please include 0.1 PRCY for fee.");
  }

  var allUnspentUTXOs = this.spendableOutputs();
  try {
    for (const ki of Object.keys(allUnspentUTXOs)) {
      allUnspentUTXOs[ki].oneTimePk = utils.computePrivateKeyFromTxPub(
        this.viewPrivKey,
        this.extendedSpendKey.privateKey,
        allUnspentUTXOs[ki].utxo.txpubkey
      );
    }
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
// coins.)
Wallet.prototype.sendTo = function (destination, amount, cb) {
  var wl = this;
  var isSelfPayment = destination == this.address;
  var fail = function (reason) {
    cb({ success: false, reason: reason });
    if (enableDebug == true) {
      console.log("Error: " + reason);
    }
  };
  this.createRawTransaction(destination, amount, function (
    tx,
    changeAmount,
    outgoingKeyImages,
    fee
  ) {
    var hex;
    try {
      hex = Buffer.from(tx.serialize()).toString("hex");
    } catch (e) {
      return fail((e && e.message) || String(e));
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
          amount: utils.parseAmount(amount),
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
        fail(ret.reason || "the node refused the transaction");
      }
    });
  }, fail);
};

// Update the pending balance state
Wallet.prototype.updatePendingState = function (pendingState) {
  for (const element of pendingState.outgoings) {
    this.utxoDetails[element].isOutgoing = true;
  }
  if (pendingState.txid) {
    this.pendingBalance[pendingState.txid] = pendingState.amount;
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
      var options = {
        url: `${this.apiServer}/api/getencryptionkey`,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Content-Type": "application/json",
        },
      };
      var response = await requestPromise(options);
      if (response.statusCode != 200) throw new Error("HTTP " + response.statusCode);
      this.server_encryption_key = JSON.parse(response.body);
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
    wl.scanFailures = 0;
    currentStatus = "Currently scanning the chain for your transactions. If this is the first time you are using this wallet, it may take up to 20 minutes to complete";
    currentStatusVal = 2;
    wl.scanState = parsed.scanning ? scanStateOf(parsed) : null;
    if (parsed.scanning) {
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
  });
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
  var sliceStart = Date.now();
  this.progress = { step: "outputs", done: 0, total: allUTXOData.length };
  try {
    for (var from = 0; from < allUTXOData.length; from += 10) {
      var part = utils.computeUTXODetails(
        this.viewPrivKey,
        this.extendedSpendKey.privateKey,
        allUTXOData.slice(from, from + 10)
      );
      Object.assign(walletDetails.utxoDetails, part.utxoDetails);
      walletDetails.keyImageList = walletDetails.keyImageList.concat(part.keyImageList);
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
  for (const ki of Object.keys(walletDetails.utxoDetails)) {
    this.utxoDetails[ki] = walletDetails.utxoDetails[ki];
  }

  this.setUnspentKeyImages(walletDetails.keyImageList);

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
        await checkKeyImagesSpent(wl, mine.list);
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
  for (const tx of Object.values(txes)) {
    // Check if this is transaction from me
    var isFromMe = true;
    for (const input of tx.vin) {
      if (
        !this.utxoDetails[input.keyimage] &&
        !this.utxoDetails[input.keyimage]
      ) {
        isFromMe = false;
        break;
      }
    }

    var credit = 0;
    var debit = 0;

    for (const input of tx.vin) {
      if (this.utxoDetails[input.keyimage]) {
        debit += this.utxoDetails[input.keyimage].amount.amount;
      }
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
        if (debit == credit + parseInt(tx.txfee * constants.COIN)) {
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
          TxAmount = debit - credit - parseInt(tx.txfee * constants.COIN);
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
      if (historyItem.type == "Received") {
        lastPayment = historyItem.amount;
      }
      if ((historyItem.type == "Mined" || historyItem.type == "Minted" || historyItem.type == "Masternode") && historyItem.amount < "1200000000000") {
          rewardCount = rewardCount + 1;
          rewardTotal = rewardTotal + historyItem.amount;
          lastReward = historyItem.amount;
          lastRewardType = historyItem.type;
      }
      if (historyItem.type == "Masternode" && historyItem.amount < "600000000000") {
        lastMNReward = historyItem.amount;
        rewardMNCount = rewardMNCount + 1;
      }
      if (historyItem.type == "Minted" && historyItem.amount < "600000000000") {
        lastStakeReward = historyItem.amount;
        rewardStakeCount = rewardStakeCount + 1;
      }
      if (historyItem.type == "Mined" && historyItem.amount < "600000000000") {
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
  this.scannedHeight = scannedHeight;
  this.currentBlockHeight =
    this.currentBlockHeight <= this.scannedHeight
      ? this.scannedHeight
      : this.currentBlockHeight;
  currentStatus = "Recomputing your wallet balance";
  currentStatusVal = 5;
  this.currentStatus();
  this.recomputeBalance();
  cb();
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
// download every output it ever received again. Only the browser can tell: it takes
// the spend key. Each output is reported once per session, after a scan completes,
// 2,000 to a request. Not reported: pending sends (not on the chain yet). A server
// that doesn't know the method (an older one answers "Invalid method") gets no more
// reports this session; a failed request is tried again after the next scan.
var SPENT_REPORT_SIZE = 2000;
Wallet.prototype.reportSpentOutputs = async function () {
  if (this.spentReportsOff || this.reportingSpent || !this.server_encryption_key) return;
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
      var response = await requestPromise({
        url: `${this.apiServer}/wallet`,
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Content-Type": "application/json",
        },
      });
      var answer = null;
      try {
        answer = JSON.parse(response.body);
      } catch (e) {
        // not JSON: try again after the next scan
      }
      if (answer === "Invalid method") {
        this.spentReportsOff = true;
        return;
      }
      if (response.statusCode != 200 || !answer || !answer.success) return;
      for (const p of part) this.spentReported.add(p[1]);
    }
  } catch (e) {
    console.log("could not report spent outputs: " + ((e && e.message) || e));
  } finally {
    this.reportingSpent = false;
  }
};

function updateKeyImageSpent(wl, parsed) {
  var unspents = parsed.unspents;
  var spents = parsed.spents;
  wl.setSpentKeyImages(spents);
  wl.setUnspentKeyImages(unspents);
}

async function checkKeyImagesSpent(wl, keyImageList) {
  var options = {
    url: `${wl.apiServer}/api/keyimages/${keyImageList}`,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    },
  };
  var response = await requestPromise(options);
  var parsed = JSON.parse(response.body);
  updateKeyImageSpent(wl, parsed);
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
function requestFromServer(options, cb, onError) {
  request(options, function (error, response, body) {
    var failure = null;
    var parsed;
    if (error) {
      failure = error.message || String(error);
    } else if (response.statusCode != 200) {
      failure = "HTTP " + response.statusCode;
    } else {
      try {
        parsed = JSON.parse(body);
      } catch (e) {
        failure = "an answer that isn't JSON";
      }
    }
    if (failure) {
      console.log("request to " + options.url + " failed: " + failure);
      if (onError) onError(failure);
      return;
    }
    cb(parsed);
  });
}

// Mark spent UTXOs on the API Server
Wallet.prototype.markSpents = function (viewkey, spendpub, spents) {
  var bodyObj = {
    method: "markspents",
    viewkey: viewkey,
    spendpub: spendpub,
    spents: spents,
  };
  var options = {
    url: `${this.apiServer}/wallet`,
    method: "POST",
    body: JSON.stringify(bodyObj),
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    },
  };
  requestFromServer(options, function (parsed) {
    if (parsed.success) {
      console.log(parsed);
    } else {
      console.log('error:', parsed);
    }
  });
};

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
