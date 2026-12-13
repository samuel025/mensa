// Mensa checkout button. Add this script to a page, then call Mensa.pay from a click:
//
//   Mensa.pay({ desk: "addr_test1…", amount: "25.00", order: "ORDER-1042", onPaid: (p) => {} });
//
// It opens a Mensa window where the buyer pays from their own wallet into your desk.
// onPaid is only a hint for the screen: anyone can fake what happens in their own
// browser, so check the transaction on your server before sending goods.
(function () {
  var base = new URL(".", document.currentScript.src).href;
  var origin = new URL(base).origin;

  function pay(options) {
    var desk = String(options.desk || "");
    var amount = String(options.amount || "");
    var order = String(options.order || "");
    if (!/^addr(_test)?1[0-9a-z]{20,}$/.test(desk)) throw new Error("Mensa.pay: desk must be the desk's wallet address");
    if (!/^\d+(\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) throw new Error("Mensa.pay: amount must be a number such as 25.00");
    if (!/^[A-Za-z0-9._-]{1,60}$/.test(order)) throw new Error("Mensa.pay: order must be 1 to 60 letters, numbers, dots, dashes or underscores");

    var url = base + "#/checkout?" + new URLSearchParams({ d: desk, amount: amount, order: order });
    var popup = window.open(url, "mensa-checkout", "width=480,height=760");
    if (!popup) {
      window.location.assign(url); // pop-ups are blocked: pay in this tab instead
      return;
    }
    function onMessage(event) {
      var m = event.data;
      if (event.origin !== origin || event.source !== popup || !m || m.source !== "mensa" || m.type !== "paid" || m.order !== order) return;
      window.removeEventListener("message", onMessage);
      if (options.onPaid) options.onPaid({ order: m.order, tx: m.tx, amount: amount });
    }
    window.addEventListener("message", onMessage);
    return popup;
  }

  window.Mensa = { pay: pay };
})();
