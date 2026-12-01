/* Partner links. A visit to any page with ?ref=<code> is remembered for 30 days (first link wins).
   - counts the visit (once per code per day per browser)
   - once the visitor is signed in, links the account to the partner (claim_referral) */
(function () {
  var KEY = 'imatpath_ref', DAY = 86400000, URL_ = 'https://wcbyuuysiaaicasxehgc.supabase.co', ANON = 'sb_publishable_ZwIeiQUOlxx3buyi-nSO5A_OiA8ZZtr';
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

  var m = /[?&]ref=([A-Za-z0-9_-]{2,32})(?:&|#|$)/.exec(location.search);
  var cur = null;
  try { cur = JSON.parse(get(KEY) || 'null'); } catch (e) {}
  if (cur && Date.now() - cur.t > 30 * DAY) cur = null;
  if (m) {
    var code = m[1].toLowerCase();
    if (!cur) { cur = { c: code, t: Date.now() }; set(KEY, JSON.stringify(cur)); }
    var seen = 'imatpath_ref_seen_' + code + '_' + new Date().toISOString().slice(0, 10);
    if (!local && !get(seen)) {
      set(seen, '1');
      try {
        fetch(URL_ + '/rest/v1/rpc/track_referral_visit', {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + ANON },
          body: JSON.stringify({ p_code: code })
        }).catch(function () {});
      } catch (e) {}
    }
  }

  if (!cur || local) return;
  (async function () {
    try {
      var A = window.ImatAuth; if (!A || !A.client) return;
      var s = await A.getSession(); if (!s || !s.user) return;
      var done = 'imatpath_ref_claimed_' + s.user.id;
      if (get(done)) return;
      var r = await A.client.rpc('claim_referral', { p_code: cur.c });
      if (!r.error) set(done, '1');
    } catch (e) {}
  })();
})();
