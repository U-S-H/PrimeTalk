const INSTALL_KEY = "primetalk-install-dismissed";
let deferredPrompt = null;

function addInstallPrompt() {
  if (document.getElementById("primetalk-install-banner")) return;
  const banner = document.createElement("aside");
  banner.id = "primetalk-install-banner";
  banner.setAttribute("aria-label", "Install PrimeTalk");
  banner.innerHTML = '<span class="pt-install-mark">P</span><span class="pt-install-copy"><strong>Install PrimeTalk</strong><small>Get the app-like experience on your device.</small></span><button type="button" class="pt-install-action" id="pt-install-action">Install</button><button type="button" class="pt-install-close" id="pt-install-close" aria-label="Dismiss install prompt">×</button>';
  const style = document.createElement("style");
  style.textContent = '#primetalk-install-banner{position:fixed;z-index:9999;left:16px;right:16px;bottom:16px;max-width:440px;margin-left:auto;display:flex;align-items:center;gap:11px;padding:12px 14px;border:1px solid rgba(120,180,240,.28);border-radius:16px;background:#101d31;color:#f4f7ff;box-shadow:0 16px 50px #0008;font:inherit}#primetalk-install-banner .pt-install-mark{width:38px;height:38px;flex:0 0 38px;border-radius:12px;display:grid;place-items:center;background:linear-gradient(145deg,#55c7f4,#3478f6);color:#061326;font-weight:900;font-size:20px}#primetalk-install-banner .pt-install-copy{display:flex;flex:1;min-width:0;flex-direction:column;gap:3px}#primetalk-install-banner strong{font-size:12px}#primetalk-install-banner small{font-size:10px;color:#9aacc5}#primetalk-install-banner button{border:0;cursor:pointer;font:inherit}#primetalk-install-banner .pt-install-action{border-radius:9px;padding:9px 12px;background:#4da8ff;color:#061426;font-size:11px;font-weight:800}#primetalk-install-banner .pt-install-close{padding:4px 2px;background:transparent;color:#9aacc5;font-size:20px}@media(min-width:700px){#primetalk-install-banner{bottom:22px;right:22px;left:auto}}';
  document.head.appendChild(style);
  document.body.appendChild(banner);
  banner.querySelector("#pt-install-close").addEventListener("click", () => {
    banner.remove();
    try { localStorage.setItem(INSTALL_KEY, "1"); } catch {}
  });
  banner.querySelector("#pt-install-action").addEventListener("click", async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      banner.remove();
      return;
    }
    const isAppleMobile = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isAppleMobile) {
      banner.querySelector("small").textContent = "Tap Share, then choose Add to Home Screen.";
    }
  });
}

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./" })
      .catch(error => console.warn("PrimeTalk offline support could not start:", error));
  });
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredPrompt = event;
  let dismissed = false;
  try { dismissed = localStorage.getItem(INSTALL_KEY) === "1"; } catch {}
  if (!dismissed) addInstallPrompt();
});

window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  document.getElementById("primetalk-install-banner")?.remove();
});
