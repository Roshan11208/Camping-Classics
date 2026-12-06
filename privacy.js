(() => {
  const analyticsId = 'G-FJWTZ4NWHB';
  const preferenceName = '__Host-cc-analytics';
  const panel = document.getElementById('cookiesPanel');
  const settings = document.getElementById('cookiesOpen');
  const allow = document.getElementById('cookiesYes');
  const deny = document.getElementById('cookiesNo');
  const status = document.getElementById('cookiePrivacyStatus');
  let loaded = false;
  try {
    sessionStorage.removeItem('camping-classics-online-eligibility');
  } catch { /* Storage may be unavailable. */ }

  const readPreference = () => document.cookie.split('; ').find(cookie => cookie.startsWith(preferenceName + '='))?.split('=')[1];
  const privacySignal = () => navigator.globalPrivacyControl === true || navigator.doNotTrack === '1' || window.doNotTrack === '1';
  // Europe and the UK need consent before any measurement, so nothing loads there until Allow.
  const consentRegion = () => {
    try { return /^(Europe|Atlantic\/(Reykjavik|Canary|Madeira|Azores|Faroe))/.test(Intl.DateTimeFormat().resolvedOptions().timeZone || ''); }
    catch { return true; }
  };
  const granted = () => readPreference() === 'yes';

  function clearAnalyticsCookies() {
    for (const part of document.cookie.split('; ')) {
      const key = part.split('=')[0];
      if (!/^_ga(?:_|$)/.test(key)) continue;
      for (const domain of ['', '; Domain=' + location.hostname]) {
        document.cookie = key + '=; Max-Age=0; Path=/; Secure; SameSite=Lax' + domain;
      }
    }
  }
  function turnOff() {
    window['ga-disable-' + analyticsId] = true;
    if (typeof window.gtag === 'function') window.gtag('consent', 'update', { analytics_storage: 'denied' });
    window.gtag = undefined;
    clearAnalyticsCookies();
  }
  // Load Google Analytics. Without permission it runs cookieless: no cookies are set or read,
  // and Google only receives anonymous visit counts. With permission it may use its cookies.
  function load() {
    if (privacySignal()) { turnOff(); return; }
    if (!granted() && consentRegion()) { turnOff(); return; }
    if (loaded) {
      window.gtag('consent', 'update', { analytics_storage: granted() ? 'granted' : 'denied' });
      if (!granted()) clearAnalyticsCookies();
      return;
    }
    loaded = true;
    window['ga-disable-' + analyticsId] = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', {
      analytics_storage: granted() ? 'granted' : 'denied',
      ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied'
    });
    window.gtag('js', new Date());
    window.gtag('config', analyticsId, {
      cookie_domain: 'none', cookie_flags: 'SameSite=Lax;Secure', cookie_expires: 15552000,
      allow_google_signals: false, allow_ad_personalization_signals: false,
      // Never include a shared trip, search query or referrer in a page view.
      page_location: location.origin + location.pathname, page_referrer: ''
    });
    if (!granted()) clearAnalyticsCookies();
    const tag = document.createElement('script');
    tag.async = true;
    tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + analyticsId;
    document.head.append(tag);
  }
  function updateConsentControls() {
    if (!allow || !status) return;
    allow.disabled = privacySignal();
    status.textContent = privacySignal()
      ? 'Your browser privacy signal is on. Analytics stays off.'
       : '';
  }
  function rememberPreference(yes) {
    document.cookie = preferenceName + '=' + (yes ? 'yes' : 'no') + '; Path=/; Max-Age=15552000; SameSite=Lax; Secure';
  }
  updateConsentControls();
  const previous = readPreference();
  load();
  if (panel) panel.hidden = previous === 'no' || previous === 'yes' || privacySignal();
  settings?.addEventListener('click', () => {
    updateConsentControls();
    panel.hidden = false;
    deny.focus();
  });
  deny?.addEventListener('click', () => {
    rememberPreference(false);
    panel.hidden = true;
    load();
  });
  allow?.addEventListener('click', () => {
    if (privacySignal()) return;
    rememberPreference(true);
    panel.hidden = true;
    load();
  });
})();
