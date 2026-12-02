/* Paid access settings.
   ENABLED: false  -> nobody is blocked (current behaviour).
   ENABLED: true   -> only accounts with an active row in the "entitlements" table can use the app.
   PROVIDER: 'polar' (current) or 'paddle'. Switch to 'paddle' only after Paddle has approved the website AND a test payment worked.
   CHECKOUT: the Polar checkout link of each product (Catalog -> Checkout Links). Empty = no online payment.
   PADDLE: the Paddle checkout. token = the client-side token (Developer tools -> Authentication; it is public by design),
           priceId = the Self-Study price in the Paddle catalog. With no token the Paddle button never shows. */
window.ImatPay = {
  ENABLED: true,
  PROVIDER: 'paddle',   // switch back to 'polar' to use the Polar checkout link again
  CHECKOUT: {
    selfstudy: 'https://buy.polar.sh/polar_cl_bh8BnGwcQEOZdexy0eTrIAqey3lBR76fyc4zX27G46Q'
  },
  PADDLE: {
    token: 'live_1695e2337fc03f79581cbd05f75',
    environment: 'production',
    priceId: 'pri_01m8v78wd91jsx741a3hp1aj7j'
  }
};
