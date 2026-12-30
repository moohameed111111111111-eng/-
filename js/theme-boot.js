// Applies the saved language and theme before first paint. Storage may be unavailable in embedded previews.
(function () {
  try {
    var p = JSON.parse(localStorage.getItem('council.ui') || '{}');
    var r = document.documentElement;
    if (p.language === 'en') { r.lang = 'en'; r.dir = 'ltr'; }
    var light = p.theme === 'light' || (p.theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
    r.dataset.theme = light ? 'light' : 'dark';
  } catch (e) { /* defaults stay */ }
})();
