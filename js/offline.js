// Registers the service worker, offers updates, and adds a "Save all for offline" button to the footer.
if ("serviceWorker" in navigator) {
  const footer = document.querySelector(".site-footer");
  const bar = document.createElement("p");
  bar.className = "offline-bar meta";
  const update = document.createElement("p");  // its own line: messages in `bar` must not wipe the offer
  update.className = "update-bar meta";
  footer?.append(update, bar);

  const reg = await navigator.serviceWorker.register("sw.js").catch(() => null);
  if (reg) {
    const say = (t) => { bar.textContent = t; };
    const button = (label, fn, to = bar) => { const b = document.createElement("button"); b.textContent = label; b.onclick = fn; to.append(" ", b); };

    // sw.js takes over by itself; the offer is for a new version that is still waiting
    const offerUpdate = (w) => { update.textContent = "A new version is ready. "; button("Update", () => { w.postMessage({ type: "skip-waiting" }); }, update); };
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) offerUpdate(w); });
    });
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloading) { reloading = true; location.reload(); } });

    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data?.type !== "progress") return;
      const { done, total, failed } = e.data;
      say(done < total ? `Saving for offline: ${done} / ${total}…` : failed ? `Saved, but ${failed} files failed; try again online.` : "Everything is saved for offline use.");
    });

    const saveAll = async () => {
      say("Saving for offline…");
      const index = await (await fetch("books/index.json")).json();
      const urls = [];
      for (const b of index) {
        const book = await (await fetch(`books/${b.id}/book.json`)).json();
        const walk = (n) => { if (n.file) urls.push(`books/${b.id}/${n.file}`); (n.children || []).forEach(walk); };
        walk(book);
        for (const ex of Object.values(book.examples || {})) urls.push(`books/${b.id}/${ex.file}`);
      }
      (await navigator.serviceWorker.ready).active.postMessage({ type: "cache-urls", urls: [...new Set(urls)] });
    };
    say("");
    button("Save all for offline", saveAll);
  }
}
