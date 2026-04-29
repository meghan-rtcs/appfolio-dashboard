/* Frontend config — no secrets here. The browser identifies which client's
   data to show via this clientId; the API server scopes every query by it.
   Swap to JWT/session lookup in production.
*/
window.APP_CONFIG = {
  apiBase:  '',                  // same-origin (Express serves the static files)
  clientId: 'demo-client',       // change per-deployment, or read from auth
};
