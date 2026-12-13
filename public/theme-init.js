(function () {
  try {
    var pref = localStorage.getItem('tinyroute_theme_v1') || 'system';
    var prefersDark =
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = pref === 'dark' || (pref === 'system' && prefersDark);
    document.documentElement.classList.toggle('dark', isDark);
  } catch (e) {
    // Ignore storage access errors
  }
})();
