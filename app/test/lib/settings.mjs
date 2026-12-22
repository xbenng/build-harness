// App Settings shows one page at a time (#52; a phone opens at the list of pages, so nothing in it is visible yet). A test that drives a
// control in another group opens them all first (the open state is then also saved, so the sheet's own repaints keep it).
export const openAllSettings = (page) => page.evaluate(() => { document.querySelectorAll('#app-settings .sgroup').forEach((g) => { g.open = true; }); return new Promise((r) => setTimeout(r, 150)); });
