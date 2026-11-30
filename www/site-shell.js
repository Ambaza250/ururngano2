(function () {
  // Capacitor serves packaged files from https://localhost, which has no Node API
  // routes. Forward app API requests to the deployed backend on native platforms.
  const capacitor = window.Capacitor;
  const isNative = !!(capacitor && (
    (typeof capacitor.isNativePlatform === 'function' && capacitor.isNativePlatform()) ||
    (typeof capacitor.getPlatform === 'function' && capacitor.getPlatform() !== 'web')
  ));
  if (isNative && !window.__urunganoApiFetchPatched) {
    const backend = new URL(window.URUNGANO_API_ORIGIN || 'https://urunganoai.vercel.app');
    const originalFetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      let requestUrl;
      try {
        if (typeof resource === 'string' || resource instanceof URL) {
          requestUrl = new URL(resource, window.location.href);
        } else if (resource instanceof Request) {
          requestUrl = new URL(resource.url);
        }
      } catch (_) {}

      if (!requestUrl || requestUrl.origin !== window.location.origin ||
          !(requestUrl.pathname === '/api' || requestUrl.pathname.startsWith('/api/'))) {
        return originalFetch(resource, options);
      }

      requestUrl.protocol = backend.protocol;
      requestUrl.host = backend.host;
      const rewritten = resource instanceof Request
        ? new Request(requestUrl.href, resource)
        : requestUrl.href;
      return originalFetch(rewritten, options);
    };
    window.__urunganoApiFetchPatched = true;
  }

  // Capacitor pages use the compact native-app shell instead of the website header.
  if (window.Capacitor) {
    const shellVersion = '20261130-3';
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet'; stylesheet.href = `app-shell.css?v=${shellVersion}`;
    document.head.append(stylesheet);
    const appShell = document.createElement('script');
    appShell.src = `app-shell.js?v=${shellVersion}`;
    document.head.append(appShell);
    return;
  }
  const langKey = 'urungano_language';
  const chatPage = !!document.getElementById('chat-section') || /(?:^|\/)chat(?:\.html)?\/?$/i.test(location.pathname);
  const page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const mobileLinks = [
    { key: 'srh', en: 'SRH', rw: 'SRH', href: '/srh', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-8-4.8-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6.2-8 11-8 11Z"/><path d="M7 12h3l1.5-3 2.5 6 1.5-3H18"/></svg>' },
    { key: 'mental', en: 'Mental health', rw: 'Ubuzima bwo mu mutwe', href: '/mental-health', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4a3 3 0 0 0-5 2.2A3.5 3.5 0 0 0 4.5 13 3.5 3.5 0 0 0 9 19V4Zm6 0a3 3 0 0 1 5 2.2 3.5 3.5 0 0 1-.5 6.8A3.5 3.5 0 0 1 15 19V4ZM9 8h2m2 0h2m-6 5h2m2 0h2m-6 4h2m2 0h2"/></svg>' },
    { key: 'peers', en: 'Chat with peers', rw: 'Ganira n’urungano', href: '/chat', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.7 8.7 0 0 1-4-.9L4 20l1.2-3.5A7 7 0 0 1 4 12c0-4.1 3.6-7.5 8-7.5s8 3.1 8 7Z"/><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg>' },
    { key: 'therapist', en: 'Therapist chat', rw: 'Ganira n’umujyanama', href: '/therapychat', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 6-7 10-7 10Z"/><path d="M12 9v6m-3-3h6"/></svg>' },
    { key: 'pharmacy', en: 'Pharmacy', rw: 'Farumasi', href: '/pharmacy', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 3h4v6h6v4h-6v8h-4v-8H4V9h6z"/></svg>' },
    { key: 'doctor', en: 'Consult a doctor', rw: 'Gisha inama muganga', href: '/consult-doctor', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3v5a4 4 0 0 0 8 0V3M5 3h6m2 0h6M12 12v2a5 5 0 0 0 10 0v-1"/><circle cx="22" cy="10" r="2"/></svg>' },
    { key: 'lab', en: 'Lab tests', rw: 'Ibipimo bya laboratwari', href: '/lab-test', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6M10 3v6l-5.5 9.2A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.8L14 9V3M8 15h8"/></svg>' }
  ];
  const activeMobileKey = page === 'srh.html' ? 'srh' : page === 'mental-health.html' ? 'mental' : page === 'chat.html' ? 'peers' : ['therapychat.html','booking.html'].includes(page) ? 'therapist' : page === 'pharmacy.html' ? 'pharmacy' : page === 'consult-doctor.html' ? 'doctor' : page === 'lab-test.html' ? 'lab' : '';
  const mobileNav = `<nav class="app-bottom-nav" aria-label="Health services">${mobileLinks.map(item => `<a href="${item.href}" class="${item.key === activeMobileKey ? 'is-active' : ''}" ${item.key === activeMobileKey ? 'aria-current="page"' : ''}><span class="nav-icon">${item.icon}</span><span data-en="${item.en}" data-rw="${item.rw}">${item.rw}</span></a>`).join('')}</nav>`;
  const chatNav = chatPage ? `<div class="urungano-chat-links" role="navigation" aria-label="Chat sections"><button type="button" data-chat-view="feed"><i class="fa-solid fa-house" aria-hidden="true"></i><span data-en="Feed" data-rw="Amakuru">Amakuru</span></button><button type="button" data-chat-view="groups"><i class="fa-solid fa-people-group" aria-hidden="true"></i><span data-en="Groups" data-rw="Amatsinda">Amatsinda</span></button><button type="button" data-chat-view="friends"><i class="fa-solid fa-user-group" aria-hidden="true"></i><span data-en="Friends" data-rw="Inshuti">Inshuti</span><b class="chat-unread-badge" id="site-friends-unread-count" hidden>0</b></button></div><div class="urungano-notifications-wrap"><button type="button" id="site-notifications-toggle" aria-expanded="false"><i class="fa-solid fa-bell" aria-hidden="true"></i><span data-en="Notifications" data-rw="Ubutumwa bushya">Ubutumwa bushya</span><b id="site-chat-notification-count" hidden>0</b></button><div id="site-chat-notifications" class="urungano-notifications-panel" hidden><h3 data-en="Group chat requests" data-rw="Ubusabe bwo kwinjira mu matsinda">Ubusabe bwo kwinjira mu matsinda</h3><div id="site-chat-notifications-list"></div></div></div>` : '';
  const header = `
    <header class="urungano-site-header">
      <nav class="urungano-nav" aria-label="Main navigation">
        <a class="urungano-brand" href="/urungano" aria-label="Urungano home"><img src="/urungano-logo.jpeg" alt=""><span>Urungano</span></a>
        ${chatNav}
        <div class="urungano-header-controls">
          <div class="urungano-language" aria-label="Choose language">
            <button type="button" data-language="rw" id="site-lang-rw">RW</button>
            <button type="button" data-language="en" id="site-lang-en">EN</button>
          </div>
          <a class="urungano-profile" id="site-account-link" href="/auth" aria-label="Account" title="Account"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.2 3.6-7 8-7s8 2.8 8 7"/></svg><span id="site-username" hidden></span></a>
          <button type="button" class="urungano-menu-toggle" id="site-menu-toggle" aria-label="Open menu" title="Open menu" aria-expanded="false" aria-controls="site-mobile-menu" style="display:inline-flex">☰</button>
        </div>
        <div class="urungano-mobile-menu" id="site-mobile-menu">
          <a href="/chat" data-site-auth-action="peers" hidden data-en="Chat with peers" data-rw="Ganira n’urungano">Ganira n’urungano</a>
          <a href="/therapychat" data-site-auth-action="therapist-chat" hidden data-en="Chat with a therapist" data-rw="Ganira n’umujyanama">Ganira n’umujyanama</a>
          <a href="/booking" data-site-auth-action="therapist-booking" hidden data-en="Book a therapist" data-rw="Tegura umujyanama">Tegura umujyanama</a>
          <a href="/srh" data-en="SRH services" data-rw="Ubuzima bw’imyororokere">Ubuzima bw’imyororokere</a>
          <a href="/mental-health" data-en="Mental health" data-rw="Ubuzima bwo mu mutwe">Ubuzima bwo mu mutwe</a>
          <a href="/pharmacy" data-en="Pharmacy" data-rw="Farumasi">Farumasi</a>
          <a href="/consult-doctor" data-en="Consult a doctor" data-rw="Gisha inama muganga">Gisha inama muganga</a>
          <a href="/lab-test" data-en="Lab tests" data-rw="Ibipimo bya laboratwari">Ibipimo bya laboratwari</a>
          <a href="/about-us" data-en="About us" data-rw="Ibitwerekeye">Ibitwerekeye</a>
        </div>
      </nav>
    </header>`;
  const shangaziWidget = `
    <details id="whatsapp-shangazi" class="whatsapp-widget">
      <summary class="whatsapp-toggle" aria-label="Baza Shangazi on WhatsApp" title="Baza Shangazi">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.435 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
      </summary>
      <div class="whatsapp-panel">
        <p class="whatsapp-title"><span data-en="Ask Shangazi" data-rw="Baza Shangazi">Baza Shangazi</span></p>
        <p class="whatsapp-desc"><span data-en="Chat with Shangazi on WhatsApp for friendly guidance." data-rw="Ganira na Shangazi kuri WhatsApp ugire ubufasha bwizewe.">Ganira na Shangazi kuri WhatsApp ugire ubufasha bwizewe.</span></p>
        <a class="whatsapp-btn" href="https://wa.me/250786561823" target="_blank" rel="noopener noreferrer"><span data-en="Chat on WhatsApp" data-rw="Ganira kuri WhatsApp">Ganira kuri WhatsApp</span></a>
      </div>
    </details>`;

  function applyLanguage(lang) {
    lang = lang === 'en' ? 'en' : 'rw';
    document.documentElement.lang = lang;
    document.body.dataset.lang = lang;
    document.querySelectorAll('[data-en][data-rw]').forEach(element => {
      const translated = element.getAttribute(`data-${lang}`);
      const directText = Array.from(element.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim());
      if (directText) directText.nodeValue = ` ${translated} `;
      else if (!element.childElementCount) element.textContent = translated;
    });
    document.querySelectorAll('[data-placeholder-en][data-placeholder-rw]').forEach(element => {
      element.placeholder = element.getAttribute(`data-placeholder-${lang}`);
    });
    document.querySelectorAll('[data-language]').forEach(button => button.classList.toggle('active', button.dataset.language === lang));
    try { localStorage.setItem(langKey, lang); } catch (_) {}
    window.dispatchEvent(new CustomEvent('urungano-language-change', { detail: { lang } }));
  }

  document.body.insertAdjacentHTML('afterbegin', header);
  document.body.insertAdjacentHTML('beforeend', mobileNav);
  if (chatPage) {
    if (document.getElementById('auth-section')) document.body.classList.add('chat-login-visible');
    const chatLinks=document.querySelector('.urungano-chat-links');
    const notifications=document.querySelector('.urungano-notifications-wrap');
    if(chatLinks)chatLinks.style.display='none';
    if(notifications)notifications.style.display='none';
  }
  document.querySelectorAll('body > nav').forEach(nav => { if (!nav.classList.contains('urungano-nav')) nav.hidden = true; });
  document.querySelectorAll('body > header').forEach(existing => { if (!existing.classList.contains('urungano-site-header')) existing.hidden = true; });
  if (!chatPage) document.body.insertAdjacentHTML('beforeend', shangaziWidget);
  document.querySelectorAll('[data-language]').forEach(button => button.addEventListener('click', () => applyLanguage(button.dataset.language)));
  const toggle = document.getElementById('site-menu-toggle');
  import('https://www.gstatic.com/firebasejs/12.12.0/firebase-app.js').then(async appMod => {
    const authMod = await import('https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js');
    const app = appMod.getApps()[0] || appMod.initializeApp({apiKey:'AIzaSyDy9ZCOQQIMnq6GOOnSS3Hk3IMSk06jTf4',authDomain:'urungano-chat-50d62.firebaseapp.com',projectId:'urungano-chat-50d62',storageBucket:'urungano-chat-50d62.firebasestorage.app',messagingSenderId:'730372170670',appId:'1:730372170670:web:91300da03f18f488afde3f'});
    let authGeneration = 0;
    authMod.onAuthStateChanged(authMod.getAuth(app), user => {
      const generation = ++authGeneration;
      if(chatPage){
        const chatLinks=document.querySelector('.urungano-chat-links');
        const notifications=document.querySelector('.urungano-notifications-wrap');
        if(chatLinks)chatLinks.style.display=user?'flex':'none';
        if(notifications)notifications.style.display=user?'flex':'none';
      }
      const account = document.getElementById('site-account-link');
      account.href = user ? '/account' : '/auth'; account.title = user ? (window.siteText('Profile','Umwirondoro')) : (window.siteText('Sign in','Injira'));
      const profileName=document.getElementById('site-username');
      if(profileName){profileName.hidden=!chatPage||!user;profileName.textContent=user?(user.displayName||user.email?.split('@')[0]||'Profile'):'';}
      if(user&&chatPage){user.getIdToken().then(token=>fetch('/api/chat/profile',{method:'POST',headers:{Authorization:'Bearer '+token}})).then(r=>r.ok?r.json():null).then(d=>{if(d?.username&&profileName)profileName.textContent=d.username}).catch(()=>{});}
      const peersLink = document.querySelector('[data-site-auth-action="peers"]');
      const bookingLink = document.querySelector('[data-site-auth-action="therapist-booking"]');
      const therapistChatLink = document.querySelector('[data-site-auth-action="therapist-chat"]');
      peersLink.hidden = !user;
      bookingLink.hidden = true;
      therapistChatLink.hidden = true;
      if (!user || chatPage) return;

      (async () => {
        let hasConfirmedBooking = false;
        try {
          const fsMod = await import('https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js');
          const db = fsMod.getFirestore(app);
          const bookings = await fsMod.getDocs(fsMod.collection(db, 'users', user.uid, 'bookings'));
          hasConfirmedBooking = bookings.docs.some(doc => {
            const booking = doc.data() || {};
            return booking.status === 'confirmed' || booking.payment?.confirmed === true;
          });
        } catch (_) {
          // Keep the booking option available if booking status cannot be checked.
        }
        if (generation !== authGeneration) return;
        therapistChatLink.hidden = !hasConfirmedBooking;
        bookingLink.hidden = hasConfirmedBooking;
      })();
    });
  }).catch(() => {});
  document.querySelectorAll('[data-chat-view]').forEach(button=>button.addEventListener('click',()=>window.dispatchEvent(new CustomEvent('urungano-chat-navigate',{detail:{view:button.dataset.chatView}}))));
  const notificationToggle=document.getElementById('site-notifications-toggle');
  notificationToggle?.addEventListener('click',()=>{const panel=document.getElementById('site-chat-notifications'),open=panel.hidden;panel.hidden=!open;notificationToggle.setAttribute('aria-expanded',String(open));if(open)window.dispatchEvent(new CustomEvent('urungano-chat-notifications-open'));});
  toggle.addEventListener('click', () => {
    const menu = document.getElementById('site-mobile-menu');
    const open = menu.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', event => {
    const menu = document.getElementById('site-mobile-menu');
    if (!event.target.closest('.urungano-nav') && menu.classList.contains('open')) {
      menu.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false');
    }
  });
  window.switchSiteLanguage = applyLanguage;
  window.siteLanguage = () => document.body.dataset.lang || 'rw';
  window.siteText = (english, kinyarwanda) => window.siteLanguage() === 'en' ? english : kinyarwanda;
  const preferred = (() => { try { return localStorage.getItem(langKey) || document.body.dataset.lang || 'rw'; } catch (_) { return document.body.dataset.lang || 'rw'; } })();
  applyLanguage(preferred);
})();
