// The prerendered /check/<mint> page is a snapshot, so its numbers are in the HTML and it
// reads with JavaScript off. This module re-reads devnet when the page opens: a verdict
// written after the build is then the one a reader sees, and if the read fails the page says
// the read failed instead of leaving the snapshot looking like the latest verdict.
import { loadProgramAccounts } from "./record.js";
import { recordBlock, emptyBlock } from "./recordblock.js";
import { ageLine, esc, failLine } from "./foundation.js";
import { historyMap, historyTableHTML } from "./ledgerblock.js";
import { outcomeLineHTML } from "./outcomes.js";
import { coingeckoPanel } from "./evidence.js";
import { payloadCardHTML } from "./card.js";
import { DISCLAIMER } from "./foundation.js";

const box = document.getElementById("live-record");
if (box) {
  const mint = box.dataset.mint;
  (async () => {
    try {
      const [rooms, verdicts] = await Promise.all([loadProgramAccounts(518), loadProgramAccounts([228, 212])]);
      const at = new Date().toISOString();
      const rec = recordBlock({
        mint,
        rooms: rooms.filter((a) => a.rec.mint === mint).map((a) => ({ ...a.rec, address: a.address })),
        verdicts: verdicts.filter((a) => a.rec.mint === mint).map((a) => ({ ...a.rec, address: a.address })),
        roomsAt: at,
        verdictAt: at,
        hideAtOpen: true, // one number on this page: the payload card below it
      });
      box.innerHTML = rec || emptyBlock({ mint });
      box.dataset.readAt = at;
    } catch (e) {
      box.innerHTML = failLine("The program accounts on devnet", String((e && e.message) || e));
    }
  })();
}

// The payload card is written at build time, but the payload itself can move after a build.
// Rather than print a second, older number beside the new one, the card is redrawn here from
// the payload this build serves: one card, one payload, one number per page.
if (box) {
  const card = document.querySelector(".checkcard");
  const mint = box.dataset.mint;
  if (card && mint) {
    fetch("/data/tokens.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((tokens) => {
        const t = Array.isArray(tokens) ? tokens.find((x) => x.mint === mint) : null;
        if (!t) {
          card.innerHTML = `<div class="strip"><span>Case &middot; token on the table</span><span>devnet</span></div>
            <div class="rechead">no payload held <span class="badge nodraw">no score</span></div>
            <div class="note">This build holds no payload for this mint, so no score is shown here. A number left over from an earlier build would be a number with no data behind it.</div>
            <div class="disclaimer">${DISCLAIMER}</div>`;
          return;
        }
        card.innerHTML = payloadCardHTML(t);
        const holder = document.createElement("div");
        holder.innerHTML = `<div class="rechead" style="margin-top:18px">CoinGecko inputs behind this score</div>${coingeckoPanel(t)}`;
        const disclaimer = card.querySelector(".disclaimer");
        if (disclaimer) card.insertBefore(holder, disclaimer);
        else card.appendChild(holder);
        paintAge();
      })
      .catch((e) => {
        // The card above is the build snapshot and stays readable; this says the live
        // re-read failed, with the moment it failed, instead of leaving the page silent.
        const n = document.createElement("div");
        n.innerHTML = failLine("The payload this build serves", String((e && e.message) || e));
        card.appendChild(n);
      });
  }
}

// The payload's age is worked out here, when the page opens, from the fetch time in the
// HTML. It was baked into the snapshot at build time before, so a page served a day later
// still claimed the data was minutes old. One staleness clock for the whole site: the same
// ageLine() that the room and ledger pages use, so the label cannot disagree with them.
function paintAge() {
  const el = document.getElementById("score-age");
  if (!el) return;
  const age = ageLine(el.dataset.ts);
  el.textContent = age.text;
}
paintAge();
setInterval(paintAge, 60000);

// The payload history behind the card above. The prerendered page already carries it; this
// fills the same block on a mint whose page the worker served live (no prerendered file),
// from the archive index the build writes. Same renderer, same numbers.
const histBox = document.getElementById("payload-history");
if (histBox && box) {
  const mint = box.dataset.mint;
  if (!histBox.querySelector("table")) {
    fetch("/data/payloads/index.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((rows) => {
        if (!Array.isArray(rows)) return;
        const h = historyMap(rows);
        histBox.innerHTML = historyTableHTML(mint, h[mint] || [], null);
      })
      .catch((e) => {
        histBox.innerHTML = failLine("The payload archive index", String((e && e.message) || e));
      });
  }
}

// The outcome record for this mint, on a check page the worker served live (no prerendered
// file, so the block the build fills is empty). Same renderer, same file, same numbers.
const outcomeBox = document.getElementById("outcome-line");
if (outcomeBox && box && !outcomeBox.innerHTML.trim()) {
  const mint = box.dataset.mint;
  fetch("/data/outcomes.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const rows = (j && j.records) || [];
      outcomeBox.innerHTML = rows.filter((x) => x.mint === mint).map(outcomeLineHTML).join("");
    })
    .catch((e) => {
      outcomeBox.innerHTML = failLine("The outcome record", String((e && e.message) || e));
    });
}
