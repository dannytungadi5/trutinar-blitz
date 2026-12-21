// The page prints what the served manifest says. It does not compute the fingerprint itself: the
// reviewer's own sha256sum is the check, and a page that recomputed it would only be checking itself.
(async () => {
  const set = (id, text) => { document.getElementById(id).textContent = text; };
  try {
    const res = await fetch("/data/pin.json", { cache: "no-store" });
    const pin = await res.json();
    set("fp", pin.fingerprint);
    set("files", String(pin.files));
    set("when", pin.generated_at.replace("T", " ").slice(0, 19) + " UTC");
    for (const pre of document.querySelectorAll("pre")) pre.textContent = pre.textContent.replace("THIS-HOST", location.host);
  } catch (e) {
    set("fp", "not read: " + e.message);
    set("files", "not read");
    set("when", "not read");
  }
})();
