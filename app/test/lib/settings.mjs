// App Settings shows one page at a time (#52; a phone opens at the list of pages, so nothing in it is visible yet). A test that drives a
// control in another group opens them all first (the open state is then also saved, so the sheet's own repaints keep it).
// The open list is saved here too: the sheet repaints itself as sections load, and a repaint before the toggle events ran would show one page again.
export const openAllSettings = (page) => page.evaluate(() => { const gs = [...document.querySelectorAll('#app-settings .sgroup')]; localStorage.setItem('settingsOpen', JSON.stringify(gs.map((g) => g.dataset.g))); gs.forEach((g) => { g.open = true; }); return new Promise((r) => setTimeout(r, 150)); });
