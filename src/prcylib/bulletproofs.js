const bpin = require("./bpinput");
const http = require("./http");

// Get the range proof for the outputs' blinds (hex) and amounts from the server, following
// the BPInput structure in prcylib/bpinput.js: cb(proof in hex), or onError(reason).
// They go in the request's body. They were in its address, which web servers and proxies
// write to their logs: that showed every payment's amounts. Needs a server with
// prcy-scanner-wallet-support.patch.
function CreateRangeBulletProof(apiServer, blinds, outAmounts, cb, onError) {
  if (!blinds || blinds.length != outAmounts.length || blinds.length <= 0) {
    throw new Error("invalid blind and amounts");
  }
  if ("string" != typeof blinds[0]) {
    throw new Error("blinds must be in hex format");
  }
  var bpinput = new bpin.BPInput({
    blinds: Buffer.from(blinds.join(""), "hex"),
    amounts: outAmounts,
  });
  http.requestJson({
    url: `${apiServer}/api/bulletproofs`,
    method: "POST",
    body: JSON.stringify({ bp: Buffer.from(bpinput.serialize()).toString("hex") }),
  }, function (parsed) {
    if (!parsed || typeof parsed.bp !== "string" || !/^([0-9a-fA-F]{2})+$/.test(parsed.bp)) {
      return onError("the server's range proof is not valid");
    }
    cb(parsed.bp);
  }, function (failure) {
    onError("the server could not make the range proof (" + failure + ")");
  });
}

module.exports = {
  CreateRangeBulletProof
}
