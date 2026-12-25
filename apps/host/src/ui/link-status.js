// Phone link light, driven by the real pairing status. It lives in the top bar and in the Remote Play connection card
// (it used to be a floating pill over the page).
(() => {
  const api = window.forge;
  const chipDot = document.getElementById('link-chip-dot');
  const chipText = document.getElementById('link-chip-text');
  const cardDot = document.getElementById('link-card-dot');
  const cardTitle = document.getElementById('link-card-title');
  const cardNote = document.getElementById('link-card-note');
  const homeTitle = document.getElementById('home-link-title');
  const homeNote = document.getElementById('home-link-note');
  const homeTag = document.getElementById('home-link-tag');
  let last = '';
  const show = (color, label, note, tag) => {
    const key = `${color}|${label}`;
    if (key === last) return;
    last = key;
    for (const dot of [chipDot, cardDot]) {
      if (!dot) continue;
      dot.style.background = color;
      dot.style.boxShadow = `0 0 8px ${color}`;
    }
    if (chipText) chipText.textContent = label;
    if (cardTitle) cardTitle.textContent = label;
    if (cardNote) cardNote.textContent = note;
    if (homeTitle) homeTitle.textContent = label;
    if (homeNote) homeNote.textContent = note;
    if (homeTag) homeTag.textContent = tag;
  };
  async function refresh() {
    try {
      const s = await api.pairingStatus();
      if (s.streaming) show('#3b9dff', 'Streaming to phone', 'A stream is running right now.', 'STREAMING');
      else if (s.phoneOnline) show('#2ee66b', 'Phone connected', 'Your phone is online and ready to play.', 'CONNECTED');
      else if (s.pairedCount > 0) show('#ffb020', 'Paired, phone offline', 'Open FORGE on your phone, on the same Wi-Fi.', 'PAIRED');
      else show('#8a8f99', 'Not paired', 'Your phone will appear here after pairing.', 'NOT PAIRED');
    } catch {
      show('#8a8f99', 'Phone status unavailable', 'The PC could not report the phone link.', 'UNKNOWN');
    }
    setTimeout(refresh, 2000);
  }
  refresh();
})();
