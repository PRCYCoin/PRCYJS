// One request to the server: exactly one of cb(answer) and onError(reason) is called, once,
// whatever happens. options as for postman-request; idleMs: how long the server may send
// nothing (default 60 s). It used to be up to each caller, and most of them did nothing on
// an error: the page's loader then ran for ever.
const request = require("postman-request");

function requestJson(options, cb, onError, idleMs) {
  var idle = idleMs || 60000;
  var timer = null;
  var done = false;
  var running = null;
  var finish = function (failure, parsed) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (failure) onError(failure);
    else cb(parsed);
  };
  // counted from the last thing received: a server may send spaces while it prepares a long answer
  var alive = function () {
    clearTimeout(timer);
    if (done) return;
    timer = setTimeout(function () {
      finish("no answer for " + Math.round(idle / 1000) + " seconds");
      if (running && typeof running.abort === "function") running.abort();
    }, idle);
  };
  alive();
  running = request(Object.assign({}, options, {
    headers: Object.assign({
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    }, options.headers),
  }), function (error, response, body) {
    if (error) return finish(error.message || String(error));
    if (!response || response.statusCode != 200) return finish("HTTP " + (response ? response.statusCode : "error"));
    var parsed;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      return finish("an answer that isn't JSON");
    }
    finish(null, parsed);
  });
  if (running && typeof running.on === "function") {
    running.on("response", alive);
    running.on("data", alive);
  }
}

module.exports = { requestJson: requestJson };
