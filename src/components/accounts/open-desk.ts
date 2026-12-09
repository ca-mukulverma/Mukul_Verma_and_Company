// Opens an Accounts desk in its own browser window (docs/ACCOUNTS.md), or
// brings that window to the front if it is already open. The MVC app stays
// light: the desk's work happens only in that window.
export function openDeskWindow(url: string, code: string) {
  const w = Math.min(window.screen.availWidth, 1500);
  const h = Math.min(window.screen.availHeight, 920);
  const win = window.open(url, `mvc-desk-${code}`, `popup=yes,width=${w},height=${h},left=${Math.max(0, (window.screen.availWidth - w) / 2)},top=0`);
  if (win) win.focus();
  else window.location.href = url; // pop-ups blocked: open here
}
